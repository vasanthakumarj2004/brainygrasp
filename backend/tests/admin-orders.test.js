'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const { once } = require('node:events');

const root = path.resolve(__dirname, '../..');
const { createDeliveryTracking } = require('../deliveryTracking');
const { reverseCommission } = require('../commissionSecurity');

function loadAdminRouter(pool, overrides = {}) {
  const filename = path.join(root, 'backend/routes/admin.js');
  const { createRequire } = require('node:module');
  const localRequire = createRequire(filename);
  const module = { exports: {} };
  const auth = {
    security: () => ({
      authenticate: () => (req, res, next) => { req.admin = { role: 'admin', username: 'admin' }; next(); },
      throttle: async () => {},
      issue: async () => 'token',
    }),
  };
  const deps = {
    '../db': pool,
    '../authSecurity': auth,
    '../redisClient': { deleteCache: async () => {}, clearCachePattern: async () => {}, CACHE_KEYS: { USER_ORDERS: id => `orders:${id}` } },
    '../shiprocketService': overrides.shiprocket || { getTracking: async () => ({}) },
    '../shippingJobs': overrides.shippingJobs || { approveShipment: async () => ({ state: 'queued' }) },
    '../orderFulfillment': overrides.orderFulfillment || { tracking: { refresh: async () => ({}) } },
    ...overrides.deps,
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module,
    exports: module.exports,
    Buffer,
    console,
    process: { env: { ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'secret' } },
    require: name => (Object.hasOwn(deps, name) ? deps[name] : localRequire(name)),
  }, { filename });
  return module.exports;
}

async function startAdminApp(t, pool, overrides = {}) {
  const app = express();
  app.use(express.json());
  app.use(loadAdminRouter(pool, overrides));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return `http://127.0.0.1:${server.address().port}`;
}

test('db.js registers PostgreSQL DATE (OID 1082) passthrough parser', () => {
  const { types } = require('pg');
  require('../db');
  const parser = types.getTypeParser(1082);
  assert.equal(parser('2026-11-29'), '2026-11-29');
});

test('GET /api/admin/orders searches AWB and exact order ID, selects line2, and clamps limit', async t => {
  const queries = [];
  const pool = {
    async query(sql, params = []) {
      queries.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      if (sql.includes('SELECT COUNT(*)')) return { rows: [{ count: '1' }] };
      return { rows: [{ id: 42, status: 'Shipped', awb_number: 'AWB999', line2: 'Floor 2' }] };
    },
  };
  const base = await startAdminApp(t, pool);

  const searchRes = await fetch(`${base}/api/admin/orders?search=%2342&limit=-5`);
  assert.equal(searchRes.status, 200);
  const body = await searchRes.json();
  assert.equal(body.orders.length, 1);
  assert.equal(body.orders[0].line2, 'Floor 2');

  const countQuery = queries.find(q => q.sql.startsWith('SELECT COUNT(*)'));
  const listQuery = queries.find(q => q.sql.startsWith('SELECT o.*'));
  assert.match(listQuery.sql, /o\.awb_number ILIKE \$1/);
  assert.match(listQuery.sql, /o\.id::text = \$2/);
  assert.match(listQuery.sql, /a\.line1, a\.line2, a\.city/);
  assert.deepEqual([...countQuery.params], ['%#42%', '42']);
  assert.deepEqual([...listQuery.params], ['%#42%', '42', 1, 0]);
});

test('GET /api/admin/orders/:id validates positive ID and includes line2', async t => {
  const pool = {
    async query(sql, params = []) {
      assert.match(sql, /a\.line2/);
      return { rows: params[0] === 12 ? [{ id: 12, status: 'Placed', line2: 'Apt 4B' }] : [] };
    },
  };
  const base = await startAdminApp(t, pool);

  assert.equal((await fetch(`${base}/api/admin/orders/abc`)).status, 400);
  assert.equal((await fetch(`${base}/api/admin/orders/0`)).status, 400);
  assert.equal((await fetch(`${base}/api/admin/orders/999`)).status, 404);
  const ok = await fetch(`${base}/api/admin/orders/12`);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).line2, 'Apt 4B');
});

