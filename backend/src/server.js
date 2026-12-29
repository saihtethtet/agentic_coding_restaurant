require('dotenv').config();

const crypto = require('node:crypto');
const { promisify } = require('node:util');
const express = require('express');
const cors = require('cors');
const mysql = require('mysql2/promise');

const scrypt = promisify(crypto.scrypt);
const app = express();
const port = Number(process.env.PORT) || 4000;
const taxRate = Number(process.env.TAX_RATE) || 0;
const tokenSecret = process.env.API_TOKEN_SECRET || crypto.randomBytes(32).toString('hex');

app.use(cors());
app.use(express.json({ limit: '1mb' }));

const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'task_mcp_db',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  decimalNumbers: true,
});

const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const isId = (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0;
const text = (value, max = 255) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const optionalText = (value, max = 255) => text(value, max) || null;
const positiveNumber = (value) => Number.isFinite(Number(value)) && Number(value) > 0;
const sendNotFound = (res, resource = 'record') => res.status(404).json({ error: `${resource} not found` });

async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const [encoded, signature] = token.split('.');
  if (!encoded || !signature) return res.status(401).json({ error: 'authentication required' });
  const expected = crypto.createHmac('sha256', tokenSecret).update(encoded).digest('base64url');
  const received = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  if (received.length !== wanted.length || !crypto.timingSafeEqual(received, wanted)) {
    return res.status(401).json({ error: 'invalid or expired session' });
  }
  let payload;
  try { payload = JSON.parse(Buffer.from(encoded, 'base64url').toString()); }
  catch { return res.status(401).json({ error: 'invalid or expired session' }); }
  if (!payload.exp || payload.exp <= Date.now() || !payload.id || !payload.role) {
    return res.status(401).json({ error: 'invalid or expired session' });
  }
  const [rows] = await pool.execute('SELECT id, name, email, role FROM staff WHERE id = ? AND is_active = TRUE', [payload.id]);
  if (!rows.length) return res.status(401).json({ error: 'account is inactive or no longer exists' });
  req.user = rows[0];
  next();
}

function requireRole(...roles) {
  return (req, res, next) => roles.includes(req.user.role)
    ? next()
    : res.status(403).json({ error: 'you do not have permission to perform this action' });
}

