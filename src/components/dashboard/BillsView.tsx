import { Fragment, useState } from 'react';
import { useBills, type Bill, type BillChannel } from '../../hooks/useBills';
import { RefreshCw, AlertCircle, FileText, ChevronDown, ChevronRight, Trash2 } from 'lucide-react';
import { format, startOfMonth, endOfMonth, subMonths, subDays } from 'date-fns';

const fmt = (d: Date) => format(d, 'yyyy-MM-dd');

function buildPresets() {
  const now = new Date();
  const lastMonth = subMonths(now, 1);
  return [
    { key: 'last-30', label: 'Last 30 days', from: fmt(subDays(now, 30)), to: fmt(now) },
    { key: 'this-month', label: 'This month', from: fmt(startOfMonth(now)), to: fmt(endOfMonth(now)) },
    { key: 'last-month', label: 'Last month', from: fmt(startOfMonth(lastMonth)), to: fmt(endOfMonth(lastMonth)) },
    { key: 'last-90', label: 'Last 90 days', from: fmt(subDays(now, 90)), to: fmt(now) },
    { key: 'all', label: 'All time', from: '2020-01-01', to: fmt(now) },
  ];
}

function money(n: number): string {
  return (n < 0 ? '-' : '') + '$' + Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Render a stored YYYY-MM-DD without constructing a UTC Date (which would
// shift the day backwards in negative-offset timezones).
function displayDate(d: string): string {
  const [y, m, day] = d.split('-');
  return `${m}/${day}/${y}`;
}

const CHANNEL_LABEL: Record<BillChannel, string> = { amazon: 'Amazon', temu: 'Temu' };
const CHANNEL_BADGE: Record<BillChannel, string> = {
  amazon: 'bg-amber-100 text-amber-800',
  temu: 'bg-violet-100 text-violet-800',
};

const SHIPMENT_LABEL: Record<string, string> = {
  not_shipped: 'Not shipped',
  shipped: 'Shipped',
  in_transit: 'In transit',
  delivered: 'Delivered',
};

const initial = (() => {
  const now = new Date();
  return { from: fmt(subDays(now, 30)), to: fmt(now) };
})();

type ChannelFilter = 'all' | BillChannel;

export function BillsView() {
  const { data, from, to, setRange, loading, error, cachedAt, refresh, remove } = useBills(initial.from, initial.to);
  const [channel, setChannel] = useState<ChannelFilter>('all');
  const [openId, setOpenId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const presets = buildPresets();
  const activeKey = presets.find((p) => p.from === from && p.to === to)?.key;

  const allRows = data?.rows ?? [];
  const rows = channel === 'all' ? allRows : allRows.filter((r) => r.channel === channel);
  const shownTotal = rows.reduce((s, r) => s + r.total, 0);
  const shownUnits = rows.reduce((s, r) => s + r.units, 0);
  const byChannel = data?.byChannel ?? [];
  const channelTotal = (c: BillChannel) => byChannel.find((b) => b.channel === c);

  async function handleDelete(b: Bill) {
    if (!confirm(`Remove bill #${b.invoiceNumber} from ${b.vendor}? This only removes it from this page.`)) return;
    setDeletingId(b.id);
    try {
      await remove(b.id);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setDeletingId(null);
    }
  }

  function exportCsv() {
    const cell = (v: unknown) => {
      const s = v == null ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [['Date', 'Channel', 'Invoice #', 'Vendor', 'Item', 'Qty', 'Rate', 'Amount', 'Bill total', 'Tracking'].join(',')];
    rows.forEach((r) => {
      if (!r.lineItems.length) {
        lines.push([r.billDate, CHANNEL_LABEL[r.channel], r.invoiceNumber, r.vendor, '', '', '', '', r.total.toFixed(2), r.trackingNumber].map(cell).join(','));
      }
      r.lineItems.forEach((l, i) => {
        lines.push([
          r.billDate, CHANNEL_LABEL[r.channel], r.invoiceNumber, r.vendor,
          l.description, l.qty, l.rate.toFixed(2), l.amount.toFixed(2),
          i === 0 ? r.total.toFixed(2) : '', i === 0 ? r.trackingNumber : '',
        ].map(cell).join(','));
      });
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bills-${channel}-${from}-to-${to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (loading && !data) {
    return (
      <div className="bg-surface-0 rounded-[var(--radius-card)] shadow-[var(--shadow-card)] p-12 text-center">
        <RefreshCw size={24} className="mx-auto text-brand-500 animate-spin mb-3" />
        <p className="text-sm text-slate-400">Loading bills…</p>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="bg-surface-0 rounded-[var(--radius-card)] shadow-[var(--shadow-card)] p-12 text-center">
        <AlertCircle size={24} className="mx-auto text-status-red mb-3" />
        <p className="text-sm text-status-red">{error}</p>
        <button onClick={refresh} className="mt-4 bg-surface-100 text-brand-900 px-4 py-2 rounded-lg font-medium text-sm border border-surface-200 hover:bg-surface-200 cursor-pointer">Retry</button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Range + channel controls */}
      <div className="bg-surface-0 rounded-[var(--radius-card)] shadow-[var(--shadow-card)] p-4 space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap">
            {presets.map((p) => (
              <button
                key={p.key}
                onClick={() => setRange(p.from, p.to)}
                className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                  activeKey === p.key ? 'bg-brand-700 text-white' : 'bg-surface-100 text-slate-600 hover:bg-surface-200'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-3">
            {cachedAt && <span className="text-xs text-slate-400">Updated {new Date(cachedAt).toLocaleTimeString()}</span>}
            <button onClick={refresh} className="p-1.5 rounded-lg hover:bg-surface-100 cursor-pointer" disabled={loading} title="Refresh">
              <RefreshCw size={14} className={`text-slate-400 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              onClick={exportCsv}
              disabled={!rows.length}
              className="bg-surface-100 text-brand-900 px-3.5 py-1.5 rounded-lg font-medium text-sm border border-surface-200 hover:bg-surface-200 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              Export CSV
            </button>
          </div>
        </div>

        <div className="flex items-center gap-4 flex-wrap border-t border-surface-200 pt-3">
          <div className="flex items-center gap-1.5">
            {(['all', 'amazon', 'temu'] as ChannelFilter[]).map((c) => (
              <button
                key={c}
                onClick={() => setChannel(c)}
                className={`px-3 py-1.5 rounded-full text-xs font-medium transition-colors cursor-pointer ${
                  channel === c ? 'bg-brand-700 text-white' : 'bg-surface-100 text-slate-600 hover:bg-surface-200'
                }`}
              >
                {c === 'all' ? 'All channels' : CHANNEL_LABEL[c]}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-500 ml-auto">
            <input
              type="date" value={from} max={to}
              onChange={(e) => e.target.value && setRange(e.target.value, to)}
              className="text-xs text-brand-900 border border-surface-200 rounded-lg px-2 py-1.5 bg-surface-0 cursor-pointer hover:border-brand-300 transition-colors"
            />
            <span className="text-slate-400">to</span>
            <input
              type="date" value={to} min={from}
              onChange={(e) => e.target.value && setRange(from, e.target.value)}
              className="text-xs text-brand-900 border border-surface-200 rounded-lg px-2 py-1.5 bg-surface-0 cursor-pointer hover:border-brand-300 transition-colors"
            />
          </div>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          <AlertCircle size={16} className="text-status-red shrink-0" />
          <p className="text-sm text-status-red">Couldn't load this range: {error}. Showing the last data — tap the refresh icon to retry.</p>
        </div>
      )}

      <div className={`space-y-6 transition-opacity ${loading ? 'opacity-40 pointer-events-none' : ''}`}>
        {/* Summary */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="bg-surface-0 rounded-[var(--radius-card)] shadow-[var(--shadow-card)] p-6">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Total Bills</p>
            <p className="text-3xl font-bold text-brand-900 mt-2">{money(data?.totals.amount ?? 0)}</p>
            <p className="text-xs text-slate-400 mt-1">{data?.totals.count ?? 0} bills · {(data?.totals.units ?? 0).toLocaleString()} units</p>
          </div>
          {(['amazon', 'temu'] as BillChannel[]).map((c) => (
            <div key={c} className="bg-surface-0 rounded-[var(--radius-card)] shadow-[var(--shadow-card)] p-6">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">{CHANNEL_LABEL[c]}</p>
              <p className="text-3xl font-bold text-brand-900 mt-2">{money(channelTotal(c)?.amount ?? 0)}</p>
              <p className="text-xs text-slate-400 mt-1">{channelTotal(c)?.count ?? 0} bills · {(channelTotal(c)?.units ?? 0).toLocaleString()} units</p>
            </div>
          ))}
        </div>

        {/* Table */}
        <div className="bg-surface-0 rounded-[var(--radius-card)] shadow-[var(--shadow-card)] overflow-hidden">
          <div className="px-5 py-4 border-b border-surface-200 flex items-center gap-2 flex-wrap">
            <FileText size={16} className="text-brand-500" />
            <h3 className="text-sm font-semibold text-brand-900">
              Bills{channel !== 'all' ? ` · ${CHANNEL_LABEL[channel]}` : ''}
            </h3>
            <span className="text-xs text-slate-400 bg-surface-100 px-2 py-0.5 rounded-full">{rows.length}</span>
            {rows.length > 0 && (
              <span className="text-xs text-slate-500 ml-auto">{shownUnits.toLocaleString()} units · {money(shownTotal)}</span>
            )}
          </div>
          {rows.length === 0 ? (
            <div className="p-12 text-center">
              <FileText size={24} className="mx-auto text-slate-300 mb-3" />
              <p className="text-sm text-slate-500">No bills in this range.</p>
              <p className="text-xs text-slate-400 mt-1">
                Bills appear here when a vendor invoice is tagged <span className="font-semibold">A</span> (Amazon) or <span className="font-semibold">T</span> (Temu) for the chatbot in WhatsApp.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="bg-surface-50">
                    <th className="w-8 px-2 py-3" />
                    <th className="text-xs font-semibold uppercase tracking-wider text-slate-500 px-4 py-3">Date</th>
                    <th className="text-xs font-semibold uppercase tracking-wider text-slate-500 px-4 py-3">Channel</th>
                    <th className="text-xs font-semibold uppercase tracking-wider text-slate-500 px-4 py-3">Invoice #</th>
                    <th className="text-xs font-semibold uppercase tracking-wider text-slate-500 px-4 py-3">Vendor</th>
                    <th className="text-xs font-semibold uppercase tracking-wider text-slate-500 px-4 py-3 text-right">Units</th>
                    <th className="text-xs font-semibold uppercase tracking-wider text-slate-500 px-4 py-3 text-right">Total</th>
                    <th className="text-xs font-semibold uppercase tracking-wider text-slate-500 px-4 py-3">Shipment</th>
                    <th className="w-10 px-2 py-3" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const open = openId === r.id;
                    return (
                      <Fragment key={r.id}>
                        <tr
                          onClick={() => setOpenId(open ? null : r.id)}
                          className="border-b border-surface-200 hover:bg-brand-50/30 transition-colors cursor-pointer"
                        >
                          <td className="px-2 py-3 text-slate-400">
                            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                          </td>
                          <td className="px-4 py-3 text-sm text-slate-500 whitespace-nowrap">{displayDate(r.billDate)}</td>
                          <td className="px-4 py-3">
                            <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${CHANNEL_BADGE[r.channel]}`}>
                              {CHANNEL_LABEL[r.channel]}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-sm font-medium text-brand-900 whitespace-nowrap">{r.invoiceNumber}</td>
                          <td className="px-4 py-3 text-sm text-brand-900">{r.vendor}</td>
                          <td className="px-4 py-3 text-sm text-brand-900 text-right tabular-nums">{r.units.toLocaleString()}</td>
                          <td className="px-4 py-3 text-sm font-semibold text-brand-900 text-right tabular-nums whitespace-nowrap">{money(r.total)}</td>
                          <td className="px-4 py-3 text-xs text-slate-500">
                            <div>{SHIPMENT_LABEL[r.shipmentStatus ?? ''] ?? r.shipmentStatus ?? '—'}</div>
                            {r.trackingNumber && (
                              <div className="text-slate-400 tabular-nums">{r.carrier ? `${r.carrier} ` : ''}{r.trackingNumber}</div>
                            )}
                          </td>
                          <td className="px-2 py-3 text-right">
                            <button
                              onClick={(e) => { e.stopPropagation(); handleDelete(r); }}
                              disabled={deletingId === r.id}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-status-red hover:bg-red-50 cursor-pointer disabled:opacity-40"
                              title="Remove from this page"
                            >
                              <Trash2 size={14} />
                            </button>
                          </td>
                        </tr>
                        {open && (
                          <tr className="border-b border-surface-200 bg-surface-50">
                            <td />
                            <td colSpan={8} className="px-4 py-3">
                              {r.lineItems.length === 0 ? (
                                <p className="text-xs text-slate-400">No line items were read from this invoice.</p>
                              ) : (
                                <table className="w-full text-left">
                                  <thead>
                                    <tr>
                                      <th className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 py-1.5">Item</th>
                                      <th className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 py-1.5 text-right">Qty</th>
                                      <th className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 py-1.5 text-right">Rate</th>
                                      <th className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 py-1.5 text-right">Amount</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {r.lineItems.map((l, i) => (
                                      <tr key={i} className="border-t border-surface-200">
                                        <td className="py-1.5 text-xs text-brand-900">{l.description}</td>
                                        <td className="py-1.5 text-xs text-brand-900 text-right tabular-nums">{l.qty.toLocaleString()}</td>
                                        <td className="py-1.5 text-xs text-brand-900 text-right tabular-nums">{money(l.rate)}</td>
                                        <td className="py-1.5 text-xs text-brand-900 text-right tabular-nums">{money(l.amount)}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              )}
                              {r.notes && <p className="text-xs text-slate-500 mt-2 whitespace-pre-line">{r.notes}</p>}
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
