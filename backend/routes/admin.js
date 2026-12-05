/**
 * routes/admin.js — BrainyGrasp
 * ─────────────────────────────────────────────────────────────────────────────
 * Admin panel API endpoints.
 *
 * All routes require a valid admin JWT (role === 'admin').
 *
 * Endpoints:
 *   POST /api/admin/login
 *   GET  /api/admin/products
 *   POST /api/admin/products
 *   PUT  /api/admin/products/:id
 *   DELETE /api/admin/products/:id
 *   GET  /api/admin/dashboard
 *   GET  /api/admin/orders
 *   GET  /api/admin/orders/:id
 *   PUT  /api/admin/orders/:id/status
 *   POST /api/admin/orders/:id/push-shiprocket
 *   POST /api/admin/orders/:id/refresh-tracking
 */

'use strict';

const express  = require('express');
const router   = express.Router();
const crypto   = require('crypto');
const pool     = require('../db');
const { deleteCache, clearCachePattern, CACHE_KEYS } = require('../redisClient');
const shiprocket = require('../shiprocketService');
const { approveShipment } = require('../shippingJobs');
const { tracking } = require('../orderFulfillment');
const { ShippingError } = require('../shippingPolicy');
const { productShipping } = require('../parcelPacking');
const { validateProductImage } = require('../productValidation');
const { CheckoutError, positiveId } = require('../checkoutService');
const { reverseCommission } = require('../commissionSecurity');

const ADMIN_ORDER_STATUSES = new Map([
  'Placed', 'Paid', 'Confirmed', 'Shipped', 'Out for Delivery',
  'Delivered', 'RTO', 'Cancelled', 'Payment Pending',
  'Lost', 'Damaged', 'Destroyed',
].map(status => [status.toLowerCase(), status]));

function normalizeAdminOrderStatus(value) {
  if (typeof value !== 'string') return null;
  return ADMIN_ORDER_STATUSES.get(value.trim().toLowerCase()) || null;
}