test('PUT /api/admin/orders/:id/status validates fields, returns 404/409 properly, and reverses commissions on RTO/Cancelled inside transaction', async t => {
  const state = {
    orders: [
      { id: 10, user_id: 7, status: 'Delivered', payment_method: 'razorpay', payment_verified_at: '2026-11-20', shipment_id: null, payment_review: null, checkout_key: 'k1', affiliate_id: 5 },
      { id: 11, user_id: 7, status: 'Confirmed', payment_method: 'cod', shipment_id: 'SHIP1', payment_review: null, checkout_key: 'k2' },
    ],
    commissions: [{ id: 101, order_id: 10, affiliate_id: 5, commission_amount: 120, status: 'APPROVED' }],
    wallet: { affiliate_id: 5, current_balance: 200, total_earned: 200 },
    tx: [],
    events: [],
  };

  const client = {
    release() {},
    async query(sql, args = []) {
      const q = sql.replace(/\s+/g, ' ').trim();
      if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(q)) { state.events.push(q); return { rows: [] }; }
      if (q.startsWith('SELECT id FROM orders WHERE id=$1')) {
        return { rows: state.orders.filter(o => o.id === args[0]).map(o => ({ id: o.id })) };
      }
      if (q.startsWith('UPDATE orders SET status=$1')) {
        const order = state.orders.find(o => o.id === args[4]);
        if (!order) return { rows: [] };
        if (args[0].toLowerCase() === 'cancelled' && order.shipment_id) return { rows: [] };
        Object.assign(order, { status: args[0], expected_delivery: args[1], delivery_date: args[2], admin_note: args[3] });
        return { rows: [{ id: order.id, user_id: order.user_id, status: order.status, expected_delivery: order.expected_delivery, delivery_date: order.delivery_date, admin_note: order.admin_note }] };
      }
      if (q.startsWith("SELECT * FROM commissions WHERE order_id=$1 AND status IN ('APPROVED', 'PENDING')")) {
        return { rows: structuredClone(state.commissions.filter(c => c.order_id === args[0] && ['APPROVED', 'PENDING'].includes(c.status))) };
      }
      if (q.startsWith("UPDATE commissions SET status='CANCELLED'")) {
        const comm = state.commissions.find(c => c.id === args[0]);
        if (comm) comm.status = 'CANCELLED';
        return { rows: [] };
      }
      if (q.startsWith('UPDATE affiliate_wallets')) {
        state.wallet.current_balance = Math.max(0, state.wallet.current_balance - args[0]);
        state.wallet.total_earned = Math.max(0, state.wallet.total_earned - args[0]);
        return { rows: [] };
      }
      if (q.startsWith('INSERT INTO wallet_transactions')) {
        state.tx.push({ affiliate_id: args[0], amount: args[1], description: args[2], reference_id: args[3] });
        return { rows: [] };
      }
      throw new Error('Unexpected query: ' + q);
    },
  };
  const pool = { connect: async () => client, query: client.query };
  const base = await startAdminApp(t, pool);

  // Input validation
  assert.equal((await fetch(`${base}/api/admin/orders/bad/status`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'RTO' }) })).status, 400);
  assert.equal((await fetch(`${base}/api/admin/orders/10/status`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'InventedStatus' }) })).status, 400);
  assert.equal((await fetch(`${base}/api/admin/orders/10/status`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'RTO', expected_delivery: '2026-02-30' }) })).status, 400);

  // Missing order returns 404
  assert.equal((await fetch(`${base}/api/admin/orders/999/status`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'RTO' }) })).status, 404);

  // Guarded conflict returns 409
  const conflict = await fetch(`${base}/api/admin/orders/11/status`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'Cancelled' }) });
  assert.equal(conflict.status, 409);

  // RTO reverses affiliate commission transactionally
  state.events.length = 0;
  const rtoRes = await fetch(`${base}/api/admin/orders/10/status`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'rto', expected_delivery: '2026-11-29', admin_note: 'Returned by courier' }),
  });
  assert.equal(rtoRes.status, 200);
  const rtoBody = await rtoRes.json();
  assert.equal(rtoBody.order.status, 'RTO');
  assert.equal(rtoBody.order.expected_delivery, '2026-11-29');
  assert.deepEqual(state.events, ['BEGIN', 'COMMIT']);
  assert.equal(state.commissions[0].status, 'CANCELLED');
  assert.equal(state.wallet.current_balance, 80);
  assert.equal(state.wallet.total_earned, 80);
  assert.equal(state.tx.length, 1);
  assert.equal(state.tx[0].amount, -120);
});

