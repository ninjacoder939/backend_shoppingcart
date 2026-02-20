const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const axios = require('axios');
const app = express();
const PORT = 5000;
const JWT_SECRET = 'ThisIsMySecretPleaseDontTellAnyoneILoveYouAll'; // Change this to a strong secret
const crypto = require('crypto');
const { Cashfree, CFEnvironment } = require('cashfree-pg');

//////////////////////////////

const CASHFREE_APP_ID = "TEST430329ae80e0f32e41a393d78b923034";       // ← paste here
const CASHFREE_SECRET = "TESTaf195616268bd6202eeb3bf8dc458956e7192a85";   // ← paste here
var cashfree = new Cashfree(CFEnvironment.SANDBOX, CASHFREE_APP_ID, CASHFREE_SECRET)

//console.log("Cashfree SDK initialized:", cashfree);



const sandboxBaseUrl = "https://sandbox.cashfree.com/pg";
//////////////////////////////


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
  try {
    console.log("[CASHFREE] Starting checkout for user:", req.userId);
    // Calculate amount from cart
    const cartItems = await new Promise((resolve) => {
      db.all(
        "SELECT p.id AS product_id, p.name, p.price, c.quantity FROM carts c JOIN products p ON c.product_id = p.id WHERE c.user_id = ?",
        [req.userId],
        (err, rows) => err ? reject(err) : resolve(rows || [])
      );
    });

    if (cartItems.length === 0) {
        return res.status(400).json({ message: 'Cart is empty' });
    }

    //const amount = cartItems.reduce((total, item) => total + item.price * item.quantity * 100, 0); // In paisa
    const amount = cartItems.reduce((total, item) => total + item.price * item.quantity, 0); // In rupees
    const amount_string = amount.toFixed(2);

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
      "UPDATE orders SET order_status='PROCESSING', amount = ?, merchant_order_id = ?  WHERE id = ?",
      [amount, merchantOrderId, pendingOrder.id]
    );


    const requestObj = {
        //order_id: merchantOrderId,
        order_amount: amount_string,
        order_currency: "INR",
        order_note: "FebProject Shopping Cart",
        customer_details: {
          customer_id: `cust_${req.userId}`,
          customer_name: "Test Customer",
          customer_email: "test@example.com",
          customer_phone: "9999999999",
        },
        order_meta: {
          return_url: `http://localhost:5173/payment-callback?order_id=${merchantOrderId}`,
          // "return_url": "https://www.cashfree.com/devstudio/preview/pg/web/checkout?order_id={order_id}"
        },
        order_note: "",
    };

    //console.log("... requestObj ...", requestObj);

    // 4. Create order
    const cashfreeOrder = await cashfree.PGCreateOrder(requestObj);

    console.log("... >>>> cashfreeOrder ...>>>", cashfreeOrder);

    console.log("[CASHFREE v5] Order created:", await cashfreeOrder.data.order_id);

    /*
    // Create order in DB
    db.run("INSERT INTO orders (user_id, merchant_order_id, amount, order_status, shipping_status) VALUES (?, ?, ?, ?, ?)", [req.userId, cashfreeOrder.data.orderId, amount / 100, 'PENDING', 'Processing']);

    // Move cart to order_items
    cartItems.forEach((item) => {
      db.get("SELECT last_insert_rowid() as orderId FROM orders", (err, row) => { // Wait, better use callback chain
        // Note: In production, use async/await with promises or better DB lib like better-sqlite3
        db.run("INSERT INTO order_items (order_id, product_id, quantity, price) VALUES (?, ?, ?, ?)", [row.orderId, item.product_id, item.quantity, item.price]); // item.product_id not in row, fix in real code
      });
    });
   */

    // Update DB with Cashfree order ID (no new INSERT)
    db.run(
      "UPDATE orders SET merchant_order_id = ?, amount = ? WHERE id = ? and user_id = ? and merchant_order_id = NULL",
      [cashfreeOrder.data.order_id, amount, pendingOrder.id, req.userId],
      (err) => {
        if (err) console.error("DB update error:", err);
      }
    );

    // Clear cart
    db.run("DELETE FROM carts WHERE user_id = ?", [req.userId]);

    let myJson = {
      paymentSessionId: cashfreeOrder.data.payment_session_id,
      orderId: cashfreeOrder.data.order_id,
      amount: amount,
    };
    console.log(".. myJson ...", myJson);

    res.json(myJson);
  } catch (err) {
    console.error("[CASHFREE] Error:", err.message || err);
    res.status(500).json({ message: 'Payment initiation failed: ' + (err.message || 'Unknown') });
  }
});




app.post('/verify-payment', authenticate, async (req, res) => {
  const { orderId } = req.body;  // Cashfree sends order_id in onSuccess
  console.log(".. in backend verifying for orderId ..", orderId);
  //console.log("req.body ..", req.body);

  if (!orderId) {
    return res.status(400).json({ message: 'Order ID required' });  
  }

  try {
    // Call Cashfree API to fetch real order status
    /*const orderDetails = await cashfree.PGFetchOrder(orderId, {
      xClientId: CASHFREE_APP_ID,
      xClientSecret: CASHFREE_SECRET,
    });*/

    const orderDetails = await cashfree.PGFetchOrder(orderId);
    console.log("[CASHFREE VERIFY] Order details:", orderDetails);

    const realStatus = orderDetails.order_status;  // e.g. "PAID", "FAILED", "PENDING"
    console.log(".. realStatus from Cashfree ..", realStatus);

    // Find our order in DB
    const order = await new Promise((resolve) => {
      db.get(
        "SELECT id FROM orders WHERE merchant_order_id = ?",
        [orderId],
        (err, row) => resolve(row)
      );
    });

    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }

    // Update DB based on real status
    let dbStatus = 'PENDING';
    let transactionStatus = 'PENDING_CONFIRMATION';

    if (realStatus === 'PAID') {
      dbStatus = 'PAID';
      transactionStatus = 'SUCCESS';
    } else if (realStatus === 'FAILED') {
      dbStatus = 'FAILED';
      transactionStatus = 'FAILED';
    } else if (realStatus === 'CANCELLED') {
      dbStatus = 'CANCELLED';
      transactionStatus = 'CANCELLED';
    }

    // Update order
    db.run(
      "UPDATE orders SET order_status = ?, shipping_status = ? WHERE id = ?",
      [dbStatus, dbStatus === 'PAID' ? 'Confirmed' : 'Processing', order.id]
    );

    // Log transaction
    db.run(
      `INSERT INTO transactions (order_id, status, amount, gateway_response)
       VALUES (?, ?, (SELECT amount FROM orders WHERE id = ?), ?)`,
      [order.id, transactionStatus, order.id, JSON.stringify(orderDetails)]
    );

    res.json({ message: `Payment status: ${realStatus}`, status: dbStatus });

  } catch (err) {
    console.error("[CASHFREE VERIFY] Error:", err.message || err);
    res.status(500).json({ message: 'Verification failed: ' + (err.message || 'Unknown') });
  }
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