function normalizeOptionalDate(value, label) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') throw new CheckoutError(400, `${label} must be a YYYY-MM-DD date`);
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) throw new CheckoutError(400, `${label} must be a YYYY-MM-DD date`);
  const parsed = new Date(`${trimmed}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
    throw new CheckoutError(400, `${label} is not a valid calendar date`);
  }
  return trimmed;
}

function normalizeOptionalShortText(value, label, maxLength = 100) {
  if (value == null) return null;
  if (typeof value !== 'string') throw new CheckoutError(400, `${label} must be text`);
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) {
    throw new CheckoutError(400, `${label} cannot exceed ${maxLength} characters`);
  }
  return trimmed;
}


// ── Admin Auth Middleware ─────────────────────────────────────────────────────
function authenticateAdmin(req, res, next) {
  return require('../authSecurity').security().authenticate('admin')(req, res, next);
}

// ── Startup guard: require admin credentials ─────────────────────────────────
if (!process.env.ADMIN_USERNAME || !process.env.ADMIN_PASSWORD) {
  throw new Error(
    '❌ Missing required env vars: ADMIN_USERNAME and ADMIN_PASSWORD must be set in .env'
  );
}

// ── POST /api/admin/login ─────────────────────────────────────────────────────
router.post('/api/admin/login', async (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || username.length > 254 || typeof password !== 'string' || password.length > 1024) {
    return res.status(400).json({ error: 'Invalid admin credentials' });
  }
  try {
    const security = require('../authSecurity').security();
    await security.throttle(req, 'admin-login', username.trim().toLowerCase());
    const matches = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());
    if (!matches(username, process.env.ADMIN_USERNAME) || !matches(password, process.env.ADMIN_PASSWORD)) {
      return res.status(401).json({ error: 'Invalid admin credentials' });
    }
    const token = await security.issue({ role: 'admin', username });
    res.set('Cache-Control', 'no-store');
    res.json({ token });
  } catch (err) {
    res.status(err.status === 429 ? 429 : 503).json({ error: err.status === 429 ? err.message : 'Login unavailable' });
  }
});

// ── GET /api/admin/products ───────────────────────────────────────────────────
router.get('/api/admin/products', authenticateAdmin, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM products ORDER BY id DESC');
    const grouped = {};
    result.rows.forEach(p => {
      const g = p.group_name || 'other';
      if (!grouped[g]) grouped[g] = [];
      grouped[g].push(p);
    });
    res.json(grouped);
  } catch (err) {
    console.error('Admin products fetch error:', err);
    res.status(500).json({ error: 'Failed to fetch products' });
  }
});

// ── Helper ────────────────────────────────────────────────────────────────────
function parseSkills(skills) {
  if (Array.isArray(skills)) return JSON.stringify(skills);
  if (typeof skills === 'string' && skills.trim()) {
    return JSON.stringify(skills.split(',').map(s => s.trim()).filter(Boolean));
  }
  return '[]';
}

function rejectInvalidProductImage(image, res) {
  try { validateProductImage(image); return false; }
  catch (err) { res.status(400).json({ error: err.message }); return true; }
}

async function clearProductCaches() {
  // Retire legacy entries as well; public catalog reads now bypass Redis.
  await Promise.all(['products*', 'search:products:*', 'search:categories:*'].map(pattern => clearCachePattern(pattern).catch(() => {})));
}

// ── POST /api/admin/products ──────────────────────────────────────────────────
router.post('/api/admin/products', authenticateAdmin, async (req, res) => {
  const {
    name, group_name, price, original_price, save, age, age_group,
    badge, image, category, skills, theme, type, launch_date, sales, reviews, offer,
  } = req.body;

  if (!name || !group_name || price === undefined || price === null || !image) {
    return res.status(400).json({ error: 'name, group_name, price, and image are required' });
  }

  const parsedPrice = parseInt(price);
  if (isNaN(parsedPrice) || parsedPrice <= 0) {
    return res.status(400).json({ error: 'Price must be a valid positive number' });
  }

  if (rejectInvalidProductImage(image, res)) return;

  try {
    const parcel = productShipping(req.body, { optional: true });
    const result = await pool.query(`
      INSERT INTO products
        (name, group_name, price, original_price, save, age, age_group,
         badge, image, category, skills, theme, type, launch_date, sales, reviews, offer,
         shipping_weight_g, shipping_length_cm, shipping_breadth_cm, shipping_height_cm)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
      RETURNING *
    `, [
      name, group_name, parsedPrice,
      parseInt(original_price || price) || parsedPrice,
      save || '0%', age || null, age_group || null,
      badge || null, image, category || null,
      parseSkills(skills), theme || null, type || 'Single Products',
      launch_date || new Date().toISOString().split('T')[0],
      parseInt(sales || 0) || 0, parseInt(reviews || 0) || 0,
      offer || 'Buy any 2 | Get FLAT 10% OFF',
      parcel.shipping_weight_g, parcel.shipping_length_cm, parcel.shipping_breadth_cm, parcel.shipping_height_cm,
    ]);

    await clearProductCaches();
    res.status(201).json(result.rows[0]);
  } catch (err) {
    if (err instanceof ShippingError) return res.status(err.status).json({ error: err.message });
    console.error('Admin add product error:', err);
    res.status(500).json({ error: err.message || 'Failed to add product' });
  }
});

// ── PUT /api/admin/products/:id ───────────────────────────────────────────────
router.put('/api/admin/products/:id', authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  const {
    name, group_name, price, original_price, save, age, age_group,
    badge, image, category, skills, theme, type, launch_date, sales, reviews, offer,
  } = req.body;

  const parsedPrice = parseInt(price);
  if (isNaN(parsedPrice) || parsedPrice <= 0) {
    return res.status(400).json({ error: 'Price must be a valid positive number' });
  }

  if (rejectInvalidProductImage(image, res)) return;

  try {
    const parcel = productShipping(req.body, { optional: true });
    const result = await pool.query(`
      UPDATE products SET
        name=$1, group_name=$2, price=$3, original_price=$4, save=$5,
        age=$6, age_group=$7, badge=$8, image=$9, category=$10,
        skills=$11, theme=$12, type=$13, launch_date=$14,
        sales=$15, reviews=$16, offer=$17,
        shipping_weight_g=$19, shipping_length_cm=$20, shipping_breadth_cm=$21, shipping_height_cm=$22
      WHERE id=$18
      RETURNING *
    `, [
      name, group_name, parsedPrice,
      parseInt(original_price || price) || parsedPrice,
      save || '0%', age || null, age_group || null,
      badge || null, image, category || null,
      parseSkills(skills), theme || null, type || 'Single Products',
      launch_date || null,
      parseInt(sales || 0) || 0, parseInt(reviews || 0) || 0,
      offer || 'Buy any 2 | Get FLAT 10% OFF',
      parseInt(id),
      parcel.shipping_weight_g, parcel.shipping_length_cm, parcel.shipping_breadth_cm, parcel.shipping_height_cm,
    ]);

    if (result.rows.length === 0) return res.status(404).json({ error: 'Product not found' });
    await clearProductCaches();
    res.json(result.rows[0]);
  } catch (err) {
    if (err instanceof ShippingError) return res.status(err.status).json({ error: err.message });
    console.error('Admin update product error:', err);
    res.status(500).json({ error: err.message || 'Failed to update product' });
  }
});

// ── DELETE /api/admin/products/:id ────────────────────────────────────────────
router.delete('/api/admin/products/:id', authenticateAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    const result = await pool.query(
      'DELETE FROM products WHERE id=$1 RETURNING id', [parseInt(id)]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Product not found' });
    await clearProductCaches();
    res.json({ success: true, deleted_id: result.rows[0].id });
  } catch (err) {
    console.error('Admin delete product error:', err);
    res.status(500).json({ error: 'Failed to delete product' });
  }
});

// ── GET /api/admin/dashboard ──────────────────────────────────────────────────
router.get('/api/admin/dashboard', authenticateAdmin, async (req, res) => {
  console.log('DASHBOARD ROUTE HIT');
  try {
    const [
      productsRes, ordersCountRes, revenueRes,
      confirmedRes, pendingRes, deliveredRes,
      usersWithCartRes, recentOrdersRes,
      topSellingRes, lowSellingRes, cartItemsRes, totalUsersRes,
    ] = await Promise.all([
      pool.query('SELECT COUNT(*) FROM products'),
      pool.query('SELECT COUNT(*) FROM orders'),
      pool.query("SELECT COALESCE(SUM(total),0) AS total FROM orders WHERE LOWER(status) NOT IN ('cancelled', 'payment pending')"),
      pool.query("SELECT COUNT(*) FROM orders WHERE LOWER(status) = 'confirmed'"),
      pool.query("SELECT COUNT(*) FROM orders WHERE LOWER(status) IN ('placed','shipped')"),
      pool.query("SELECT COUNT(*) FROM orders WHERE LOWER(status) = 'delivered'"),
      pool.query("SELECT COUNT(*) FROM users WHERE jsonb_array_length(COALESCE(cart,'[]'::jsonb)) > 0"),
      pool.query(`
        SELECT o.id, o.total, o.status, o.created_at,
               u.name AS customer_name, u.email AS customer_email
        FROM orders o
         LEFT JOIN shipping_jobs j ON j.order_id = o.id
        LEFT JOIN users u ON o.user_id = u.id
        ORDER BY o.created_at DESC LIMIT 10
      `),
      pool.query(
        'SELECT id, name, image, category, COALESCE(sales,0) AS sales FROM products ORDER BY sales DESC NULLS LAST LIMIT 5'
      ),
      pool.query(
        'SELECT id, name, image, category, COALESCE(sales,0) AS sales FROM products ORDER BY sales ASC NULLS FIRST LIMIT 5'
      ),
      pool.query(`
        SELECT COALESCE(SUM(
          (SELECT COALESCE(SUM((item->>'quantity')::int), 0)
           FROM jsonb_array_elements(COALESCE(cart,'[]'::jsonb)) AS item)
        ), 0) AS total_items FROM users
      `),
      pool.query('SELECT COUNT(*) FROM users'),
    ]);

    res.json({
      kpis: {
        totalProducts:   parseInt(productsRes.rows[0]?.count || 0) || 0,
        totalOrders:     parseInt(ordersCountRes.rows[0]?.count || 0) || 0,
        totalRevenue:    parseInt(revenueRes.rows[0]?.total || 0) || 0,
        confirmed:       parseInt(confirmedRes.rows[0]?.count || 0) || 0,
        deliveryPending: parseInt(pendingRes.rows[0]?.count || 0) || 0,
        delivered:       parseInt(deliveredRes.rows[0]?.count || 0) || 0,
        usersWithCart:   parseInt(usersWithCartRes.rows[0]?.count || 0) || 0,
        cartItems:       parseInt(cartItemsRes.rows[0]?.total_items || 0) || 0,
        totalUsers:      parseInt(totalUsersRes.rows[0]?.count || 0) || 0,
      },
      recentOrders: recentOrdersRes.rows || [],
      topSelling:   topSellingRes.rows || [],
      lowSelling:   lowSellingRes.rows || [],
    });
  } catch (err) {
    console.error('Admin dashboard error details:', err.message, err.stack);
    res.status(500).json({ error: err.message || String(err) });
  }
});

// ── GET /api/admin/users ──────────────────────────────────────────────────────
router.get('/api/admin/users', authenticateAdmin, async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const rawLimit = parseInt(req.query.limit, 10);
  const limit = Math.max(1, Math.min(100, Number.isFinite(rawLimit) ? rawLimit : 20));
  const offset = (page - 1) * limit;
  const { role, profile, search } = req.query;

  try {
    const conditions = [];
    const params = [];
    let idx = 1;

    if (typeof role === 'string' && ['customer', 'affiliate'].includes(role.trim().toLowerCase())) {
      conditions.push(`UPPER(COALESCE(u.role, 'CUSTOMER')) = $${idx++}`);
      params.push(role.trim().toUpperCase());
    }
    if (profile === 'completed') {
      conditions.push('COALESCE(u.profile_completed, FALSE) = TRUE');
    } else if (profile === 'incomplete') {
      conditions.push('COALESCE(u.profile_completed, FALSE) = FALSE');
    }
    if (typeof search === 'string' && search.trim()) {
      const term = search.trim();
      const numericTerm = term.replace(/^#/, '');
      const escaped = term.replace(/[%_\\]/g, '\\$&');
      conditions.push(
        `(u.name ILIKE $${idx} OR u.email ILIKE $${idx} OR u.phone ILIKE $${idx} OR u.city ILIKE $${idx} OR u.id::text = $${idx + 1})`
      );
      params.push(`%${escaped}%`, numericTerm);
      idx += 2;
    }

    const whereClause = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';

    const [countRes, usersRes] = await Promise.all([
      pool.query(`SELECT COUNT(*) FROM users u ${whereClause}`, params),
      pool.query(
        `SELECT u.id, u.name, u.email, u.phone, u.gender,
                u.city, u.state, u.pincode, u.country,
                COALESCE(u.profile_completed, FALSE) AS profile_completed,
                COALESCE(u.role, 'CUSTOMER') AS role,
                u.created_at, u.updated_at,
                COALESCE((
                  SELECT SUM(CASE WHEN (item->>'quantity') ~ '^\\d+$' THEN (item->>'quantity')::int ELSE 1 END)
                  FROM jsonb_array_elements(COALESCE(u.cart, '[]'::jsonb)) AS item
                ), 0)::int AS cart_count,
                COALESCE(ord.order_count, 0)::int AS order_count,
                COALESCE(ord.total_spent, 0)::int AS total_spent,
                ord.last_order_at
         FROM users u
         LEFT JOIN LATERAL (
           SELECT COUNT(*) AS order_count,
                  COALESCE(SUM(o.total) FILTER (WHERE LOWER(o.status) NOT IN ('cancelled', 'payment pending')), 0) AS total_spent,
                  MAX(o.created_at) AS last_order_at
           FROM orders o
           WHERE o.user_id = u.id
         ) ord ON TRUE
         ${whereClause}
         ORDER BY u.created_at DESC, u.id DESC
         LIMIT $${idx} OFFSET $${idx + 1}`,
        [...params, limit, offset]
      ),
    ]);

    res.json({ users: usersRes.rows || [], total: parseInt(countRes.rows[0]?.count || 0, 10) || 0 });
  } catch (err) {
    console.error('Admin users list error:', err);
    res.status(500).json({ error: 'Failed to fetch users' });
  }
});

// ── GET /api/admin/users/:id ──────────────────────────────────────────────────
router.get('/api/admin/users/:id', authenticateAdmin, async (req, res) => {
  try {
    const id = positiveId(req.params.id);
    const [userRes, addressesRes, ordersRes, statsRes, affiliateRes] = await Promise.all([
      pool.query(
        `SELECT id, name, email, phone, gender, address, city, state, pincode, country,
                COALESCE(profile_completed, FALSE) AS profile_completed,
                COALESCE(role, 'CUSTOMER') AS role,
                COALESCE(cart, '[]'::jsonb) AS cart,
                created_at, updated_at
         FROM users WHERE id = $1`,
        [id]
      ),
      pool.query(
        `SELECT id, full_name, phone, line1, line2, city, state, pincode, is_default, created_at
         FROM addresses WHERE user_id = $1 ORDER BY is_default DESC, created_at DESC`,
        [id]
      ),
      pool.query(
        `SELECT id, total, subtotal, shipping, discount, payment_method, status, awb_number, created_at
         FROM orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`,
        [id]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS order_count,
                COALESCE(SUM(total) FILTER (WHERE LOWER(status) NOT IN ('cancelled', 'payment pending')), 0)::int AS total_spent
         FROM orders WHERE user_id = $1`,
        [id]
      ),
      pool.query(
        `SELECT id, affiliate_code, commission_pct, status, created_at
         FROM affiliates WHERE user_id = $1 LIMIT 1`,
        [id]
      ),
    ]);

    if (!userRes.rows[0]) return res.status(404).json({ error: 'User not found' });

    res.json({
      user: userRes.rows[0],
      addresses: addressesRes.rows || [],
      orders: ordersRes.rows || [],
      stats: statsRes.rows[0] || { order_count: 0, total_spent: 0 },
      affiliate: affiliateRes.rows[0] || null,
    });
  } catch (err) {
    if (err instanceof CheckoutError) return res.status(err.status).json({ error: err.message });
    console.error('Admin user detail error:', err);
    res.status(500).json({ error: 'Failed to fetch user details' });
  }
});

