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

test('PUT /api/admin/orders/:id/status validates fields, saves manual shipment info, returns 404/409 properly, and reverses commissions on RTO/Cancelled inside transaction', async t => {
  const { customerOrder } = require('../customerOrder');
  const invalidatedUsers = [];
  const state = {
    orders: [
      { id: 10, user_id: 7, status: 'Delivered', payment_method: 'razorpay', payment_verified_at: '2026-11-20', shipment_id: null, payment_review: null, checkout_key: 'k1', affiliate_id: 5, courier_name: 'Old Courier', awb_number: 'OLD1', tracking_status: 'Delivered', tracking_event_at: '2026-11-20T00:00:00Z', estimated_delivery: '2026-11-21' },
      { id: 11, user_id: 7, status: 'Confirmed', payment_method: 'cod', shipment_id: 'SHIP1', payment_review: null, checkout_key: 'k2', courier_name: null, awb_number: null, tracking_status: null, tracking_event_at: null, estimated_delivery: null },
      { id: 12, user_id: 8, status: 'Payment Pending', payment_method: 'razorpay', payment_verified_at: null, shipment_id: null, payment_review: null, checkout_key: 'k3', courier_name: null, awb_number: null, tracking_status: null, tracking_event_at: null, estimated_delivery: null },
      { id: 13, user_id: 8, status: 'Cancelled', payment_method: 'razorpay', payment_verified_at: null, shipment_id: null, payment_review: { state: 'needs_review' }, checkout_key: 'k4', courier_name: null, awb_number: null, tracking_status: null, tracking_event_at: null, estimated_delivery: null },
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
        const [status, expectedDelivery, deliveryDate, adminNote, , hasCourier, courierName, hasAwb, awbNumber, hasTrackingStatus, trackingStatus, setsTracking] = args;
        const paidOrCod = order.payment_method === 'cod' || !order.checkout_key || Boolean(order.payment_verified_at);
        const pendingAllowed = status.toLowerCase() === 'payment pending' && !setsTracking;
        const reviewAllowed = Boolean(order.payment_review) && order.status === status && !setsTracking;
        if (!paidOrCod && !pendingAllowed && !reviewAllowed) return { rows: [] };
        if (order.payment_review && (order.status !== status || setsTracking)) return { rows: [] };
        if (status.toLowerCase() === 'cancelled' && order.shipment_id) return { rows: [] };

        const nextCourier = hasCourier ? courierName : order.courier_name;
        const nextAwb = hasAwb ? awbNumber : order.awb_number;
        const nextTracking = hasTrackingStatus ? trackingStatus : order.tracking_status;
        const trackingChanged =
          (hasCourier && nextCourier !== order.courier_name) ||
          (hasAwb && nextAwb !== order.awb_number) ||
          (hasTrackingStatus && nextTracking !== order.tracking_status) ||
          (setsTracking && status !== order.status);
        const nextEventAt = (!nextCourier && !nextAwb && !nextTracking)
          ? null
          : trackingChanged ? '2026-12-05T06:00:00Z' : order.tracking_event_at;

        Object.assign(order, {
          status,
          expected_delivery: expectedDelivery,
          delivery_date: deliveryDate,
          admin_note: adminNote,
          estimated_delivery: order.shipment_id ? order.estimated_delivery : null,
          courier_name: nextCourier,
          awb_number: nextAwb,
          tracking_status: nextTracking,
          tracking_event_at: nextEventAt,
        });
        return {
          rows: [{
            id: order.id, user_id: order.user_id, status: order.status,
            expected_delivery: order.expected_delivery, delivery_date: order.delivery_date,
            admin_note: order.admin_note, courier_name: order.courier_name,
            awb_number: order.awb_number, tracking_status: order.tracking_status,
            tracking_event_at: order.tracking_event_at,
          }],
        };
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
  const base = await startAdminApp(t, pool, {
    deps: {
      '../redisClient': {
        deleteCache: async key => { invalidatedUsers.push(key); },
        clearCachePattern: async () => {},
        CACHE_KEYS: { USER_ORDERS: id => `orders:${id}` },
      },
    },
  });

  // Input validation (status, date, and manual shipment text bounds)
  assert.equal((await fetch(`${base}/api/admin/orders/bad/status`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'RTO' }) })).status, 400);
  assert.equal((await fetch(`${base}/api/admin/orders/10/status`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'InventedStatus' }) })).status, 400);
  assert.equal((await fetch(`${base}/api/admin/orders/10/status`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'RTO', expected_delivery: '2026-02-30' }) })).status, 400);
  assert.equal((await fetch(`${base}/api/admin/orders/10/status`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'Shipped', courier_name: 'x'.repeat(101) }) })).status, 400);
  assert.equal((await fetch(`${base}/api/admin/orders/10/status`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'Shipped', awb_number: 12345 }) })).status, 400);
  assert.equal((await fetch(`${base}/api/admin/orders/10/status`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'Shipped', tracking_status: 'x'.repeat(101) }) })).status, 400);

  // Missing order returns 404
  assert.equal((await fetch(`${base}/api/admin/orders/999/status`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'RTO' }) })).status, 404);

  // Guarded conflicts: legacy automated shipment cancel, unpaid dispatch, and payment-review dispatch return 409
  const conflict = await fetch(`${base}/api/admin/orders/11/status`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'Cancelled' }) });
  assert.equal(conflict.status, 409);
  assert.equal((await fetch(`${base}/api/admin/orders/12/status`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'Shipped', courier_name: 'Delhivery', awb_number: 'AWB12' }) })).status, 409);
  assert.equal((await fetch(`${base}/api/admin/orders/12/status`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'Payment Pending', awb_number: 'AWB12' }) })).status, 409);
  assert.equal((await fetch(`${base}/api/admin/orders/13/status`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'Cancelled', awb_number: 'AWB13' }) })).status, 409);
  // Refund note only on payment_review order still succeeds
  assert.equal((await fetch(`${base}/api/admin/orders/13/status`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: 'Cancelled', admin_note: 'Refund ref #RF1' }) })).status, 200);

  // Manual shipment creation on COD order updates courier, AWB, tracking status, invalidates cache, and projects safely to customer
  const shipRes = await fetch(`${base}/api/admin/orders/11/status`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      status: 'Shipped',
      courier_name: '  Delhivery ',
      awb_number: ' AWB7788 ',
      tracking_status: ' Picked Up ',
      expected_delivery: '2026-12-10',
      admin_note: 'Internal packing note',
    }),
  });
  assert.equal(shipRes.status, 200);
  const shipBody = await shipRes.json();
  assert.equal(shipBody.order.courier_name, 'Delhivery');
  assert.equal(shipBody.order.awb_number, 'AWB7788');
  assert.equal(shipBody.order.tracking_status, 'Picked Up');
  assert.equal(shipBody.order.tracking_event_at, '2026-12-05T06:00:00Z');
  assert.ok(invalidatedUsers.includes('orders:7'));
  const projected = customerOrder(state.orders[1]);
  assert.equal(projected.courier_name, 'Delhivery');
  assert.equal(projected.awb_number, 'AWB7788');
  assert.equal(projected.tracking_status, 'Picked Up');
  assert.equal(Object.hasOwn(projected, 'admin_note'), false);

  // RTO preserves omitted tracking fields and reverses affiliate commission transactionally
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
  assert.equal(rtoBody.order.courier_name, 'Old Courier');
  assert.equal(rtoBody.order.awb_number, 'OLD1');
  assert.deepEqual(state.events, ['BEGIN', 'COMMIT']);
  assert.equal(state.commissions[0].status, 'CANCELLED');
  assert.equal(state.wallet.current_balance, 80);
  assert.equal(state.wallet.total_earned, 80);
  assert.equal(state.tx.length, 1);
  assert.equal(state.tx[0].amount, -120);

  // Explicit empty strings clear manual tracking details & tracking_event_at
  const clearRes = await fetch(`${base}/api/admin/orders/10/status`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'RTO', courier_name: '', awb_number: null, tracking_status: '  ' }),
  });
  assert.equal(clearRes.status, 200);
  const cleared = await clearRes.json();
  assert.equal(cleared.order.courier_name, null);
  assert.equal(cleared.order.awb_number, null);
  assert.equal(cleared.order.tracking_status, null);
  assert.equal(cleared.order.tracking_event_at, null);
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

