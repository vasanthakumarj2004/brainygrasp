'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const { once } = require('node:events');

const root = path.resolve(__dirname, '../..');

function loadAdminRouter(pool, overrides = {}) {
  const filename = path.join(root, 'backend/routes/admin.js');
  const { createRequire } = require('node:module');
  const localRequire = createRequire(filename);
  const module = { exports: {} };
  const auth = overrides.auth || {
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
    '../shiprocketService': { getTracking: async () => ({}) },
    '../shippingJobs': { approveShipment: async () => ({ state: 'queued' }) },
    '../orderFulfillment': { tracking: { refresh: async () => ({}) } },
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

test('admin users endpoints require admin authentication', async t => {
  const realAuth = {
    security: () => ({
      authenticate: role => (req, res, next) => {
        if (req.headers.authorization !== 'Bearer valid-admin' || role !== 'admin') {
          return res.status(401).json({ error: 'Please sign in again' });
        }
        req.admin = { role: 'admin', username: 'admin' };
        next();
      },
    }),
  };
  const pool = {
    async query(sql) {
      if (sql.includes('SELECT COUNT(*)')) return { rows: [{ count: '0' }] };
      return { rows: [] };
    },
  };
  const base = await startAdminApp(t, pool, { auth: realAuth });

  assert.equal((await fetch(`${base}/api/admin/users`)).status, 401);
  assert.equal((await fetch(`${base}/api/admin/users/1`)).status, 401);
  assert.equal((await fetch(`${base}/api/admin/users`, { headers: { Authorization: 'Bearer valid-admin' } })).status, 200);
});

test('GET /api/admin/users filters by role, profile, search, clamps limit, and avoids sensitive columns', async t => {
  const queries = [];
  const pool = {
    async query(sql, params = []) {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      queries.push({ sql: normalized, params });
      if (normalized.startsWith('SELECT COUNT(*) FROM users')) return { rows: [{ count: '1' }] };
      return {
        rows: [{
          id: 15, name: 'Asha', email: 'asha@example.com', phone: '9876543210',
          city: 'Bengaluru', state: 'KA', pincode: '560001', role: 'CUSTOMER',
          profile_completed: true, cart_count: 2, order_count: 3, total_spent: 2400,
        }],
      };
    },
  };
  const base = await startAdminApp(t, pool);

  const res = await fetch(`${base}/api/admin/users?role=customer&profile=completed&search=%2315&limit=-5`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.total, 1);
  assert.equal(body.users.length, 1);
  assert.equal(body.users[0].name, 'Asha');

  const countQuery = queries.find(q => q.sql.startsWith('SELECT COUNT(*) FROM users'));
  const listQuery = queries.find(q => q.sql.startsWith('SELECT u.id, u.name'));
  assert.ok(countQuery && listQuery);
  assert.doesNotMatch(listQuery.sql, /SELECT u\.\*|\botp\b|\botp_expires\b|\bpassword_hash\b/i);
  assert.match(listQuery.sql, /UPPER\(COALESCE\(u\.role, 'CUSTOMER'\)\) = \$1/);
  assert.match(listQuery.sql, /COALESCE\(u\.profile_completed, FALSE\) = TRUE/);
  assert.match(listQuery.sql, /u\.id::text = \$3/);
  assert.deepEqual([...countQuery.params], ['CUSTOMER', '%#15%', '15']);
  assert.deepEqual([...listQuery.params], ['CUSTOMER', '%#15%', '15', 1, 0]);
});

test('GET /api/admin/users/:id validates ID and returns full safe profile, addresses, orders, stats and affiliate', async t => {
  const queries = [];
  const pool = {
    async query(sql, params = []) {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      queries.push({ sql: normalized, params });
      if (normalized.includes('FROM users WHERE id = $1')) {
        return {
          rows: params[0] === 7
            ? [{ id: 7, name: 'Rohan', email: 'rohan@example.com', role: 'CUSTOMER', profile_completed: true, cart: [{ id: 2, name: 'Puzzle', quantity: 2, price: 350 }] }]
            : [],
        };
      }
      if (normalized.includes('FROM addresses WHERE user_id = $1')) {
        return { rows: [{ id: 3, full_name: 'Rohan', phone: '9999999999', line1: '12 MG Road', city: 'Pune', state: 'MH', pincode: '411001', is_default: true }] };
      }
      if (normalized.includes('SELECT id, total')) {
        return { rows: [{ id: 101, total: 700, payment_method: 'cod', status: 'Delivered', awb_number: 'AWB1' }] };
      }
      if (normalized.includes('SELECT COUNT(*)::int AS order_count')) {
        return { rows: [{ order_count: 1, total_spent: 700 }] };
      }
      return { rows: [] };
    },
  };
  const base = await startAdminApp(t, pool);

  assert.equal((await fetch(`${base}/api/admin/users/abc`)).status, 400);
  assert.equal((await fetch(`${base}/api/admin/users/0`)).status, 400);
  assert.equal((await fetch(`${base}/api/admin/users/999`)).status, 404);

  const ok = await fetch(`${base}/api/admin/users/7`);
  assert.equal(ok.status, 200);
  const data = await ok.json();
  assert.equal(data.user.email, 'rohan@example.com');
  assert.equal(data.addresses.length, 1);
  assert.equal(data.orders.length, 1);
  assert.equal(data.stats.total_spent, 700);
  assert.equal(data.affiliate, null);

  for (const q of queries) {
    assert.doesNotMatch(q.sql, /\botp\b|\botp_expires\b|\bpassword_hash\b/i);
  }
});

test('all admin pages place Users link directly below Products in the sidebar', () => {
  const adminPages = ['dashboard.html', 'index.html', 'users.html', 'orders.html', 'affiliates.html', 'affiliate-payouts.html'];
  for (const page of adminPages) {
    const html = fs.readFileSync(path.join(root, 'admin', page), 'utf8');
    const navMatch = html.match(/<nav>([\s\S]*?)<\/nav>/i);
    assert.ok(navMatch, `${page} should have a sidebar <nav>`);
    const hrefs = [...navMatch[1].matchAll(/<a\s[^>]*href="([^"]+)"/gi)].map(m => m[1]);
    assert.deepEqual(hrefs.slice(0, 6), ['dashboard', 'index', 'users', 'orders', 'affiliates', 'affiliate-payouts'], `${page} nav order mismatch`);
  }
});

test('admin/js/users.js renders escaped users, switches filters, and ignores stale modal responses', async () => {
  const elements = new Map();
  function makeEl(id) {
    const el = {
      id,
      value: '',
      innerHTML: '',
      textContent: '',
      disabled: false,
      dataset: {},
      classList: {
        _set: new Set(),
        add(c) { this._set.add(c); },
        remove(c) { this._set.delete(c); },
        contains(c) { return this._set.has(c); },
      },
      _handlers: {},
      addEventListener(evt, fn) { this._handlers[evt] = fn; },
      querySelectorAll() { return []; },
    };
    elements.set(id, el);
    return el;
  }

  for (const id of [
    'userCount', 'usersTbody', 'pageInfo', 'prevBtn', 'nextBtn',
    'profileFilter', 'searchInput', 'modalOverlay', 'modalClose',
    'modalTitle', 'modalInfo', 'modalAddresses', 'modalOrders', 'modalCart', 'toast',
  ]) makeEl(id);

  const roleBtnCustomer = makeEl('btn-customer');
  roleBtnCustomer.dataset = { role: 'customer' };
  const roleBtnAll = makeEl('btn-all');
  roleBtnAll.dataset = { role: 'all' };
  roleBtnAll.classList.add('active');

  const tbody = elements.get('usersTbody');
  const deferred = [];
  let fetchResponder = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      total: 1,
      users: [{
        id: 5,
        name: '<script>alert(1)</script>',
        email: 'user@example.com',
        phone: '9988776655',
        city: 'Delhi',
        state: 'DL',
        pincode: '110001',
        role: 'CUSTOMER',
        profile_completed: true,
        order_count: 2,
        total_spent: 1200,
        cart_count: 1,
        created_at: '2026-12-01',
      }],
    }),
  });

  const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const context = vm.createContext({
    URLSearchParams,
    setTimeout,
    clearTimeout,
    window: {
      AdminApp: {
        requireAuth: () => true,
        bindLogout: () => {},
        adminFetch: url => fetchResponder(url),
        esc,
        fmtDate: d => (d ? '01 Dec 2026' : '—'),
        fmtRupee: n => `₹${Number(n || 0)}`,
      },
    },
    document: {
      getElementById: id => elements.get(id),
      querySelectorAll: sel => (sel === '.filter-btn' ? [roleBtnAll, roleBtnCustomer] : []),
      addEventListener: () => {},
    },
  });

  vm.runInContext(fs.readFileSync(path.join(root, 'admin/js/users.js'), 'utf8'), context);
  await new Promise(resolve => setTimeout(resolve, 20));

  assert.doesNotMatch(tbody.innerHTML, /<script>alert\(1\)<\/script>/);
  assert.match(tbody.innerHTML, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(elements.get('userCount').textContent, /1 registered user/);

  // Filter request + stale modal race test
  let lastUrl = '';
  const row10 = makeEl('row-10'); row10.dataset = { id: '10' };
  const row20 = makeEl('row-20'); row20.dataset = { id: '20' };
  tbody.querySelectorAll = sel => (sel === 'tr[data-id]' ? [row10, row20] : []);
  fetchResponder = async url => {
    lastUrl = url;
    return { ok: true, status: 200, json: async () => ({ total: 40, users: [{ id: 10 }, { id: 20 }] }) };
  };
  roleBtnCustomer._handlers.click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(lastUrl, /role=customer/);

  fetchResponder = url => new Promise(resolve => deferred.push({ url, resolve }));
  const p1 = row10.onclick();
  const p2 = row20.onclick();
  assert.equal(deferred.length, 2);

  deferred[1].resolve({
    ok: true,
    status: 200,
    json: async () => ({
      user: { id: 20, name: 'Newest', email: 'n@example.com', role: 'CUSTOMER', profile_completed: true, cart: [] },
      addresses: [],
      orders: [],
      stats: { order_count: 0, total_spent: 0 },
      affiliate: null,
    }),
  });
  await p2;
  assert.equal(elements.get('modalTitle').textContent, 'User #20 · Newest');

  deferred[0].resolve({
    ok: true,
    status: 200,
    json: async () => ({
      user: { id: 10, name: 'Stale', email: 's@example.com', role: 'CUSTOMER', profile_completed: false, cart: [] },
      addresses: [],
      orders: [],
      stats: { order_count: 0, total_spent: 0 },
      affiliate: null,
    }),
  });
  await p1;
  assert.equal(elements.get('modalTitle').textContent, 'User #20 · Newest');
});