function issueToken(user) {
  const payload = Buffer.from(JSON.stringify({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    exp: Date.now() + 12 * 60 * 60 * 1000,
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', tokenSecret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

app.get('/api/health', (req, res) => res.json({ status: 'ok' }));


const loginFailures = new Map();

function recordLoginFailure(key) {
  const windowMs = 15 * 60 * 1000;
  const now = Date.now();
  const current = loginFailures.get(key);
  loginFailures.set(
    key,
    current && now - current.startedAt < windowMs
      ? { count: current.count + 1, startedAt: current.startedAt }
      : { count: 1, startedAt: now },
  );
}

app.post('/api/auth/login', asyncRoute(async (req, res) => {
  const email = text(req.body.email, 190).toLowerCase();
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  if (!email || !password) {
    return res.status(400).json({ error: 'email and password are required' });
  }

  const windowMs = 15 * 60 * 1000;
  const now = Date.now();
  for (const [ip, attempt] of loginFailures) {
    if (now - attempt.startedAt >= windowMs) {
      loginFailures.delete(ip);
    }
  }

  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const attempt = loginFailures.get(key);
  if (attempt && attempt.count >= 10 && now - attempt.startedAt < windowMs) {
    return res.status(429).json({ error: 'too many sign-in attempts; try again in 15 minutes' });
  }

  const [rows] = await pool.execute(
    'SELECT id, name, email, password_hash, role FROM staff WHERE email = ? AND is_active = TRUE',
    [email],
  );
  const user = rows[0];
  if (!user || user.password_hash !== password) {
    recordLoginFailure(key);
    return res.status(401).json({ error: 'email or password is incorrect' });
  }

  loginFailures.delete(key);
  const safeUser = { id: user.id, name: user.name, email: user.email, role: user.role };
  res.json({ token: issueToken(safeUser), user: safeUser });
}));
// const loginFailures = new Map();
// app.post('/api/auth/login', asyncRoute(async (req, res) => {
//   const email = text(req.body.email, 190).toLowerCase();
//   const password = typeof req.body.password === 'string' ? req.body.password : '';
//   if (!email || !password) return res.status(400).json({ error: 'email and password are required' });
//   for (const [ip, attempt] of loginFailures) if (Date.now() - attempt.startedAt >= 15 * 60 * 1000) loginFailures.delete(ip);
//   const key = req.ip || req.socket.remoteAddress || 'unknown';
//   const attempt = loginFailures.get(key);
//   if (attempt && attempt.count >= 10 && Date.now() - attempt.startedAt < 15 * 60 * 1000) {
//     return res.status(429).json({ error: 'too many sign-in attempts; try again in 15 minutes' });
//   }
//   const [rows] = await pool.execute(
//     'SELECT id, name, email, password_hash, role FROM staff WHERE email = ? AND is_active = TRUE',
//     [email],
//   );
//   const user = rows[0];
//   if (!user) {
//     const current = loginFailures.get(key);
//     loginFailures.set(key, current && Date.now() - current.startedAt < 15 * 60 * 1000
//       ? { count: current.count + 1, startedAt: current.startedAt }
//       : { count: 1, startedAt: Date.now() });
//     return res.status(401).json({ error: 'email or password is incorrect' });
//   }
//   const [salt, digest] = user.password_hash.split(':');
//   const check = await scrypt(password, salt, 64);
//   const stored = Buffer.from(digest, 'hex');
//   if (stored.length !== check.length || !crypto.timingSafeEqual(stored, check)) {
//     const current = loginFailures.get(key);
//     loginFailures.set(key, current && Date.now() - current.startedAt < 15 * 60 * 1000
//       ? { count: current.count + 1, startedAt: current.startedAt }
//       : { count: 1, startedAt: Date.now() });
//     return res.status(401).json({ error: 'email or password is incorrect' });
//   }
//   loginFailures.delete(key);
//   const safeUser = { id: user.id, name: user.name, email: user.email, role: user.role };
//   res.json({ token: issueToken(safeUser), user: safeUser });
// }));

app.use('/api', requireAuth);

app.get('/api/auth/me', (req, res) => res.json({ user: req.user }));

// Dashboard and reporting
app.get('/api/dashboard', asyncRoute(async (req, res) => {
  const [[summary]] = await pool.query(`
    SELECT
      (SELECT COUNT(*) FROM cafe_orders WHERE DATE(created_at) = CURDATE() AND status <> 'cancelled') AS orders_today,
      (SELECT COALESCE(SUM(amount), 0) FROM payments WHERE DATE(paid_at) = CURDATE()) AS revenue_today,
      (SELECT COUNT(*) FROM cafe_orders WHERE status IN ('pending', 'preparing', 'ready', 'served')) AS active_orders,
      (SELECT COUNT(*) FROM inventory_items WHERE quantity_on_hand <= reorder_level) AS low_stock_items,
      (SELECT COUNT(*) FROM dining_tables WHERE status = 'occupied') AS occupied_tables,
      (SELECT COUNT(*) FROM dining_tables) AS total_tables
  `);
  const [sales] = await pool.query(`
    SELECT DATE(paid_at) AS date, SUM(amount) AS revenue
    FROM payments WHERE paid_at >= CURDATE() - INTERVAL 6 DAY
    GROUP BY DATE(paid_at) ORDER BY date
  `);
  const [recentOrders] = await pool.query(`
    SELECT o.id, o.order_number, o.order_type, o.status, o.total_amount, o.created_at,
           t.table_number, COALESCE(SUM(p.amount), 0) AS paid_amount
    FROM cafe_orders o LEFT JOIN dining_tables t ON t.id = o.table_id
    LEFT JOIN payments p ON p.order_id = o.id
    GROUP BY o.id ORDER BY o.created_at DESC LIMIT 8
  `);
  res.json({ summary, sales, recentOrders });
}));

app.get('/api/reports/sales', requireRole('owner', 'manager', 'cashier'), asyncRoute(async (req, res) => {
  const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '') ? req.query.from : null;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '') ? req.query.to : null;
  const params = [];
  let where = '';
  if (from) { where += ' AND p.paid_at >= ?'; params.push(`${from} 00:00:00`); }
  if (to) { where += ' AND p.paid_at < DATE_ADD(?, INTERVAL 1 DAY)'; params.push(to); }
  const [daily] = await pool.execute(`
    SELECT DATE(p.paid_at) AS date, COUNT(*) AS transactions, SUM(p.amount) AS revenue
    FROM payments p WHERE 1=1 ${where} GROUP BY DATE(p.paid_at) ORDER BY date DESC LIMIT 90
  `, params);
  const [byMethod] = await pool.execute(`
    SELECT p.method, COUNT(*) AS transactions, SUM(p.amount) AS revenue
    FROM payments p WHERE 1=1 ${where} GROUP BY p.method ORDER BY revenue DESC
  `, params);
  const [topItems] = await pool.execute(`
    SELECT oi.item_name AS name, SUM(oi.quantity) AS quantity, SUM(oi.line_total) AS revenue
    FROM order_items oi JOIN cafe_orders o ON o.id = oi.order_id
    WHERE o.status <> 'cancelled' ${from ? 'AND o.created_at >= ?' : ''} ${to ? 'AND o.created_at < DATE_ADD(?, INTERVAL 1 DAY)' : ''}
    GROUP BY oi.menu_item_id, oi.item_name ORDER BY quantity DESC LIMIT 10
  `, [...(from ? [`${from} 00:00:00`] : []), ...(to ? [to] : [])]);
  res.json({ daily, byMethod, topItems });
}));

app.get('/api/transactions', requireRole('owner', 'manager', 'cashier'), asyncRoute(async (req, res) => {
  const [rows] = await pool.query(`
    SELECT p.id, p.amount, p.method, p.reference, p.paid_at, o.order_number, o.id AS order_id,
           s.name AS staff_name
    FROM payments p JOIN cafe_orders o ON o.id = p.order_id
    LEFT JOIN staff s ON s.id = p.staff_id
    ORDER BY p.paid_at DESC LIMIT 500
  `);
  res.json(rows);
}));

// Menu categories
app.get('/api/categories', asyncRoute(async (req, res) => {
  const [rows] = await pool.query(`
    SELECT c.*, COUNT(m.id) AS item_count FROM menu_categories c
    LEFT JOIN menu_items m ON m.category_id = c.id
    WHERE (? = 1 OR c.is_active = TRUE) GROUP BY c.id ORDER BY c.sort_order, c.name
  `, [req.query.all === 'true' && ['owner', 'manager'].includes(req.user.role) ? 1 : 0]);
  res.json(rows);
}));

app.post('/api/categories', requireRole('owner', 'manager'), asyncRoute(async (req, res) => {
  const name = text(req.body.name, 100);
  if (!name) return res.status(400).json({ error: 'category name is required' });
  const [result] = await pool.execute(
    'INSERT INTO menu_categories (name, description, sort_order) VALUES (?, ?, ?)',
    [name, optionalText(req.body.description, 255), Number(req.body.sort_order) || 0],
  );
  const [rows] = await pool.execute('SELECT * FROM menu_categories WHERE id = ?', [result.insertId]);
  res.status(201).json(rows[0]);
}));

app.patch('/api/categories/:id', requireRole('owner', 'manager'), asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'invalid category id' });
  const fields = [];
  const values = [];
  if (req.body.name !== undefined) { const value = text(req.body.name, 100); if (!value) return res.status(400).json({ error: 'name cannot be empty' }); fields.push('name = ?'); values.push(value); }
  if (req.body.description !== undefined) { fields.push('description = ?'); values.push(optionalText(req.body.description, 255)); }
  if (req.body.sort_order !== undefined) { fields.push('sort_order = ?'); values.push(Math.max(0, Number(req.body.sort_order) || 0)); }
  if (req.body.is_active !== undefined) { fields.push('is_active = ?'); values.push(Boolean(req.body.is_active)); }
  if (!fields.length) return res.status(400).json({ error: 'no category fields to update' });
  values.push(req.params.id);
  const [result] = await pool.execute(`UPDATE menu_categories SET ${fields.join(', ')} WHERE id = ?`, values);
  if (!result.affectedRows) return sendNotFound(res, 'category');
  const [rows] = await pool.execute('SELECT * FROM menu_categories WHERE id = ?', [req.params.id]);
  res.json(rows[0]);
}));

