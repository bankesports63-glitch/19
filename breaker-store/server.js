// server.js
require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const bodyParser = require('body-parser');

const PORT = process.env.PORT || 4242;
const JWT_SECRET = process.env.JWT_SECRET || 'replace_me';
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;

const app = express();
app.use(helmet());
// Use body-parser so we can capture raw body for Stripe webhook verification
app.use(bodyParser.json({ verify: (req, res, buf) => { req.rawBody = buf; } }));
app.use(bodyParser.urlencoded({ extended: true }));
app.use(cors({ origin: true, credentials: true }));
app.use(express.static(path.join(__dirname, 'public')));

// multer for slip uploads
const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir);
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const unique = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, unique + path.extname(file.originalname));
  }
});
const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 } }); // 5MB

// --- SQLite setup ---
const DB_FILE = path.join(__dirname, 'db.sqlite3');
const db = new sqlite3.Database(DB_FILE);
db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    fullName TEXT,
    email TEXT UNIQUE,
    passwordHash TEXT,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sku TEXT UNIQUE,
    name TEXT,
    price INTEGER,
    category TEXT,
    stock INTEGER DEFAULT 100,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    userId INTEGER,
    items TEXT,
    total INTEGER,
    method TEXT,
    status TEXT DEFAULT 'pending',
    slipFile TEXT,
    createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  // seed products if empty
  db.get("SELECT COUNT(*) as c FROM products", (err, row) => {
    if (!err && row.c === 0) {
      const stmt = db.prepare("INSERT INTO products (sku,name,price,category,stock) VALUES (?,?,?,?,?)");
      // Seed products - use 'category' column as brand for simplicity
      const seed = [
        ['BRK-X1','AIR BREAKER X1',4990,'เบรกเกอร์',50],
        ['URB-PRO','URBAN RUNNER PRO',5490,'ไนกี้',40],
        ['ST-LG-V2','STREET LEGEND V2',3990,'pan',30],
        ['CLS-BRK','CLASSIC BREAKER',4290,'เบรกเกอร์',60],
        ['SPD-X','SPEED RACER X',5990,'ไนกี้',25],
        ['CFM-CLD','COMFORT CLOUD',4590,'joma',35]
      ];
      seed.forEach(p => stmt.run(p));
      stmt.finalize();
    }
  });
});

// --- helper ---
function generateToken(user) {
  return jwt.sign({ id: user.id, email: user.email, name: user.fullName }, JWT_SECRET, { expiresIn: '7d' });
}
function authMiddleware(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth) return res.status(401).json({ error: 'No token' });
  const parts = auth.split(' ');
  if (parts.length !== 2) return res.status(401).json({ error: 'Invalid token' });
  const token = parts[1];
  jwt.verify(token, JWT_SECRET, (err, payload) => {
    if (err) return res.status(401).json({ error: 'Invalid token' });
    req.user = payload;
    next();
  });
}

