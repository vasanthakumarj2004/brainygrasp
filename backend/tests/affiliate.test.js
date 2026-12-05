'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const { once } = require('node:events');

const root = path.resolve(__dirname, '../..');

function loadAffiliateRouter(pool, overrides = {}) {
  const filename = path.join(root, 'backend/routes/affiliate.js');
  const { createRequire } = require('node:module');
  const localRequire = createRequire(filename);
  const module = { exports: {} };
  const auth = overrides.auth || {
    security: () => ({
      authenticate: role => (req, res, next) => {
        if (role === 'admin') req.admin = { role: 'admin', username: 'admin' };
        else req.affiliate = { id: 10, affiliate_id: 5, role: 'affiliate' };
        next();
      },
      throttle: async () => {},
      issue: async () => 'token',
      digest: v => 'digest:' + v,
    }),
  };
  const deps = {
    '../db': pool,
    '../authSecurity': auth,
    '../commissionSecurity': overrides.commissionSecurity || { payable: () => true },
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module,
    exports: module.exports,
    console,
    process: { env: overrides.env || {} },
    Date: overrides.Date || Date,
    URL,
    require: name => (Object.hasOwn(deps, name) ? deps[name] : localRequire(name)),
  }, { filename });
  return module.exports;
}

async function startAffiliateApp(t, pool, overrides = {}) {
  const app = express();
  app.use(express.json());
  app.use(loadAffiliateRouter(pool, overrides));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return `http://127.0.0.1:${server.address().port}`;
}

test('GET /api/affiliate/track matches codes case-insensitively and validates ref length', async t => {
  const queries = [];
  const pool = {
    async query(sql, params = []) {
      queries.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
      if (sql.includes('FROM affiliates')) return { rows: [{ id: 7 }] };
      return { rows: [] };
    },
  };
  const base = await startAffiliateApp(t, pool);

  assert.equal((await fetch(`${base}/api/affiliate/track`)).status, 400);
  const res = await fetch(`${base}/api/affiliate/track?ref=partner001`);
  assert.equal(res.status, 200);
  assert.match(queries[0].sql, /UPPER\(affiliate_code\)=UPPER\(\$1\)/);
  assert.equal(queries[0].params[0], 'partner001');
});

