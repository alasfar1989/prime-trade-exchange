import { soldUnits, isCanceled, type TemuOrderRow } from './temuReport';

// Profit for Temu orders:
//   revenue  = units sold x unit price (activity price when set, else base price)
//   fees     = revenue x fee %             (estimate until the payout report lands)
//   shipping = per-order estimate, split across the order's lines by units
//   COGS     = units x the Temu SKU's unit cost
//   profit   = revenue - fees - shipping - COGS

export interface TemuTotals {
  orders: number;
  units: number;
  revenue: number;
  fees: number;
  shipping: number;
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
}

const r2 = (n: number) => Math.round(n * 100) / 100;

function empty(): TemuTotals {
  return { orders: 0, units: 0, revenue: 0, fees: 0, shipping: 0, cogs: 0, profit: 0, canceledLines: 0, unitsMissingCost: 0 };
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
  shippingPerOrder: number
) {
  // Units per order, for splitting the per-order shipping estimate.
  const orderUnits = new Map<string, number>();
  for (const r of rows) orderUnits.set(r.orderId, (orderUnits.get(r.orderId) ?? 0) + soldUnits(r));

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
    const mon = byMonth.get(month) ?? { ...empty(), month };
    bySku.set(r.skuId, sku);
    byMonth.set(month, mon);

    if (isCanceled(r) || soldUnits(r) === 0) {
      total.canceledLines++; sku.canceledLines++; mon.canceledLines++;
      continue;
    }

    const units = soldUnits(r);
    const revenue = units * r.unitPrice;
    const fees = revenue * (feePct / 100);
    const shipping = shippingPerOrder * (units / (orderUnits.get(r.orderId) || units));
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

  const finish = <T extends TemuTotals>(t: T, orders: number): T => {
    t.orders = orders;
    t.revenue = r2(t.revenue);
    t.fees = r2(t.fees);
    t.shipping = r2(t.shipping);
    t.cogs = r2(t.cogs);
    t.profit = r2(t.revenue - t.fees - t.shipping - t.cogs);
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

  return { total, skus, months };
}