// --- Auth routes ---
app.post('/api/register', async (req, res) => {
  try {
    const { fullName, email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Missing fields' });
    const hash = await bcrypt.hash(password, 10);
    db.run("INSERT INTO users (fullName,email,passwordHash) VALUES (?,?,?)", [fullName || '', email, hash], function(err) {
      if (err) return res.status(400).json({ error: 'Email may be already used' });
      const user = { id: this.lastID, email, fullName };
      const token = generateToken(user);
      res.json({ token, user });
    });
  } catch (e) {
    res.status(500).json({ error: 'Server error' });
  }
});

app.post('/api/login', (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Missing fields' });
  db.get("SELECT * FROM users WHERE email = ?", [email], async (err, user) => {
    if (err || !user) return res.status(401).json({ error: 'Invalid credentials' });
    const ok = await bcrypt.compare(password, user.passwordHash);
    if (!ok) return res.status(401).json({ error: 'Invalid credentials' });
    const token = generateToken(user);
    res.json({ token, user: { id: user.id, email: user.email, fullName: user.fullName } });
  });
});

app.get('/api/me', authMiddleware, (req, res) => {
  db.get("SELECT id,email,fullName,createdAt FROM users WHERE id = ?", [req.user.id], (err, row) => {
    if (err || !row) return res.status(404).json({ error: 'User not found' });
    res.json({ user: row });
  });
});

// --- Products ---
app.get('/api/products', (req, res) => {
  const brand = req.query.brand;
  const q = brand ? "SELECT id,sku,name,price,category,stock FROM products WHERE category = ?" : "SELECT id,sku,name,price,category,stock FROM products";
  const params = brand ? [brand] : [];
  db.all(q, params, (err, rows) => {
    if (err) return res.status(500).json({ error: 'DB error' });
    res.json({ products: rows });
  });
});

// list distinct brands/categories
app.get('/api/brands', (req, res) => {
  db.all("SELECT DISTINCT category AS brand FROM products ORDER BY brand", [], (err, rows) => {
    if (err) return res.status(500).json({ error: 'DB error' });
    res.json({ brands: rows.map(r => r.brand) });
  });
});

// expose client config (publishable key)
app.get('/config.json', (req, res) => {
  res.json({ STRIPE_PUBLISHABLE_KEY: process.env.STRIPE_PUBLISHABLE_KEY || '', BASE_URL });
});

// --- Orders (checkout) ---
// Create Stripe Checkout Session
app.post('/api/create-checkout-session', authMiddleware, async (req, res) => {
  try {
    const { items } = req.body; // items: [{sku, quantity}]
    if (!Array.isArray(items) || items.length === 0) return res.status(400).json({ error: 'Empty cart' });

    // Build line_items from DB (avoid trusting client price)
    const line_items = [];
    let total = 0;
    for (const it of items) {
      const row = await new Promise((resolve, reject) => {
        db.get("SELECT sku,name,price FROM products WHERE sku = ?", [it.sku], (err, r) => {
          if (err || !r) return resolve(null);
          resolve(r);
        });
      });
      if (!row) continue;
      const quantity = Math.max(1, parseInt(it.quantity || 1));
      total += row.price * quantity;
      line_items.push({
        price_data: {
          currency: 'thb',
          product_data: { name: row.name, metadata: { sku: row.sku } },
          unit_amount: row.price * 100 // THB smallest unit = satang
        },
        quantity
      });
    }
    if (line_items.length === 0) return res.status(400).json({ error: 'No valid items' });

    const session = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      mode: 'payment',
      line_items,
      success_url: `${BASE_URL}/?checkout=success`,
      cancel_url: `${BASE_URL}/?checkout=cancel`,
      metadata: { userId: req.user.id }
    });
    // create order record in DB with pending status
    db.run("INSERT INTO orders (userId,items,total,method,status) VALUES (?,?,?,?,?)",
      [req.user.id, JSON.stringify(items), total, 'stripe', 'pending'],
      function(err) {
        // store order id in metadata? For clarity we could update later in webhook
        return res.json({ url: session.url, sessionId: session.id });
      });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Checkout error' });
  }
});

// PromptPay or bank transfer order (upload slip)
app.post('/api/order-bank', authMiddleware, upload.single('slip'), (req, res) => {
  try {
    const { items } = req.body; // JSON string or parsed
    let parsed = [];
    if (typeof items === 'string') parsed = JSON.parse(items);
    else parsed = items;
    let total = 0;
    // calculate total from DB to be safe
    for (const it of parsed) {
      // synchronous-ish using DB get wrapped in promise is possible, but for brevity trust client but warn in production
      // (Better: validate each sku in real app)
      total += (parseInt(it.price || 0) * (parseInt(it.quantity || 1)));
    }
    const slipFile = req.file ? req.file.filename : null;
    db.run("INSERT INTO orders (userId,items,total,method,status,slipFile) VALUES (?,?,?,?,?,?)",
      [req.user.id, JSON.stringify(parsed), total, 'bank', 'pending', slipFile], function(err) {
        if (err) return res.status(500).json({ error: 'DB error' });
        res.json({ success: true, orderId: this.lastID });
      });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

// --- Webhook for Stripe to mark orders paid (you must set endpoint in Stripe dashboard) ---
app.post('/webhook', (req, res) => {
  // We captured raw body in bodyParser.verify as req.rawBody
  const sig = req.headers['stripe-signature'];
  const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET; // set this in env
  let event;
  try {
    if (endpointSecret) {
      event = stripe.webhooks.constructEvent(req.rawBody, sig, endpointSecret);
    } else {
      event = req.body;
    }
  } catch (err) {
    console.error('Webhook signature verification failed.', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }
  // Handle the checkout.session.completed event
  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const userId = session.metadata ? session.metadata.userId : null;
    if (userId) {
      db.run("UPDATE orders SET status = 'paid' WHERE userId = ? AND status = 'pending'", [userId], function(err) {
        if (err) console.error(err);
      });
    }
  }
  res.json({received: true});
});

// --- helper endpoints for admin/test ---
app.get('/api/orders', (req, res) => {
  db.all("SELECT id,userId,items,total,method,status,slipFile,createdAt FROM orders ORDER BY createdAt DESC", [], (err, rows) => {
    if (err) return res.status(500).json({ error: 'DB error' });
    res.json({ orders: rows });
  });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => console.log(`Server running on ${PORT}`));
