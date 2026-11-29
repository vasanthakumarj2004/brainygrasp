'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { packItems, packageProfiles, productShipping } = require('../parcelPacking');
const { prepareShipping, confirmationJob } = require('../shippingCheckout');
const { shippingConfig, ShippingError } = require('../shippingPolicy');
const { advanceBooking } = require('../shipmentBooking');
const { createShiprocketClient } = require('../shiprocketService');
const { fixture, request, address } = require('./helpers/paymentFixture');
const { boxes, environment, item, shippingClient } = require('./helpers/shippingFixture');

test('packed weight includes every quantity and one outer box, and chooses a fitting box', () => {
  const result = packItems([item, { ...item, id: 2, quantity: 1, shipping_weight_g: 200, shipping_height_cm: 1 }], boxes);
  assert.deepEqual(result.parcel, { weight: 0.9, length: 22, breadth: 18, height: 12 });
  assert.equal(result.packing.placements.length, 3);
  assert.equal(result.packageCode, 'SMALL');
  assert.throws(() => packItems([{ ...item, quantity: 11 }], boxes), { code: 'parcel_fit' });
  assert.throws(() => packItems([{ ...item, shipping_weight_g: 100000 }], boxes), { code: 'parcel_fit' });
});

test('missing, fractional gram, invalid measurements and fabricated default boxes fail closed', () => {
  assert.throws(() => packItems([{ ...item, shipping_weight_g: null }], boxes), { code: 'product_parcel' });
  assert.throws(() => productShipping({ ...item, shipping_weight_g: 10.5 }), { status: 400 });
  assert.throws(() => productShipping({ ...item, shipping_height_cm: -1 }), { status: 400 });
  assert.equal(productShipping({}, { optional: true }).shipping_weight_g, null);
  for (const config of ['', 'invalid', '[]', JSON.stringify([{ ...boxes[0], inner_length: 999 }]), JSON.stringify([boxes[0], boxes[0]])]) {
    assert.throws(() => packageProfiles({ SHIPROCKET_PACKAGES: config }));
  }
  assert.throws(() => shippingConfig({ ...environment, SHIPROCKET_WEBHOOK_SECRET: 'replace_with_random_secret_32_characters' }), { code: 'configuration' });
});

test('checkout snapshots destination and parcel; availability gets weight, PINs, payment mode and value', async () => {
  let seen;
  const originalAddress = { ...address };
  const snapshot = await prepareShipping({ items: [item], total: 900 }, originalAddress, 'cod', {
    env: environment, shippingClient: { async checkServiceability(input) { seen = input; return { id: 12, name: 'Fixture' }; } }
  });
  originalAddress.pincode = '999999';
  assert.equal(snapshot.address.pincode, '600001');
  assert.equal(snapshot.parcel.weight, 0.7);
  assert.equal(snapshot.autoBook, true);
  assert.equal(seen.cod, true); assert.equal(seen.orderValue, 900);
  assert.equal(seen.pickupPostcode, '600002'); assert.equal(seen.deliveryPostcode, '600001');
});

test('disabled shipping never calls the courier and held orders do not auto-activate later', async () => {
  const snapshot = await prepareShipping({ items: [item] }, address, 'cod', { env: {}, shippingClient: { checkServiceability() { assert.fail('Unexpected live call'); } } });
  assert.equal(snapshot.autoBook, false);
  assert.equal(confirmationJob({ shipping_snapshot: snapshot }).state, 'awaiting_parcel');
  await assert.rejects(prepareShipping({ items: [item] }, address, 'razorpay', { env: { ...environment, RAZORPAY_KEY_ID: 'rzp_test_fixture' } }), { code: 'payment', checkoutRejected: true });
});

test('unserviceable online basket creates neither a local order nor a gateway order', async () => {
  const f = fixture({ environment, shippingClient: { async checkServiceability() { throw new ShippingError('unserviceable', 'No delivery', { status: 409 }); } } });
  await assert.rejects(f.service.create(1, request()), { code: 'unserviceable', checkoutRejected: true });
  assert.equal(f.state.orders.length, 0); assert.equal(f.calls.create, 0); assert.equal(f.state.jobs.length, 0);
});