app.delete('/api/categories/:id', requireRole('owner', 'manager'), asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'invalid category id' });
  const [result] = await pool.execute('UPDATE menu_categories SET is_active = FALSE WHERE id = ?', [req.params.id]);
  if (!result.affectedRows) return sendNotFound(res, 'category');
  res.status(204).end();
}));

// Menu items and cafe food/beverages
app.get('/api/menu-items', asyncRoute(async (req, res) => {
  const [rows] = await pool.query(`
    SELECT m.*, c.name AS category_name FROM menu_items m
    JOIN menu_categories c ON c.id = m.category_id
    WHERE (? = 1 OR (m.is_available = TRUE AND c.is_active = TRUE))
    ORDER BY c.sort_order, c.name, m.name
  `, [req.query.all === 'true' && ['owner', 'manager'].includes(req.user.role) ? 1 : 0]);
  res.json(rows);
}));

app.post('/api/menu-items', requireRole('owner', 'manager'), asyncRoute(async (req, res) => {
  const name = text(req.body.name, 150);
  const categoryId = Number(req.body.category_id);
  const price = Number(req.body.price);
  if (!name || !isId(categoryId) || !Number.isFinite(price) || price < 0 || !['food', 'beverage'].includes(req.body.item_type)) {
    return res.status(400).json({ error: 'name, valid category_id, item_type (food/beverage), and non-negative price are required' });
  }
  const [result] = await pool.execute(
    'INSERT INTO menu_items (category_id, name, description, item_type, price) VALUES (?, ?, ?, ?, ?)',
    [categoryId, name, optionalText(req.body.description, 500), req.body.item_type, price],
  );
  const [rows] = await pool.execute('SELECT * FROM menu_items WHERE id = ?', [result.insertId]);
  res.status(201).json(rows[0]);
}));

app.patch('/api/menu-items/:id', requireRole('owner', 'manager'), asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'invalid menu item id' });
  const fields = [];
  const values = [];
  const textFields = [['name', 150], ['description', 500]];
  for (const [field, max] of textFields) if (req.body[field] !== undefined) {
    const value = field === 'description' ? optionalText(req.body[field], max) : text(req.body[field], max);
    if (field === 'name' && !value) return res.status(400).json({ error: 'name cannot be empty' });
    fields.push(`${field} = ?`); values.push(value);
  }
  for (const field of ['category_id', 'price', 'item_type', 'is_available']) if (req.body[field] !== undefined) {
    const value = field === 'is_available' ? Boolean(req.body[field]) : req.body[field];
    if (field === 'category_id' && !isId(value)) return res.status(400).json({ error: 'invalid category_id' });
    if (field === 'price' && (!Number.isFinite(Number(value)) || Number(value) < 0)) return res.status(400).json({ error: 'price must be non-negative' });
    if (field === 'item_type' && !['food', 'beverage'].includes(value)) return res.status(400).json({ error: 'item_type must be food or beverage' });
    fields.push(`${field} = ?`); values.push(value);
  }
  if (!fields.length) return res.status(400).json({ error: 'no menu item fields to update' });
  values.push(req.params.id);
  const [result] = await pool.execute(`UPDATE menu_items SET ${fields.join(', ')} WHERE id = ?`, values);
  if (!result.affectedRows) return sendNotFound(res, 'menu item');
  const [rows] = await pool.execute('SELECT * FROM menu_items WHERE id = ?', [req.params.id]);
  res.json(rows[0]);
}));

app.delete('/api/menu-items/:id', requireRole('owner', 'manager'), asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'invalid menu item id' });
  const [result] = await pool.execute('UPDATE menu_items SET is_available = FALSE WHERE id = ?', [req.params.id]);
  if (!result.affectedRows) return sendNotFound(res, 'menu item');
  res.status(204).end();
}));

// Dining tables
app.get('/api/tables', asyncRoute(async (req, res) => {
  const [rows] = await pool.query(`
    SELECT t.*, COUNT(o.id) AS active_orders FROM dining_tables t
    LEFT JOIN cafe_orders o ON o.table_id = t.id AND o.status IN ('pending','preparing','ready','served')
    GROUP BY t.id ORDER BY t.table_number
  `);
  res.json(rows);
}));

app.post('/api/tables', requireRole('owner', 'manager'), asyncRoute(async (req, res) => {
  const tableNumber = text(req.body.table_number, 20);
  const capacity = Number(req.body.capacity || 2);
  if (!tableNumber || !Number.isInteger(capacity) || capacity < 1 || capacity > 50) return res.status(400).json({ error: 'table_number and capacity from 1 to 50 are required' });
  const [result] = await pool.execute('INSERT INTO dining_tables (table_number, capacity, notes) VALUES (?, ?, ?)', [tableNumber, capacity, optionalText(req.body.notes, 255)]);
  const [rows] = await pool.execute('SELECT * FROM dining_tables WHERE id = ?', [result.insertId]);
  res.status(201).json(rows[0]);
}));

