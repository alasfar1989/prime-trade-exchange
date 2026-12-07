import { pool } from '../db.js';

// Vendor bills for stock bought for the marketplace channels (Amazon, Temu).
// The WhatsApp chatbot logs an invoice when it is tagged "a" (Amazon) or "t"
// (Temu) and pushes it here through POST /api/bills/sync, so these purchases
// are kept on this site instead of the CP Wireless wholesale books.

export type BillChannel = 'amazon' | 'temu';

export interface BillLine {
  description: string;
  qty: number;
  rate: number;
  amount: number;
}

export interface Bill {
  id: number;
  sourceId: string;
  channel: BillChannel;
  invoiceNumber: string;
  vendor: string;
  billDate: string;        // YYYY-MM-DD
  total: number;
  units: number;
  status: string;
  lineItems: BillLine[];
  carrier: string | null;
  trackingNumber: string | null;
  shipmentStatus: string | null;
  notes: string | null;
}

export interface BillInput {
  sourceId: string;
  channel: BillChannel;
  invoiceNumber: string;
  vendor: string;
  billDate: string;
  total: number;
  status: string;
  lineItems: BillLine[];
  carrier?: string | null;
  trackingNumber?: string | null;
  shipmentStatus?: string | null;
  notes?: string | null;
}

interface Row {
  id: string;
  source_id: string;
  channel: BillChannel;
  invoice_number: string;
  vendor: string;
  bill_date: Date | string;
  total: string;
  status: string;
  line_items: BillLine[] | null;
  carrier: string | null;
  tracking_number: string | null;
  shipment_status: string | null;
  notes: string | null;
}

const COLS = `id, source_id, channel, invoice_number, vendor, bill_date, total, status,
              line_items, carrier, tracking_number, shipment_status, notes`;

function noDb(): never {
  throw new Error('Bill storage is not configured (no DATABASE_URL).');
}

// node-postgres returns DATE as a local-midnight Date; format from the local
// parts so the stored day is not shifted (same approach as expenses).
function toDateString(v: Date | string): string {
  if (typeof v === 'string') return v.slice(0, 10);
  const y = v.getFullYear();
  const m = String(v.getMonth() + 1).padStart(2, '0');
  const d = String(v.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function mapRow(r: Row): Bill {
  const lineItems = Array.isArray(r.line_items) ? r.line_items : [];
  return {
    id: Number(r.id),
    sourceId: r.source_id,
    channel: r.channel,
    invoiceNumber: r.invoice_number,
    vendor: r.vendor,
    billDate: toDateString(r.bill_date),
    total: parseFloat(r.total),
    units: lineItems.reduce((s, l) => s + (Number(l.qty) || 0), 0),
    status: r.status,
    lineItems,
    carrier: r.carrier,
    trackingNumber: r.tracking_number,
    shipmentStatus: r.shipment_status,
    notes: r.notes,
  };
}

// Bills dated within [from, to] inclusive, newest first. Bills the team
// rejected ("undo" in the chatbot) are kept in the table but never listed.
export async function listBills(from: string, to: string): Promise<Bill[]> {
  if (!pool) return [];
  const r = await pool.query(
    `SELECT ${COLS}
       FROM bills
      WHERE bill_date >= $1 AND bill_date <= $2 AND status <> 'rejected'
      ORDER BY bill_date DESC, id DESC`,
    [from, to]
  );
  return r.rows.map(mapRow);
}

// Insert or refresh bills keyed by the chatbot's own invoice id, so a re-sync
// after an edit, a tracking number or an undo updates the row in place.
export async function upsertBills(inputs: BillInput[]): Promise<number> {
  if (!pool) noDb();
  let n = 0;
  for (const b of inputs) {
    await pool.query(
      `INSERT INTO bills (source_id, channel, invoice_number, vendor, bill_date, total, status,
                          line_items, carrier, tracking_number, shipment_status, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12)
       ON CONFLICT (source_id) DO UPDATE SET
         channel = EXCLUDED.channel, invoice_number = EXCLUDED.invoice_number,
         vendor = EXCLUDED.vendor, bill_date = EXCLUDED.bill_date, total = EXCLUDED.total,
         status = EXCLUDED.status, line_items = EXCLUDED.line_items, carrier = EXCLUDED.carrier,
         tracking_number = EXCLUDED.tracking_number, shipment_status = EXCLUDED.shipment_status,
         notes = EXCLUDED.notes, updated_at = NOW()`,
      [b.sourceId, b.channel, b.invoiceNumber, b.vendor, b.billDate, b.total, b.status,
       JSON.stringify(b.lineItems), b.carrier ?? null, b.trackingNumber ?? null,
       b.shipmentStatus ?? null, b.notes ?? null]
    );
    n += 1;
  }
  return n;
}

export async function deleteBill(id: number): Promise<boolean> {
  if (!pool) noDb();
  const r = await pool.query('DELETE FROM bills WHERE id = $1', [id]);
  return (r.rowCount ?? 0) > 0;
}