test('online order queues exactly once after verified live capture, using saved parcel data', async () => {
  let checks = 0;
  const f = fixture({ environment, shippingClient: { async checkServiceability() { checks++; return { id: 12 }; } } });
  await f.service.create(1, request());
  assert.equal(f.state.jobs.length, 0);
  f.setPayment({ amount: 90000, status: 'authorized', captured: false });
  await f.service.verify(1, f.callback()); assert.equal(f.state.jobs.length, 0);
  f.setPayment({ status: 'captured', captured: true });
  await Promise.all([f.service.verify(1, f.callback()), f.service.webhook(...f.webhook()), f.service.verify(1, f.callback())]);
  assert.equal(checks, 1); assert.equal(f.state.jobs.length, 1); assert.equal(f.state.jobs[0].state, 'queued');
  assert.equal(f.state.jobs[0].details.parcel.weight, 0.7); assert.equal(f.state.jobs[0].details.reference, '910000000001');
  assert.equal(f.state.cartWrites, 1);
});

function bookingFixture() {
  const calls = { create: 0, awb: 0, pickup: 0, label: 0, manifest: 0 };
  const config = shippingConfig(environment);
  const order = { id: 1, created_at: '2026-11-20T06:00:00Z', status: 'Placed', payment_method: 'cod', subtotal: 1000, shipping: 0, discount: 100, total: 900, items: [item] };
  const job = { phase: 'new', details: { parcel: packItems([item], boxes).parcel, config, reference: '910000000001' } };
  const remote = { remoteOrderId: '10', shipmentId: '20', awb: '', pickupConfirmed: false };
  let exists = false;
  const client = {
    ...shippingClient, async findOrder() { return exists ? '10' : null; }, async getOrder() { return { ...remote }; },
    async createShipment() { calls.create++; exists = true; return { remoteOrderId: '10', shipmentId: '20' }; },
    async assignAWB() { calls.awb++; remote.awb = 'AWB123'; return { awb: remote.awb }; },
    async generatePickup() { calls.pickup++; remote.pickupConfirmed = true; return { pickupConfirmed: true }; },
    async generateDocument(kind) { calls[kind]++; return `https://example.invalid/${kind}.pdf`; }
  };
  const saved = [];
  const run = () => advanceBooking({ job, order, address, user: {}, config, client, save: async j => { saved.push(structuredClone(j)); } });
  return { job, order, remote, client, calls, saved, run };
}

function remotePickupClient(order, job, status) {
  return createShiprocketClient({ env: environment, fetchImpl: async url => {
    if (url.endsWith('/auth/login')) return { ok: true, json: async () => ({ token: 'fixture' }) };
    assert.ok(url.endsWith('/orders/show/10'));
    return { ok: true, json: async () => ({ data: {
      id: 10, channel_order_id: job.details.reference, channel_id: 123, total: order.total,
      payment_method: 'cod', status: status.orderStatus || 'READY TO SHIP',
      shipments: [{ id: 20, awb: 'AWB123', pickup_scheduled_date: '2026-11-20 10:00:00',
        status_id: status.id, status: status.label }]
    } }) };
  } });
}

test('pickup failures override old scheduled dates and cached confirmation without repeating shipment operations', async () => {
  for (const status of [{ id: 13 }, { id: 20 }, { orderStatus: 'Pickup Error' }, { label: 'PICKUP_EXCEPTION' }]) {
    const f = bookingFixture();
    Object.assign(f.job.details, { remoteOrderId: '10', shipmentId: '20', awb: 'AWB123', courierId: 12,
      pickupConfirmed: true, pickupScheduledDate: '2026-11-20' });
    f.job.phase = 'pickup_pending';
    f.client.getOrder = remotePickupClient(f.order, f.job, status).getOrder;
    await assert.rejects(f.run(), { code: 'pickup_failed', retryable: false });
    assert.equal(f.job.phase, 'pickup_failed');
    assert.equal(f.job.details.pickupConfirmed, false);
    assert.equal(f.job.details.pickupScheduledDate, null);
    assert.deepEqual(f.calls, { create: 0, awb: 0, pickup: 0, label: 0, manifest: 0 });
    assert.equal(f.saved.at(-1).details.pickupConfirmed, false);

    // After resolving the existing pickup, admin resume recovers the same
    // shipment and generates documents without issuing another pickup request.
    f.client.getOrder = remotePickupClient(f.order, f.job, { id: 3 }).getOrder;
    await f.run();
    assert.equal(f.job.phase, 'complete');
    assert.deepEqual(f.calls, { create: 0, awb: 0, pickup: 0, label: 1, manifest: 1 });
  }
});

