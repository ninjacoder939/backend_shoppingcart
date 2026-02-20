const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const axios = require('axios');
const app = express();
const PORT = 5000;
const JWT_SECRET = 'ThisIsMySecretPleaseDontTellAnyoneILoveYouAll'; // Change this to a strong secret
const Razorpay = require('razorpay');
const crypto = require('crypto');

// Public test keys (from Razorpay docs & examples – safe for localhost)
const RAZORPAY_KEY_ID = "rzp_test_1DP5mmOlF5G5ag";   // public demo key ID
const RAZORPAY_KEY_SECRET = "this_is_a_secret_key_dont_use_in_production"; // dummy secret


const rzp = new Razorpay({
  key_id: RAZORPAY_KEY_ID,
  key_secret: RAZORPAY_KEY_SECRET,
});


const REDIRECT_URL = 'http://localhost:5173/payment-callback'; // Frontend callback page (adjust port if needed)
const db = new sqlite3.Database('./database.db');

app.use(express.json());
app.use(cors({ origin: 'http://localhost:5173' })); // Allow frontend origin

// Create tables
db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE, password TEXT)`);
  db.run(`CREATE TABLE IF NOT EXISTS products (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, price REAL, description TEXT)`);
  db.run(`CREATE TABLE IF NOT EXISTS carts (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, product_id INTEGER, quantity INTEGER)`);
  db.run(`CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, merchant_order_id TEXT, amount REAL, order_status TEXT DEFAULT 'PENDING', shipping_status TEXT DEFAULT 'Processing', shipping_address TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)`);
  db.run(`CREATE TABLE IF NOT EXISTS order_items (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER, product_id INTEGER, quantity INTEGER, price REAL)`);
  db.run(`CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER,
    razorpay_payment_id TEXT,
    razorpay_order_id TEXT,
    status TEXT,                 -- SUCCESS, FAILED, REFUNDED, etc.
    amount REAL,
    gateway_response TEXT,       -- JSON of full payload
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (order_id) REFERENCES orders(id)
  )`);

  // Insert sample products (run once or use DB browser)
  db.get("SELECT COUNT(*) as count FROM products", (err, row) => {
    if (row.count === 0) {
      db.run("INSERT INTO products (name, price, description) VALUES ('Product 1', 100.0, 'Description 1')");
      db.run("INSERT INTO products (name, price, description) VALUES ('Product 2', 200.0, 'Description 2')");
      db.run("INSERT INTO products (name, price, description) VALUES ('Product 3', 300.0, 'Description 3')");
    }
  });
});

// Middleware to verify JWT
const authenticate = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ message: 'No token' });
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.userId = decoded.userId;
    next();
  } catch (err) {
    res.status(401).json({ message: 'Invalid token' });
  }
};

/*
// Helper to get PhonePe access token
async function getPhonePeToken() {
      try{
          const auth = Buffer.from(`${PHONEPE_CLIENT_ID}:${PHONEPE_CLIENT_SECRET}`).toString('base64');
          const response = await axios.post(`${BASE_URL.replace('pg-sandbox', 'pg-sandbox/v1')}/oauth/token`, 'grant_type=client_credentials', {
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              'Authorization': `Basic ${auth}`,
              'x-client-version': CLIENT_VERSION,  // ← add this header if missing
            },
          });
          return response.data.access_token;
      }catch(err){
          console.error("PhonePe Auth Error:", err.response?.data || err.message);
          throw new Error('Failed to authenticate with PhonePe');
      }
}
*/

async function getPhonePeToken() {
  const auth = Buffer.from(`${PHONEPE_CLIENT_ID}:${PHONEPE_CLIENT_SECRET}`).toString('base64');

  try {
    const response = await axios.post(
      `${BASE_URL}/v1/oauth/token`,  // Note: /v1/oauth/token (not /pg-sandbox/v1/ in some cases – test both)
      new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: PHONEPE_CLIENT_ID,
        client_secret: PHONEPE_CLIENT_SECRET,
        client_version: CLIENT_VERSION.toString(),  // must be string
      }).toString(),
      {
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Authorization': `Basic ${auth}`,
          'x-client-version': CLIENT_VERSION.toString(),
        },
      }
    );

    console.log("[TOKEN] Success:", response.data);
    return response.data.access_token;
  } catch (err) {
    console.error("[TOKEN] Full error:", err.response?.data || err.message);
    if (err.response?.data) {
      console.error("[TOKEN] PhonePe reply:", err.response.data);
    }
    throw err;
  }
}



// Register
app.post('/register', async (req, res) => {
  const { email, password } = req.body;
  const hashed = await bcrypt.hash(password, 10);
  console.log(".. hashed ...", hashed);
  db.run("INSERT INTO users (email, password) VALUES (?, ?)", [email, hashed], (err) => {
    if (err) return res.status(400).json({ message: 'User exists' });
    res.json({ message: 'Registered' });
  });
});

// Login
app.post('/login', (req, res) => {
  const { email, password } = req.body;
  console.log("... login attempt ...", email, password);
  db.get("SELECT * FROM users WHERE email = ?", [email], async (err, user) => {
    /*
    console.log("... user ...", user);
    console.log("... user.email ...", user.email);
    console.log("... user.password ...", user.password);
    
    if(!user) {
      if((await bcrypt.compare(password, user.password))){
        console.log("... password match ...");
      }else{
        console.log("... password NO match ...");
      }
    }
    */
    
    if (!user || !(await bcrypt.compare(password, user.password)) ) return res.status(400).json({ message: 'Invalid credentials' });
    const token = jwt.sign({ userId: user.id }, JWT_SECRET, { expiresIn: '1h' });
    res.json({ token });
  });
}); 


// Get History
app.get('/history', (req, res) => {
  db.all("SELECT * FROM products", [], (err, rows) => {
    res.json(rows);
  });
});


// Get products
app.get('/products', (req, res) => {
  db.all("SELECT * FROM products", [], (err, rows) => {
    res.json(rows);
  });
});


// Update quantity
app.put('/cart/update', authenticate, (req, res) => {
  const { cart_id, quantity } = req.body;
  if (quantity < 1) return res.status(400).json({ message: 'Quantity must be at least 1' });

  db.run(
    "UPDATE carts SET quantity = ? WHERE id = ? AND user_id = ?",
    [quantity, cart_id, req.userId],
    function (err) {
      if (err || this.changes === 0) {
        return res.status(400).json({ message: 'Update failed' });
      }
      res.json({ message: 'Quantity updated' });
    }
  );
});

// Remove item
app.delete('/cart/:id', authenticate, (req, res) => {
  const cartId = req.params.id;

  db.run(
    "DELETE FROM carts WHERE id = ? AND user_id = ?",
    [cartId, req.userId],
    function (err) {
      if (err || this.changes === 0) {
        return res.status(400).json({ message: 'Delete failed' });
      }
      res.json({ message: 'Item removed' });
    }
  );
});


// Get cart
app.get('/cart', authenticate, (req, res) => {
  db.all("SELECT c.id, p.name, p.price, c.quantity FROM carts c JOIN products p ON c.product_id = p.id WHERE c.user_id = ?", [req.userId], (err, rows) => {
    res.json(rows);
  });
});

// Add to cart
app.post('/add-to-cart', authenticate, (req, res) => {
  const { product_id, quantity } = req.body;
  db.get("SELECT * FROM carts WHERE user_id = ? AND product_id = ?", [req.userId, product_id], (err, row) => {
    if (row) {
      db.run("UPDATE carts SET quantity = quantity + ? WHERE id = ?", [quantity, row.id]);
    } else {
      db.run("INSERT INTO carts (user_id, product_id, quantity) VALUES (?, ?, ?)", [req.userId, product_id, quantity]);
    }
    res.json({ message: 'Added to cart' });
  });
});


// New endpoint: Save address before payment
app.post('/checkout/address', authenticate, (req, res) => {
  console.log("... /checkout/address called ...");
  const { shippingAddress } = req.body;
  console.log("... shippingAddress ...", shippingAddress);

  if (!shippingAddress) {
    return res.status(400).json({ message: 'Shipping address required' });
  }

  // For simplicity: create a pending order with address
  // In real app, you might want to check if there's already a pending order for this user
  db.run(
    `INSERT INTO orders (user_id, amount, order_status, shipping_status, shipping_address)
     VALUES (?, 0, 'PENDING', 'Processing', ?)`,
    [req.userId, JSON.stringify(shippingAddress)],
    function(err) {
      if (err) {
        console.error('Address save error:', err);
        return res.status(500).json({ message: 'Failed to save address' });
      }

      // Return the new order ID so frontend could use it if needed
      res.json({ message: 'Address saved', orderId: this.lastID });
    }
  );
});


// Checkout - Initiate PhonePe payment
app.post('/checkout', authenticate, async (req, res) => {

  console.log(".. in checkput ...")
  try {
    // Calculate amount from cart
    const cartItems = await new Promise((resolve) => {
      db.all("SELECT p.price, c.quantity FROM carts c JOIN products p ON c.product_id = p.id WHERE c.user_id = ?", [req.userId], (err, rows) => resolve(rows));
    });

    const amount = cartItems.reduce((total, item) => total + item.price * item.quantity * 100, 0); // In paisa

    if (amount === 0) return res.status(400).json({ message: 'Cart empty' });

    const merchantOrderId = `ORDER_${Date.now()}`;
    console.log("... merchantOrderId ...", merchantOrderId);

    // Find the latest pending order (the one we just created with address)
    const pendingOrder = await new Promise((resolve) => {
      db.get(
        "SELECT id, shipping_address FROM orders WHERE user_id = ? AND order_status = 'PENDING' ORDER BY id DESC LIMIT 1",
        [req.userId],
        (err, row) => resolve(row)
      );
    });

    console.log("... pendingOrder ...", pendingOrder);

    if (!pendingOrder) {
      console.log("... in if pendingOrder ...", pendingOrder);
      return res.status(400).json({ message: 'No pending order found - save address first' });
    }


    // Update amount on the existing order
    db.run(
      "UPDATE orders SET order_status='PAID', amount = ?, merchant_order_id = ?  WHERE id = ?",
      [amount / 100, merchantOrderId, pendingOrder.id]
    );


    // Create Razorpay Order
    const razorOrder = await rzp.orders.create({
      amount: amount,
      currency: "INR",
      receipt: merchantOrderId,
      notes: {
        user_id: req.userId,
        order_id: pendingOrder.id,
      },
    });

    console.log("[RAZORPAY] Order created:", razorOrder.id);


    // Create order in DB
    db.run("INSERT INTO orders (user_id, merchant_order_id, amount, order_status, shipping_status) VALUES (?, ?, ?, ?, ?)", [req.userId, razorOrder.id, amount / 100, 'PENDING', 'Processing']);

    // Move cart to order_items
    cartItems.forEach((item) => {
      db.get("SELECT last_insert_rowid() as orderId FROM orders", (err, row) => { // Wait, better use callback chain
        // Note: In production, use async/await with promises or better DB lib like better-sqlite3
        db.run("INSERT INTO order_items (order_id, product_id, quantity, price) VALUES (?, ?, ?, ?)", [row.orderId, item.product_id, item.quantity, item.price]); // item.product_id not in row, fix in real code
      });
    });

    // Clear cart
    db.run("DELETE FROM carts WHERE user_id = ?", [req.userId]);

    res.json({ redirectUrl: response.data.redirectUrl });
  } catch (err) {
    console.log("Errr...", err);
    res.status(500).json({ message: err.message });
  }
});



app.post('/webhook/razorpay', (req, res) => {
  const signature = req.headers['x-razorpay-signature'];
  const body = JSON.stringify(req.body);

  const generated = crypto.createHmac('sha256', RAZORPAY_KEY_SECRET)
    .update(body)
    .digest('hex');

  if (generated !== signature) {
    console.log("Webhook invalid signature");
    return res.status(400).send("Invalid");
  }

  const event = req.body.event;
  const payload = req.body.payload;

  console.log("[WEBHOOK] Event:", event);

  if (event === 'payment.captured') {
    const payment = payload.payment.entity;
    const orderId = payment.order_id;

    db.run(
      "UPDATE orders SET order_status = 'PAID', shipping_status = 'Confirmed' WHERE merchant_order_id = ?",
      [orderId]
    );

    db.run(
      "UPDATE transactions SET status = 'SUCCESS', razorpay_payment_id = ? WHERE razorpay_order_id = ?",
      [payment.id, orderId]
    );

    // Optional: send email, update stock, etc.
  } else if (event === 'payment.failed') {
    db.run(
      "UPDATE orders SET order_status = 'FAILED' WHERE merchant_order_id = ?",
      [payload.payment.entity.order_id]
    );
    db.run(
      "UPDATE transactions SET status = 'FAILED' WHERE razorpay_order_id = ?",
      [payload.payment.entity.order_id]
    );
  }

  res.status(200).send("OK");
});

// only for frontend callback testing - in real app, Razorpay will call your webhook URL directly
app.post('/verify-payment', authenticate, (req, res) => {
  const { razorpay_payment_id, razorpay_order_id, razorpay_signature } = req.body;

  const generated = crypto.createHmac('sha256', RAZORPAY_KEY_SECRET)
    .update(razorpay_order_id + "|" + razorpay_payment_id)
    .digest('hex');

  if (generated !== razorpay_signature) {
    return res.status(400).json({ message: 'Invalid signature' });
  }

  // Optimistic update + log transaction
  db.run(
    "UPDATE orders SET order_status = 'PROCESSING' WHERE merchant_order_id = ?",
    [razorpay_order_id]
  );

  db.run(
    `INSERT INTO transactions (order_id, razorpay_payment_id, razorpay_order_id, status, amount)
     SELECT id, ?, ?, 'PENDING_CONFIRMATION', amount FROM orders WHERE merchant_order_id = ?`,
    [razorpay_payment_id, razorpay_order_id, razorpay_order_id]
  );

  res.json({ message: 'Payment received, awaiting confirmation' });
});


// Get transaction history
app.get('/history', authenticate, (req, res) => {
  db.all("SELECT o.*, t.status as trans_status, t.date FROM orders o JOIN transactions t ON o.id = t.order_id WHERE o.user_id = ?", [req.userId], (err, rows) => {
    res.json(rows);
  });
});

// Get purchased products
app.get('/purchased', authenticate, (req, res) => {
  db.all("SELECT p.name, oi.quantity, oi.price, o.shipping_status FROM order_items oi JOIN products p ON oi.product_id = p.id JOIN orders o ON oi.order_id = o.id WHERE o.user_id = ? AND o.order_status = 'SUCCESS'", [req.userId], (err, rows) => {
    res.json(rows);
  });
});

app.listen(PORT, () => console.log(`Backend running on http://localhost:${PORT}`));
