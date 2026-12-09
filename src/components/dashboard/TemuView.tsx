import { useMemo, useRef, useState } from 'react';
import { format, startOfMonth, endOfMonth, subMonths, subDays, isSameDay } from 'date-fns';
import { Upload, RefreshCw, AlertCircle, AlertTriangle, CheckCircle2, Store, ShieldCheck } from 'lucide-react';
import { useTemu, type UploadResult } from '../../hooks/useTemu';
import { computeTemuProfit, summarizePayouts } from '../../lib/temuProfit';

const fmt = (d: Date) => format(d, 'yyyy-MM-dd');
const card = 'bg-surface-0 rounded-[var(--radius-card)] shadow-[var(--shadow-card)]';
const th = 'text-xs font-semibold uppercase tracking-wider text-slate-500 px-4 py-3';
const inputCls = 'text-xs text-brand-900 border border-surface-200 rounded-lg px-2 py-1.5 bg-surface-0 hover:border-brand-300 transition-colors';

function money(n: number): string {
  return (n < 0 ? '-' : '') + '$' + Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
const pct = (num: number, den: number) => (den ? `${((num / den) * 100).toFixed(1)}%` : '—');

function buildPresets() {
  const now = new Date();
  const lastMonth = subMonths(now, 1);
  return [
    { key: 'this-month', label: 'This month', from: fmt(startOfMonth(now)), to: fmt(endOfMonth(now)) },
    { key: 'last-month', label: 'Last month', from: fmt(startOfMonth(lastMonth)), to: fmt(endOfMonth(lastMonth)) },
    { key: 'last-30', label: 'Last 30 days', from: fmt(subDays(now, 30)), to: fmt(now) },
    { key: 'last-90', label: 'Last 90 days', from: fmt(subDays(now, 90)), to: fmt(now) },
  ];
}

function periodLabel(from: string, to: string): string {
  const f = new Date(from + 'T00:00:00');
  const t = new Date(to + 'T00:00:00');
  const fullMonth = f.getDate() === 1 && isSameDay(t, endOfMonth(f)) && f.getMonth() === t.getMonth();
  if (fullMonth) return format(f, 'MMMM yyyy');
  return `${format(f, 'MMM d')} – ${format(t, 'MMM d, yyyy')}`;
}

function monthLabel(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  return format(new Date(y, m - 1, 1), 'MMM yyyy');
}

const initial = (() => {
  const now = new Date();
  return { from: fmt(startOfMonth(now)), to: fmt(endOfMonth(now)) };
})();

// Inline cost editor: saves on blur / Enter, only when the value changed.
// Keyed by its saved value, so a new value from the server remounts it fresh.
function CostInput({ value, onSave }: { value: number | undefined; onSave: (n: number) => Promise<void> }) {
  const [text, setText] = useState(value != null ? String(value) : '');
  const [state, setState] = useState<'idle' | 'saving' | 'error'>('idle');

  async function commit() {
    const t = text.trim();
    if (t === (value != null ? String(value) : '')) return;
    const n = Number(t);
    if (!t || !Number.isFinite(n) || n < 0) { setState('error'); return; }
    setState('saving');
    try {
      await onSave(Math.round(n * 100) / 100);
      setState('idle');
    } catch {
      setState('error');
    }
  }

  return (
    <div className="relative inline-flex items-center">
      <span className="absolute left-2 text-xs text-slate-400">$</span>
      <input
        inputMode="decimal"
        value={text}
        placeholder="add"
        onChange={(e) => { setText(e.target.value); setState('idle'); }}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        className={`w-24 pl-5 pr-2 py-1 text-sm text-right tabular-nums rounded-md border bg-surface-0 ${
          state === 'error' ? 'border-status-red' : value == null ? 'border-amber-300 bg-amber-50/50' : 'border-surface-200'
        } ${state === 'saving' ? 'opacity-50' : ''}`}
      />
    </div>
  );
}

// Fee % and per-order shipping estimates. Keyed by the saved values, so the
// fields reset whenever the server's settings change.
function EstimateInputs({ feePct, shippingPerOrder, onSave }: {
  feePct: number;
  shippingPerOrder: number;
  onSave: (s: { feePct: number; shippingPerOrder: number }) => Promise<void>;
}) {
  const [feeText, setFeeText] = useState(String(feePct));
  const [shipText, setShipText] = useState(String(shippingPerOrder));
  const [msg, setMsg] = useState<string | null>(null);
  const dirty = feeText !== String(feePct) || shipText !== String(shippingPerOrder);

  async function save() {
    const fee = Number(feeText);
    const ship = Number(shipText);
    if (!feeText.trim() || !Number.isFinite(fee) || fee < 0 || fee > 100) { setMsg('Fee % must be 0–100.'); return; }
    if (!shipText.trim() || !Number.isFinite(ship) || ship < 0) { setMsg('Shipping must be 0 or more.'); return; }
    try {
      await onSave({ feePct: fee, shippingPerOrder: ship });
    } catch (err) {
      setMsg(err instanceof Error ? err.message : 'Save failed');
    }
  }

  return (
    <div className="flex items-center gap-3 text-xs text-slate-500 ml-auto flex-wrap">
      <label className="flex items-center gap-1.5">
        Temu fee
        <input value={feeText} onChange={(e) => { setFeeText(e.target.value); setMsg(null); }} inputMode="decimal" className={`${inputCls} w-16 text-right`} />
        %
      </label>
      <label className="flex items-center gap-1.5">
        Shipping / order $
        <input value={shipText} onChange={(e) => { setShipText(e.target.value); setMsg(null); }} inputMode="decimal" className={`${inputCls} w-16 text-right`} />
      </label>
      <button
        onClick={save}
        disabled={!dirty}
        className="bg-surface-100 text-brand-900 px-3 py-1.5 rounded-lg font-medium border border-surface-200 hover:bg-surface-200 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
      >
        Save
      </button>
      {msg && <span className="text-status-red">{msg}</span>}
    </div>
  );
}

function Stat({ title, value, sub, tone }: { title: string; value: string; sub?: string; tone?: 'good' | 'bad' | 'muted' }) {
  const color = tone === 'good' ? 'text-status-green' : tone === 'bad' ? 'text-status-red' : 'text-brand-900';
  return (
    <div className={`${card} p-5`}>
      <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">{title}</p>
      <p className={`text-2xl font-bold mt-2 tabular-nums ${color}`}>{value}</p>
      {sub && <p className="text-xs text-slate-400 mt-1">{sub}</p>}
    </div>
  );
}

export function TemuView() {
  const {
    from, to, setRange, rows, transactions, lastUpload, costs, settings,
    loading, loaded, error, refresh, upload, saveCost, saveSettings,
  } = useTemu(initial.from, initial.to);

  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadResult, setUploadResult] = useState<UploadResult | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);


  const presets = buildPresets();
  const activeKey = presets.find((p) => p.from === from && p.to === to)?.key;
  const label = periodLabel(from, to);

  const { total, skus, months, shippingMix } = useMemo(
    () => computeTemuProfit(rows, costs, settings.feePct, settings.shippingPerOrder, transactions),
    [rows, costs, settings, transactions]
  );
  const payouts = useMemo(() => summarizePayouts(transactions), [transactions]);
  const orderIds = useMemo(() => new Set(rows.filter((r) => !/cancel/i.test(r.itemStatus || r.orderStatus)).map((r) => r.orderId)), [rows]);
  const paidInRange = [...orderIds].filter((id) => payouts.paidOrderIds.has(id)).length;
  const shippingActual = shippingMix.estimatedOrders === 0;
  const skusMissingCost = skus.filter((s) => !s.hasCost && s.units > 0).length;

  async function handleFile(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    setUploadError(null);
    setUploadResult(null);
    try {
      setUploadResult(await upload(file));
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  return (
    <div className="space-y-6">
      {/* Upload */}
      <div className={`${card} p-5 space-y-3`}>
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h3 className="text-sm font-semibold text-brand-900 flex items-center gap-2">
              <Store size={16} className="text-brand-500" /> Temu orders
            </h3>
            <p className="text-xs text-slate-500 mt-1">
              Upload Temu's <b>Order report</b> (Orders → Export) and its <b>Transactions</b> export (Finance → transactions by date range) — the tab tells them apart. Re-uploading updates existing rows.
            </p>
            {lastUpload && (
              <p className="text-xs text-slate-400 mt-1">Last upload {new Date(lastUpload).toLocaleString()}</p>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button onClick={refresh} disabled={loading} className="p-1.5 rounded-lg hover:bg-surface-100 cursor-pointer" title="Refresh">
              <RefreshCw size={14} className={`text-slate-400 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,.csv"
              className="hidden"
              onChange={(e) => handleFile(e.target.files?.[0])}
            />
            <button
              onClick={() => fileRef.current?.click()}
              disabled={uploading}
              className="flex items-center gap-1.5 bg-brand-500 text-white px-3.5 py-1.5 rounded-lg font-medium text-sm hover:bg-brand-600 cursor-pointer disabled:opacity-50"
            >
              {uploading ? <RefreshCw size={14} className="animate-spin" /> : <Upload size={14} />}
              {uploading ? 'Uploading…' : 'Upload Temu report'}
            </button>
          </div>
        </div>
        <p className="text-[11px] text-slate-400 flex items-center gap-1.5">
          <ShieldCheck size={12} /> Customer names, phone numbers and addresses are read in your browser and discarded — only order, SKU, price and status are saved.
        </p>
        {uploadResult && (
          <div className="flex items-start gap-2 bg-green-50 border border-green-200 rounded-lg px-4 py-3">
            <CheckCircle2 size={16} className="text-status-green shrink-0 mt-0.5" />
            <div className="text-sm text-brand-900">
              <b>{uploadResult.filename}</b>: {uploadResult.received} {uploadResult.kind === 'orders' ? 'order lines' : 'transactions'} — {uploadResult.inserted} new, {uploadResult.updated} updated.
              {uploadResult.skipped.length > 0 && (
                <span className="block text-xs text-amber-700 mt-1">
                  {uploadResult.skipped.length} skipped: {uploadResult.skipped.slice(0, 3).join('; ')}{uploadResult.skipped.length > 3 ? '…' : ''}
                </span>
              )}
            </div>
          </div>
        )}
        {uploadError && (
          <div className="flex items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
            <AlertCircle size={16} className="text-status-red shrink-0" />
            <p className="text-sm text-status-red">{uploadError}</p>
          </div>
        )}
      </div>

      {/* Range + estimates */}
      <div className={`${card} p-4 space-y-3`}>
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
          <span className="text-xs font-semibold text-brand-700 ml-auto">{label}</span>
        </div>
        <div className="flex items-center gap-4 flex-wrap border-t border-surface-200 pt-3">
          <label className="flex items-center gap-2 text-xs text-slate-500">
            Month
            <input
              type="month"
              value={from.slice(0, 7)}
              onChange={(e) => {
                const [y, m] = e.target.value.split('-').map(Number);
                if (!y || !m) return;
                const first = new Date(y, m - 1, 1);
                setRange(fmt(startOfMonth(first)), fmt(endOfMonth(first)));
              }}
              className={`${inputCls} cursor-pointer`}
            />
          </label>
          <div className="flex items-center gap-2 text-xs text-slate-500">
            Custom
            <input type="date" value={from} max={to} onChange={(e) => e.target.value && setRange(e.target.value, to)} className={`${inputCls} cursor-pointer`} />
            <span className="text-slate-400">to</span>
            <input type="date" value={to} min={from} onChange={(e) => e.target.value && setRange(from, e.target.value)} className={`${inputCls} cursor-pointer`} />
          </div>
          <EstimateInputs
            key={`${settings.feePct}:${settings.shippingPerOrder}`}
            feePct={settings.feePct}
            shippingPerOrder={settings.shippingPerOrder}
            onSave={saveSettings}
          />
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          <AlertCircle size={16} className="text-status-red shrink-0" />
          <p className="text-sm text-status-red">Couldn't load Temu orders: {error}</p>
        </div>
      )}

      {loaded && rows.length === 0 && !error ? (
        <div className={`${card} p-12 text-center`}>
          <Store size={28} className="mx-auto text-slate-300 mb-3" />
          <p className="text-sm text-slate-500">No Temu orders for {label}.</p>
          <p className="text-xs text-slate-400 mt-1">Upload a Temu Order report that covers these dates.</p>
        </div>
      ) : (
        <div className={`space-y-6 transition-opacity ${loading ? 'opacity-40 pointer-events-none' : ''}`}>
          {/* Estimate notice */}
          {(!shippingActual || total.unitsMissingCost > 0) && (
          <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3">
            <AlertTriangle size={16} className="text-amber-600 shrink-0 mt-0.5" />
            <p className="text-xs text-amber-800">
              {!shippingActual && (
                <>Shipping is partly an <b>estimate</b>: {shippingMix.temuLabels > 0
                  ? <>{shippingMix.temuLabels} label{shippingMix.temuLabels === 1 ? ' was' : 's were'} bought through Temu ({money(shippingMix.temuLabelSpend)}, actual), but </>
                  : <>no labels bought through Temu were found for this range, so </>}
                  <b>{shippingMix.estimatedOrders} order{shippingMix.estimatedOrders === 1 ? '' : 's'}</b> use the ${settings.shippingPerOrder.toFixed(2)}/order estimate — their labels were bought elsewhere, or the Transactions export for that month isn't uploaded. </>
              )}
              {total.unitsMissingCost > 0 && (
                <> <b>{total.unitsMissingCost} unit{total.unitsMissingCost === 1 ? '' : 's'}</b> across {skusMissingCost} SKU{skusMissingCost === 1 ? '' : 's'} have no unit cost yet, so profit is overstated — add costs in the table below.</>
              )}
            </p>
          </div>
          )}

          {/* Summary */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Stat title="Revenue" value={money(total.revenue)} sub={`${total.units} units · ${total.orders} orders`} />
            <Stat
              title={shippingActual ? 'Shipping labels' : 'Shipping'}
              value={money(total.shipping)}
              sub={shippingActual
                ? 'actual, bought through Temu'
                : `${shippingMix.temuLabels ? `${money(shippingMix.temuLabelSpend)} actual + ` : ''}${shippingMix.estimatedOrders} × $${settings.shippingPerOrder.toFixed(2)} est.`}
            />
            <Stat
              title="Temu fees + other"
              value={money(total.fees + total.otherCharges)}
              sub={`${settings.feePct}% fee${total.otherCharges ? ` + ${money(total.otherCharges)} other charges` : ''}`}
            />
            <Stat title="Cost of goods" value={money(total.cogs)} sub={total.unitsMissingCost ? `${total.unitsMissingCost} units missing cost` : 'all units costed'} />
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Stat title="Net profit" value={money(total.profit)} tone={total.profit >= 0 ? 'good' : 'bad'} sub={label} />
            <Stat title="Margin" value={pct(total.profit, total.revenue)} tone={total.profit >= 0 ? 'good' : 'bad'} sub="profit ÷ revenue" />
            <Stat title="Profit / unit" value={total.units ? money(total.profit / total.units) : '—'} />
            <Stat title="Canceled lines" value={String(total.canceledLines)} tone="muted" sub="excluded from totals" />
          </div>

          {/* Payout ledger */}
          {transactions.length > 0 && (
            <div className={`${card} p-5`}>
              <div className="flex items-center gap-2 mb-4">
                <h3 className="text-sm font-semibold text-brand-900">Temu payouts · {label}</h3>
                <span className="text-xs text-slate-400">from the Transactions export, by transaction date</span>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
                <div>
                  <p className="text-xs text-slate-500">Order payments</p>
                  <p className="text-lg font-semibold text-brand-900 tabular-nums">{money(payouts.payments)}</p>
                  <p className="text-xs text-slate-400">{payouts.paymentCount} orders paid</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Shipping labels</p>
                  <p className="text-lg font-semibold text-status-red tabular-nums">{money(payouts.labels)}</p>
                  <p className="text-xs text-slate-400">
                    {payouts.labelCount} label{payouts.labelCount === 1 ? '' : 's'}
                    {payouts.labelCount > 0 && ` · avg ${money(-payouts.labels / payouts.labelCount)}`}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Other charges</p>
                  <p className={`text-lg font-semibold tabular-nums ${payouts.other < 0 ? 'text-status-red' : 'text-brand-900'}`}>{money(payouts.other)}</p>
                  <p className="text-xs text-slate-400 truncate" title={payouts.otherRows.map((t) => `${t.txDate} ${t.txType} ${money(t.total)}`).join('\n')}>
                    {payouts.otherRows.length ? `${payouts.otherRows.length} × ${[...new Set(payouts.otherRows.map((t) => t.txType))].join(', ')}` : 'none'}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Reserve held / released</p>
                  <p className="text-lg font-semibold text-brand-900 tabular-nums">{money(payouts.reserves)}</p>
                  <p className="text-xs text-slate-400">nets to $0 once released</p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Net paid to you</p>
                  <p className="text-lg font-semibold text-status-green tabular-nums">{money(payouts.net)}</p>
                  <p className="text-xs text-slate-400">{paidInRange} of {orderIds.size} orders in range paid so far</p>
                </div>
              </div>
            </div>
          )}

          {/* By SKU */}
          <div className={`${card} overflow-hidden`}>
            <div className="px-5 py-4 border-b border-surface-200 flex items-center gap-2">
              <h3 className="text-sm font-semibold text-brand-900">Profit by SKU · {label}</h3>
              <span className="text-xs text-slate-400 bg-surface-100 px-2 py-0.5 rounded-full">{skus.length}</span>
              <span className="text-xs text-slate-400 ml-auto">Unit cost saves automatically · Temu SKU IDs, separate from Amazon</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="bg-surface-50">
                    <th className={th}>Product</th>
                    <th className={`${th} text-right`}>Units</th>
                    <th className={`${th} text-right`}>Avg price</th>
                    <th className={`${th} text-right`}>Revenue</th>
                    <th className={`${th} text-right`}>Unit cost</th>
                    <th className={`${th} text-right`}>Fees + ship</th>
                    <th className={`${th} text-right`}>Profit</th>
                    <th className={`${th} text-right`}>Margin</th>
                  </tr>
                </thead>
                <tbody>
                  {skus.map((s) => (
                    <tr key={s.skuId} className="border-b border-surface-200 hover:bg-brand-50/30 transition-colors">
                      <td className="px-4 py-3 max-w-[340px]">
                        <p className="text-sm text-brand-900 truncate" title={s.productName}>{s.productName}</p>
                        <p className="text-xs text-slate-400">
                          SKU {s.skuId}{s.variation ? ` · ${s.variation}` : ''}
                          {s.canceledLines > 0 && ` · ${s.canceledLines} canceled`}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-sm text-right tabular-nums">{s.units}</td>
                      <td className="px-4 py-3 text-sm text-right tabular-nums text-slate-500">{s.units ? money(s.avgPrice) : '—'}</td>
                      <td className="px-4 py-3 text-sm text-right tabular-nums">{money(s.revenue)}</td>
                      <td className="px-4 py-3 text-right">
                        <CostInput key={`${s.skuId}:${costs[s.skuId] ?? ''}`} value={costs[s.skuId]} onSave={(n) => saveCost(s.skuId, n)} />
                      </td>
                      <td className="px-4 py-3 text-sm text-right tabular-nums text-slate-500">{money(s.fees + s.shipping)}</td>
                      <td className={`px-4 py-3 text-sm text-right tabular-nums font-semibold ${
                        !s.hasCost ? 'text-slate-400' : s.profit >= 0 ? 'text-status-green' : 'text-status-red'
                      }`}>
                        {s.hasCost ? money(s.profit) : '—'}
                      </td>
                      <td className="px-4 py-3 text-sm text-right tabular-nums text-slate-500">{s.hasCost ? pct(s.profit, s.revenue) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* By month */}
          {months.length > 0 && (
            <div className={`${card} overflow-hidden`}>
              <div className="px-5 py-4 border-b border-surface-200">
                <h3 className="text-sm font-semibold text-brand-900">By month</h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="bg-surface-50">
                      <th className={th}>Month</th>
                      <th className={`${th} text-right`}>Orders</th>
                      <th className={`${th} text-right`}>Units</th>
                      <th className={`${th} text-right`}>Revenue</th>
                      <th className={`${th} text-right`}>Fees</th>
                      <th className={`${th} text-right`}>Shipping</th>
                      <th className={`${th} text-right`}>Other</th>
                      <th className={`${th} text-right`}>COGS</th>
                      <th className={`${th} text-right`}>Profit</th>
                      <th className={`${th} text-right`}>Margin</th>
                    </tr>
                  </thead>
                  <tbody>
                    {months.map((m) => (
                      <tr key={m.month} className="border-b border-surface-200">
                        <td className="px-4 py-3 text-sm text-brand-900">{monthLabel(m.month)}</td>
                        <td className="px-4 py-3 text-sm text-right tabular-nums">{m.orders}</td>
                        <td className="px-4 py-3 text-sm text-right tabular-nums">{m.units}</td>
                        <td className="px-4 py-3 text-sm text-right tabular-nums">{money(m.revenue)}</td>
                        <td className="px-4 py-3 text-sm text-right tabular-nums text-slate-500">{money(m.fees)}</td>
                        <td className="px-4 py-3 text-sm text-right tabular-nums text-slate-500">
                          {money(m.shipping)}{!m.shippingActual && (
                            <span className="text-xs text-amber-600 ml-1" title={`${m.temuLabels} Temu labels (${money(m.temuLabelSpend)}) + ${m.estimatedOrders} orders estimated`}>
                              {m.temuLabels ? 'part est.' : 'est.'}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-sm text-right tabular-nums text-slate-500">{money(m.otherCharges)}</td>
                        <td className="px-4 py-3 text-sm text-right tabular-nums text-slate-500">{money(m.cogs)}</td>
                        <td className={`px-4 py-3 text-sm text-right tabular-nums font-semibold ${m.profit >= 0 ? 'text-status-green' : 'text-status-red'}`}>
                          {money(m.profit)}{m.unitsMissingCost > 0 && <span className="text-amber-600">*</span>}
                        </td>
                        <td className="px-4 py-3 text-sm text-right tabular-nums text-slate-500">{pct(m.profit, m.revenue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {months.some((m) => m.unitsMissingCost > 0) && (
                <p className="text-xs text-amber-700 px-5 py-2">* some units that month have no unit cost, so profit is overstated.</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
