import { pool } from '../db.js';

// Temu storefront — a separate channel from Amazon with its own SKU IDs, so it
// gets its own order table and its own unit-cost list.
//
// Orders arrive by upload of Temu Seller Center's "Order report" (xlsx). The
// browser parses the file and sends only the columns below: customer names,
// phones and addresses never leave the user's machine.
//
// Temu's fees and payouts are NOT in the Orders report. Until the payout
// report is wired in, profit uses an adjustable fee % (app_settings).

export interface TemuOrderRow {
  orderItemId: string;
  orderId: string;
  skuId: string;
  productName: string;
  variation: string | null;
  orderStatus: string;
  itemStatus: string | null;
  qtyPurchased: number;
  qtyShipped: number;
  qtyCanceled: number;
  unitPrice: number;         // activity price when set, else goods base price
  basePrice: number | null;  // goods base price as listed
  purchaseAt: string;        // ISO timestamp
  settlementStatus: string | null;
  carrier: string | null;
}

// One line of Temu's "Transactions" (payout ledger) export: order payments,
// shipping labels bought through Temu, reserves/releases and other charges.
export interface TemuTransactionRow {
  txDate: string;        // YYYY-MM-DD as printed by Temu
  txType: string;        // "Order Payment", "Shipping label purchase", "Others", ...
  refId: string;         // PO-... for order payments, DO.../LWO... otherwise
  productDetails: string | null;
  productCharges: number;
  other: number;
  total: number;
  currency: string;
}

export interface TemuSettings {
  feePct: number;            // % of revenue Temu keeps (estimate)
  shippingPerOrder: number;  // $ per order (estimate until label costs are uploaded)
}

const DEFAULT_SETTINGS: TemuSettings = { feePct: 0, shippingPerOrder: 0 };
const SETTINGS_KEY = 'temu_settings';

function noDb(): never {
  throw new Error('Temu storage is not configured (no DATABASE_URL).');
}