app.patch('/api/tables/:id', asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'invalid table id' });
  const fields = [];
  const values = [];
  if (req.body.status !== undefined) {
    if (!['available', 'occupied', 'reserved', 'maintenance'].includes(req.body.status)) return res.status(400).json({ error: 'invalid table status' });
    fields.push('status = ?'); values.push(req.body.status);
  }
  if (req.body.table_number !== undefined) { const number = text(req.body.table_number, 20); if (!number) return res.status(400).json({ error: 'table_number cannot be empty' }); fields.push('table_number = ?'); values.push(number); }
  if (req.body.capacity !== undefined) { const capacity = Number(req.body.capacity); if (!Number.isInteger(capacity) || capacity < 1 || capacity > 50) return res.status(400).json({ error: 'capacity must be from 1 to 50' }); fields.push('capacity = ?'); values.push(capacity); }
  if (req.body.notes !== undefined) { fields.push('notes = ?'); values.push(optionalText(req.body.notes, 255)); }
  if (!fields.length) return res.status(400).json({ error: 'no table fields to update' });
  if (req.body.status !== undefined && req.body.status !== 'occupied') {
    const [[active]] = await pool.execute("SELECT COUNT(*) AS count FROM cafe_orders WHERE table_id = ? AND status IN ('pending','preparing','ready','served')", [req.params.id]);
    if (Number(active.count) > 0) return res.status(409).json({ error: 'table has an active order and cannot be made available or reserved' });
  }
  values.push(req.params.id);
  const [result] = await pool.execute(`UPDATE dining_tables SET ${fields.join(', ')} WHERE id = ?`, values);
  if (!result.affectedRows) return sendNotFound(res, 'table');
  const [rows] = await pool.execute('SELECT * FROM dining_tables WHERE id = ?', [req.params.id]);
  res.json(rows[0]);
}));

app.delete('/api/tables/:id', requireRole('owner', 'manager'), asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'invalid table id' });
  try {
    const [result] = await pool.execute('DELETE FROM dining_tables WHERE id = ? AND status = \'available\'', [req.params.id]);
    if (!result.affectedRows) return res.status(409).json({ error: 'table is unavailable or does not exist' });
    res.status(204).end();
  } catch (error) { if (error.code === 'ER_ROW_IS_REFERENCED_2') return res.status(409).json({ error: 'table has order history and cannot be deleted' }); throw error; }
}));

// Customers
app.get('/api/customers', asyncRoute(async (req, res) => {
  const [rows] = await pool.query(`
    SELECT c.*, COUNT(o.id) AS order_count, COALESCE(SUM(o.total_amount), 0) AS lifetime_value
    FROM customers c LEFT JOIN cafe_orders o ON o.customer_id = c.id AND o.status <> 'cancelled'
    GROUP BY c.id ORDER BY c.created_at DESC
  `);
  res.json(rows);
}));

app.post('/api/customers', asyncRoute(async (req, res) => {
  const name = text(req.body.name, 150);
  if (!name) return res.status(400).json({ error: 'customer name is required' });
  const [result] = await pool.execute('INSERT INTO customers (name, phone, email, notes) VALUES (?, ?, ?, ?)', [name, optionalText(req.body.phone, 32), optionalText(req.body.email, 190)?.toLowerCase() || null, optionalText(req.body.notes, 500)]);
  const [rows] = await pool.execute('SELECT * FROM customers WHERE id = ?', [result.insertId]);
  res.status(201).json(rows[0]);
}));

app.patch('/api/customers/:id', asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'invalid customer id' });
  const fields = [];
  const values = [];
  for (const [field, max] of [['name', 150], ['phone', 32], ['email', 190], ['notes', 500]]) if (req.body[field] !== undefined) {
    const value = optionalText(req.body[field], max);
    if (field === 'name' && !value) return res.status(400).json({ error: 'name cannot be empty' });
    fields.push(`${field} = ?`); values.push(field === 'email' && value ? value.toLowerCase() : value);
  }
  if (!fields.length) return res.status(400).json({ error: 'no customer fields to update' });
  values.push(req.params.id);
  const [result] = await pool.execute(`UPDATE customers SET ${fields.join(', ')} WHERE id = ?`, values);
  if (!result.affectedRows) return sendNotFound(res, 'customer');
  const [rows] = await pool.execute('SELECT * FROM customers WHERE id = ?', [req.params.id]);
  res.json(rows[0]);
}));

app.delete('/api/customers/:id', asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'invalid customer id' });
  const [result] = await pool.execute('DELETE FROM customers WHERE id = ?', [req.params.id]);
  if (!result.affectedRows) return sendNotFound(res, 'customer');
  res.status(204).end();
}));

// Orders, kitchen tracking, billing and payments
app.get('/api/orders', asyncRoute(async (req, res) => {
  const status = ['pending', 'preparing', 'ready', 'served', 'completed', 'cancelled'].includes(req.query.status) ? req.query.status : null;
  const [rows] = await pool.execute(`
    SELECT o.*, t.table_number, c.name AS customer_name, s.name AS staff_name,
      COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.order_id = o.id), 0) AS paid_amount,
      COALESCE((SELECT JSON_ARRAYAGG(JSON_OBJECT('id', oi.id, 'menu_item_id', oi.menu_item_id, 'name', oi.item_name, 'quantity', oi.quantity, 'unit_price', oi.unit_price, 'line_total', oi.line_total, 'notes', oi.notes)) FROM order_items oi WHERE oi.order_id = o.id), JSON_ARRAY()) AS items
    FROM cafe_orders o LEFT JOIN dining_tables t ON t.id = o.table_id
    LEFT JOIN customers c ON c.id = o.customer_id LEFT JOIN staff s ON s.id = o.staff_id
    WHERE (? IS NULL OR o.status = ?) ORDER BY o.created_at DESC LIMIT 200
  `, [status, status]);
  res.json(rows);
}));

