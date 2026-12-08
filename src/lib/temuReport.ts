import Papa from 'papaparse';
import { readXlsxSheet } from './xlsxReader';

// Parse Temu Seller Center's "Order report" export (.xlsx, or .csv).
//
// Only order/product/price/status columns are kept. Recipient names, phones,
// addresses, emails and serial numbers in the report are never read into the
// result, so they never leave this browser.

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
  unitPrice: number;
  basePrice: number | null;
  purchaseAt: string;
  settlementStatus: string | null;
  carrier: string | null;
}

export interface ParsedTemuReport {
  rows: TemuOrderRow[];
  skipped: string[];   // human-readable reasons for rows that couldn't be read
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

// "Nov 30, 2026, 2:43 pm EST(UTC-5)" -> "2026-11-30T14:43:00-05:00"
export function parseTemuDate(s: string): string | null {
  const m = s.trim().match(
    /^([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4}),? (\d{1,2}):(\d{2})(?::(\d{2}))? ?(am|pm)?.*?(?:UTC|GMT)([+-])(\d{1,2})(?::?(\d{2}))?/i
  );
  if (!m) {
    const t = Date.parse(s);
    return Number.isNaN(t) ? null : new Date(t).toISOString();
  }
  const month = MONTHS[m[1].toLowerCase()];
  if (!month) return null;
  let hour = Number(m[4]);
  const ampm = m[7]?.toLowerCase();
  if (ampm === 'pm' && hour < 12) hour += 12;
  if (ampm === 'am' && hour === 12) hour = 0;
  const p2 = (n: number | string) => String(n).padStart(2, '0');
  const iso = `${m[3]}-${p2(month)}-${p2(m[2])}T${p2(hour)}:${m[5]}:${m[6] ?? '00'}${m[8]}${p2(m[9])}:${m[10] ?? '00'}`;
  return Number.isNaN(Date.parse(iso)) ? null : new Date(iso).toISOString();
}

// "$1,067.12" -> 1067.12 ; "" -> null
function money(s: string | undefined): number | null {
  const t = (s ?? '').replace(/[$,\s]/g, '');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function qty(s: string | undefined): number {
  const n = Math.trunc(Number((s ?? '').replace(/,/g, '') || 0));
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function rowsToOrders(table: string[][]): ParsedTemuReport {
  const norm = (s: string) => (s ?? '').trim().toLowerCase();
  const headerIdx = table.findIndex((r) => r && norm(r[0]) === 'order id');
  if (headerIdx < 0) {
    throw new Error('This doesn\'t look like a Temu Order report — no "Order ID" header row was found.');
  }
  const header = table[headerIdx].map(norm);
  const col = (name: string) => header.indexOf(name);
  const need = ['order id', 'order item id', 'sku id', 'quantity purchased', 'purchase date', 'goods base price'];
  const missing = need.filter((n) => col(n) < 0);
  if (missing.length) throw new Error(`The report is missing columns: ${missing.join(', ')}.`);

  const c = {
    orderId: col('order id'),
    orderStatus: col('order status'),
    orderItemId: col('order item id'),
    itemStatus: col('order item status'),
    productName: col('product name'),
    variation: col('variation'),
    skuId: col('sku id'),
    qtyPurchased: col('quantity purchased'),
    qtyShipped: col('quantity shipped'),
    qtyCanceled: col('quantity canceled'),
    purchaseDate: col('purchase date'),
    activityPrice: col('activity goods base price'),
    basePrice: col('goods base price'),
    settlement: col('order settlement status'),
    carrier: col('carrier'),
  };
  const get = (r: string[], i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');

  const rows: TemuOrderRow[] = [];
  const skipped: string[] = [];
  for (const r of table.slice(headerIdx + 1)) {
    if (!r || r.every((v) => !v || !String(v).trim())) continue;
    const orderItemId = get(r, c.orderItemId);
    const label = orderItemId || get(r, c.orderId) || '(blank)';
    const purchaseAt = parseTemuDate(get(r, c.purchaseDate));
    const base = money(get(r, c.basePrice));
    const activity = money(get(r, c.activityPrice));
    const unitPrice = activity ?? base;
    if (!orderItemId || !get(r, c.orderId)) { skipped.push(`${label}: no order item ID`); continue; }
    if (!get(r, c.skuId)) { skipped.push(`${label}: no SKU ID`); continue; }
    if (!purchaseAt) { skipped.push(`${label}: unreadable purchase date`); continue; }
    if (unitPrice == null) { skipped.push(`${label}: no price`); continue; }
    rows.push({
      orderItemId,
      orderId: get(r, c.orderId),
      skuId: get(r, c.skuId),
      productName: get(r, c.productName) || get(r, c.skuId),
      variation: get(r, c.variation) || null,
      orderStatus: get(r, c.orderStatus) || get(r, c.itemStatus) || 'Unknown',
      itemStatus: get(r, c.itemStatus) || null,
      qtyPurchased: qty(get(r, c.qtyPurchased)),
      qtyShipped: qty(get(r, c.qtyShipped)),
      qtyCanceled: qty(get(r, c.qtyCanceled)),
      unitPrice,
      basePrice: base,
      purchaseAt,
      settlementStatus: get(r, c.settlement) || null,
      carrier: get(r, c.carrier) || null,
    });
  }
  return { rows, skipped };
}

export async function parseTemuReport(file: File): Promise<ParsedTemuReport> {
  if (/\.csv$/i.test(file.name)) {
    const text = await file.text();
    const parsed = Papa.parse<string[]>(text, { skipEmptyLines: false });
    return rowsToOrders(parsed.data);
  }
  if (!/\.xlsx$/i.test(file.name)) {
    throw new Error('Upload the Temu Order report as .xlsx (or .csv).');
  }
  const sheet = await readXlsxSheet(file, 'Order report');
  return rowsToOrders(sheet.rows);
}

// ---- Profit math -------------------------------------------------------

// A line is canceled when its own status says so (or, without one, the order's).
export function isCanceled(r: TemuOrderRow): boolean {
  return /cancel/i.test(r.itemStatus || r.orderStatus);
}

// Units that count as sold: purchased minus canceled; a fully canceled line is 0.
export function soldUnits(r: TemuOrderRow): number {
  if (isCanceled(r)) return 0;
  return Math.max(0, r.qtyPurchased - r.qtyCanceled);
}
