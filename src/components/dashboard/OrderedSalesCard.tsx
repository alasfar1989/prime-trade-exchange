import { ShoppingCart, AlertCircle } from 'lucide-react';
import type { OrderedSales } from '../../hooks/useOrderedSales';

interface Props {
  sales: OrderedSales | null;
  loading: boolean;
  error: string | null;
  /** Net revenue paid out in the same window, for the side-by-side note. */
  paidRevenue: number | null;
}

function money(n: number): string {
  return (n < 0 ? '-' : '') + '$' + Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Seller Central's number (by order date) next to the payout-based figures
// below it, with the reason they differ spelled out.
export function OrderedSalesCard({ sales, loading, error, paidRevenue }: Props) {
  return (
    <div className="bg-surface-0 rounded-[var(--radius-card)] shadow-[var(--shadow-card)] p-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Sales by order date</p>
          {sales ? (
            <>
              <p className="text-3xl font-bold text-brand-900 mt-2">{money(sales.totalSales)}</p>
              <p className="text-xs text-slate-400 mt-1">
                {sales.unitCount.toLocaleString()} units · {sales.orderCount.toLocaleString()} orders · matches Seller Central&apos;s Sales Snapshot
              </p>
            </>
          ) : error ? (
            <p className="text-sm text-status-red mt-2 flex items-center gap-1.5">
              <AlertCircle size={14} /> Couldn&apos;t load ordered sales
            </p>
          ) : (
            <p className="text-3xl font-bold text-slate-300 mt-2">{loading ? '…' : '—'}</p>
          )}
        </div>
        <div className="p-2 rounded-lg bg-brand-50">
          <ShoppingCart size={18} className="text-brand-500" />
        </div>
      </div>
      <p className="text-xs text-slate-500 mt-3 border-t border-surface-200 pt-3">
        Counted when the customer orders (Pacific time), before refunds, including orders not shipped yet.
        The figures below count money when Amazon <strong>pays it out</strong> — about 9 days after the order — so
        sales near the end of a period show up in the next period&apos;s payouts.
        {sales && paidRevenue != null && (
          <> Paid out in this window: <strong>{money(paidRevenue)}</strong>.</>
        )}
      </p>
    </div>
  );
}