test('POST /api/admin/affiliates rolls back duplicate checks, validates range, allows 0%, and maps phone conflicts', async t => {
  let txLog = [];
  let mode = 'duplicate_aff';
  const client = {
    release() {},
    async query(sql, params = []) {
      const q = sql.replace(/\s+/g, ' ').trim();
      txLog.push({ q, params });
      if (q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK') return { rows: [] };
      if (q.startsWith('SELECT id, role FROM users')) {
        return { rows: (mode === 'new' || mode === 'phone_conflict') ? [] : [{ id: 12, role: 'CUSTOMER' }] };
      }
      if (q.startsWith('SELECT id FROM affiliates')) {
        return { rows: mode === 'duplicate_aff' ? [{ id: 3 }] : [] };
      }
      if (mode === 'phone_conflict' && q.startsWith('INSERT INTO users')) {
        const err = new Error('duplicate');
        err.code = '23505';
        err.detail = 'Key (phone)=(9999999999) already exists.';
        throw err;
      }
      if (q.startsWith('INSERT INTO users') || q.startsWith('INSERT INTO affiliates')) {
        return { rows: [{ id: 9 }] };
      }
      return { rows: [] };
    },
  };
  const pool = { connect: async () => client, query: async () => ({ rows: [] }) };
  const base = await startAffiliateApp(t, pool);

  // Duplicate affiliate rolls back open transaction before returning 400
  const dupRes = await fetch(`${base}/api/admin/affiliates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Ramesh', email: 'r@example.com', password: 'secret' }),
  });
  assert.equal(dupRes.status, 400);
  assert.ok(txLog.some(entry => entry.q === 'BEGIN'));
  assert.ok(txLog.some(entry => entry.q === 'ROLLBACK'));

  // Out-of-range commission rejected with 400
  const badPct = await fetch(`${base}/api/admin/affiliates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Ramesh', email: 'r@example.com', password: 'secret', commission_pct: 150 }),
  });
  assert.equal(badPct.status, 400);

  // Phone conflict returns 400 instead of 500
  mode = 'phone_conflict';
  const phoneErr = await fetch(`${base}/api/admin/affiliates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Ramesh', email: 'new@example.com', password: 'secret', phone: '9999999999' }),
  });
  assert.equal(phoneErr.status, 400);
  assert.match((await phoneErr.json()).error, /phone/i);

  // Commission 0% preserved and blank phone normalized to null
  mode = 'new';
  txLog = [];
  const okZero = await fetch(`${base}/api/admin/affiliates`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Zero', email: 'zero@example.com', password: 'secret', phone: '   ', commission_pct: 0 }),
  });
  assert.equal(okZero.status, 201);
  const body = await okZero.json();
  assert.equal(body.affiliate.commission_pct, 0);
  const userInsert = txLog.find(e => e.q.startsWith('INSERT INTO users'));
  assert.equal(userInsert.params[2], null);
});

test('PUT /api/admin/affiliates/:id and payout routes validate IDs, normalize blank phone to null, and revoke sessions', async t => {
  const queries = [];
  const client = {
    release() {},
    async query(sql, params = []) {
      const q = sql.replace(/\s+/g, ' ').trim();
      queries.push({ q, params });
      if (q.startsWith('SELECT user_id FROM affiliates')) {
        return { rows: params[0] === 99 ? [] : [{ user_id: 21 }] };
      }
      return { rows: [] };
    },
  };
  const pool = { connect: async () => client, query: async () => ({ rows: [] }) };
  const base = await startAffiliateApp(t, pool);

  assert.equal((await fetch(`${base}/api/admin/affiliates/abc`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 400);
  assert.equal((await fetch(`${base}/api/admin/affiliates/99`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 404);
  assert.equal((await fetch(`${base}/api/admin/affiliate-payouts/notanid`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 400);

  const ok = await fetch(`${base}/api/admin/affiliates/4`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Partner', phone: '', commission_pct: 15, status: 'INACTIVE' }),
  });
  assert.equal(ok.status, 200);
  const userUpdate = queries.find(e => e.q.startsWith('UPDATE users'));
  assert.equal(userUpdate.params[1], null);
  assert.ok(queries.some(e => e.q.startsWith("DELETE FROM auth_sessions WHERE user_id=$1 AND role='affiliate'")));
});

test('GET /api/affiliate/stats returns payoutDay and reports 0 days remaining on payout day', async t => {
  const RealDate = Date;
  class MockDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(2026, 11, 15, 14, 30, 0); // Dec 15 14:30 local
      else super(...args);
    }
  }
  const pool = {
    async query(sql) {
      if (sql.includes('affiliate_settings')) return { rows: [{ payout_day: 15 }] };
      if (sql.includes('FROM affiliate_clicks')) return { rows: [{ count: '12' }] };
      if (sql.includes('FROM commissions')) return { rows: [{ count: '2', total_sales_val: '1000' }] };
      if (sql.includes('FROM affiliate_wallets')) return { rows: [{ current_balance: 200, total_earned: 500 }] };
      if (sql.includes('FROM affiliates')) return { rows: [{ affiliate_code: 'AFF015', commission_pct: '20.00', status: 'ACTIVE' }] };
      if (sql.includes('FROM users')) return { rows: [{ name: 'Asha', email: 'asha@example.com', phone: '9876543210' }] };
      return { rows: [] };
    },
  };
  const base = await startAffiliateApp(t, pool, { Date: MockDate, env: { FRONTEND_URL: 'https://brainygrasp.com/store' } });
  const res = await fetch(`${base}/api/affiliate/stats`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.stats.payoutDay, 15);
  assert.equal(data.stats.daysRemaining, 0);
  assert.equal(data.stats.storeUrl, 'https://brainygrasp.com');
  assert.match(data.stats.nextPayoutDate, /15 December 2026/);
});

test('affiliate auth.js handles checkAuth return value, non-JSON login errors, and forced logout resilience', async () => {
  const storage = new Map([['bg_aff_token', 'tok'], ['bg_aff_user', '{"name":"A"}']]);
  const btn = { disabled: false, innerHTML: '<i class="fas"></i> Sign In', textContent: '' };
  const msgEl = { style: {}, className: '', textContent: '' };
  const win = {
    location: { pathname: '/affiliate/dashboard', href: '/affiliate/dashboard' },
    AFF_CONFIG: { API_BASE: '' },
    alert() { throw new Error('forced logout must not alert'); },
  };
  const ctx = vm.createContext({
    window: win,
    document: {
      getElementById: id => (id === 'btnLogin' ? btn : id === 'loginMsg' ? msgEl : null),
    },
    localStorage: {
      getItem: k => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: k => storage.delete(k),
    },
    fetch: async url => {
      if (url.includes('/api/affiliate/login')) {
        return { ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token <'); } };
      }
      throw new Error('offline 503');
    },
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'frontend/affiliate/js/auth.js'), 'utf8'), ctx);

  await win.loginAffiliate('a@b.com', 'pw');
  assert.match(msgEl.textContent, /HTTP 502/);
  assert.equal(btn.innerHTML, '<i class="fas"></i> Sign In');

  // Forced logout on 401/403 must still clear storage and redirect even when logout POST fails offline
  await win.logoutAffiliate(true);
  assert.equal(storage.has('bg_aff_token'), false);
  assert.equal(win.location.href, 'login');

  // checkAuth(true) returns false when no token is present
  win.location.pathname = '/affiliate/dashboard';
  assert.equal(win.checkAuth(true), false);
});

test('affiliate dashboard.js escapes commissions HTML, stops on 401, and handles rejected Web Share', async () => {
  const els = new Map();
  const makeEl = id => {
    const el = {
      id,
      innerHTML: '',
      textContent: '',
      value: '',
      href: '#',
      attrs: {},
      classList: { add() {}, remove() {} },
      style: {},
      setAttribute(k, v) { this.attrs[k] = v; },
      removeAttribute(k) { delete this.attrs[k]; },
      getAttribute(k) { return this.attrs[k] ?? this[k]; },
      addEventListener(evt, fn) { this['on_' + evt] = fn; },
    };
    els.set(id, el);
    return el;
  };
  for (const id of [
    'affUserName', 'affUserEmail', 'affUserAvatar', 'refLinkInput', 'btnShareWhatsApp',
    'affCodeDisplay', 'valCommissionPct', 'valTotalClicks', 'valTotalSales', 'valTotalEarned',
    'valWalletBalance', 'valNextPayoutDate', 'valDaysRemaining', 'commissionsTableBody',
    'btnCopyLink', 'btnShareCopy', 'btnLogout', 'mobileToggle',
  ]) makeEl(id);

  let docReady = null;
  let logoutCalls = 0;
  let apiMode = 'ok';
  const attack = '<img src=x onerror=alert(1)>';
  const ctx = vm.createContext({
    AbortController,
    setTimeout,
    clearTimeout,
    console,
    encodeURIComponent,
    Promise,
    navigator: { share: () => Promise.reject(new Error('AbortError')) },
    window: {
      location: { origin: 'http://localhost:3000' },
      escapeAffHTML: s => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch])),
    },
    document: {
      addEventListener(evt, fn) { if (evt === 'DOMContentLoaded') docReady = fn; },
      getElementById: id => els.get(id),
      querySelector: () => null,
    },
    localStorage: { getItem: () => null, setItem() {} },
    API_BASE: '',
    checkAuth: () => true,
    getAffToken: () => 'tok',
    getAffUser: () => null,
    logoutAffiliate: () => { logoutCalls++; },
    fetch: async url => {
      if (apiMode === 'unauth') return { ok: false, status: 401, json: async () => ({}) };
      if (url.includes('/api/affiliate/stats')) {
        return {
          ok: true,
          json: async () => ({
            affiliate: { code: 'AFF001', commission_pct: 20, name: 'Partner', email: 'p@example.com' },
            stats: { totalClicks: 5, totalSalesCount: 1, totalEarned: 200, currentWalletBalance: 200, payoutDay: 15, nextPayoutDate: '15 December 2026', daysRemaining: 0 },
          }),
        };
      }
      return {
        ok: true,
        json: async () => [{ order_id: attack, order_amount: 1000, commission_pct: attack, commission_amount: 200, status: attack }],
      };
    },
  });

  vm.runInContext(fs.readFileSync(path.join(root, 'frontend/affiliate/js/dashboard.js'), 'utf8'), ctx);
  await docReady();

  const tbodyHtml = els.get('commissionsTableBody').innerHTML;
  assert.doesNotMatch(tbodyHtml, /<img/);
  assert.equal((tbodyHtml.match(/&lt;img/g) || []).length, 3);
  assert.equal(els.get('valDaysRemaining').textContent, 'Today');

  // Cancelling native share must not throw unhandled rejection
  els.get('btnShareCopy').on_click();
  await new Promise(resolve => setTimeout(resolve, 10));

  // Unauthenticated response triggers forced logout without loading commissions
  apiMode = 'unauth';
  await docReady();
  assert.equal(logoutCalls, 1);
});

test('affiliate wallet.js updates payout policy day dynamically and guards missing paid_at date', async () => {
  const els = new Map();
  const makeEl = id => {
    const el = { id, innerHTML: '', textContent: '', classList: { add() {}, remove() {} }, addEventListener() {} };
    els.set(id, el);
    return el;
  };
  for (const id of [
    'affUserName', 'affUserEmail', 'affUserAvatar', 'valWalletBalance', 'valTotalEarned',
    'valNextPayoutDate', 'valDaysRemaining', 'payoutDayPolicy', 'payoutsTableBody', 'btnLogout', 'mobileToggle',
  ]) makeEl(id);

  let docReady = null;
  const ctx = vm.createContext({
    AbortController,
    setTimeout,
    clearTimeout,
    console,
    document: {
      addEventListener(evt, fn) { if (evt === 'DOMContentLoaded') docReady = fn; },
      getElementById: id => els.get(id),
      querySelector: () => null,
    },
    localStorage: { getItem: () => null, setItem() {} },
    API_BASE: '',
    checkAuth: () => true,
    getAffToken: () => 'tok',
    getAffUser: () => null,
    logoutAffiliate() {},
    fetch: async url => {
      if (url.includes('/api/affiliate/stats')) {
        return {
          ok: true,
          json: async () => ({
            affiliate: { code: 'AFF001', name: 'Partner', email: 'p@example.com', commission_pct: 20 },
            stats: { currentWalletBalance: 0, totalEarned: 500, payoutDay: 15, nextPayoutDate: '15 December 2026', daysRemaining: 0 },
          }),
        };
      }
      return { ok: true, json: async () => [] };
    },
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'frontend/affiliate/js/wallet.js'), 'utf8'), ctx);
  await docReady();

  assert.equal(els.get('payoutDayPolicy').textContent, '15th of every month');
  assert.equal(els.get('valDaysRemaining').textContent, 'Today');
  assert.match(els.get('payoutsTableBody').innerHTML, /15th of every month/);
});

test('affiliate dashboard.js falls back to stats.storeUrl when window.location.origin is non-HTTP', async () => {
  const els = new Map();
  const makeEl = id => {
    const el = {
      id, innerHTML: '', textContent: '', value: '', href: '#', attrs: {},
      classList: { add() {}, remove() {} }, style: {},
      setAttribute(k, v) { this.attrs[k] = v; },
      removeAttribute(k) { delete this.attrs[k]; },
      getAttribute(k) { return this.attrs[k] ?? this[k]; },
      addEventListener() {},
    };
    els.set(id, el);
    return el;
  };
  for (const id of [
    'affUserName', 'affUserEmail', 'affUserAvatar', 'refLinkInput', 'btnShareWhatsApp',
    'affCodeDisplay', 'valCommissionPct', 'valTotalClicks', 'valTotalSales', 'valTotalEarned',
    'valWalletBalance', 'valNextPayoutDate', 'valDaysRemaining', 'commissionsTableBody',
    'btnCopyLink', 'btnShareCopy', 'btnLogout', 'mobileToggle',
  ]) makeEl(id);

  let docReady = null;
  const ctx = vm.createContext({
    AbortController, setTimeout, clearTimeout, console, encodeURIComponent,
    window: { location: { origin: 'null' } },
    document: { addEventListener: (e, fn) => { if (e === 'DOMContentLoaded') docReady = fn; }, getElementById: id => els.get(id), querySelector: () => null },
    localStorage: { getItem: () => null, setItem() {} },
    API_BASE: '',
    checkAuth: () => true, getAffToken: () => 'tok', getAffUser: () => null, logoutAffiliate() {},
    fetch: async url => url.includes('/stats')
      ? { ok: true, json: async () => ({ affiliate: { code: 'AFF007', commission_pct: 20, name: 'A', email: 'a@b.com' }, stats: { storeUrl: 'https://brainygrasp.com', daysRemaining: 1 } }) }
      : { ok: true, json: async () => [] },
  });
  vm.runInContext(fs.readFileSync(path.join(root, 'frontend/affiliate/js/dashboard.js'), 'utf8'), ctx);
  await docReady();
  assert.equal(els.get('refLinkInput').value, 'https://brainygrasp.com/?ref=AFF007');
});

test('referral tracking saves without expiry and single-checkout clears localStorage/sessionStorage only after confirmed order', async () => {
  const commonSrc = fs.readFileSync(path.join(root, 'frontend/js/common.js'), 'utf8');
  const fnStart = commonSrc.indexOf('function initAffiliateTracking()');
  const fnEnd = commonSrc.indexOf('document.addEventListener', fnStart);
  const localMap = new Map();
  const sessionMap = new Map();
  const trackedUrls = [];
  const checkoutSrc = fs.readFileSync(path.join(root, 'frontend/js/checkout_cod.js'), 'utf8');
  const doc = { cookie: '' };
  const visitReferralLink = () => {
    const trackCtx = vm.createContext({
      URLSearchParams, encodeURIComponent,
      window: { location: { search: '?ref=partner01' }, BG_CONFIG: { API_BASE: '' } },
      localStorage: { getItem: k => localMap.get(k) ?? null, setItem: (k, v) => localMap.set(k, v), removeItem: k => localMap.delete(k) },
      sessionStorage: { getItem: k => sessionMap.get(k) ?? null, setItem: (k, v) => sessionMap.set(k, v), removeItem: k => sessionMap.delete(k) },
      document: doc,
      fetch: async url => { trackedUrls.push(url); return { ok: true }; },
    });
    vm.runInContext(commonSrc.slice(fnStart, fnEnd) + '\ninitAffiliateTracking();', trackCtx);
  };

  visitReferralLink();
  assert.equal(localMap.get('bg_ref'), 'PARTNER01');
  assert.equal(sessionMap.get('bg_ref'), 'PARTNER01');
  assert.doesNotMatch(doc.cookie, /max-age=/i);
  assert.equal(trackedUrls[0], '/api/affiliate/track?ref=PARTNER01');

  const crypto = require('node:crypto');
  const token = `f.${Buffer.from(JSON.stringify({ id: 1, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.s`;
  localMap.set('bg_token', token);
  let radioMethod = 'cod';
  let failOrderOnce = true;
  const orderCalls = [];
  const profile = { id: 1, name: 'Buyer', email: 'b@example.com', phone: '9999999999', address: '1 Main', city: 'Chennai', state: 'TN', pincode: '600001' };
  const cart = [{ id: 1, name: 'Toy', quantity: 1, price: 500 }];
  const rzpWindows = [];

  const loadCheckoutPage = async () => {
    const elements = new Map();
    const makeEl = id => {
      if (!elements.has(id)) {
        elements.set(id, { value: '', style: {}, disabled: false, textContent: '', innerHTML: '', handlers: {},
          classList: { add() {}, toggle() {} }, scrollIntoView() {}, addEventListener(e, fn) { this.handlers[e] = fn; } });
      }
      return elements.get(id);
    };
    const radio = { get value() { return radioMethod; }, checked: true, addEventListener() {} };
    let initFn = null;
    const checkoutDoc = {
      get cookie() { return doc.cookie; },
      set cookie(v) { doc.cookie = String(v); },
      getElementById: makeEl,
      querySelector: () => radio,
      querySelectorAll: () => [radio],
      addEventListener: (e, fn) => { if (e === 'DOMContentLoaded') initFn = fn; },
    };
    const checkoutCtx = vm.createContext({
      console, AbortController, atob, setTimeout: () => 0, clearTimeout() {}, requestAnimationFrame: fn => fn(),
      crypto: { randomUUID: crypto.randomUUID },
      localStorage: { getItem: k => localMap.get(k) ?? null, setItem: (k, v) => localMap.set(k, v), removeItem: k => localMap.delete(k) },
      sessionStorage: { getItem: k => sessionMap.get(k) ?? null, setItem: (k, v) => sessionMap.set(k, v), removeItem: k => sessionMap.delete(k) },
      window: {
        BG_CONFIG: { API_BASE: '' },
        location: {},
        CustomerValidation: require('../../frontend/js/customer-validation'),
        CartSync: { flush: async () => cart },
      },
      document: checkoutDoc,
      Razorpay: class {
        constructor(opts) { this.options = opts; rzpWindows.push(this); }
        on() {}
        open() {}
      },
      fetch: async (url, opts = {}) => {
        const body = opts.body ? JSON.parse(opts.body) : undefined;
        if (url === '/api/auth/me') return { ok: true, status: 200, json: async () => profile };
        if (url === '/api/addresses') return { ok: true, status: 201, json: async () => ({ id: 10 }) };
        if (url === '/api/orders') {
          orderCalls.push(body);
          if (failOrderOnce) {
            failOrderOnce = false;
            return { ok: false, status: 503, json: async () => ({ error: 'Retry later' }) };
          }
          return { ok: true, status: 201, json: async () => ({ id: 88, total: 500 }) };
        }
        if (url === '/api/payment/create-order') {
          orderCalls.push(body);
          return { ok: true, status: 200, json: async () => ({ id: 89, orderId: 'order_1', key: 'rzp_test_1', amount: 50000, currency: 'INR', items: cart, subtotal: 500, total: 500, paid: true }) };
        }
        if (url.startsWith('/api/payment/orders/')) {
          return { ok: true, status: 200, json: async () => ({ id: 89, paid: true, items: cart, subtotal: 500, total: 500 }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      },
    });
    vm.runInContext(checkoutSrc, checkoutCtx);
    await initFn();
    return makeEl;
  };

  const page1 = await loadCheckoutPage();
  // First attempt fails 503 -> bg_ref MUST remain stored for retry
  await page1('btnFinalConfirmOrder').handlers.click();
  assert.equal(orderCalls[0].affiliate_ref, 'PARTNER01');
  assert.equal(localMap.get('bg_ref'), 'PARTNER01');
  assert.equal(sessionMap.get('bg_ref'), 'PARTNER01');

  // Second attempt succeeds -> bg_ref MUST be cleared from localStorage, sessionStorage & cookie
  await page1('btnFinalConfirmOrder').handlers.click();
  assert.equal(orderCalls[1].affiliate_ref, 'PARTNER01');
  assert.equal(localMap.has('bg_ref'), false);
  assert.equal(sessionMap.has('bg_ref'), false);
  assert.match(doc.cookie, /max-age=0/);

  // 2nd checkout without visiting a referral link sends null
  radioMethod = 'razorpay';
  const page2 = await loadCheckoutPage();
  await page2('btnPlaceOrder').handlers.click();
  assert.equal(orderCalls[2].affiliate_ref, null);

  // Re-entering via ?ref=PARTNER01 works again for a subsequent checkout (Razorpay finishOnlineOrder) and then clears again
  visitReferralLink();
  assert.equal(localMap.get('bg_ref'), 'PARTNER01');
  assert.equal(sessionMap.get('bg_ref'), 'PARTNER01');
  const page3 = await loadCheckoutPage();
  await page3('btnPlaceOrder').handlers.click();
  assert.equal(orderCalls[3].affiliate_ref, 'PARTNER01');
  assert.equal(localMap.has('bg_ref'), false);
  assert.equal(sessionMap.has('bg_ref'), false);
  assert.match(doc.cookie, /max-age=0/);
});
