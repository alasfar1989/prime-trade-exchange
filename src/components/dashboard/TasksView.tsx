import { useEffect, useMemo, useState } from 'react';
import { useTasks, type Task, type TaskInput, type TaskPriority } from '../../hooks/useTasks';
import { fetchApi } from '../../lib/api';
import { getSession } from '../../lib/auth';
import type { BillsData } from '../../hooks/useBills';
import {
  RefreshCw, AlertCircle, Plus, Pencil, Trash2, X, ChevronLeft, ChevronRight,
  ListChecks, CalendarDays, User,
} from 'lucide-react';

// Tasks & Reminders: an action list on the left and a month calendar on the
// right, modelled on the CP Wireless admin "Tasks & Reminders" page. Reminders
// are the team's own to-dos; the calendar also marks the day each Amazon/Temu
// bill came in.

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const PRIO_RANK: Record<TaskPriority, number> = { high: 0, normal: 1, low: 2 };
const PRIO_DOT: Record<TaskPriority, string> = {
  high: 'bg-status-red', normal: 'bg-brand-500', low: 'bg-slate-400',
};

const pad = (n: number) => String(n).padStart(2, '0');
// Local-time YYYY-MM-DD (toISOString() would shift the day west of UTC).
const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function shortDate(ds: string): string {
  const [y, m, d] = ds.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function daysFromToday(ds: string, today: string): number {
  return Math.round((new Date(ds + 'T00:00:00').getTime() - new Date(today + 'T00:00:00').getTime()) / 86400000);
}

function money(n: number): string {
  return '$' + n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

interface CalEvent {
  type: 'reminder' | 'bill';
  label: string;
  sub: string;
  task?: Task;
}

interface FormState {
  title: string;
  notes: string;
  dueDate: string;
  priority: TaskPriority;
  assignee: string;
}

const EMPTY_FORM: FormState = { title: '', notes: '', dueDate: '', priority: 'normal', assignee: '' };

export function TasksView() {
  const { data, loading, error, refresh, create, update, setStatus, remove } = useTasks();

  const now = new Date();
  const today = localDate(now);
  const nowMs = now.getTime();
  const [calYear, setCalYear] = useState(now.getFullYear());
  const [calMonth, setCalMonth] = useState(now.getMonth()); // 0-11
  const [openDay, setOpenDay] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Task | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [showDone, setShowDone] = useState(false);

  // Bills that arrived in the month on screen, for the calendar dots. This is
  // a nice-to-have: if it fails the calendar just shows reminders.
  const [bills, setBills] = useState<BillsData['rows']>([]);
  // Bills are owner-only, so a team login's calendar shows reminders only.
  const canSeeBills = getSession().role === 'admin';
  useEffect(() => {
    if (!canSeeBills) return;
    let cancelled = false;
    const from = `${calYear}-${pad(calMonth + 1)}-01`;
    const to = `${calYear}-${pad(calMonth + 1)}-${pad(new Date(calYear, calMonth + 1, 0).getDate())}`;
    fetchApi<BillsData>('/bills', { from, to })
      .then((res) => { if (!cancelled) setBills(res.data.rows); })
      .catch(() => { if (!cancelled) setBills([]); });
    return () => { cancelled = true; };
  }, [calYear, calMonth, canSeeBills]);

  const rows = useMemo(() => data?.rows ?? [], [data]);
  const assignees = data?.assignees ?? [];

  // Open reminders: soonest due first (so overdue lead), undated last, then
  // by priority.
  const openTasks = useMemo(() => rows
    .filter((t) => t.status === 'open')
    .sort((a, b) => {
      const ad = a.dueDate ?? '9999-99-99';
      const bd = b.dueDate ?? '9999-99-99';
      if (ad !== bd) return ad < bd ? -1 : 1;
      return PRIO_RANK[a.priority] - PRIO_RANK[b.priority];
    }), [rows]);
  const doneTasks = useMemo(() => rows.filter((t) => t.status === 'done'), [rows]);

  const overdueCount = openTasks.filter((t) => t.dueDate && t.dueDate < today).length;
  const dueTodayCount = openTasks.filter((t) => t.dueDate === today).length;
  const doneThisWeek = doneTasks.filter((t) => t.completedAt && nowMs - new Date(t.completedAt).getTime() < 7 * 86400000).length;

  const eventMap = useMemo(() => {
    const map: Record<string, CalEvent[]> = {};
    const push = (ds: string, ev: CalEvent) => { (map[ds] = map[ds] || []).push(ev); };
    openTasks.forEach((t) => {
      if (t.dueDate) {
        push(t.dueDate, { type: 'reminder', label: t.title, sub: 'Reminder' + (t.assignee ? ` · ${t.assignee}` : ''), task: t });
      }
    });
    bills.forEach((b) => {
      push(b.billDate, {
        type: 'bill',
        label: `${b.invoiceNumber || 'Bill'} received`,
        sub: `${b.vendor} · ${b.channel === 'amazon' ? 'Amazon' : 'Temu'} · ${money(b.total)}`,
      });
    });
    return map;
  }, [openTasks, bills]);

  function calStep(delta: number) {
    const d = new Date(calYear, calMonth + delta, 1);
    setCalYear(d.getFullYear());
    setCalMonth(d.getMonth());
  }
  function calToday() {
    const d = new Date();
    setCalYear(d.getFullYear());
    setCalMonth(d.getMonth());
  }

  function openAdd(presetDue?: string) {
    setEditing(null);
    setForm({ ...EMPTY_FORM, dueDate: presetDue ?? '' });
    setFormError(null);
    setOpenDay(null);
    setModalOpen(true);
  }

  function openEdit(t: Task) {
    setEditing(t);
    setForm({
      title: t.title,
      notes: t.notes ?? '',
      dueDate: t.dueDate ?? '',
      priority: t.priority,
      assignee: t.assignee ?? '',
    });
    setFormError(null);
    setOpenDay(null);
    setModalOpen(true);
  }

  async function handleSave() {
    if (!form.title.trim()) { setFormError('Title is required.'); return; }
    setSaving(true);
    setFormError(null);
    try {
      const payload: TaskInput = {
        title: form.title.trim(),
        notes: form.notes.trim() || null,
        dueDate: form.dueDate || null,
        priority: form.priority,
        assignee: form.assignee.trim() || null,
      };
      if (editing) await update(editing.id, payload);
      else await create(payload);
      setModalOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(t: Task, done: boolean) {
    setBusyId(t.id);
    try {
      await setStatus(t.id, done ? 'done' : 'open');
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(t: Task) {
    if (!confirm(`Delete reminder "${t.title}"?`)) return;
    setBusyId(t.id);
    try {
      await remove(t.id);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setBusyId(null);
    }
  }

  if (loading && !data) {
    return (
      <div className="bg-surface-0 rounded-[var(--radius-card)] shadow-[var(--shadow-card)] p-12 text-center">
        <RefreshCw size={24} className="mx-auto text-brand-500 animate-spin mb-3" />
        <p className="text-sm text-slate-400">Loading tasks…</p>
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

  const firstDow = new Date(calYear, calMonth, 1).getDay();
  const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
  const dayEvents = openDay ? (eventMap[openDay] ?? []) : [];

  function dueMeta(t: Task): { text: string; overdue: boolean } | null {
    if (!t.dueDate) return null;
    const dd = daysFromToday(t.dueDate, today);
    if (dd < 0) return { text: `overdue · ${shortDate(t.dueDate)}`, overdue: true };
    if (dd === 0) return { text: 'today', overdue: false };
    if (dd === 1) return { text: 'tomorrow', overdue: false };
    return { text: `due ${shortDate(t.dueDate)}`, overdue: false };
  }

  function reminderRow(t: Task) {
    const done = t.status === 'done';
    const meta = done ? null : dueMeta(t);
    return (
      <div
        key={t.id}
        className={`flex items-center gap-2.5 px-2.5 py-2 border border-surface-200 rounded-lg mb-1.5 hover:border-brand-300 hover:bg-brand-50/30 transition-colors ${busyId === t.id ? 'opacity-40 pointer-events-none' : ''}`}
      >
        <input
          type="checkbox" checked={done} title={done ? 'Reopen' : 'Mark done'}
          onChange={(e) => handleToggle(t, e.target.checked)}
          className="w-[18px] h-[18px] shrink-0 cursor-pointer accent-brand-500"
        />
        <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${PRIO_DOT[t.priority]}`} title={`${t.priority} priority`} />
        <button onClick={() => openEdit(t)} className="flex-1 min-w-0 text-left text-sm cursor-pointer">
          <strong className={`font-semibold ${done ? 'line-through text-slate-400' : 'text-brand-900'}`}>{t.title}</strong>
          {t.notes && <span className="text-xs text-slate-400"> · {t.notes}</span>}
          {t.assignee && (
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-brand-700 bg-brand-50 rounded-full px-2 py-0.5 ml-1.5 whitespace-nowrap align-middle">
              <User size={10} /> {t.assignee}
            </span>
          )}
        </button>
        {meta && (
          <span className={`text-xs whitespace-nowrap shrink-0 ${meta.overdue ? 'text-status-red font-bold' : 'text-slate-400'}`}>{meta.text}</span>
        )}
        <span className="flex shrink-0">
          <button onClick={() => openEdit(t)} className="p-1.5 rounded-lg hover:bg-surface-100 cursor-pointer" title="Edit">
            <Pencil size={14} className="text-slate-400" />
          </button>
          <button onClick={() => handleDelete(t)} className="p-1.5 rounded-lg hover:bg-red-50 cursor-pointer" title="Delete">
            <Trash2 size={14} className="text-status-red" />
          </button>
        </span>
      </div>
    );
  }

  const cards: { label: string; value: number; danger?: boolean }[] = [
    { label: 'Open Reminders', value: openTasks.length },
    { label: 'Due Today', value: dueTodayCount },
    { label: 'Overdue', value: overdueCount, danger: overdueCount > 0 },
    { label: 'Done This Week', value: doneThisWeek },
  ];

  return (
    <div className="space-y-6">
      {/* Summary cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {cards.map((c) => (
          <div key={c.label} className="bg-surface-0 rounded-[var(--radius-card)] shadow-[var(--shadow-card)] p-5">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">{c.label}</p>
            <p className={`text-3xl font-bold mt-2 ${c.danger ? 'text-status-red' : 'text-brand-900'}`}>{c.value}</p>
          </div>
        ))}
      </div>

      {/* Toolbar */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex-1 min-w-[200px]">
          <h2 className="text-lg font-semibold text-brand-900">Tasks &amp; Reminders</h2>
          <p className="text-xs text-slate-400">Your team's reminders and a calendar of what's due.</p>
        </div>
        <button onClick={refresh} disabled={loading} className="flex items-center gap-1.5 bg-surface-100 text-brand-900 px-3.5 py-1.5 rounded-lg font-medium text-sm border border-surface-200 hover:bg-surface-200 cursor-pointer disabled:opacity-40">
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Refresh
        </button>
        <button onClick={() => openAdd()} className="flex items-center gap-1.5 bg-brand-500 text-white px-3.5 py-1.5 rounded-lg font-medium text-sm hover:bg-brand-600 cursor-pointer">
          <Plus size={14} /> New Reminder
        </button>
      </div>

      {error && (
        <div className="flex items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          <AlertCircle size={16} className="text-status-red shrink-0" />
          <p className="text-sm text-status-red">Couldn't refresh: {error}. Showing the last list.</p>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* What needs to be done */}
        <div className="bg-surface-0 rounded-[var(--radius-card)] shadow-[var(--shadow-card)] p-5">
          <h3 className="flex items-center gap-2 text-base font-bold text-brand-900 mb-4">
            <ListChecks size={18} className="text-brand-500" /> What needs to be done
          </h3>

          <div className="flex items-center gap-2 text-sm font-semibold text-brand-900 mb-2">
            Reminders
            <span className={`text-xs font-bold rounded-full px-2 py-0.5 ${overdueCount > 0 ? 'bg-status-red text-white' : 'bg-surface-100 text-slate-600'}`}>{openTasks.length}</span>
          </div>
          {openTasks.length === 0 ? (
            <p className="text-sm text-slate-400 text-center py-6">
              All caught up. Click <strong>New Reminder</strong> to add one.
            </p>
          ) : openTasks.map(reminderRow)}

          {doneTasks.length > 0 && (
            <div className="mt-4 pt-3 border-t border-surface-200">
              <button onClick={() => setShowDone(!showDone)} className="flex items-center gap-2 text-sm font-semibold text-slate-500 hover:text-brand-900 cursor-pointer">
                <ChevronRight size={14} className={`transition-transform ${showDone ? 'rotate-90' : ''}`} />
                Done in the last {data?.doneDays ?? 30} days
                <span className="text-xs font-bold bg-surface-100 text-slate-600 rounded-full px-2 py-0.5">{doneTasks.length}</span>
              </button>
              {showDone && <div className="mt-2">{doneTasks.map(reminderRow)}</div>}
            </div>
          )}
        </div>

        {/* Calendar */}
        <div className="bg-surface-0 rounded-[var(--radius-card)] shadow-[var(--shadow-card)] p-5">
          <h3 className="flex items-center gap-2 text-base font-bold text-brand-900 mb-4">
            <CalendarDays size={18} className="text-brand-500" /> Calendar
          </h3>
          <div className="flex items-center justify-between mb-3">
            <span className="font-bold text-brand-900">{MONTHS[calMonth]} {calYear}</span>
            <span className="flex items-center gap-1">
              <button onClick={() => calStep(-1)} title="Previous month" className="p-1.5 border border-surface-200 rounded-lg hover:border-brand-300 cursor-pointer"><ChevronLeft size={14} /></button>
              <button onClick={calToday} title="Jump to today" className="px-2.5 py-1 text-xs font-medium border border-surface-200 rounded-lg hover:border-brand-300 cursor-pointer">Today</button>
              <button onClick={() => calStep(1)} title="Next month" className="p-1.5 border border-surface-200 rounded-lg hover:border-brand-300 cursor-pointer"><ChevronRight size={14} /></button>
            </span>
          </div>

          <div className="grid grid-cols-7 gap-1">
            {DOW.map((d) => (
              <div key={d} className="text-center text-[11px] font-bold uppercase text-slate-400 pb-1">{d}</div>
            ))}
            {Array.from({ length: firstDow }, (_, i) => <div key={`b${i}`} />)}
            {Array.from({ length: daysInMonth }, (_, i) => {
              const day = i + 1;
              const ds = `${calYear}-${pad(calMonth + 1)}-${pad(day)}`;
              const evs = eventMap[ds] ?? [];
              const types = [...new Set(evs.map((e) => e.type))];
              const isToday = ds === today;
              return (
                <button
                  key={ds}
                  onClick={() => setOpenDay(ds)}
                  className={`relative min-h-[62px] flex flex-col items-start justify-start text-left border rounded-md px-1.5 py-1 cursor-pointer transition-colors hover:border-brand-300 ${
                    isToday ? 'border-brand-500 ring-1 ring-brand-500' : 'border-surface-200'
                  } ${openDay === ds ? 'bg-brand-50' : 'bg-surface-0'}`}
                >
                  <span className="block text-xs font-semibold text-brand-900">{day}</span>
                  {evs.length > 0 && (
                    <>
                      <span className="flex flex-wrap gap-0.5 mt-1">
                        {types.map((t) => (
                          <span key={t} className={`w-[7px] h-[7px] rounded-full ${t === 'reminder' ? 'bg-slate-500' : 'bg-amber-500'}`} />
                        ))}
                      </span>
                      <span className="absolute top-1 right-1.5 text-[11px] text-slate-400">{evs.length}</span>
                    </>
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap gap-4 mt-4 text-xs text-slate-500">
            <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-slate-500" /> Reminder</span>
            {canSeeBills && (
              <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full bg-amber-500" /> Bill received</span>
            )}
          </div>
        </div>
      </div>

      {/* Day popup */}
      {openDay && (
        <div className="fixed inset-0 bg-black/45 flex items-center justify-center z-50 p-4" onClick={() => setOpenDay(null)}>
          <div className="bg-surface-0 rounded-[var(--radius-card)] w-full max-w-md p-6 max-h-[90vh] overflow-y-auto shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold text-brand-900">{shortDate(openDay)}, {openDay.slice(0, 4)}</h2>
              <button onClick={() => setOpenDay(null)} className="p-1 rounded-lg hover:bg-surface-100 cursor-pointer">
                <X size={18} className="text-slate-400" />
              </button>
            </div>
            {dayEvents.length === 0 ? (
              <p className="text-sm text-slate-400 py-3">Nothing scheduled.</p>
            ) : dayEvents.map((e, i) => (
              <div
                key={i}
                onClick={e.task ? () => openEdit(e.task!) : undefined}
                className={`flex items-center gap-2.5 px-2.5 py-2 border border-surface-200 rounded-lg mb-1.5 text-sm ${e.task ? 'cursor-pointer hover:border-brand-300' : ''}`}
              >
                <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${e.type === 'reminder' ? 'bg-slate-500' : 'bg-amber-500'}`} />
                <span className="min-w-0">
                  <strong className="font-semibold text-brand-900">{e.label}</strong>
                  <span className="text-xs text-slate-400"> · {e.sub}</span>
                </span>
              </div>
            ))}
            <button onClick={() => openAdd(openDay)} className="mt-3 text-sm font-semibold text-brand-500 hover:text-brand-700 cursor-pointer">
              + Add a reminder for this day
            </button>
          </div>
        </div>
      )}

      {/* New / Edit reminder */}
      {modalOpen && (
        <div className="fixed inset-0 bg-black/45 flex items-center justify-center z-50 p-4" onClick={() => !saving && setModalOpen(false)}>
          <div className="bg-surface-0 rounded-[var(--radius-card)] w-full max-w-md p-6 max-h-[90vh] overflow-y-auto shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold text-brand-900">{editing ? 'Edit Reminder' : 'New Reminder'}</h2>
              <button onClick={() => setModalOpen(false)} disabled={saving} className="p-1 rounded-lg hover:bg-surface-100 cursor-pointer">
                <X size={18} className="text-slate-400" />
              </button>
            </div>

            <div className="space-y-3">
              <label className="block">
                <span className="text-xs font-semibold text-slate-600">Title *</span>
                <input
                  type="text" value={form.title} autoFocus placeholder="Call the freight company"
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  onKeyDown={(e) => { if (e.key === 'Enter') handleSave(); }}
                  className="mt-1 w-full text-sm border border-surface-200 rounded-lg px-2.5 py-2 bg-surface-0"
                />
              </label>

              <label className="block">
                <span className="text-xs font-semibold text-slate-600">Notes</span>
                <textarea
                  rows={2} value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  className="mt-1 w-full text-sm border border-surface-200 rounded-lg px-2.5 py-2 bg-surface-0"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="text-xs font-semibold text-slate-600">Due date</span>
                  <input
                    type="date" value={form.dueDate}
                    onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
                    className="mt-1 w-full text-sm border border-surface-200 rounded-lg px-2.5 py-2 bg-surface-0"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-semibold text-slate-600">Priority</span>
                  <select
                    value={form.priority}
                    onChange={(e) => setForm({ ...form, priority: e.target.value as TaskPriority })}
                    className="mt-1 w-full text-sm border border-surface-200 rounded-lg px-2.5 py-2 bg-surface-0"
                  >
                    <option value="low">Low</option>
                    <option value="normal">Normal</option>
                    <option value="high">High</option>
                  </select>
                </label>
              </div>

              <label className="block">
                <span className="text-xs font-semibold text-slate-600">Assign to</span>
                <input
                  type="text" list="taskAssignees" value={form.assignee} placeholder="Anyone (unassigned)"
                  autoComplete="off"
                  onChange={(e) => setForm({ ...form, assignee: e.target.value })}
                  className="mt-1 w-full text-sm border border-surface-200 rounded-lg px-2.5 py-2 bg-surface-0"
                />
                <datalist id="taskAssignees">
                  {assignees.map((a) => <option key={a} value={a} />)}
                </datalist>
                <span className="text-[11px] text-slate-400">Pick a team member or type any name.</span>
              </label>

              {formError && <p className="text-sm text-status-red">{formError}</p>}
            </div>

            <div className="flex justify-end gap-2 mt-5">
              <button
                onClick={() => setModalOpen(false)} disabled={saving}
                className="bg-surface-100 text-brand-900 px-4 py-2 rounded-lg font-medium text-sm border border-surface-200 hover:bg-surface-200 cursor-pointer disabled:opacity-40"
              >
                Cancel
              </button>
              <button
                onClick={handleSave} disabled={saving}
                className="bg-brand-500 text-white px-4 py-2 rounded-lg font-medium text-sm hover:bg-brand-600 cursor-pointer disabled:opacity-40"
              >
                {saving ? 'Saving…' : editing ? 'Save Changes' : 'Create Reminder'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
