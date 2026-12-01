const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const mongoSanitize = require('express-mongo-sanitize');
const { body, param, validationResult } = require('express-validator');
require('dotenv').config();
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;

const app = express();
const port = process.env.PORT || 3000;

// ============ SECURITY MIDDLEWARE ============
app.use(helmet());
app.use(express.json({ limit: '100kb' }));
app.use(mongoSanitize());

// ============ CORS ============
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim())
  : ['https://tanveer95107-tech.github.io', 'https://tanveer95107.github.io'];

app.use(cors({
  origin: allowedOrigins,
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  credentials: true,
  allowedHeaders: ['Content-Type', 'Authorization']
}));

// ============ RATE LIMITING ============
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: { error: 'Too many login attempts. Try after 15 minutes.' }
});

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100,
  message: { error: 'Too many requests' }
});
app.use('/api/', apiLimiter);

// ============ CLOUDINARY & MULTER ============
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp'];
    if (!allowed.includes(file.mimetype)) {
      return cb(new Error('Only JPG, PNG, WEBP allowed'));
    }
    cb(null, true);
  }
});

// ============ MODELS ============
const Product = mongoose.model('Product', new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 200 },
  brand: { type: String, default: 'Tanu Store', trim: true },
  category: { type: String, required: true, enum: ['men', 'women', 'kids'] },
  price: { type: Number, required: true, min: 0, max: 1000000 },
  oldPrice: { type: Number, min: 0 },
  salePrice: { type: Number, default: 0, min: 0 },
  onSale: { type: Boolean, default: false },
  saleEnds: { type: Date, default: null },
  stock: { type: Number, default: 10, min: 0, max: 10000 },
  images: [String],
  sizes: [String],
  colors: [String],
  status: { type: String, enum: ['published', 'draft'], default: 'published' }
}, { timestamps: true }));

const Order = mongoose.model('Order', new mongoose.Schema({
  customerName: { type: String, required: true, trim: true, maxlength: 100 },
  phone: { type: String, required: true, trim: true, maxlength: 20 },
  address: { type: String, required: true, trim: true, maxlength: 500 },
  items: [{
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    name: { type: String, required: true },
    price: { type: Number, required: true, min: 0 },
    quantity: { type: Number, default: 1, min: 1, max: 20 },
    size: String
  }],
  shipping: { type: Number, default: 0, min: 0 },
  totalAmount: { type: Number, required: true, min: 0 },
  status: { type: String, enum: ['Pending', 'Confirmed', 'Shipped', 'Delivered', 'Cancelled'], default: 'Pending' },
  createdAt: { type: Date, default: Date.now }
}));

// ============ AUTH MIDDLEWARE ============
const verifyToken = (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const token = authHeader.split(' ')[1];
  try {
    jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
};

// ============ ROUTES ============

// Health Check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

app.get('/', (req, res) => {
  res.json({ status: 'ok', message: 'Tanu Store API' });
});

// LOGIN
app.post('/api/admin/login',
  loginLimiter,
  body('password').isString().isLength({ min: 1, max: 200 }),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: 'Invalid input' });

    try {
      const { password } = req.body;
      const hash = process.env.ADMIN_PASSWORD_HASH;
      if (!hash) return res.status(500).json({ error: 'Server misconfigured' });

      const match = await bcrypt.compare(password, hash);
      if (!match) return res.status(401).json({ error: 'Invalid credentials' });

      const token = jwt.sign({ role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '2h' });
      res.json({ success: true, token });
    } catch (err) {
      res.status(500).json({ error: 'Login failed' });
    }
  }
);

// GET PRODUCTS (Public)
app.get('/api/products', async (req, res) => {
  try {
    await Product.updateMany(
      { onSale: true, saleEnds: { $lt: new Date() } },
      { onSale: false, salePrice: 0, saleEnds: null }
    );

    const authHeader = req.headers.authorization;
    let isAdmin = false;
    if (authHeader) {
      try {
        jwt.verify(authHeader.split(' ')[1], process.env.JWT_SECRET);
        isAdmin = true;
      } catch (e) { /* ignore */ }
    }
    const query = isAdmin ? {} : { status: 'published' };
    const products = await Product.find(query).sort({ _id: -1 });
    res.json(products);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load products' });
  }
});