test('shipping worker persists needs_review for an explicit remote pickup error', async () => {
  const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
  const { createRequire } = require('node:module');
  const f = bookingFixture();
  Object.assign(f.job, { order_id: 1, state: 'queued', attempts: 0, phase: 'pickup_confirmed' });
  Object.assign(f.job.details, { remoteOrderId: '10', shipmentId: '20', awb: 'AWB123', courierId: 12, pickupConfirmed: true });
  const saved = structuredClone(f.job);
  const db = { release() {}, async query(sql, args = []) {
    if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked: true }] };
    if (sql.includes('pg_advisory_unlock') || ['BEGIN','COMMIT','ROLLBACK'].includes(sql)) return { rows: [] };
    if (sql.startsWith('SELECT * FROM shipping_jobs')) return { rows: [structuredClone(saved)] };
    if (sql.startsWith('SELECT * FROM orders')) return { rows: [{ ...f.order, user_id: 1, shipping_snapshot: { address } }] };
    if (sql.startsWith('SELECT name,email,phone')) return { rows: [{ email: 'fixture@example.invalid' }] };
    if (sql.startsWith('UPDATE shipping_jobs SET phase')) {
      Object.assign(saved, { phase: args[1], details: JSON.parse(args[2]), state: args[3] }); return { rows: [] };
    }
    if (sql.startsWith('UPDATE orders SET shipment_id')) return { rows: [] };
    if (sql.startsWith('UPDATE shipping_jobs SET state')) {
      Object.assign(saved, { state: args[1], attempts: args[2], last_error: args[3] }); return { rows: [] };
    }
    throw Error('Unexpected query: ' + sql);
  } };
  const filename = path.join(__dirname, '../shippingJobs.js'), module = { exports: {} }, localRequire = createRequire(filename);
  const dependencies = { './db': { connect: async () => db },
    './shiprocketService': remotePickupClient(f.order, f.job, { id: 13 }),
    './redisClient': { deleteCache: async () => {}, CACHE_KEYS: { USER_ORDERS: id => 'orders:' + id } } };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, exports: module.exports, process: { env: environment },
    require: name => Object.hasOwn(dependencies, name) ? dependencies[name] : localRequire(name) });
  await module.exports.processShipment(1);
  assert.equal(saved.state, 'needs_review'); assert.equal(saved.phase, 'pickup_failed');
  assert.equal(saved.details.pickupConfirmed, false);
  assert.match(saved.last_error, /Resolve the existing pickup/);
});

