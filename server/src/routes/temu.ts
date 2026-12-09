import { Router } from 'express';
import {
  upsertOrders, listOrders, getLastUpload, getTemuCosts, setTemuCost,
  getTemuSettings, setTemuSettings, upsertTransactions, listTransactions,
  type TemuOrderRow, type TemuTransactionRow,
} from '../services/temu.js';

const router = Router();
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ROWS = 20_000;
const meta = () => ({ source: 'db', cachedAt: new Date().toISOString() });

const str = (v: unknown, max = 500): string => String(v ?? '').trim().slice(0, max);
const optStr = (v: unknown, max = 500): string | null => str(v, max) || null;
const int = (v: unknown): number => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) && n >= 0 ? n : NaN;
};

// Validate one uploaded row. Only the whitelisted, non-personal fields are
// kept — anything else in the body is dropped.
function parseRow(b: Record<string, unknown>): TemuOrderRow | string {
  const orderItemId = str(b.orderItemId, 100);
  const orderId = str(b.orderId, 100);
  const skuId = str(b.skuId, 100);
  const productName = str(b.productName);
  const orderStatus = str(b.orderStatus, 50);
  const qtyPurchased = int(b.qtyPurchased);
  const qtyShipped = int(b.qtyShipped ?? 0);
  const qtyCanceled = int(b.qtyCanceled ?? 0);
  const unitPrice = Number(b.unitPrice);
  const basePrice = b.basePrice == null || b.basePrice === '' ? null : Number(b.basePrice);
  const purchaseAt = str(b.purchaseAt, 40);

  if (!orderItemId || !orderId) return 'missing order ID / order item ID';
  if (!skuId) return `order item ${orderItemId}: missing SKU ID`;
  if (!orderStatus) return `order item ${orderItemId}: missing order status`;
  if ([qtyPurchased, qtyShipped, qtyCanceled].some(Number.isNaN)) return `order item ${orderItemId}: bad quantity`;
  if (!Number.isFinite(unitPrice) || unitPrice < 0) return `order item ${orderItemId}: bad price`;
  if (basePrice != null && (!Number.isFinite(basePrice) || basePrice < 0)) return `order item ${orderItemId}: bad base price`;
  if (Number.isNaN(Date.parse(purchaseAt))) return `order item ${orderItemId}: bad purchase date`;

  return {
    orderItemId, orderId, skuId, productName: productName || skuId,
    variation: optStr(b.variation, 200),
    orderStatus,
    itemStatus: optStr(b.itemStatus, 50),
    qtyPurchased, qtyShipped, qtyCanceled,
    unitPrice: Math.round(unitPrice * 100) / 100,
    basePrice: basePrice == null ? null : Math.round(basePrice * 100) / 100,
    purchaseAt: new Date(purchaseAt).toISOString(),
    settlementStatus: optStr(b.settlementStatus, 50),
    carrier: optStr(b.carrier, 50),
  };
}

function parseTx(b: Record<string, unknown>): TemuTransactionRow | string {
  const txDate = str(b.txDate, 10);
  const txType = str(b.txType, 100);
  const refId = str(b.refId, 120);
  const productCharges = Number(b.productCharges ?? 0);
  const other = Number(b.other ?? 0);
  const total = Number(b.total);
  if (!DATE_RE.test(txDate)) return `bad date "${txDate}"`;
  if (!txType) return 'missing transaction type';
  if (!refId) return `${txDate} ${txType}: missing order/reference ID`;
  if (![productCharges, other, total].every(Number.isFinite)) return `${refId}: bad amount`;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    txDate, txType, refId,
    productDetails: optStr(b.productDetails),
    productCharges: r2(productCharges), other: r2(other), total: r2(total),
    currency: str(b.currency, 10) || 'USD',
  };
}

// POST /api/temu/transactions  body: { rows: TemuTransactionRow[] }
router.post('/temu/transactions', async (req, res, next) => {
  try {
    const raw = req.body?.rows;
    if (!Array.isArray(raw) || raw.length === 0) {
      res.status(400).json({ error: 'No transaction rows were sent.' });
      return;
    }
    if (raw.length > MAX_ROWS) {
      res.status(400).json({ error: `Too many rows (${raw.length}); upload at most ${MAX_ROWS} at a time.` });
      return;
    }
    const rows: TemuTransactionRow[] = [];
    for (const item of raw) {
      const parsed = parseTx((item ?? {}) as Record<string, unknown>);
      if (typeof parsed === 'string') {
        res.status(400).json({ error: `Row rejected: ${parsed}` });
        return;
      }
      rows.push(parsed);
    }
    const result = await upsertTransactions(rows);
    res.json({ data: { ...result, received: rows.length }, meta: meta() });
  } catch (err) {
    next(err);
  }
});