// ADD PRODUCT (Admin)
app.post('/api/products', verifyToken,
  body('name').isString().trim().isLength({ min: 1, max: 200 }),
  body('category').isIn(['men', 'women', 'kids']),
  body('price').isFloat({ min: 0, max: 1000000 }),
  body('images').isArray({ min: 1 }),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: 'Invalid product data' });

    try {
      const newProduct = new Product(req.body);
      await newProduct.save();
      res.status(201).json({ message: 'Product added', product: newProduct });
    } catch (err) {
      res.status(500).json({ error: 'Failed to add product' });
    }
  }
);

// UPDATE PRODUCT (Admin) - whitelisted fields
app.put('/api/products/:id', verifyToken,
  param('id').isMongoId(),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: 'Invalid product ID' });

    const allowed = ['name', 'brand', 'category', 'price', 'oldPrice', 'salePrice', 'onSale', 'saleEnds', 'stock', 'images', 'sizes', 'colors', 'status'];
    const update = {};
    for (const key of allowed) {
      if (req.body[key] !== undefined) update[key] = req.body[key];
    }

    try {
      const updated = await Product.findByIdAndUpdate(req.params.id, update, { new: true, runValidators: true });
      if (!updated) return res.status(404).json({ error: 'Product not found' });
      res.json({ message: 'Product updated', product: updated });
    } catch (err) {
      res.status(500).json({ error: 'Update failed' });
    }
  }
);

// DELETE PRODUCT (Admin)
app.delete('/api/products/:id', verifyToken,
  param('id').isMongoId(),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: 'Invalid product ID' });

    try {
      const deleted = await Product.findByIdAndDelete(req.params.id);
      if (!deleted) return res.status(404).json({ error: 'Product not found' });
      res.json({ message: 'Product deleted' });
    } catch (err) {
      res.status(500).json({ error: 'Delete failed' });
    }
  }
);