// ── GET /api/admin/orders ─────────────────────────────────────────────────────
router.get('/api/admin/orders', authenticateAdmin, async (req, res) => {
  const page  = Math.max(1, parseInt(req.query.page, 10) || 1);
  const rawLimit = parseInt(req.query.limit, 10);
  const limit = Math.max(1, Math.min(100, Number.isFinite(rawLimit) ? rawLimit : 20));
  const offset = (page - 1) * limit;
  const { status, search } = req.query;

  try {
    const conditions = [];
    const params     = [];
    let   idx        = 1;

    if (status === 'payment_review') {
      conditions.push("o.payment_review->>'state' = 'needs_review'");
    } else if (typeof status === 'string' && status && status !== 'all') {
      conditions.push(`LOWER(o.status) = $${idx++}`);
      params.push(status.trim().toLowerCase());
    }
    if (typeof search === 'string' && search.trim()) {
      const term = search.trim();
      const numericTerm = term.replace(/^#/, '');
      const escaped = term.replace(/[%_\\]/g, '\\$&');
      conditions.push(
        `(u.name ILIKE $${idx} OR u.email ILIKE $${idx} OR o.awb_number ILIKE $${idx} OR o.id::text = $${idx + 1})`
      );
      params.push(`%${escaped}%`, numericTerm);
      idx += 2;
    }

    const whereClause = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';

    const [countRes, ordersRes] = await Promise.all([
      pool.query(
        `SELECT COUNT(*) FROM orders o LEFT JOIN users u ON o.user_id = u.id ${whereClause}`,
        params
      ),
      pool.query(
        `SELECT o.*, j.state AS shipping_job_state, j.phase AS shipping_job_phase,
             j.details AS shipping_job_details, j.last_error AS shipping_job_error,
                u.name  AS customer_name,
                u.email AS customer_email,
                a.full_name AS addr_name,
                a.phone     AS addr_phone,
                a.line1, a.line2, a.city, a.state, a.pincode
         FROM orders o
         LEFT JOIN shipping_jobs j ON j.order_id = o.id
         LEFT JOIN users     u ON o.user_id     = u.id
         LEFT JOIN addresses a ON o.address_id  = a.id
         ${whereClause}
         ORDER BY o.created_at DESC
         LIMIT $${idx} OFFSET $${idx + 1}`,
        [...params, limit, offset]
      ),
    ]);

    res.json({ orders: ordersRes.rows || [], total: parseInt(countRes.rows[0]?.count || 0) });
  } catch (err) {
    console.error('Admin orders list error:', err);
    res.status(500).json({ error: 'Failed to fetch orders' });
  }
});

// ── GET /api/admin/orders/:id ─────────────────────────────────────────────────
router.get('/api/admin/orders/:id', authenticateAdmin, async (req, res) => {
  try {
    const id = positiveId(req.params.id);
    const result = await pool.query(`
      SELECT o.*, j.state AS shipping_job_state, j.phase AS shipping_job_phase,
             j.details AS shipping_job_details, j.last_error AS shipping_job_error,
             u.name  AS customer_name,
             u.email AS customer_email,
             a.full_name AS addr_name,
             a.phone     AS addr_phone,
             a.line1, a.line2, a.city, a.state, a.pincode
      FROM orders o
         LEFT JOIN shipping_jobs j ON j.order_id = o.id
      LEFT JOIN users     u ON o.user_id    = u.id
      LEFT JOIN addresses a ON o.address_id = a.id
      WHERE o.id = $1
    `, [id]);

    if (result.rows.length === 0) return res.status(404).json({ error: 'Order not found' });
    res.json(result.rows[0]);
  } catch (err) {
    if (err instanceof CheckoutError) return res.status(err.status).json({ error: err.message });
    console.error('Admin order detail error:', err);
    res.status(500).json({ error: 'Failed to fetch order' });
  }
});

// ── PUT /api/admin/orders/:id/status ─────────────────────────────────────────
router.put('/api/admin/orders/:id/status', authenticateAdmin, async (req, res) => {
  let id, canonicalStatus, expectedDelivery, actualDelivery, adminNote;
  let hasCourier, courierName, hasAwb, awbNumber, hasTrackingStatus, trackingStatus, setsTrackingDetails;
  try {
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) ? req.body : {};
    id = positiveId(req.params.id);
    canonicalStatus = normalizeAdminOrderStatus(body.status);
    if (!canonicalStatus) throw new CheckoutError(400, 'Please select a valid order status');
    expectedDelivery = normalizeOptionalDate(body.expected_delivery, 'Expected delivery date');
    actualDelivery = normalizeOptionalDate(body.delivery_date, 'Delivery date');
    if (body.admin_note != null && typeof body.admin_note !== 'string') {
      throw new CheckoutError(400, 'Admin note must be text');
    }
    adminNote = body.admin_note ? body.admin_note : null;
    if (adminNote && adminNote.length > 2000) {
      throw new CheckoutError(400, 'Admin note cannot exceed 2000 characters');
    }
    hasCourier = Object.hasOwn(body, 'courier_name') && body.courier_name !== undefined;
    hasAwb = Object.hasOwn(body, 'awb_number') && body.awb_number !== undefined;
    hasTrackingStatus = Object.hasOwn(body, 'tracking_status') && body.tracking_status !== undefined;
    courierName = hasCourier ? normalizeOptionalShortText(body.courier_name, 'Courier name', 100) : null;
    awbNumber = hasAwb ? normalizeOptionalShortText(body.awb_number, 'AWB / tracking number', 100) : null;
    trackingStatus = hasTrackingStatus ? normalizeOptionalShortText(body.tracking_status, 'Courier tracking status', 100) : null;
    setsTrackingDetails = Boolean(courierName || awbNumber || trackingStatus);
  } catch (err) {
    return res.status(err instanceof CheckoutError ? err.status : 400).json({ error: err.message });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const existing = await client.query('SELECT id FROM orders WHERE id=$1 FOR UPDATE', [id]);
    if (existing.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Order not found' });
    }

    const result = await client.query(`
      UPDATE orders
      SET status=$1,
          expected_delivery=$2,
          delivery_date=$3,
          admin_note=$4,
          estimated_delivery = CASE WHEN shipment_id IS NULL THEN NULL ELSE estimated_delivery END,
          courier_name = CASE WHEN $6 THEN $7 ELSE courier_name END,
          awb_number = CASE WHEN $8 THEN $9 ELSE awb_number END,
          tracking_status = CASE WHEN $10 THEN $11 ELSE tracking_status END,
          tracking_event_at = CASE
            WHEN COALESCE(
              CASE WHEN $6 THEN $7 ELSE courier_name END,
              CASE WHEN $8 THEN $9 ELSE awb_number END,
              CASE WHEN $10 THEN $11 ELSE tracking_status END
            ) IS NULL THEN NULL
            WHEN ($6 AND courier_name IS DISTINCT FROM $7)
              OR ($8 AND awb_number IS DISTINCT FROM $9)
              OR ($10 AND tracking_status IS DISTINCT FROM $11)
              OR ($12 AND status IS DISTINCT FROM $1)
            THEN NOW()
            ELSE tracking_event_at
          END
      WHERE id=$5
        AND (payment_method='cod' OR checkout_key IS NULL OR payment_verified_at IS NOT NULL
          OR (LOWER($1) = 'payment pending' AND NOT $12)
          OR (payment_review IS NOT NULL AND status=$1 AND NOT $12))
        AND (payment_review IS NULL OR (status=$1 AND NOT $12))
        AND (status=$1 OR NOT EXISTS (SELECT 1 FROM shipping_jobs WHERE order_id=orders.id AND state IN ('queued','retry','processing')))
        AND NOT (LOWER($1)='cancelled' AND shipment_id IS NOT NULL)
      RETURNING id, user_id, status, expected_delivery, delivery_date, admin_note,
                courier_name, awb_number, tracking_status, tracking_event_at
    `, [
      canonicalStatus, expectedDelivery, actualDelivery, adminNote, id,
      hasCourier, courierName, hasAwb, awbNumber, hasTrackingStatus, trackingStatus, setsTrackingDetails,
    ]);

    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Order update blocked: unpaid or refund-review orders cannot be dispatched, and active automated shipments cannot be cancelled locally.' });
    }

    const updated = result.rows[0];

    // ── Reverse affiliate commission on cancellation / RTO / courier loss ───
    if (['Cancelled', 'RTO', 'Lost', 'Damaged', 'Destroyed'].includes(canonicalStatus)) {
      await reverseCommission(client, id, `Commission reversed for ${canonicalStatus} Order #${id}`);
    }

    await client.query('COMMIT');
    if (updated.user_id) {
      await deleteCache(CACHE_KEYS.USER_ORDERS(updated.user_id)).catch(() => {});
    }

    res.json({ success: true, order: updated });
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('Admin order status update error:', err);
    res.status(500).json({ error: 'Failed to update order status' });
  } finally {
    if (client) client.release();
  }
});