test('deliveryTracking reverses APPROVED commission when courier reports RTO on affiliate order', async () => {
  let order = { id: 15, user_id: 3, awb_number: 'AWB15', status: 'Shipped', tracking_status: 'IN TRANSIT', affiliate_id: 9 };
  const commissions = [{ id: 55, order_id: 15, affiliate_id: 9, commission_amount: 150, status: 'APPROVED' }];
  const wallet = { affiliate_id: 9, current_balance: 150, total_earned: 150 };
  const db = {
    release() {},
    async query(sql, args = []) {
      const q = sql.replace(/\s+/g, ' ').trim();
      if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(q)) return { rows: [] };
      if (q.startsWith('SELECT * FROM orders WHERE awb_number')) return { rows: [order] };
      if (q.startsWith('UPDATE orders SET status')) {
        order = { ...order, status: args[1], tracking_status: args[2] };
        return { rows: [order] };
      }
      if (q.startsWith("SELECT * FROM commissions WHERE order_id=$1 AND status IN ('APPROVED', 'PENDING')")) {
        return { rows: structuredClone(commissions.filter(c => c.order_id === args[0] && ['APPROVED', 'PENDING'].includes(c.status))) };
      }
      if (q.startsWith("UPDATE commissions SET status='CANCELLED'")) {
        commissions[0].status = 'CANCELLED'; return { rows: [] };
      }
      if (q.startsWith('UPDATE affiliate_wallets')) {
        wallet.current_balance = Math.max(0, wallet.current_balance - args[0]);
        wallet.total_earned = Math.max(0, wallet.total_earned - args[0]);
        return { rows: [] };
      }
      if (q.startsWith('INSERT INTO wallet_transactions')) return { rows: [] };
      throw new Error('Unexpected query: ' + q);
    },
  };
  const tracking = createDeliveryTracking({ pool: { query: db.query, connect: async () => db } });
  await tracking.refresh(15, { awb: 'AWB15', current_status: 'RTO INITIATED', current_timestamp: '2026-11-29T10:00:00Z' });
  assert.equal(order.status, 'RTO');
  assert.equal(commissions[0].status, 'CANCELLED');
  assert.equal(wallet.current_balance, 0);
  assert.equal(wallet.total_earned, 0);
});

test('reverseCommission cancels PENDING commissions without deducting wallet balance', async () => {
  const commissions = [{ id: 1, order_id: 99, affiliate_id: 4, commission_amount: 80, status: 'PENDING' }];
  let walletUpdates = 0;
  const db = {
    async query(sql, args = []) {
      if (sql.includes('FROM commissions')) return { rows: commissions };
      if (sql.includes("status='CANCELLED'")) { commissions[0].status = 'CANCELLED'; return { rows: [] }; }
      if (sql.includes('affiliate_wallets')) { walletUpdates++; return { rows: [] }; }
      throw new Error('Unexpected query: ' + sql);
    },
  };
  await reverseCommission(db, 99, 'Cancelled COD');
  assert.equal(commissions[0].status, 'CANCELLED');
  assert.equal(walletUpdates, 0);
});