// ============ SALE ROUTES (Must be before /:id routes) ============
app.post('/api/products/sale', verifyToken, async (req, res) => {
  try {
    const { category, discountPercent, durationDays } = req.body;

    if (!discountPercent || discountPercent < 1 || discountPercent > 99) {
      return res.status(400).json({ error: 'Discount 1 se 99 ke darmiyan hona chahiye' });
    }

    const saleEnds = new Date();
    saleEnds.setDate(saleEnds.getDate() + (durationDays || 7));

    const query = category && category !== 'all' ? { category } : {};
    const products = await Product.find(query);

    for (let p of products) {
      const salePrice = Math.round(p.price - (p.price * discountPercent / 100));
      p.salePrice = salePrice;
      p.onSale = true;
      p.saleEnds = saleEnds;
      await p.save();
    }

    res.json({ message: `Sale applied on ${products.length} products!`, saleEnds });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/products/sale/remove', verifyToken, async (req, res) => {
  try {
    const { category } = req.body;
    const query = category && category !== 'all' ? { category } : {};
    await Product.updateMany(query, { onSale: false, salePrice: 0, saleEnds: null });
    res.json({ message: 'Sale removed successfully!' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});
// ============ END SALE ROUTES ============

// UPLOAD IMAGE (Admin)
app.post('/api/upload', verifyToken, upload.single('image'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No image provided' });
    const b64 = Buffer.from(req.file.buffer).toString('base64');
    const dataURI = `data:${req.file.mimetype};base64,${b64}`;
    const result = await cloudinary.uploader.upload(dataURI, {
      folder: 'tanu_store_products',
      transformation: [{ width: 1000, crop: 'limit', quality: 'auto' }]
    });
    res.json({ success: true, imageUrl: result.secure_url });
  } catch (err) {
    res.status(500).json({ error: 'Upload failed' });
  }
});

// PLACE ORDER (Public) - Strict validation
app.post('/api/orders',
  body('customerName').isString().trim().isLength({ min: 1, max: 100 }),
  body('phone').isString().trim().isLength({ min: 10, max: 20 }),
  body('address').isString().trim().isLength({ min: 5, max: 500 }),
  body('items').isArray({ min: 1 }),
  body('items.*.productId').isMongoId(),
  body('items.*.quantity').isInt({ min: 1, max: 20 }),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: 'Invalid order data' });

    try {
      const { customerName, phone, address, items } = req.body;

      let subtotal = 0;
      const verifiedItems = [];

      for (const item of items) {
        const product = await Product.findById(item.productId);
        if (!product) return res.status(400).json({ error: `Product not found` });
        if (product.status !== 'published') return res.status(400).json({ error: `Product unavailable: ${product.name}` });

        const qty = Math.max(1, Math.min(20, item.quantity || 1));
        if (product.stock < qty) {
          return res.status(400).json({ error: `Not enough stock for ${product.name}. Available: ${product.stock}` });
        }

        if (item.size && product.sizes && product.sizes.length > 0) {
          if (!product.sizes.includes(item.size)) {
            return res.status(400).json({ error: `Size not available for ${product.name}` });
          }
        }

        let effectivePrice = product.price;
        if (product.onSale && product.salePrice > 0) {
          if (!product.saleEnds || new Date(product.saleEnds) > new Date()) {
            effectivePrice = product.salePrice;
          }
        }

        subtotal += effectivePrice * qty;

        verifiedItems.push({
          productId: product._id,
          name: product.name,
          price: effectivePrice,
          quantity: qty,
          size: item.size || null
        });
      }

      const shipping = subtotal >= 5000 ? 0 : 250;
      const finalTotal = subtotal + shipping;

      const newOrder = new Order({
        customerName,
        phone,
        address,
        items: verifiedItems,
        shipping: shipping,
        totalAmount: finalTotal
      });
      await newOrder.save();

      for (const item of verifiedItems) {
        await Product.findByIdAndUpdate(item.productId, { $inc: { stock: -item.quantity } });
      }

      res.status(201).json({
        message: 'Order placed',
        orderId: newOrder._id,
        total: finalTotal,
        shipping: shipping
      });
    } catch (err) {
      console.error('Order error:', err);
      res.status(500).json({ error: 'Order failed' });
    }
  }
);

// GET ORDERS (Admin)
app.get('/api/orders', verifyToken, async (req, res) => {
  try {
    const orders = await Order.find().sort({ createdAt: -1 });
    res.json(orders);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load orders' });
  }
});

// UPDATE ORDER STATUS (Admin)
app.put('/api/orders/:id', verifyToken,
  param('id').isMongoId(),
  body('status').isIn(['Pending', 'Confirmed', 'Shipped', 'Delivered', 'Cancelled']),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: 'Invalid data' });

    try {
      const updatedOrder = await Order.findByIdAndUpdate(req.params.id, { status: req.body.status }, { new: true });
      if (!updatedOrder) return res.status(404).json({ error: 'Order not found' });
      res.json({ message: 'Order status updated', order: updatedOrder });
    } catch (err) {
      res.status(500).json({ error: 'Failed to update order' });
    }
  }
);

// DELETE ORDER (Admin)
app.delete('/api/orders/:id', verifyToken,
  param('id').isMongoId(),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ error: 'Invalid order ID' });

    try {
      const deletedOrder = await Order.findByIdAndDelete(req.params.id);
      if (!deletedOrder) return res.status(404).json({ error: 'Order not found' });
      res.json({ message: 'Order deleted successfully' });
    } catch (err) {
      res.status(500).json({ error: 'Failed to delete order' });
    }
  }
);

// ============ CENTRAL ERROR HANDLER ============
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});

// ============ DATABASE ============
mongoose.connect(process.env.MONGODB_URI)
  .then(() => {
    console.log('✅ MongoDB Connected');
    app.listen(port, '0.0.0.0', () => console.log(`🚀 Server on port ${port}`));
  })
  .catch(err => console.log('❌ MongoDB Error:', err));
