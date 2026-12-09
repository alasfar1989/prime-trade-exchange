import { soldUnits, isCanceled, type TemuOrderRow, type TemuTransactionRow } from './temuReport';

// Profit for Temu orders:
//   revenue  = units sold x unit price (activity price when set, else base price)
//   fees     = revenue x fee %  (Temu's Transactions export shows order payments
//              paid in full, so this defaults to 0)
//   shipping = per month: ACTUAL spend on labels bought through Temu (from the
//              Transactions export) + the per-order estimate for every order
//              those labels don't cover (labels bought elsewhere), spread
//              across the month's orders by units
//   COGS     = units x the Temu SKU's unit cost
//   profit   = revenue - fees - shipping - COGS - other charges (month/total only)

export interface TemuTotals {
  orders: number;
  units: number;
  revenue: number;
  fees: number;
  shipping: number;
  otherCharges: number;
  cogs: number;
  profit: number;
  canceledLines: number;
  unitsMissingCost: number;
}

export interface TemuSkuRow extends TemuTotals {
  skuId: string;
  productName: string;
  variation: string | null;
  avgPrice: number;
  hasCost: boolean;
}

export interface TemuMonthRow extends TemuTotals {
  month: string; // YYYY-MM (US Eastern)
  temuLabels: number;       // labels bought through Temu that month
  temuLabelSpend: number;   // $ spent on them (positive)
  estimatedOrders: number;  // orders whose shipping is still the estimate
  shippingActual: boolean;  // true when every order is covered by a Temu label
}

export type TxKind = 'payment' | 'label' | 'reserve' | 'other';

export function txKind(t: TemuTransactionRow): TxKind {
  if (/^order payment$/i.test(t.txType)) return 'payment';
  if (/shipping label/i.test(t.txType)) return 'label';
  if (/reserve|released/i.test(t.txType)) return 'reserve';
  return 'other';
}