for (const [operation, phase, response] of [
  ['createShipment', 'new', { order_id: 10, shipment_id: 20 }],
  ['assignAWB', 'created', { awb_assign_status: 1, response: { data: { awb_code: 'AWB123' } } }],
  ['generatePickup', 'awb_assigned', { pickup_status: 1, response: { pickup_scheduled_date: '2026-11-21' } }]
]) {
  for (const refresh of [false, true]) test(`${operation} resumes after ${refresh ? '401 refresh' : 'initial'} login timeout`, async () => {
    const f = bookingFixture(); let logins = 0, requests = 0, failed = false;
    const adapter = createShiprocketClient({ env: environment, fetchImpl: async url => {
      if (url.endsWith('/auth/login')) {
        logins++;
        if (!failed && (!refresh || logins === 2)) { failed = true; throw Error('Login timeout'); }
        return { ok: true, json: async () => ({ token: 'fixture-token' }) };
      }
      requests++;
      if (refresh && requests === 1) return { ok: false, status: 401, json: async () => ({}) };
      return { ok: true, json: async () => response };
    } });
    if (refresh) await adapter.getToken();
    const original = f.client[operation];
    f.client[operation] = async (...args) => {
      const result = await adapter[operation](...args);
      await original(...args); // Simulate the successful remote mutation only.
      return result;
    };
    await assert.rejects(f.run(), { code: 'network', retryable: true, ambiguous: false });
    assert.equal(f.job.phase, phase);
    assert.equal(f.calls[operation === 'createShipment' ? 'create' : operation === 'assignAWB' ? 'awb' : 'pickup'], 0);
    await f.run();
    assert.equal(f.job.phase, 'complete');
    assert.deepEqual(f.calls, { create: 1, awb: 1, pickup: 1, label: 1, manifest: 1 });
    assert.equal(requests, refresh ? 2 : 1);
  });
  test(`${operation} still requires reconciliation after an actual mutation timeout`, async () => {
    const f = bookingFixture();
    const adapter = createShiprocketClient({ env: environment, fetchImpl: async url => {
      if (url.endsWith('/auth/login')) return { ok: true, json: async () => ({ token: 'fixture-token' }) };
      throw Error('Mutation response lost');
    } });
    f.client[operation] = adapter[operation];
    await assert.rejects(f.run(), { ambiguous: true, retryable: true });
    assert.equal(f.job.phase, operation === 'createShipment' ? 'create_pending' : operation === 'assignAWB' ? 'awb_pending' : 'pickup_pending');
  });
}

test('booking creates order, AWB, pickup, label and manifest once; completed resume is a no-op', async () => {
  const f = bookingFixture(); await f.run(); await f.run();
  assert.deepEqual(f.calls, { create: 1, awb: 1, pickup: 1, label: 1, manifest: 1 });
  assert.equal(f.job.phase, 'complete');
  assert.ok(f.saved.some(j => j.phase === 'create_pending' && !j.details.remoteOrderId));
  assert.ok(f.saved.some(j => j.phase === 'awb_pending' && !j.details.awb));
  assert.ok(f.saved.some(j => j.phase === 'pickup_pending' && !j.details.pickupConfirmed));
});

for (const [operation, phase] of [['createShipment', 'create_pending'], ['assignAWB', 'awb_pending'], ['generatePickup', 'pickup_pending']]) {
  test(`lost ${operation} response reconciles without duplicating the external action`, async () => {
    const f = bookingFixture(); const original = f.client[operation];
    f.client[operation] = async (...args) => { await original(...args); throw new ShippingError('network', 'Response lost', { ambiguous: true, retryable: true }); };
    await assert.rejects(f.run()); assert.equal(f.job.phase, phase);
    if (operation === 'generatePickup') f.order.status = 'Shipped';
    await f.run();
    assert.equal(f.job.phase, 'complete'); assert.equal(f.calls.create, 1); assert.equal(f.calls.awb, 1); assert.equal(f.calls.pickup, 1);
  });
}

test('an unknown creation result is read again, never blindly recreated', async () => {
  const f = bookingFixture();
  f.client.createShipment = async () => { f.calls.create++; throw new ShippingError('network', 'Unknown', { ambiguous: true, retryable: true }); };
  await assert.rejects(f.run()); await assert.rejects(f.run(), { code: 'create_uncertain' });
  assert.equal(f.calls.create, 1); assert.equal(f.calls.awb, 0);
});

test('document retry after tracking advances does not repeat the pickup', async () => {
  const f = bookingFixture(); const generate = f.client.generateDocument;
  f.client.generateDocument = async kind => { if (kind === 'manifest') throw new ShippingError('document_pending', 'Wait', { retryable: true }); return generate(kind); };
  await assert.rejects(f.run()); assert.equal(f.job.details.pickupConfirmed, true);
  f.order.status = 'Shipped'; f.client.generateDocument = generate; await f.run();
  assert.deepEqual(f.calls, { create: 1, awb: 1, pickup: 1, label: 1, manifest: 1 });
});