// GET /api/temu/transactions?from&to  (transaction date)
router.get('/temu/transactions', async (req, res, next) => {
  try {
    const from = req.query.from as string | undefined;
    const to = req.query.to as string | undefined;
    if (!from || !to || !DATE_RE.test(from) || !DATE_RE.test(to) || from > to) {
      res.status(400).json({ error: 'from and to must be YYYY-MM-DD, from <= to' });
      return;
    }
    res.json({ data: await listTransactions(from, to), meta: meta() });
  } catch (err) {
    next(err);
  }
});

// POST /api/temu/orders  body: { rows: TemuOrderRow[] }
router.post('/temu/orders', async (req, res, next) => {
  try {
    const raw = req.body?.rows;
    if (!Array.isArray(raw) || raw.length === 0) {
      res.status(400).json({ error: 'No order rows were sent.' });
      return;
    }
    if (raw.length > MAX_ROWS) {
      res.status(400).json({ error: `Too many rows (${raw.length}); upload at most ${MAX_ROWS} at a time.` });
      return;
    }
    const rows: TemuOrderRow[] = [];
    for (const item of raw) {
      const parsed = parseRow((item ?? {}) as Record<string, unknown>);
      if (typeof parsed === 'string') {
        res.status(400).json({ error: `Row rejected: ${parsed}` });
        return;
      }
      rows.push(parsed);
    }
    const result = await upsertOrders(rows);
    res.json({ data: { ...result, received: rows.length }, meta: meta() });
  } catch (err) {
    next(err);
  }
});

// GET /api/temu/orders?from=YYYY-MM-DD&to=YYYY-MM-DD  (purchase date, US Eastern)
router.get('/temu/orders', async (req, res, next) => {
  try {
    const from = req.query.from as string | undefined;
    const to = req.query.to as string | undefined;
    if (!from || !to || !DATE_RE.test(from) || !DATE_RE.test(to) || from > to) {
      res.status(400).json({ error: 'from and to must be YYYY-MM-DD, from <= to' });
      return;
    }
    const [rows, lastUpload] = await Promise.all([listOrders(from, to), getLastUpload()]);
    res.json({ data: { rows, lastUpload }, meta: meta() });
  } catch (err) {
    next(err);
  }
});

// GET /api/temu/costs -> { [skuId]: cost }
router.get('/temu/costs', async (_req, res, next) => {
  try {
    res.json({ data: await getTemuCosts(), meta: meta() });
  } catch (err) {
    next(err);
  }
});

// PUT /api/temu/costs/:skuId  body: { cost }
router.put('/temu/costs/:skuId', async (req, res, next) => {
  try {
    const skuId = str(req.params.skuId, 100);
    const cost = Number(req.body?.cost);
    if (!skuId || !Number.isFinite(cost) || cost < 0) {
      res.status(400).json({ error: 'A valid SKU ID and a non-negative cost are required.' });
      return;
    }
    await setTemuCost(skuId, Math.round(cost * 100) / 100);
    res.json({ data: { skuId, cost }, meta: meta() });
  } catch (err) {
    next(err);
  }
});

// GET /api/temu/settings -> { feePct, shippingPerOrder }
router.get('/temu/settings', async (_req, res, next) => {
  try {
    res.json({ data: await getTemuSettings(), meta: meta() });
  } catch (err) {
    next(err);
  }
});

// PUT /api/temu/settings  body: { feePct, shippingPerOrder }
router.put('/temu/settings', async (req, res, next) => {
  try {
    const feePct = Number(req.body?.feePct);
    const shippingPerOrder = Number(req.body?.shippingPerOrder);
    if (!Number.isFinite(feePct) || feePct < 0 || feePct > 100) {
      res.status(400).json({ error: 'feePct must be between 0 and 100.' });
      return;
    }
    if (!Number.isFinite(shippingPerOrder) || shippingPerOrder < 0) {
      res.status(400).json({ error: 'shippingPerOrder must be a non-negative number.' });
      return;
    }
    const s = {
      feePct: Math.round(feePct * 100) / 100,
      shippingPerOrder: Math.round(shippingPerOrder * 100) / 100,
    };
    await setTemuSettings(s);
    res.json({ data: s, meta: meta() });
  } catch (err) {
    next(err);
  }
});

export default router;