app.get('/api/orders/:id', asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'invalid order id' });
  const [rows] = await pool.execute(`
    SELECT o.*, t.table_number, c.name AS customer_name,
      COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.order_id = o.id), 0) AS paid_amount,
      COALESCE((SELECT JSON_ARRAYAGG(JSON_OBJECT('id', oi.id, 'menu_item_id', oi.menu_item_id, 'name', oi.item_name, 'quantity', oi.quantity, 'unit_price', oi.unit_price, 'line_total', oi.line_total, 'notes', oi.notes)) FROM order_items oi WHERE oi.order_id = o.id), JSON_ARRAY()) AS items
    FROM cafe_orders o LEFT JOIN dining_tables t ON t.id = o.table_id LEFT JOIN customers c ON c.id = o.customer_id WHERE o.id = ?
  `, [req.params.id]);
  if (!rows.length) return sendNotFound(res, 'order');
  res.json(rows[0]);
}));

app.post('/api/orders', asyncRoute(async (req, res) => {
  const { order_type = 'dine_in', items } = req.body;
  const tableId = req.body.table_id == null ? null : Number(req.body.table_id);
  const customerId = req.body.customer_id == null ? null : Number(req.body.customer_id);
  if (!['dine_in', 'takeaway'].includes(order_type) || !Array.isArray(items) || items.length === 0 || items.length > 50) return res.status(400).json({ error: 'order_type and 1 to 50 items are required' });
  if (order_type === 'dine_in' && !isId(tableId)) return res.status(400).json({ error: 'a valid table_id is required for dine-in orders' });
  if (customerId !== null && !isId(customerId)) return res.status(400).json({ error: 'invalid customer_id' });
  const normalized = new Map();
  for (const item of items) {
    const id = Number(item.menu_item_id);
    const quantity = Number(item.quantity);
    if (!isId(id) || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) return res.status(400).json({ error: 'each item needs a valid menu_item_id and quantity from 1 to 99' });
    normalized.set(id, (normalized.get(id) || 0) + quantity);
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    if (tableId) {
      const [tables] = await connection.execute('SELECT id, status FROM dining_tables WHERE id = ? FOR UPDATE', [tableId]);
      if (!tables.length) { await connection.rollback(); return res.status(400).json({ error: 'table not found' }); }
      if (!['available', 'occupied'].includes(tables[0].status)) { await connection.rollback(); return res.status(409).json({ error: 'table is not available' }); }
    }
    if (customerId) {
      const [customers] = await connection.execute('SELECT id FROM customers WHERE id = ?', [customerId]);
      if (!customers.length) { await connection.rollback(); return res.status(400).json({ error: 'customer not found' }); }
    }
    const ids = [...normalized.keys()];
    const [menu] = await connection.query(`SELECT id, name, price FROM menu_items WHERE is_available = TRUE AND id IN (${ids.map(() => '?').join(',')})`, ids);
    if (menu.length !== ids.length) { await connection.rollback(); return res.status(400).json({ error: 'one or more menu items are unavailable' }); }
    const menuById = new Map(menu.map((item) => [item.id, item]));
    const lineItems = ids.map((id) => {
      const item = menuById.get(id); const quantity = normalized.get(id);
      return { ...item, quantity, total: Number((item.price * quantity).toFixed(2)) };
    });
    const subtotal = Number(lineItems.reduce((sum, item) => sum + item.total, 0).toFixed(2));
    const taxAmount = Number((subtotal * taxRate).toFixed(2));
    const total = Number((subtotal + taxAmount).toFixed(2));
    const orderNumber = `CF-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const [created] = await connection.execute(`INSERT INTO cafe_orders (order_number, order_type, table_id, customer_id, staff_id, subtotal, tax_amount, total_amount, notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [orderNumber, order_type, tableId, customerId, req.user.id, subtotal, taxAmount, total, optionalText(req.body.notes, 500)]);
    for (const item of lineItems) await connection.execute(`INSERT INTO order_items (order_id, menu_item_id, item_name, quantity, unit_price, line_total)
      VALUES (?, ?, ?, ?, ?, ?)`, [created.insertId, item.id, item.name, item.quantity, item.price, item.total]);
    if (tableId) await connection.execute("UPDATE dining_tables SET status = 'occupied' WHERE id = ?", [tableId]);
    await connection.commit();
    const [rows] = await pool.execute('SELECT * FROM cafe_orders WHERE id = ?', [created.insertId]);
    res.status(201).json({ ...rows[0], items: lineItems.map(({ id, name, price, quantity, total }) => ({ menu_item_id: id, name, unit_price: price, quantity, line_total: total })) });
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}));

app.patch('/api/orders/:id/status', asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'invalid order id' });
  const status = req.body.status;
  const allowed = ['pending', 'preparing', 'ready', 'served', 'completed', 'cancelled'];
  if (!allowed.includes(status)) return res.status(400).json({ error: 'invalid order status' });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [orders] = await connection.execute('SELECT * FROM cafe_orders WHERE id = ? FOR UPDATE', [req.params.id]);
    if (!orders.length) { await connection.rollback(); return sendNotFound(res, 'order'); }
    const order = orders[0];
    const transitions = { pending: ['preparing', 'cancelled'], preparing: ['ready', 'cancelled'], ready: ['served', 'completed', 'cancelled'], served: ['completed'], completed: [], cancelled: [] };
    if (status !== order.status && !transitions[order.status].includes(status)) { await connection.rollback(); return res.status(409).json({ error: `cannot change order from ${order.status} to ${status}` }); }
    if (status === 'completed') {
      const [[paid]] = await connection.execute('SELECT COALESCE(SUM(amount), 0) AS amount FROM payments WHERE order_id = ?', [order.id]);
      if (Number(paid.amount) + 0.001 < Number(order.total_amount)) { await connection.rollback(); return res.status(409).json({ error: 'order must be paid in full before completion' }); }
    }
    await connection.execute('UPDATE cafe_orders SET status = ? WHERE id = ?', [status, order.id]);
    if (order.table_id && ['completed', 'cancelled'].includes(status)) {
      const [[active]] = await connection.execute("SELECT COUNT(*) AS count FROM cafe_orders WHERE table_id = ? AND status IN ('pending','preparing','ready','served')", [order.table_id]);
      if (Number(active.count) === 0) await connection.execute("UPDATE dining_tables SET status = 'available' WHERE id = ?", [order.table_id]);
    }
    await connection.commit();
    const [updated] = await pool.execute('SELECT * FROM cafe_orders WHERE id = ?', [order.id]);
    res.json(updated[0]);
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}));

