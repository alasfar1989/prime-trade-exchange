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

// One line of Temu's "Transactions" export (Finance -> transactions by date
// range): order payments, shipping labels bought through Temu, reserves, etc.
export interface TemuTransactionRow {
  txDate: string;          // YYYY-MM-DD
  txType: string;
  refId: string;
  productDetails: string | null;
  productCharges: number;
  other: number;
  total: number;
  currency: string;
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

// "Nov 29, 2026" -> "2026-11-29"
function parseTxDate(s: string): string | null {
  const m = s.trim().match(/^([A-Za-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})/);
  if (m) {
    const month = MONTHS[m[1].toLowerCase()];
    if (!month) return null;
    return `${m[3]}-${String(month).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  }
  return /^\d{4}-\d{2}-\d{2}/.test(s.trim()) ? s.trim().slice(0, 10) : null;
}

function rowsToTransactions(table: string[][], headerIdx: number): { rows: TemuTransactionRow[]; skipped: string[] } {
  const header = table[headerIdx].map((h) => (h ?? '').trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const c = {
    date: col('date'), type: col('transaction type'), ref: col('order id'),
    product: col('product details'), charges: col('total product charges'),
    other: col('other'), total: col('total'), currency: col('currency'),
  };
  const missing = Object.entries({ date: c.date, 'transaction type': c.type, 'order id': c.ref, total: c.total })
    .filter(([, i]) => i < 0).map(([n]) => n);
  if (missing.length) throw new Error(`The transactions report is missing columns: ${missing.join(', ')}.`);
  const get = (r: string[], i: number) => (i >= 0 ? (r[i] ?? '').trim() : '');

  const rows: TemuTransactionRow[] = [];
  const skipped: string[] = [];
  for (const r of table.slice(headerIdx + 1)) {
    if (!r || r.every((v) => !v || !String(v).trim())) continue;
    const txDate = parseTxDate(get(r, c.date));
    const total = money(get(r, c.total));
    const label = `${get(r, c.date)} ${get(r, c.type)} ${get(r, c.ref)}`.trim();
    if (!txDate) { skipped.push(`${label}: unreadable date`); continue; }
    if (!get(r, c.type) || !get(r, c.ref)) { skipped.push(`${label}: missing type or ID`); continue; }
    if (total == null) { skipped.push(`${label}: no amount`); continue; }
    rows.push({
      txDate,
      txType: get(r, c.type),
      refId: get(r, c.ref),
      productDetails: get(r, c.product) || null,
      productCharges: money(get(r, c.charges)) ?? 0,
      other: money(get(r, c.other)) ?? 0,
      total,
      currency: get(r, c.currency) || 'USD',
    });
  }
  return { rows, skipped };
}

export type ParsedTemuFile =
  | ({ kind: 'orders' } & ParsedTemuReport)
  | { kind: 'transactions'; rows: TemuTransactionRow[]; skipped: string[] };

async function readTable(file: File): Promise<string[][]> {
  if (/\.csv$/i.test(file.name)) {
    const text = await file.text();
    return Papa.parse<string[]>(text, { skipEmptyLines: false }).data;
  }
  if (!/\.xlsx$/i.test(file.name)) {
    throw new Error('Upload a Temu report as .xlsx (or .csv).');
  }
  // Order reports name their sheet "Order report"; the Transactions export has a single sheet.
  return (await readXlsxSheet(file, 'Order report')).rows;
}

// Accepts either Temu export and tells them apart by their header row.
export async function parseTemuFile(file: File): Promise<ParsedTemuFile> {
  const table = await readTable(file);
  const txHeader = table.findIndex((r) => r?.some((v) => (v ?? '').trim().toLowerCase() === 'transaction type'));
  if (txHeader >= 0) return { kind: 'transactions', ...rowsToTransactions(table, txHeader) };
  return { kind: 'orders', ...rowsToOrders(table) };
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