// ── POST /api/admin/orders/:id/push-shiprocket ────────────────────────────────
router.post('/api/admin/orders/:id/push-shiprocket', authenticateAdmin, async (req, res) => {
  try {
    const job = await approveShipment(positiveId(req.params.id), req.body?.parcel);
    res.status(job.state === 'completed' ? 200 : 202).json({ success: true, state: job.state,
      message: job.state === 'completed' ? 'Pickup is already confirmed.' : 'Shipment queued. Refresh the order to see booking progress.' });
  } catch (err) {
    res.status(err.status || 503).json({ error: (err instanceof ShippingError || err instanceof CheckoutError) ? err.message : 'Unable to queue shipment. Check the saved order and try again.' });
  }
});

router.post('/api/admin/orders/:id/refresh-tracking', authenticateAdmin, async (req, res) => {
  try {
    const id = positiveId(req.params.id);
    const result = await pool.query('SELECT awb_number FROM orders WHERE id=$1', [id]);
    if (!result.rows[0]?.awb_number) return res.status(409).json({ error: 'No AWB has been assigned yet.' });
    const remote = await shiprocket.getTracking(result.rows[0].awb_number);
    const order = await tracking.refresh(id, remote);
    await deleteCache(CACHE_KEYS.USER_ORDERS(order.user_id)).catch(() => {});
    res.json({ success: true, status: order.status, tracking_status: order.tracking_status,
      estimated_delivery: order.estimated_delivery, courier_name: order.courier_name });
  } catch (err) {
    res.status(err.status || 503).json({ error: (err instanceof ShippingError || err instanceof CheckoutError) ? err.message : 'Unable to refresh tracking. Please try again.' });
  }
});

router.post('/api/admin/orders/:id/confirm-cod-collection', authenticateAdmin, async (req, res) => {
  if (req.body?.collected !== true) return res.status(400).json({ error: 'Confirm that COD funds have been collected' });
  try {
    await require('../commissionSecurity').confirmCodCollection(pool, positiveId(req.params.id));
    res.json({ success: true });
  } catch (err) { res.status(err.status || 503).json({ error: err.status ? err.message : 'Unable to confirm collection' }); }
});

module.exports = router;
module.exports.authenticateAdmin = authenticateAdmin;
