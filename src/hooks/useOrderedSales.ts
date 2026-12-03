import { useState, useEffect } from 'react';
import { fetchApi } from '../lib/api';

/** Ordered sales by order date (Pacific) — what Seller Central's Sales Snapshot shows. */
export interface OrderedSales {
  totalSales: number;
  unitCount: number;
  orderCount: number;
  orderItemCount: number;
  currency: string;
  timeZone: string;
  interval: string;
}

// from/to are YYYY-MM-DD. Independent of the profit pull: if this fails the
// Profit tab still works, the card just says so.
export function useOrderedSales(from: string, to: string) {
  const [data, setData] = useState<OrderedSales | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchApi<OrderedSales>('/sales', { from, to })
      .then((res) => { if (!cancelled) setData(res.data); })
      .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load sales'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [from, to]);

  return { data, loading, error };
}
