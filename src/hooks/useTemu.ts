import { useState, useEffect, useCallback } from 'react';
import { fetchApi, postApi, putApi } from '../lib/api';
import { parseTemuFile, type TemuOrderRow, type TemuTransactionRow } from '../lib/temuReport';

export interface TemuSettings {
  feePct: number;
  shippingPerOrder: number;
}

export interface UploadResult {
  kind: 'orders' | 'transactions';
  filename: string;
  received: number;
  inserted: number;
  updated: number;
  skipped: string[];
}

// Temu orders for a purchase-date range (US Eastern), plus the Temu unit-cost
// list and the fee/shipping estimates. Uploads are parsed in the browser.
export function useTemu(initialFrom: string, initialTo: string) {
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const [rows, setRows] = useState<TemuOrderRow[]>([]);
  const [transactions, setTransactions] = useState<TemuTransactionRow[]>([]);
  const [lastUpload, setLastUpload] = useState<string | null>(null);
  const [costs, setCosts] = useState<Record<string, number>>({});
  const [settings, setSettingsState] = useState<TemuSettings>({ feePct: 0, shippingPerOrder: 0 });
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadOrders = useCallback(async (f: string, t: string) => {
    setLoading(true);
    setError(null);
    try {
      const [res, tx] = await Promise.all([
        fetchApi<{ rows: TemuOrderRow[]; lastUpload: string | null }>('/temu/orders', { from: f, to: t }),
        fetchApi<TemuTransactionRow[]>('/temu/transactions', { from: f, to: t }),
      ]);
      setRows(res.data.rows);
      setLastUpload(res.data.lastUpload);
      setTransactions(tx.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Temu orders');
    } finally {
      setLoading(false);
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    loadOrders(from, to);
  }, [from, to, loadOrders]);

  useEffect(() => {
    fetchApi<Record<string, number>>('/temu/costs').then((r) => setCosts(r.data || {})).catch(() => {});
    fetchApi<TemuSettings>('/temu/settings').then((r) => setSettingsState(r.data)).catch(() => {});
  }, []);

  const setRange = useCallback((f: string, t: string) => {
    setFrom(f);
    setTo(t);
  }, []);

  const upload = useCallback(async (file: File): Promise<UploadResult> => {
    const parsed = await parseTemuFile(file);
    if (parsed.rows.length === 0) {
      throw new Error(
        parsed.skipped.length
          ? `No rows could be read (${parsed.skipped.length} skipped, e.g. ${parsed.skipped[0]}).`
          : 'The report has no order rows.'
      );
    }
    const path = parsed.kind === 'orders' ? '/temu/orders' : '/temu/transactions';
    const res = await postApi<{ inserted: number; updated: number; received: number }>(path, { rows: parsed.rows });
    await loadOrders(from, to);
    return { kind: parsed.kind, filename: file.name, ...res.data, skipped: parsed.skipped };
  }, [from, to, loadOrders]);

  const saveCost = useCallback(async (skuId: string, cost: number) => {
    await putApi(`/temu/costs/${encodeURIComponent(skuId)}`, { cost });
    setCosts((prev) => ({ ...prev, [skuId]: cost }));
  }, []);

  const saveSettings = useCallback(async (s: TemuSettings) => {
    const res = await putApi<TemuSettings>('/temu/settings', s);
    setSettingsState(res.data);
  }, []);

  return {
    from, to, setRange, rows, transactions, lastUpload, costs, settings,
    loading, loaded, error, refresh: () => loadOrders(from, to),
    upload, saveCost, saveSettings,
  };
}
