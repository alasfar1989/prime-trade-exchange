import { spApiGet } from './spApiClient.js';
import { env } from '../config/env.js';

// Ordered sales from the Sales API (getOrderMetrics) — the same figures as
// Seller Central's Sales Snapshot: counted on the ORDER date in Pacific time,
// before refunds, including orders that haven't shipped yet.
//
// This is a different clock from /api/profit, which counts money when Amazon
// PAYS it out (median ~9 days after the order). Over a month the two differ by
// whatever was ordered near the edges — a Black Friday week lands in the next
// month's payouts. Verified 2026-12-03: Nov 2026 = $435,362.11 / 3,175 units,
// to the cent what Seller Central's Sales Snapshot shows.

export interface OrderedSales {
  totalSales: number;
  unitCount: number;
  orderCount: number;
  orderItemCount: number;
  currency: string;
  timeZone: string;
  interval: string;
}

const TZ = 'US/Pacific';

// "-08:00" / "-07:00" for midnight of the given YYYY-MM-DD in Pacific time.
// Offsets change with DST, so they must be worked out per date.
function pacificOffset(ymd: string): string {
  // 08:00Z is 00:00 PST or 01:00 PDT — always within the first hours of that
  // Pacific day and before the 2am DST switch, so it reads midnight's offset.
  // (Probing at noon got the fall-back day wrong: Nov 1 starts on PDT.)
  const probe = new Date(`${ymd}T08:00:00Z`);
  const name = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    timeZoneName: 'shortOffset',
  })
    .formatToParts(probe)
    .find((p) => p.type === 'timeZoneName')?.value; // e.g. "GMT-8"
  const m = name?.match(/GMT([+-])(\d{1,2})/);
  if (!m) return '-08:00';
  return `${m[1]}${m[2].padStart(2, '0')}:00`;
}

function nextDay(ymd: string): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

interface MetricsResponse {
  payload?: {
    interval: string;
    unitCount: number;
    orderItemCount: number;
    orderCount: number;
    totalSales?: { amount: number; currencyCode: string };
  }[];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// from/to are inclusive YYYY-MM-DD dates in Pacific time.
export async function fetchOrderedSales(from: string, to: string): Promise<OrderedSales> {
  const start = `${from}T00:00:00${pacificOffset(from)}`;
  const endDay = nextDay(to);
  let end = `${endDay}T00:00:00${pacificOffset(endDay)}`;
  // An interval that ends in the future is cut off at "now".
  if (Date.parse(end) > Date.now()) end = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const interval = `${start}--${end}`;

  const params = {
    marketplaceIds: env.SP_API.MARKETPLACE_ID,
    interval,
    granularity: 'Total',
    granularityTimeZone: TZ,
  };

  // Quota is 0.5 req/s, burst 15: a short back-off covers a burst of tab loads.
  let res: MetricsResponse | undefined;
  for (let attempt = 1; ; attempt++) {
    try {
      res = await spApiGet<MetricsResponse>('/sales/v1/orderMetrics', params, false);
      break;
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status !== 429 || attempt >= 4) throw err;
      await sleep(2500 * attempt);
    }
  }

  const rows = res?.payload ?? [];
  const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((a, r) => a + f(r), 0);
  return {
    totalSales: Math.round(sum((r) => r.totalSales?.amount ?? 0) * 100) / 100,
    unitCount: sum((r) => r.unitCount ?? 0),
    orderCount: sum((r) => r.orderCount ?? 0),
    orderItemCount: sum((r) => r.orderItemCount ?? 0),
    currency: rows[0]?.totalSales?.currencyCode ?? 'USD',
    timeZone: TZ,
    interval,
  };
}