test('admin/orders.html and admin/js/orders.js support manual shipment workflow without Shiprocket parcel booking UI', async () => {
  const html = fs.readFileSync(path.join(root, 'admin/orders.html'), 'utf8');
  assert.match(html, /data-status="payment pending"/);
  assert.match(html, /<option value="Payment Pending">Payment Pending<\/option>/);
  assert.match(html, /id="courierNameInput"/);
  assert.match(html, /id="awbNumberInput"/);
  assert.match(html, /id="trackingStatusInput"/);
  assert.doesNotMatch(html, /Shiprocket Info/);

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
  elements.set('confirmCodCollection', makeEl('confirmCodCollection'));

  const tbody = elements.get('ordersTbody');
  const rows = [];
  tbody.querySelectorAll = sel => {
    if (sel === 'tr[data-id]') return rows;
    return [];
  };

  const toasts = [];
  const docHandlers = {};
  const deferred = [];
  const requests = [];
  let fetchResponder = async (url, opts) => {
    requests.push({ url, opts });
    if (url.startsWith('/admin/orders?')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          total: 2,
          orders: [
            { id: 1, status: 'Payment Pending', tracking_status: 'NEW', total: 549, payment_method: 'razorpay', created_at: '2026-11-29T00:00:00Z' },
            { id: 2, status: 'Cancelled', tracking_status: 'PICKUP SCHEDULED', awb_number: 'AWB2', courier_name: 'DTDC', total: 649, payment_method: 'cod', created_at: '2026-11-29T00:00:00Z' },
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

  // Primary status stays Payment Pending / Cancelled, and manual buttons reflect whether shipment exists
  assert.match(tbody.innerHTML, /b-payment-pending">Payment Pending<\/span>/);
  assert.match(tbody.innerHTML, /b-cancelled">Cancelled<\/span><div class="sub-status">Courier: PICKUP SCHEDULED<\/div>/);
  assert.match(tbody.innerHTML, />Create shipment<\/button>/);
  assert.match(tbody.innerHTML, />Update shipment<\/button>/);
  assert.doesNotMatch(tbody.innerHTML, /Parcel review needed/);

  // Simulate clicking rows & verifying stale modal race: click order 10 (slow) then order 20 (fast)
  const capturedRow1 = makeEl('r1'); capturedRow1.dataset = { id: '10' };
  const capturedRow2 = makeEl('r2'); capturedRow2.dataset = { id: '20' };
  const origQSA = tbody.querySelectorAll;
  tbody.querySelectorAll = sel => sel === 'tr[data-id]' ? [capturedRow1, capturedRow2] : origQSA(sel);
  fetchResponder = async () => ({ ok: true, status: 200, json: async () => ({ total: 40, orders: [{ id: 10, status: 'Paid', total: 500 }, { id: 20, status: 'Placed', total: 600 }] }) });
  elements.get('nextBtn').on_click();
  await new Promise(resolve => setTimeout(resolve, 20));
  fetchResponder = (url, opts) => new Promise(resolve => { deferred.push({ url, opts, resolve }); });

  const p1 = capturedRow1.onclick();
  const p2 = capturedRow2.onclick();
  assert.equal(deferred.length, 2);
  deferred[1].resolve({
    ok: true,
    status: 200,
    json: async () => ({
      id: 20, status: 'Confirmed', payment_method: 'cod', total: 600, subtotal: 540, shipping: 60,
      line1: '1 Main', line2: 'Suite B', city: 'Chennai', state: 'TN', pincode: '600001',
      courier_name: 'Blue Dart', awb_number: 'BD123', tracking_status: 'Booked',
      expected_delivery: '2026-11-30', delivery_date: null, items: [{ name: 'Toy', quantity: 1, price: 540 }],
    }),
  });
  await p2;
  assert.equal(elements.get('modalTitle').textContent, 'Order #20 · Confirmed');
  assert.equal(elements.get('courierNameInput').value, 'Blue Dart');
  assert.equal(elements.get('awbNumberInput').value, 'BD123');
  assert.equal(elements.get('trackingStatusInput').value, 'Booked');
  assert.equal(elements.get('expectedDeliveryInput').value, '2026-11-30');
  assert.equal(elements.get('courierNameInput').disabled, false);
  assert.match(elements.get('modalInfo').innerHTML, /Suite B/);
  assert.doesNotMatch(elements.get('modalShipment').innerHTML, /id="resumeBooking"|id="refreshRemoteTracking"|parcel_weight/);

  // Resolve stale #10 later — must NOT overwrite #20
  deferred[0].resolve({
    ok: true,
    status: 200,
    json: async () => ({ id: 10, status: 'Paid', payment_method: 'razorpay', razorpay_key_id: 'rzp_test_123', payment_verified_at: '2026-11-29', total: 500, items: [] }),
  });
  await p1;
  assert.equal(elements.get('modalTitle').textContent, 'Order #20 · Confirmed');

  // Verify length validation prevents oversized manual shipment values before API call
  let saveCalled = false;
  fetchResponder = async () => { saveCalled = true; return { ok: true, status: 200, json: async () => ({ success: true }) }; };
  elements.get('awbNumberInput').value = 'X'.repeat(101);
  await elements.get('saveStatusBtn').on_click();
  assert.equal(saveCalled, false);
  assert.match(toasts.at(-1).msg, /100 characters/);

  // Verify manual shipment payload submitted on saveStatusBtn click
  let savedPayload = null;
  fetchResponder = async (url, opts) => {
    if (url === '/admin/orders/20/status') {
      savedPayload = JSON.parse(opts.body);
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    }
    return { ok: true, status: 200, json: async () => ({ total: 1, orders: [] }) };
  };
  elements.get('statusSelect').value = 'Shipped';
  elements.get('courierNameInput').value = 'Delhivery';
  elements.get('awbNumberInput').value = 'DLV998877';
  elements.get('trackingStatusInput').value = 'Picked Up';
  await elements.get('saveStatusBtn').on_click();
  assert.deepEqual(savedPayload, {
    status: 'Shipped',
    courier_name: 'Delhivery',
    awb_number: 'DLV998877',
    tracking_status: 'Picked Up',
    expected_delivery: '2026-11-30',
    delivery_date: null,
    admin_note: null,
  });
  assert.equal(toasts.at(-1).type, 'ok');

  // Verify paid test-mode Razorpay order CAN be shipped manually (no Shiprocket block)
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
  assert.equal(elements.get('courierNameInput').disabled, false);
  assert.equal(elements.get('statusSelect').disabled, false);
  assert.match(elements.get('modalShipment').innerHTML, /Ready to create manual shipment/);

  // Verify #saveStatusBtn surfaces backend 409 error message
  fetchResponder = async () => ({ ok: false, status: 409, json: async () => ({ error: 'Order update blocked: unpaid or refund-review orders cannot be dispatched' }) });
  await elements.get('saveStatusBtn').on_click();
  assert.match(toasts.at(-1).msg, /Order update blocked/);
  assert.equal(toasts.at(-1).type, 'err');

  // Verify unpaid Payment Pending Razorpay order locks dispatch inputs while allowing Admin Note
  fetchResponder = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      id: 30, status: 'Payment Pending', payment_method: 'razorpay', payment_verified_at: null,
      total: 500, subtotal: 500, shipping: 0, items: [],
    }),
  });
  await capturedRow1.onclick();
  assert.equal(elements.get('courierNameInput').disabled, true);
  assert.equal(elements.get('awbNumberInput').disabled, true);
  assert.equal(elements.get('trackingStatusInput').disabled, true);
  assert.equal(elements.get('statusSelect').disabled, true);
  assert.equal(elements.get('adminNoteInput').disabled, false);
  assert.equal(elements.get('manualShipmentHint').style.display, 'block');
});