export interface TemuPayouts {
  payments: number;
  paymentCount: number;
  labels: number;          // negative = spent
  labelCount: number;      // purchases only, not adjustments
  reserves: number;        // held (-) / released (+), nets to 0 over time
  other: number;           // fees, penalties, refunds, anything else
  otherRows: TemuTransactionRow[];
  net: number;
  paidOrderIds: Set<string>;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function summarizePayouts(tx: TemuTransactionRow[]): TemuPayouts {
  const p: TemuPayouts = {
    payments: 0, paymentCount: 0, labels: 0, labelCount: 0, reserves: 0, other: 0,
    otherRows: [], net: 0, paidOrderIds: new Set(),
  };
  for (const t of tx) {
    const k = txKind(t);
    if (k === 'payment') { p.payments += t.total; p.paymentCount++; p.paidOrderIds.add(t.refId); }
    else if (k === 'label') { p.labels += t.total; if (!/adjust/i.test(t.txType)) p.labelCount++; }
    else if (k === 'reserve') p.reserves += t.total;
    else { p.other += t.total; p.otherRows.push(t); }
    p.net += t.total;
  }
  p.payments = r2(p.payments); p.labels = r2(p.labels); p.reserves = r2(p.reserves);
  p.other = r2(p.other); p.net = r2(p.net);
  return p;
}

function empty(): TemuTotals {
  return { orders: 0, units: 0, revenue: 0, fees: 0, shipping: 0, otherCharges: 0, cogs: 0, profit: 0, canceledLines: 0, unitsMissingCost: 0 };
}

function easternMonth(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit' })
    .formatToParts(new Date(iso));
  const y = parts.find((p) => p.type === 'year')?.value;
  const m = parts.find((p) => p.type === 'month')?.value;
  return `${y}-${m}`;
}

export function computeTemuProfit(
  rows: TemuOrderRow[],
  costs: Record<string, number>,
  feePct: number,
  shippingPerOrder: number,
  transactions: TemuTransactionRow[] = []
) {
  // Actual label spend and other charges per month, from the payout ledger.
  const labelSpend = new Map<string, number>();
  const labelCount = new Map<string, number>();
  const otherByMonth = new Map<string, number>();
  for (const t of transactions) {
    const month = t.txDate.slice(0, 7);
    const k = txKind(t);
    if (k === 'label') {
      labelSpend.set(month, (labelSpend.get(month) ?? 0) - t.total);
      if (!/adjust/i.test(t.txType)) labelCount.set(month, (labelCount.get(month) ?? 0) + 1);
    }
    if (k === 'other') otherByMonth.set(month, (otherByMonth.get(month) ?? 0) - t.total);
  }

  // Units and shipped orders per month, for spreading shipping.
  const monthUnits = new Map<string, number>();
  const monthOrders = new Map<string, Set<string>>();
  for (const r of rows) {
    const u = soldUnits(r);
    if (u === 0) continue;
    const m = easternMonth(r.purchaseAt);
    monthUnits.set(m, (monthUnits.get(m) ?? 0) + u);
    (monthOrders.get(m) ?? monthOrders.set(m, new Set()).get(m)!).add(r.orderId);
  }
  // Month shipping pool = Temu label spend + estimate x orders not covered by a Temu label.
  const monthShipping = new Map<string, { pool: number; labels: number; spend: number; estimated: number }>();
  for (const [m, orders] of monthOrders) {
    const labels = labelCount.get(m) ?? 0;
    const spend = labelSpend.get(m) ?? 0;
    const estimated = Math.max(0, orders.size - labels);
    monthShipping.set(m, { pool: spend + estimated * shippingPerOrder, labels, spend, estimated });
  }

  const total = empty();
  const bySku = new Map<string, TemuSkuRow>();
  const byMonth = new Map<string, TemuMonthRow>();
  const ordersAll = new Set<string>();
  const ordersBySku = new Map<string, Set<string>>();
  const ordersByMonth = new Map<string, Set<string>>();

  for (const r of rows) {
    const month = easternMonth(r.purchaseAt);
    const sku = bySku.get(r.skuId) ?? {
      ...empty(), skuId: r.skuId, productName: r.productName, variation: r.variation,
      avgPrice: 0, hasCost: costs[r.skuId] != null,
    };
    const ms = monthShipping.get(month);
    const mon = byMonth.get(month) ?? {
      ...empty(), month,
      temuLabels: ms?.labels ?? 0, temuLabelSpend: r2(ms?.spend ?? 0),
      estimatedOrders: ms?.estimated ?? 0, shippingActual: (ms?.estimated ?? 0) === 0,
    };
    bySku.set(r.skuId, sku);
    byMonth.set(month, mon);

    if (isCanceled(r) || soldUnits(r) === 0) {
      total.canceledLines++; sku.canceledLines++; mon.canceledLines++;
      continue;
    }

    const units = soldUnits(r);
    const revenue = units * r.unitPrice;
    const fees = revenue * (feePct / 100);
    const shipping = (ms?.pool ?? 0) * (units / (monthUnits.get(month) || units));
    const cost = costs[r.skuId];
    const cogs = cost != null ? units * cost : 0;
    const missing = cost != null ? 0 : units;

    for (const t of [total, sku, mon]) {
      t.units += units;
      t.revenue += revenue;
      t.fees += fees;
      t.shipping += shipping;
      t.cogs += cogs;
      t.unitsMissingCost += missing;
    }
    ordersAll.add(r.orderId);
    (ordersBySku.get(r.skuId) ?? ordersBySku.set(r.skuId, new Set()).get(r.skuId)!).add(r.orderId);
    (ordersByMonth.get(month) ?? ordersByMonth.set(month, new Set()).get(month)!).add(r.orderId);
  }

  // Other ledger charges hit the month (and total), never a single SKU.
  for (const mon of byMonth.values()) {
    mon.otherCharges = otherByMonth.get(mon.month) ?? 0;
    total.otherCharges += mon.otherCharges;
  }

  const finish = <T extends TemuTotals>(t: T, orders: number): T => {
    t.orders = orders;
    t.revenue = r2(t.revenue);
    t.fees = r2(t.fees);
    t.shipping = r2(t.shipping);
    t.otherCharges = r2(t.otherCharges);
    t.cogs = r2(t.cogs);
    t.profit = r2(t.revenue - t.fees - t.shipping - t.cogs - t.otherCharges);
    return t;
  };

  finish(total, ordersAll.size);
  const skus = [...bySku.values()].map((s) => {
    finish(s, ordersBySku.get(s.skuId)?.size ?? 0);
    s.avgPrice = s.units ? r2(s.revenue / s.units) : 0;
    return s;
  }).sort((a, b) => b.revenue - a.revenue);
  const months = [...byMonth.values()]
    .map((m) => finish(m, ordersByMonth.get(m.month)?.size ?? 0))
    .sort((a, b) => b.month.localeCompare(a.month));
  const shippingMix = {
    temuLabels: months.reduce((a, m) => a + m.temuLabels, 0),
    temuLabelSpend: r2(months.reduce((a, m) => a + m.temuLabelSpend, 0)),
    estimatedOrders: months.reduce((a, m) => a + m.estimatedOrders, 0),
  };
  return { total, skus, months, shippingMix };
}
