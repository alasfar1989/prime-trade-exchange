import { useState, useEffect, useCallback } from 'react';
import { fetchApi, deleteApi } from '../lib/api';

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

export interface ChannelTotal {
  channel: BillChannel;
  amount: number;
  count: number;
  units: number;
}

export interface BillsData {
  rows: Bill[];
  totals: { amount: number; count: number; units: number };
  byChannel: ChannelTotal[];
  range: { from: string; to: string };
}

// Bills are written by the WhatsApp chatbot (invoices tagged "a" or "t"), so
// this hook only reads them and removes one when asked.
export function useBills(initialFrom: string, initialTo: string) {
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const [data, setData] = useState<BillsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cachedAt, setCachedAt] = useState<string | null>(null);

  const load = useCallback(async (f: string, t: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchApi<BillsData>('/bills', { from: f, to: t });
      setData(res.data);
      setCachedAt(res.meta.cachedAt);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load bills');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(from, to);
  }, [from, to, load]);

  const setRange = useCallback((f: string, t: string) => {
    setFrom(f);
    setTo(t);
  }, []);

  const remove = useCallback(async (id: number) => {
    await deleteApi<{ id: number }>(`/bills/${id}`);
    await load(from, to);
  }, [from, to, load]);

  return {
    data, from, to, setRange, loading, error, cachedAt,
    refresh: () => load(from, to),
    remove,
  };
}
