import { Router } from 'express';
import { fetchOrderedSales, type OrderedSales } from '../services/sales.js';
import { cacheGet, cacheGetStale, cacheSet } from '../cache/memoryCache.js';

const router = Router();
const TTL = 5 * 60 * 1000;
const dateRe = /^\d{4}-\d{2}-\d{2}$/;

// GET /api/sales?from=2026-11-01&to=2026-11-30
// Ordered sales by order date (Pacific) — matches Seller Central's Sales Snapshot.
router.get('/sales', async (req, res, next) => {
  const from = req.query.from as string | undefined;
  const to = req.query.to as string | undefined;
  if (!from || !to || !dateRe.test(from) || !dateRe.test(to) || from > to) {
    res.status(400).json({ error: 'from and to must be YYYY-MM-DD, from <= to' });
    return;
  }
  const key = `sales:${from}:${to}`;
  const cached = cacheGet<OrderedSales>(key);
  if (cached) {
    res.json({ data: cached.data, meta: { source: 'cache', cachedAt: cached.cachedAt } });
    return;
  }
  try {
    const data = await fetchOrderedSales(from, to);
    cacheSet(key, data, TTL);
    res.json({ data, meta: { source: 'sp-api', cachedAt: new Date().toISOString() } });
  } catch (err) {
    const stale = cacheGetStale<OrderedSales>(key);
    if (stale) {
      res.json({ data: stale.data, meta: { source: 'cache', cachedAt: stale.cachedAt } });
      return;
    }
    next(err);
  }
});

export default router;
