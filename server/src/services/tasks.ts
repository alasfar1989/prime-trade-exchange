import { pool } from '../db.js';

// Team to-do list shown on the dashboard's Tasks tab. Standalone: a task is a
// title, who it's for, an optional due date and a done flag. Nothing else in
// the app reads this table.

export type TaskPriority = 'low' | 'normal' | 'high';
export type TaskStatus = 'open' | 'done';

export interface Task {
  id: number;
  title: string;
  notes: string | null;
  assignee: string | null;
  dueDate: string | null;      // YYYY-MM-DD
  priority: TaskPriority;
  status: TaskStatus;
  completedAt: string | null;  // ISO timestamp
  createdAt: string;           // ISO timestamp
}

export interface TaskInput {
  title: string;
  notes?: string | null;
  assignee?: string | null;
  dueDate?: string | null;
  priority: TaskPriority;
}

interface Row {
  id: string;
  title: string;
  notes: string | null;
  assignee: string | null;
  due_date: Date | string | null;
  priority: TaskPriority;
  status: TaskStatus;
  completed_at: Date | null;
  created_at: Date;
}

const COLS = 'id, title, notes, assignee, due_date, priority, status, completed_at, created_at';

function noDb(): never {
  throw new Error('Task storage is not configured (no DATABASE_URL).');
}

// node-postgres returns DATE as a local-midnight Date; format from the local
// parts so the day doesn't shift (same reasoning as services/expenses.ts).
function toDateString(v: Date | string | null): string | null {
  if (v == null) return null;
  if (typeof v === 'string') return v.slice(0, 10);
  const y = v.getFullYear();
  const m = String(v.getMonth() + 1).padStart(2, '0');
  const d = String(v.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function mapRow(r: Row): Task {
  return {
    id: Number(r.id),
    title: r.title,
    notes: r.notes,
    assignee: r.assignee,
    dueDate: toDateString(r.due_date),
    priority: r.priority,
    status: r.status,
    completedAt: r.completed_at ? r.completed_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
  };
}

// Every open task, plus tasks finished in the last `doneDays` days. Open ones
// come first: dated before undated, soonest due date first.
export async function listTasks(doneDays: number): Promise<Task[]> {
  if (!pool) return [];
  const r = await pool.query(
    `SELECT ${COLS}
       FROM tasks
      WHERE status = 'open'
         OR completed_at >= NOW() - ($1 || ' days')::interval
      ORDER BY (status = 'done'), due_date ASC NULLS LAST, completed_at DESC NULLS LAST, id DESC`,
    [String(doneDays)]
  );
  return r.rows.map(mapRow);
}

// Names to suggest in the "Assigned to" box: anyone a task was ever given to,
// plus the active time-clock employees.
export async function listAssignees(): Promise<string[]> {
  if (!pool) return [];
  const r = await pool.query(
    `SELECT name FROM (
       SELECT DISTINCT assignee AS name FROM tasks WHERE assignee IS NOT NULL
       UNION
       SELECT name FROM employees WHERE active
     ) n ORDER BY LOWER(name)`
  );
  const hidden = new Set((await listHiddenAssignees()).map((n) => n.toLowerCase()));
  const seen = new Set<string>(hidden);
  const out: string[] = [];
  const names = [...(await listExtraAssignees()), ...(r.rows as { name: string }[]).map((row) => row.name)];
  for (const raw of names) {
    const name = raw.trim();
    const key = name.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

// Names the owner doesn't want suggested (e.g. a time-clock employee who is
// never given tasks). Stored in app_settings; only the suggestion list is
// affected — existing tasks and the time clock are untouched.
const HIDDEN_KEY = 'tasks_hidden_assignees';
// Names the owner wants always offered, whether or not they are on the time
// clock or have had a task yet.
const EXTRA_KEY = 'tasks_extra_assignees';

async function readNames(key: string): Promise<string[]> {
  if (!pool) return [];
  const r = await pool.query('SELECT value FROM app_settings WHERE key = $1', [key]);
  const v = r.rows[0]?.value;
  return Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [];
}

async function toggleName(key: string, name: string, present: boolean): Promise<string[]> {
  if (!pool) noDb();
  const lower = name.trim().toLowerCase();
  const next = (await readNames(key)).filter((n) => n.toLowerCase() !== lower);
  if (present) next.push(name.trim());
  await pool.query(
    `INSERT INTO app_settings (key, value) VALUES ($1, $2::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
    [key, JSON.stringify(next)]
  );
  return next;
}

export const listHiddenAssignees = () => readNames(HIDDEN_KEY);
export const listExtraAssignees = () => readNames(EXTRA_KEY);
export const setAssigneeHidden = (name: string, hidden: boolean) => toggleName(HIDDEN_KEY, name, hidden);
export const setAssigneeExtra = (name: string, present: boolean) => toggleName(EXTRA_KEY, name, present);

export async function createTask(input: TaskInput): Promise<Task> {
  if (!pool) noDb();
  const r = await pool.query(
    `INSERT INTO tasks (title, notes, assignee, due_date, priority)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING ${COLS}`,
    [input.title, input.notes ?? null, input.assignee ?? null, input.dueDate ?? null, input.priority]
  );
  return mapRow(r.rows[0]);
}

export async function updateTask(id: number, input: TaskInput): Promise<Task | null> {
  if (!pool) noDb();
  const r = await pool.query(
    `UPDATE tasks
        SET title = $2, notes = $3, assignee = $4, due_date = $5, priority = $6, updated_at = NOW()
      WHERE id = $1
      RETURNING ${COLS}`,
    [id, input.title, input.notes ?? null, input.assignee ?? null, input.dueDate ?? null, input.priority]
  );
  return r.rows[0] ? mapRow(r.rows[0]) : null;
}

// Tick or untick a task. completed_at is stamped when it's ticked and cleared
// when it's reopened.
export async function setTaskStatus(id: number, status: TaskStatus): Promise<Task | null> {
  if (!pool) noDb();
  const r = await pool.query(
    `UPDATE tasks
        SET status = $2,
            completed_at = CASE WHEN $2 = 'done' THEN NOW() ELSE NULL END,
            updated_at = NOW()
      WHERE id = $1
      RETURNING ${COLS}`,
    [id, status]
  );
  return r.rows[0] ? mapRow(r.rows[0]) : null;
}

export async function deleteTask(id: number): Promise<boolean> {
  if (!pool) noDb();
  const r = await pool.query('DELETE FROM tasks WHERE id = $1', [id]);
  return (r.rowCount ?? 0) > 0;
}
