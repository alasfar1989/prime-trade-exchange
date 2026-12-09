import express from 'express';
import axios from 'axios';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { env } from './config/env.js';
import { initDb } from './db.js';
import { errorHandler } from './middleware/errorHandler.js';
import { requireAuth, requireTab } from './middleware/requireAuth.js';
import healthRoutes from './routes/health.js';
import authRoutes from './routes/auth.js';
import shipmentRoutes from './routes/shipments.js';
import inventoryRoutes from './routes/inventory.js';
import orderRoutes, { warmOrdersCache } from './routes/orders.js';
import costRoutes from './routes/costs.js';
import profitRoutes from './routes/profit.js';
import salesRoutes from './routes/sales.js';
import temuRoutes from './routes/temu.js';
import expenseRoutes from './routes/expenses.js';
import billRoutes from './routes/bills.js';
import taskRoutes from './routes/tasks.js';
import userRoutes from './routes/users.js';
import clockRoutes from './routes/clock.js';
import timeclockRoutes from './routes/timeclock.js';

// axios has no timeout by default. One stalled Amazon request hung the orders
// sync forever (11/27): the single-flight promise never settled, so no later
// sync ever started and the Orders data froze at 11/19. Every outbound call
// now fails after 60s instead, which the callers' retry/error paths handle.
axios.defaults.timeout = 60_000;

const app = express();

// Middleware
app.use(helmet());
app.use(cors({
  origin: (origin, callback) => {
    // Allow requests from the custom domain, Vercel previews, and no-origin (curl, etc.)
    if (!origin
      || origin === 'https://primetradeexchange.net'
      || origin === 'https://primetradingexchange.net'
      || origin === 'https://www.primetradingexchange.net'
      || origin.endsWith('.vercel.app')
      || origin === 'http://localhost:5173') {
      callback(null, origin || '*');
    } else {
      callback(null, false);
    }
  },
}));
app.use(morgan('short'));
// Temu order uploads carry a month of rows (~3,000 at 100 orders/day), well
// past express's 100kb default.
app.use(express.json({ limit: '10mb' }));

// API key check (skip for health)
app.use('/api', (req, res, next) => {
  if (req.path === '/health') return next();
  if (env.API_KEY && req.headers['x-api-key'] !== env.API_KEY) {
    res.status(401).json({ error: 'Invalid API key' });
    return;
  }
  next();
});

// Public routes (no login required)
app.use('/api', healthRoutes);
app.use('/api', authRoutes);
// Employee time clock: /clock/login is public, the rest gate on an employee
// token inside the router. Employee tokens never reach the routes below.
app.use('/api', clockRoutes);

// Tasks: open to the owner and to team logins that were given the Tasks tab.
// Mounted before the owner-only block below, and scoped to /api/tasks so the
// gate never touches any other route.
app.use('/api/tasks', requireTab('tasks'));
app.use('/api', taskRoutes);

// Protected routes — require a valid login token
app.use('/api', requireAuth, shipmentRoutes);
app.use('/api', requireAuth, inventoryRoutes);
app.use('/api', requireAuth, orderRoutes);
app.use('/api', requireAuth, costRoutes);
app.use('/api', requireAuth, profitRoutes);
app.use('/api', requireAuth, salesRoutes);
app.use('/api', requireAuth, temuRoutes);
app.use('/api', requireAuth, expenseRoutes);
app.use('/api', requireAuth, billRoutes);
app.use('/api', requireAuth, userRoutes);
app.use('/api', requireAuth, timeclockRoutes);

// Error handler
app.use(errorHandler);

// Ensure the cost table exists, then start listening (DB failure is non-fatal).
initDb()
  .catch((err) => console.error('Database init error:', err.message))
  .finally(() => {
    app.listen(env.PORT, () => {
      console.log(`Prime Trade Exchange API running on port ${env.PORT}`);
      warmOrdersCache();
    });
  });