app.post('/api/orders/:id/payments', asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'invalid order id' });
  const amount = Number(req.body.amount);
  const method = req.body.method;
  if (!positiveNumber(amount) || !['cash', 'card', 'mobile'].includes(method)) return res.status(400).json({ error: 'positive amount and payment method (cash/card/mobile) are required' });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [orders] = await connection.execute('SELECT * FROM cafe_orders WHERE id = ? FOR UPDATE', [req.params.id]);
    if (!orders.length) { await connection.rollback(); return sendNotFound(res, 'order'); }
    const order = orders[0];
    if (order.status === 'cancelled') { await connection.rollback(); return res.status(409).json({ error: 'cancelled orders cannot be paid' }); }
    const [[paid]] = await connection.execute('SELECT COALESCE(SUM(amount), 0) AS amount FROM payments WHERE order_id = ?', [order.id]);
    const balance = Number((Number(order.total_amount) - Number(paid.amount)).toFixed(2));
    if (amount > balance + 0.001) { await connection.rollback(); return res.status(400).json({ error: `payment exceeds balance due of ${balance.toFixed(2)}` }); }
    const [created] = await connection.execute('INSERT INTO payments (order_id, staff_id, amount, method, reference) VALUES (?, ?, ?, ?, ?)', [order.id, req.user.id, amount, method, optionalText(req.body.reference, 100)]);
    const due = Number((balance - amount).toFixed(2));
    if (due <= 0.001 && order.status === 'served') {
      await connection.execute("UPDATE cafe_orders SET status = 'completed' WHERE id = ?", [order.id]);
      if (order.table_id) {
        const [[active]] = await connection.execute("SELECT COUNT(*) AS count FROM cafe_orders WHERE table_id = ? AND status IN ('pending','preparing','ready','served')", [order.table_id]);
        if (Number(active.count) === 0) await connection.execute("UPDATE dining_tables SET status = 'available' WHERE id = ?", [order.table_id]);
      }
    }
    await connection.commit();
    const [rows] = await pool.execute('SELECT * FROM payments WHERE id = ?', [created.insertId]);
    res.status(201).json({ payment: rows[0], paid_amount: Number((Number(paid.amount) + amount).toFixed(2)), balance_due: due });
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}));

// Staff and role administration
app.get('/api/staff', requireRole('owner', 'manager'), asyncRoute(async (req, res) => {
  const [rows] = await pool.query(`SELECT s.id, s.name, s.email, s.role, s.is_active, s.created_at,
    (SELECT COUNT(*) FROM cafe_orders o WHERE o.staff_id = s.id) AS orders_handled,
    (SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.staff_id = s.id) AS sales_collected
    FROM staff s ORDER BY s.name`);
  res.json(rows);
}));

app.post('/api/staff', requireRole('owner'), asyncRoute(async (req, res) => {
  const name = text(req.body.name, 120);
  const email = text(req.body.email, 190).toLowerCase();
  const password = typeof req.body.password === 'string' ? req.body.password : '';
  const role = req.body.role;
  if (!name || !email.includes('@') || password.length < 8 || !['owner', 'manager', 'barista', 'cashier'].includes(role)) return res.status(400).json({ error: 'valid name, email, role, and password of at least 8 characters are required' });
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = await scrypt(password, salt, 64);
  const [result] = await pool.execute('INSERT INTO staff (name, email, password_hash, role) VALUES (?, ?, ?, ?)', [name, email, `${salt}:${hash.toString('hex')}`, role]);
  const [rows] = await pool.execute('SELECT id, name, email, role, is_active, created_at FROM staff WHERE id = ?', [result.insertId]);
  res.status(201).json(rows[0]);
}));