export async function initTemuTables(): Promise<void> {
  if (!pool) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS temu_orders (
      order_item_id     TEXT PRIMARY KEY,
      order_id          TEXT NOT NULL,
      sku_id            TEXT NOT NULL,
      product_name      TEXT NOT NULL,
      variation         TEXT,
      order_status      TEXT NOT NULL,
      item_status       TEXT,
      qty_purchased     INTEGER NOT NULL,
      qty_shipped       INTEGER NOT NULL DEFAULT 0,
      qty_canceled      INTEGER NOT NULL DEFAULT 0,
      unit_price        NUMERIC(12,2) NOT NULL,
      base_price        NUMERIC(12,2),
      purchase_at       TIMESTAMPTZ NOT NULL,
      settlement_status TEXT,
      carrier           TEXT,
      uploaded_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_temu_orders_purchase ON temu_orders(purchase_at DESC)');
  // Temu's payout ledger. The export has no row ID, so a row is identified by
  // its date + type + reference + amount; re-uploading the same range is a no-op.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS temu_transactions (
      tx_key          TEXT PRIMARY KEY,
      tx_date         DATE NOT NULL,
      tx_type         TEXT NOT NULL,
      ref_id          TEXT NOT NULL,
      product_details TEXT,
      product_charges NUMERIC(12,2) NOT NULL DEFAULT 0,
      other           NUMERIC(12,2) NOT NULL DEFAULT 0,
      total           NUMERIC(12,2) NOT NULL,
      currency        TEXT NOT NULL DEFAULT 'USD',
      uploaded_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_temu_tx_date ON temu_transactions(tx_date DESC)');
  await pool.query(`
    CREATE TABLE IF NOT EXISTS temu_item_costs (
      sku_id     TEXT PRIMARY KEY,
      cost       NUMERIC(12,2) NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

// Insert or refresh every row. Re-uploading a later report updates statuses
// (Shipped -> Delivered, Unsettled -> Settled, cancellations) in place.
export async function upsertOrders(rows: TemuOrderRow[]): Promise<{ inserted: number; updated: number }> {
  if (!pool) noDb();
  const client = await pool.connect();
  let inserted = 0;
  let updated = 0;
  try {
    await client.query('BEGIN');
    for (const r of rows) {
      const res = await client.query(
        `INSERT INTO temu_orders (
           order_item_id, order_id, sku_id, product_name, variation, order_status, item_status,
           qty_purchased, qty_shipped, qty_canceled, unit_price, base_price, purchase_at,
           settlement_status, carrier, uploaded_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NOW())
         ON CONFLICT (order_item_id) DO UPDATE SET
           order_id = EXCLUDED.order_id, sku_id = EXCLUDED.sku_id,
           product_name = EXCLUDED.product_name, variation = EXCLUDED.variation,
           order_status = EXCLUDED.order_status, item_status = EXCLUDED.item_status,
           qty_purchased = EXCLUDED.qty_purchased, qty_shipped = EXCLUDED.qty_shipped,
           qty_canceled = EXCLUDED.qty_canceled, unit_price = EXCLUDED.unit_price,
           base_price = EXCLUDED.base_price, purchase_at = EXCLUDED.purchase_at,
           settlement_status = EXCLUDED.settlement_status, carrier = EXCLUDED.carrier,
           uploaded_at = NOW()
         RETURNING (xmax = 0) AS inserted`,
        [
          r.orderItemId, r.orderId, r.skuId, r.productName, r.variation, r.orderStatus, r.itemStatus,
          r.qtyPurchased, r.qtyShipped, r.qtyCanceled, r.unitPrice, r.basePrice, r.purchaseAt,
          r.settlementStatus, r.carrier,
        ]
      );
      if (res.rows[0]?.inserted) inserted++;
      else updated++;
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return { inserted, updated };
}

interface DbRow {
  order_item_id: string;
  order_id: string;
  sku_id: string;
  product_name: string;
  variation: string | null;
  order_status: string;
  item_status: string | null;
  qty_purchased: number;
  qty_shipped: number;
  qty_canceled: number;
  unit_price: string;
  base_price: string | null;
  purchase_at: Date;
  settlement_status: string | null;
  carrier: string | null;
}

// from/to are inclusive YYYY-MM-DD dates in US Eastern time — the clock the
// Temu report itself prints purchase dates in.
export async function listOrders(from: string, to: string): Promise<TemuOrderRow[]> {
  if (!pool) return [];
  const r = await pool.query<DbRow>(
    `SELECT * FROM temu_orders
      WHERE (purchase_at AT TIME ZONE 'America/New_York')::date BETWEEN $1::date AND $2::date
      ORDER BY purchase_at DESC`,
    [from, to]
  );
  return r.rows.map((x) => ({
    orderItemId: x.order_item_id,
    orderId: x.order_id,
    skuId: x.sku_id,
    productName: x.product_name,
    variation: x.variation,
    orderStatus: x.order_status,
    itemStatus: x.item_status,
    qtyPurchased: x.qty_purchased,
    qtyShipped: x.qty_shipped,
    qtyCanceled: x.qty_canceled,
    unitPrice: parseFloat(x.unit_price),
    basePrice: x.base_price == null ? null : parseFloat(x.base_price),
    purchaseAt: x.purchase_at.toISOString(),
    settlementStatus: x.settlement_status,
    carrier: x.carrier,
  }));
}

export async function getLastUpload(): Promise<string | null> {
  if (!pool) return null;
  const r = await pool.query<{ last: Date | null }>('SELECT MAX(uploaded_at) AS last FROM temu_orders');
  return r.rows[0]?.last ? r.rows[0].last.toISOString() : null;
}

export async function getTemuCosts(): Promise<Record<string, number>> {
  if (!pool) return {};
  const r = await pool.query<{ sku_id: string; cost: string }>('SELECT sku_id, cost FROM temu_item_costs');
  return Object.fromEntries(r.rows.map((x) => [x.sku_id, parseFloat(x.cost)]));
}

export async function setTemuCost(skuId: string, cost: number): Promise<void> {
  if (!pool) noDb();
  await pool.query(
    `INSERT INTO temu_item_costs (sku_id, cost, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (sku_id) DO UPDATE SET cost = $2, updated_at = NOW()`,
    [skuId, cost]
  );
}

export async function getTemuSettings(): Promise<TemuSettings> {
  if (!pool) return DEFAULT_SETTINGS;
  const r = await pool.query<{ value: Partial<TemuSettings> }>(
    'SELECT value FROM app_settings WHERE key = $1',
    [SETTINGS_KEY]
  );
  return { ...DEFAULT_SETTINGS, ...(r.rows[0]?.value ?? {}) };
}

export async function setTemuSettings(s: TemuSettings): Promise<void> {
  if (!pool) noDb();
  await pool.query(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ($1, $2, NOW())
     ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW()`,
    [SETTINGS_KEY, JSON.stringify(s)]
  );
}

const txKey = (r: TemuTransactionRow) => `${r.txDate}|${r.txType}|${r.refId}|${r.total.toFixed(2)}`;

export async function upsertTransactions(rows: TemuTransactionRow[]): Promise<{ inserted: number; updated: number }> {
  if (!pool) noDb();
  const client = await pool.connect();
  let inserted = 0;
  let updated = 0;
  try {
    await client.query('BEGIN');
    for (const r of rows) {
      const res = await client.query(
        `INSERT INTO temu_transactions (tx_key, tx_date, tx_type, ref_id, product_details,
           product_charges, other, total, currency, uploaded_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
         ON CONFLICT (tx_key) DO UPDATE SET product_details = EXCLUDED.product_details,
           product_charges = EXCLUDED.product_charges, other = EXCLUDED.other,
           currency = EXCLUDED.currency, uploaded_at = NOW()
         RETURNING (xmax = 0) AS inserted`,
        [txKey(r), r.txDate, r.txType, r.refId, r.productDetails, r.productCharges, r.other, r.total, r.currency]
      );
      if (res.rows[0]?.inserted) inserted++;
      else updated++;
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return { inserted, updated };
}

interface TxDbRow {
  tx_date: Date | string;
  tx_type: string;
  ref_id: string;
  product_details: string | null;
  product_charges: string;
  other: string;
  total: string;
  currency: string;
}

// node-postgres turns DATE into a local-midnight Date; format it back without
// going through UTC so the day can't shift.
function ymd(d: Date | string): string {
  if (typeof d === 'string') return d.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export async function listTransactions(from: string, to: string): Promise<TemuTransactionRow[]> {
  if (!pool) return [];
  const r = await pool.query<TxDbRow>(
    `SELECT tx_date, tx_type, ref_id, product_details, product_charges, other, total, currency
       FROM temu_transactions WHERE tx_date BETWEEN $1::date AND $2::date
      ORDER BY tx_date DESC, tx_type`,
    [from, to]
  );
  return r.rows.map((x) => ({
    txDate: ymd(x.tx_date),
    txType: x.tx_type,
    refId: x.ref_id,
    productDetails: x.product_details,
    productCharges: parseFloat(x.product_charges),
    other: parseFloat(x.other),
    total: parseFloat(x.total),
    currency: x.currency,
  }));
}