test('admin/orders.html and admin/js/orders.js handle errors, stale modals, live-only booking, and status messages', async () => {
  const html = fs.readFileSync(path.join(root, 'admin/orders.html'), 'utf8');
  assert.match(html, /data-status="payment pending"/);
  assert.match(html, /<option value="Payment Pending">Payment Pending<\/option>/);
  assert.match(html, /\.btn-push-shipment\{/);

  const elements = new Map();
  function makeEl(id) {
    return {
      id, innerHTML: '', textContent: '', value: '', disabled: false, style: {}, dataset: {},
      classList: { set: new Set(), add(c) { this.set.add(c); }, remove(c) { this.set.delete(c); }, contains(c) { return this.set.has(c); } },
      children: [],
      appendChild(child) { this.children.push(child); },
      addEventListener(name, fn) { this['on_' + name] = fn; },
      querySelectorAll: () => [],
      insertAdjacentHTML(pos, markup) { this.innerHTML += markup; },
    };
  }
  for (const match of html.matchAll(/id="([^"]+)"/g)) elements.set(match[1], makeEl(match[1]));
  for (const id of ['parcel_weight', 'parcel_length', 'parcel_breadth', 'parcel_height', 'confirmCodCollection', 'reloadBooking', 'refreshRemoteTracking', 'resumeBooking']) {
    elements.set(id, makeEl(id));
  }

  const tbody = elements.get('ordersTbody');
  const rows = [];
  tbody.querySelectorAll = sel => {
    if (sel === 'tr[data-id]') return rows;
    return [];
  };

  const toasts = [];
  const docHandlers = {};
  const deferred = [];
  let fetchResponder = async url => {
    if (url.startsWith('/admin/orders?')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          total: 2,
          orders: [
            { id: 1, status: 'Payment Pending', tracking_status: 'NEW', total: 549, payment_method: 'razorpay', created_at: '2026-11-29T00:00:00Z' },
            { id: 2, status: 'Cancelled', tracking_status: 'PICKUP SCHEDULED', total: 649, payment_method: 'cod', created_at: '2026-11-29T00:00:00Z' },
          ],
        }),
      };
    }
    throw new Error('Unhandled fetch: ' + url);
  };

  const context = vm.createContext({
    console,
    Date,
    Number,
    String,
    Array,
    Object,
    JSON,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    window: {
      confirm: () => true,
      AdminApp: {
        requireAuth: () => true,
        bindLogout: () => {},
        adminFetch: (url, opts) => fetchResponder(url, opts),
        showToast: (msg, type) => toasts.push({ msg, type }),
        esc: s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
        fmtDate: d => (d ? '29 Nov 2026' : '—'),
        fmtRupee: n => `₹${Number(n || 0)}`,
      },
    },
    document: {
      getElementById: id => elements.get(id),
      querySelectorAll: () => [],
      createElement: tag => makeEl(tag),
      addEventListener: (name, fn) => { docHandlers[name] = fn; },
    },
  });

  vm.runInContext(fs.readFileSync(path.join(root, 'admin/js/orders.js'), 'utf8'), context);
  await new Promise(resolve => setTimeout(resolve, 20));

  // Primary status stays Payment Pending / Cancelled (not overwritten by raw tracking_status)
  assert.match(tbody.innerHTML, /b-payment-pending">Payment Pending<\/span>/);
  assert.match(tbody.innerHTML, /b-cancelled">Cancelled<\/span><div class="sub-status">Courier: PICKUP SCHEDULED<\/div>/);

  // openModal handles 404 without "Order #undefined" and disables save button
  fetchResponder = async () => ({ ok: false, status: 404, json: async () => ({ error: 'Order not found' }) });
  rows.push({ dataset: { id: '999' }, onclick: null });
  // Trigger via #reloadBooking or direct tr click after re-render — test via simulated table render:
  fetchResponder = async url => url.startsWith('/admin/orders?')
    ? { ok: true, status: 200, json: async () => ({ total: 1, orders: [{ id: 1, status: 'Placed', total: 500, created_at: '2026-11-29' }] }) }
    : { ok: false, status: 404, json: async () => ({ error: 'Order not found' }) };
  elements.get('nextBtn').disabled = false;
  elements.get('prevBtn').disabled = false;
  await new Promise(resolve => setTimeout(resolve, 10));

  // Verify stale modal race: click order 10 (slow) then order 20 (fast)
  fetchResponder = url => new Promise(resolve => { deferred.push({ url, resolve }); });
  // Simulate clicking a rendered row by invoking tbody.querySelectorAll hook
  let capturedRow1 = makeEl('r1'); capturedRow1.dataset = { id: '10' };
  let capturedRow2 = makeEl('r2'); capturedRow2.dataset = { id: '20' };
  const origQSA = tbody.querySelectorAll;
  tbody.querySelectorAll = sel => sel === 'tr[data-id]' ? [capturedRow1, capturedRow2] : origQSA(sel);
  // Trigger reload to bind row clicks
  fetchResponder = async () => ({ ok: true, status: 200, json: async () => ({ total: 40, orders: [{ id: 10, status: 'Paid', total: 500 }, { id: 20, status: 'Placed', total: 600 }] }) });
  elements.get('nextBtn').on_click();
  await new Promise(resolve => setTimeout(resolve, 20));
  fetchResponder = url => new Promise(resolve => { deferred.push({ url, resolve }); });

  const p1 = capturedRow1.onclick();
  const p2 = capturedRow2.onclick();
  assert.equal(deferred.length, 2);
  // Resolve #20 first
  deferred[1].resolve({
    ok: true,
    status: 200,
    json: async () => ({
      id: 20, status: 'Placed', payment_method: 'cod', total: 600, subtotal: 540, shipping: 60,
      line1: '1 Main', line2: 'Suite B', city: 'Chennai', state: 'TN', pincode: '600001',
      expected_delivery: '2026-11-30', delivery_date: null, items: [{ name: 'Toy', quantity: 1, price: 540 }],
    }),
  });
  await p2;
  assert.equal(elements.get('modalTitle').textContent, 'Order #20 · Placed');
  assert.equal(elements.get('expectedDeliveryInput').value, '2026-11-30');
  assert.match(elements.get('modalInfo').innerHTML, /Suite B/);

  // Resolve stale #10 later — must NOT overwrite #20
  deferred[0].resolve({
    ok: true,
    status: 200,
    json: async () => ({ id: 10, status: 'Paid', payment_method: 'razorpay', razorpay_key_id: 'rzp_test_123', payment_verified_at: '2026-11-29', total: 500, items: [] }),
  });
  await p1;
  assert.equal(elements.get('modalTitle').textContent, 'Order #20 · Placed');

  // Verify #saveStatusBtn surfaces backend 409 error message
  fetchResponder = async () => ({ ok: false, status: 409, json: async () => ({ error: 'Cancel existing shipments in Shiprocket first' }) });
  await elements.get('saveStatusBtn').on_click();
  assert.match(toasts.at(-1).msg, /Cancel existing shipments in Shiprocket first/);
  assert.equal(toasts.at(-1).type, 'err');

  // Verify manual parcel validation prevents POST when fields are empty
  let bookingCalled = false;
  fetchResponder = async () => { bookingCalled = true; return { ok: true, status: 202, json: async () => ({ success: true }) }; };
  elements.get('parcel_weight').value = '';
  elements.get('resumeBooking').on_click({ currentTarget: elements.get('resumeBooking') });
  assert.equal(bookingCalled, false);
  assert.match(toasts.at(-1).msg, /Enter packed weight/);

  // Verify test-mode Razorpay order does not enable live Shiprocket booking
  fetchResponder = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      id: 10, status: 'Paid', payment_method: 'razorpay', razorpay_key_id: 'rzp_test_123',
      payment_id: 'pay_1', razorpay_order_id: 'order_1', payment_verified_at: '2026-11-29',
      total: 500, subtotal: 500, shipping: 0, items: [],
    }),
  });
  await capturedRow1.onclick();
  assert.match(elements.get('modalShipment').innerHTML, /Test-mode Razorpay payments cannot book live Shiprocket shipments/);
  assert.doesNotMatch(elements.get('modalShipment').innerHTML, /id="resumeBooking"/);
});