app.patch('/api/staff/:id', requireRole('owner'), asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'invalid staff id' });
  const [existingRows] = await pool.execute('SELECT role FROM staff WHERE id = ?', [req.params.id]);
  if (!existingRows.length) return sendNotFound(res, 'staff member');
  const losesOwnerRole = existingRows[0].role === 'owner' &&
    ((req.body.is_active === false) || (req.body.role !== undefined && req.body.role !== 'owner'));
  if (losesOwnerRole) {
    const [[owners]] = await pool.query("SELECT COUNT(*) AS count FROM staff WHERE role = 'owner' AND is_active = TRUE");
    if (Number(owners.count) <= 1) return res.status(409).json({ error: 'the cafe must retain at least one active owner' });
  }
  const fields = []; const values = [];
  if (req.body.name !== undefined) { const name = text(req.body.name, 120); if (!name) return res.status(400).json({ error: 'name cannot be empty' }); fields.push('name = ?'); values.push(name); }
  if (req.body.role !== undefined) { if (!['owner', 'manager', 'barista', 'cashier'].includes(req.body.role)) return res.status(400).json({ error: 'invalid role' }); fields.push('role = ?'); values.push(req.body.role); }
  if (req.body.is_active !== undefined) { if (Number(req.params.id) === req.user.id && !req.body.is_active) return res.status(400).json({ error: 'you cannot deactivate your own account' }); fields.push('is_active = ?'); values.push(Boolean(req.body.is_active)); }
  if (req.body.password !== undefined) {
    if (typeof req.body.password !== 'string' || req.body.password.length < 8) return res.status(400).json({ error: 'password must contain at least 8 characters' });
    const salt = crypto.randomBytes(16).toString('hex'); const hash = await scrypt(req.body.password, salt, 64);
    fields.push('password_hash = ?'); values.push(`${salt}:${hash.toString('hex')}`);
  }
  if (!fields.length) return res.status(400).json({ error: 'no staff fields to update' });
  values.push(req.params.id);
  const [result] = await pool.execute(`UPDATE staff SET ${fields.join(', ')} WHERE id = ?`, values);
  if (!result.affectedRows) return sendNotFound(res, 'staff member');
  const [rows] = await pool.execute('SELECT id, name, email, role, is_active, created_at FROM staff WHERE id = ?', [req.params.id]);
  res.json(rows[0]);
}));

// Supplier and stock control
app.get('/api/suppliers', requireRole('owner', 'manager'), asyncRoute(async (req, res) => {
  const [rows] = await pool.query(`SELECT s.*, COUNT(i.id) AS inventory_items FROM suppliers s LEFT JOIN inventory_items i ON i.supplier_id = s.id GROUP BY s.id ORDER BY s.name`);
  res.json(rows);
}));

app.post('/api/suppliers', requireRole('owner', 'manager'), asyncRoute(async (req, res) => {
  const name = text(req.body.name, 150);
  if (!name) return res.status(400).json({ error: 'supplier name is required' });
  const [result] = await pool.execute('INSERT INTO suppliers (name, contact_name, phone, email, address) VALUES (?, ?, ?, ?, ?)', [name, optionalText(req.body.contact_name, 120), optionalText(req.body.phone, 32), optionalText(req.body.email, 190)?.toLowerCase() || null, optionalText(req.body.address, 500)]);
  const [rows] = await pool.execute('SELECT * FROM suppliers WHERE id = ?', [result.insertId]);
  res.status(201).json(rows[0]);
}));

app.patch('/api/suppliers/:id', requireRole('owner', 'manager'), asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'invalid supplier id' });
  const fields = []; const values = [];
  for (const [field, max] of [['name', 150], ['contact_name', 120], ['phone', 32], ['email', 190], ['address', 500]]) if (req.body[field] !== undefined) {
    const value = optionalText(req.body[field], max);
    if (field === 'name' && !value) return res.status(400).json({ error: 'name cannot be empty' });
    fields.push(`${field} = ?`); values.push(field === 'email' && value ? value.toLowerCase() : value);
  }
  if (req.body.is_active !== undefined) { fields.push('is_active = ?'); values.push(Boolean(req.body.is_active)); }
  if (!fields.length) return res.status(400).json({ error: 'no supplier fields to update' });
  values.push(req.params.id);
  const [result] = await pool.execute(`UPDATE suppliers SET ${fields.join(', ')} WHERE id = ?`, values);
  if (!result.affectedRows) return sendNotFound(res, 'supplier');
  const [rows] = await pool.execute('SELECT * FROM suppliers WHERE id = ?', [req.params.id]);
  res.json(rows[0]);
}));

app.delete('/api/suppliers/:id', requireRole('owner', 'manager'), asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'invalid supplier id' });
  const [result] = await pool.execute('UPDATE suppliers SET is_active = FALSE WHERE id = ?', [req.params.id]);
  if (!result.affectedRows) return sendNotFound(res, 'supplier');
  res.status(204).end();
}));

app.get('/api/inventory', requireRole('owner', 'manager'), asyncRoute(async (req, res) => {
  const [rows] = await pool.query(`SELECT i.*, s.name AS supplier_name, (i.quantity_on_hand <= i.reorder_level) AS is_low_stock
    FROM inventory_items i LEFT JOIN suppliers s ON s.id = i.supplier_id ORDER BY is_low_stock DESC, i.name`);
  res.json(rows);
}));

app.post('/api/inventory', requireRole('owner', 'manager'), asyncRoute(async (req, res) => {
  const name = text(req.body.name, 150); const unit = text(req.body.unit, 24);
  const quantity = Number(req.body.quantity_on_hand || 0); const reorder = Number(req.body.reorder_level || 0); const cost = Number(req.body.unit_cost || 0);
  const supplierId = req.body.supplier_id == null ? null : Number(req.body.supplier_id);
  if (!name || !unit || !Number.isFinite(quantity) || quantity < 0 || !Number.isFinite(reorder) || reorder < 0 || !Number.isFinite(cost) || cost < 0 || (supplierId !== null && !isId(supplierId))) return res.status(400).json({ error: 'name, unit, valid stock levels and non-negative unit_cost are required' });
  const [result] = await pool.execute('INSERT INTO inventory_items (supplier_id, name, unit, quantity_on_hand, reorder_level, unit_cost) VALUES (?, ?, ?, ?, ?, ?)', [supplierId, name, unit, quantity, reorder, cost]);
  if (quantity > 0) await pool.execute("INSERT INTO stock_movements (inventory_item_id, staff_id, movement_type, quantity, note) VALUES (?, ?, 'received', ?, 'Opening stock')", [result.insertId, req.user.id, quantity]);
  const [rows] = await pool.execute('SELECT * FROM inventory_items WHERE id = ?', [result.insertId]);
  res.status(201).json(rows[0]);
}));