test('unpaid, test-paid and changed pickup configuration cannot create shipments', async () => {
  for (const patch of [{ status: 'Payment Pending' }, { payment_method: 'razorpay' }, { payment_method: 'razorpay', payment_verified_at: '2026-11-12', payment_id: 'pay_test', razorpay_order_id: 'order_test', razorpay_key_id: 'rzp_test_fixture' }]) {
    const f = bookingFixture(); Object.assign(f.order, patch); await assert.rejects(f.run()); assert.equal(f.calls.create, 0);
  }
  const f = bookingFixture(); f.job.details.config = { ...f.job.details.config, pickup: 'Other' };
  await assert.rejects(f.run(), { code: 'configuration_changed' }); assert.equal(f.calls.create, 0);
});

test('Shiprocket adapter sends authenticated serviceability, pickup, label and manifest contracts', async () => {
  const requests = [];
  const client = createShiprocketClient({ env: environment, fetchImpl: async (url, options) => {
    requests.push({ url, options, body: options.body && JSON.parse(options.body) });
    const data = url.endsWith('/auth/login') ? { token: 'fixture-token' }
      : url.includes('/serviceability/') ? { data: { available_courier_companies: [{ courier_company_id: 12, courier_name: 'Fixture', rate: 75 }] } }
      : url.endsWith('/pickup') ? { pickup_status: 1 }
      : url.endsWith('/label') ? { label_created: 1, label_url: 'https://example.invalid/label.pdf' }
      : { status: 1, manifest_url: 'https://example.invalid/manifest.pdf' };
    return { ok: true, json: async () => data };
  } });
  const parcel = packItems([item], boxes).parcel;
  await client.checkServiceability({ pickupPostcode: '600002', deliveryPostcode: '600001', parcel, cod: true, orderValue: 900 });
  await client.generatePickup('20'); await client.generateDocument('label', '20'); await client.generateDocument('manifest', '20');
  assert.equal(requests.filter(r => r.url.endsWith('/auth/login')).length, 1);
  const query = new URL(requests[1].url).searchParams;
  assert.equal(query.get('weight'), '0.7'); assert.equal(query.get('cod'), '1'); assert.equal(query.get('declared_value'), '900');
  for (const r of requests.slice(2)) { assert.deepEqual(r.body.shipment_id, [20]); assert.equal(r.options.headers.Authorization, 'Bearer fixture-token'); }
});

test('shipmentPayload sends item subtotal so Shiprocket does not double-count shipping or discount', async () => {
  const config = shippingConfig(environment);
  const order = { id: 12, created_at: '2026-11-29T12:31:48Z', status: 'Confirmed', payment_method: 'razorpay',
    payment_verified_at: '2026-11-29T12:32:00Z', payment_id: 'pay_live', razorpay_order_id: 'order_live', razorpay_key_id: 'rzp_live_fixture',
    subtotal: 500, shipping: 60, discount: 50, total: 510, items: [{ id: 2, name: 'MAG CLASH', price: 500, quantity: 1 }] };
  const client = createShiprocketClient({ env: environment, fetchImpl: async url => {
    if (url.endsWith('/auth/login')) return { ok: true, json: async () => ({ token: 'fixture-token' }) };
    assert.ok(url.endsWith('/orders/show/1768147058'));
    return { ok: true, json: async () => ({ data: {
      id: 1768147058, channel_order_id: '9100000000012', channel_id: 123,
      total: 500 + 60 - 50, payment_method: 'prepaid', status: 'NEW', shipments: [{ id: 1763771102 }]
    } }) };
  } });
  const payload = client.shipmentPayload(order, address, { email: 'buyer@example.invalid' }, packItems([item], boxes).parcel, config, '9100000000012');
  assert.equal(payload.sub_total, 500);
  assert.equal(payload.shipping_charges, 60);
  assert.equal(payload.total_discount, 50);
  const remote = await client.getOrder('1768147058', order, config, '9100000000012');
  assert.equal(remote.remoteOrderId, '1768147058');
});
