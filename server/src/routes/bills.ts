import { Router } from 'express';
import {
  listBills, upsertBills, deleteBill,
  type BillInput, type BillChannel, type BillLine,
} from '../services/bills.js';

const router = Router();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CHANNELS: BillChannel[] = ['amazon', 'temu'];
const round = (n: number) => Math.round(n * 100) / 100;
const meta = () => ({ source: 'db', cachedAt: new Date().toISOString() });

// Default window when none is given: the last 30 days.
function defaultRange(): { from: string; to: string } {
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const now = new Date();
  const start = new Date(now);
  start.setDate(start.getDate() - 30);
  return { from: fmt(start), to: fmt(now) };
}

function parseLine(raw: unknown): BillLine | null {
  const l = (raw ?? {}) as Record<string, unknown>;
  const description = String(l.description ?? '').trim();
  const qty = Number(l.qty);
  const rate = Number(l.rate);
  const amount = Number(l.amount);
  if (!description) return null;
  return {
    description: description.slice(0, 500),
    qty: Number.isFinite(qty) ? qty : 0,
    rate: Number.isFinite(rate) ? round(rate) : 0,
    amount: Number.isFinite(amount) ? round(amount) : 0,
  };
}

// Validate one bill pushed by the chatbot. Returns the input or an error.
function parseBill(raw: unknown): { input: BillInput } | { error: string } {
  const b = (raw ?? {}) as Record<string, unknown>;
  const sourceId = String(b.sourceId ?? '').trim();
  const channel = String(b.channel ?? '').trim().toLowerCase() as BillChannel;
  const invoiceNumber = String(b.invoiceNumber ?? '').trim();
  const billDate = String(b.billDate ?? '').slice(0, 10);
  const total = Number(b.total);

  if (!sourceId) return { error: 'sourceId is required.' };
  if (!CHANNELS.includes(channel)) return { error: `channel must be one of: ${CHANNELS.join(', ')}.` };
  if (!invoiceNumber) return { error: 'invoiceNumber is required.' };
  if (!DATE_RE.test(billDate)) return { error: 'billDate must be YYYY-MM-DD.' };
  if (!Number.isFinite(total)) return { error: 'total must be a number.' };

  const lines = Array.isArray(b.lineItems) ? b.lineItems.map(parseLine).filter((l): l is BillLine => !!l) : [];
  const text = (v: unknown) => {
    const s = String(v ?? '').trim();
    return s ? s.slice(0, 2000) : null;
  };
  return {
    input: {
      sourceId,
      channel,
      invoiceNumber,
      vendor: String(b.vendor ?? '').trim() || 'Unknown vendor',
      billDate,
      total: round(total),
      status: String(b.status ?? 'submitted').trim() || 'submitted',
      lineItems: lines,
      carrier: text(b.carrier),
      trackingNumber: text(b.trackingNumber),
      shipmentStatus: text(b.shipmentStatus),
      notes: text(b.notes),
    },
  };
}

// GET /api/bills?from=YYYY-MM-DD&to=YYYY-MM-DD
// -> { rows, totals: { amount, count, units }, byChannel: [...], range }
router.get('/bills', async (req, res, next) => {
  try {
    const q = req.query as Record<string, string | undefined>;
    const def = defaultRange();
    const from = q.from && DATE_RE.test(q.from) ? q.from : def.from;
    const to = q.to && DATE_RE.test(q.to) ? q.to : def.to;

    const rows = await listBills(from, to);
    const byChannel = CHANNELS.map((channel) => {
      const mine = rows.filter((r) => r.channel === channel);
      return {
        channel,
        amount: round(mine.reduce((s, r) => s + r.total, 0)),
        count: mine.length,
        units: mine.reduce((s, r) => s + r.units, 0),
      };
    });

    res.json({
      data: {
        rows,
        totals: {
          amount: round(rows.reduce((s, r) => s + r.total, 0)),
          count: rows.length,
          units: rows.reduce((s, r) => s + r.units, 0),
        },
        byChannel,
        range: { from, to },
      },
      meta: meta(),
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/bills/sync  { bills: [...] }
// Called by the WhatsApp chatbot. All-or-nothing validation: one bad bill
// rejects the batch so a partial sync is never mistaken for a full one.
router.post('/bills/sync', async (req, res, next) => {
  try {
    const list = (req.body as { bills?: unknown })?.bills;
    if (!Array.isArray(list)) {
      res.status(400).json({ error: 'bills must be an array.' });
      return;
    }
    if (list.length > 2000) {
      res.status(400).json({ error: 'Too many bills in one sync (max 2000).' });
      return;
    }
    const inputs: BillInput[] = [];
    for (let i = 0; i < list.length; i += 1) {
      const parsed = parseBill(list[i]);
      if ('error' in parsed) {
        res.status(400).json({ error: `bills[${i}]: ${parsed.error}` });
        return;
      }
      inputs.push(parsed.input);
    }
    const saved = await upsertBills(inputs);
    res.json({ data: { saved }, meta: meta() });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/bills/:id
router.delete('/bills/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'A valid bill id is required.' });
      return;
    }
    const ok = await deleteBill(id);
    if (!ok) {
      res.status(404).json({ error: 'Bill not found.' });
      return;
    }
    res.json({ data: { id }, meta: meta() });
  } catch (err) {
    next(err);
  }
});

export default router;