app.patch('/api/inventory/:id', requireRole('owner', 'manager'), asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'invalid inventory id' });
  const fields = []; const values = [];
  for (const [field, max] of [['name', 150], ['unit', 24]]) if (req.body[field] !== undefined) { const value = text(req.body[field], max); if (!value) return res.status(400).json({ error: `${field} cannot be empty` }); fields.push(`${field} = ?`); values.push(value); }
  for (const field of ['supplier_id', 'reorder_level', 'unit_cost']) if (req.body[field] !== undefined) {
    const value = req.body[field] === null && field === 'supplier_id' ? null : Number(req.body[field]);
    if (field === 'supplier_id' && value !== null && !isId(value)) return res.status(400).json({ error: 'invalid supplier_id' });
    if (field !== 'supplier_id' && (!Number.isFinite(value) || value < 0)) return res.status(400).json({ error: `${field} must be non-negative` });
    fields.push(`${field} = ?`); values.push(value);
  }
  if (!fields.length) return res.status(400).json({ error: 'no inventory fields to update' });
  values.push(req.params.id);
  const [result] = await pool.execute(`UPDATE inventory_items SET ${fields.join(', ')} WHERE id = ?`, values);
  if (!result.affectedRows) return sendNotFound(res, 'inventory item');
  const [rows] = await pool.execute('SELECT * FROM inventory_items WHERE id = ?', [req.params.id]);
  res.json(rows[0]);
}));

app.post('/api/inventory/:id/movements', requireRole('owner', 'manager', 'barista'), asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'invalid inventory id' });
  const type = req.body.movement_type; const quantity = Number(req.body.quantity);
  if (!['received', 'used', 'adjustment'].includes(type) || !positiveNumber(quantity)) return res.status(400).json({ error: 'movement_type and positive quantity are required' });
  const delta = type === 'received' ? quantity : type === 'used' ? -quantity : Number(req.body.direction) * quantity;
  if (!Number.isFinite(delta) || delta === 0) return res.status(400).json({ error: 'adjustments require direction of 1 or -1' });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [items] = await connection.execute('SELECT quantity_on_hand FROM inventory_items WHERE id = ? FOR UPDATE', [req.params.id]);
    if (!items.length) { await connection.rollback(); return sendNotFound(res, 'inventory item'); }
    const next = Number(items[0].quantity_on_hand) + delta;
    if (next < 0) { await connection.rollback(); return res.status(409).json({ error: 'stock cannot go below zero' }); }
    await connection.execute('UPDATE inventory_items SET quantity_on_hand = ? WHERE id = ?', [next, req.params.id]);
    const [created] = await connection.execute('INSERT INTO stock_movements (inventory_item_id, staff_id, movement_type, quantity, note) VALUES (?, ?, ?, ?, ?)', [req.params.id, req.user.id, type, delta, optionalText(req.body.note, 255)]);
    await connection.commit();
    const [rows] = await pool.execute('SELECT * FROM stock_movements WHERE id = ?', [created.insertId]);
    res.status(201).json({ ...rows[0], quantity_on_hand: next });
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}));

app.get('/api/inventory/:id/movements', requireRole('owner', 'manager'), asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'invalid inventory id' });
  const [rows] = await pool.execute(`SELECT m.*, s.name AS staff_name FROM stock_movements m LEFT JOIN staff s ON s.id = m.staff_id WHERE m.inventory_item_id = ? ORDER BY m.created_at DESC LIMIT 200`, [req.params.id]);
  res.json(rows);
}));

app.use('/api', (req, res) => res.status(404).json({ error: 'API route not found' }));

app.use((error, req, res, next) => {
  console.error(error);
  if (error.type === 'entity.too.large') return res.status(413).json({ error: 'request body is too large' });
  if (error instanceof SyntaxError && 'body' in error) return res.status(400).json({ error: 'request body must contain valid JSON' });
  if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'a record with that unique value already exists' });
  if (error.code === 'ER_NO_REFERENCED_ROW_2') return res.status(400).json({ error: 'a related record does not exist' });
  if (error.code === 'ER_ROW_IS_REFERENCED_2') return res.status(409).json({ error: 'record is referenced by existing business history' });
  res.status(500).json({ error: 'internal server error' });
});

let server;
async function startServer() {
  if (process.env.BOOTSTRAP_ADMIN_EMAIL && process.env.BOOTSTRAP_ADMIN_PASSWORD) {
    if (process.env.BOOTSTRAP_ADMIN_PASSWORD.length < 8 || !process.env.BOOTSTRAP_ADMIN_EMAIL.includes('@')) {
      throw new Error('BOOTSTRAP_ADMIN_EMAIL must be valid and BOOTSTRAP_ADMIN_PASSWORD must be at least 8 characters.');
    }
    const [[{ count }]] = await pool.query('SELECT COUNT(*) AS count FROM staff');
    if (Number(count) === 0) {
      const name = text(process.env.BOOTSTRAP_ADMIN_NAME || 'Cafe Owner', 120);
      const email = text(process.env.BOOTSTRAP_ADMIN_EMAIL, 190).toLowerCase();
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = await scrypt(process.env.BOOTSTRAP_ADMIN_PASSWORD, salt, 64);
      await pool.execute('INSERT INTO staff (name, email, password_hash, role) VALUES (?, ?, ?, \'owner\')', [name, email, `${salt}:${hash.toString('hex')}`]);
      console.log(`Created initial owner account for ${email}`);
    }
  }
  server = app.listen(port, () => {
    console.log(`Cafe management API listening on port ${port}`);
    if (!process.env.API_TOKEN_SECRET) console.warn('API_TOKEN_SECRET is unset; sessions will be invalidated when the server restarts.');
  });
}
startServer().catch((error) => {
  console.error('Could not start cafe API:', error);
  process.exit(1);
});

async function shutdown() {
  if (server) server.close(async () => { await pool.end(); process.exit(0); });
  else { await pool.end(); process.exit(0); }
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
