import { pool } from '../db.js';
import { hashPassword, verifyPassword } from './auth.js';

// Extra dashboard logins with LIMITED access. The owner's own login still
// comes from the DASHBOARD_USER / DASHBOARD_PASS env vars and sees everything;
// a row here is a team member who can open only the tabs listed for them.

// Tabs a limited login may be given. Anything not listed here stays owner-only.
export const GRANTABLE_TABS = ['tasks'] as const;
export type GrantableTab = (typeof GRANTABLE_TABS)[number];

export interface DashboardUser {
  id: number;
  username: string;
  name: string;
  tabs: GrantableTab[];
  active: boolean;
}

interface Row {
  id: string;
  username: string;
  name: string;
  pass_hash: string;
  tabs: unknown;
  active: boolean;
}

function noDb(): never {
  throw new Error('User storage is not configured (no DATABASE_URL).');
}

export function cleanTabs(v: unknown): GrantableTab[] {
  const list = Array.isArray(v) ? v.map((x) => String(x)) : [];
  return GRANTABLE_TABS.filter((t) => list.includes(t));
}

function mapRow(r: Row): DashboardUser {
  return { id: Number(r.id), username: r.username, name: r.name, tabs: cleanTabs(r.tabs), active: r.active };
}

export async function listUsers(): Promise<DashboardUser[]> {
  if (!pool) return [];
  const r = await pool.query('SELECT id, username, name, pass_hash, tabs, active FROM dashboard_users ORDER BY LOWER(name)');
  return r.rows.map(mapRow);
}

// Creates the login, or replaces the password/name/tabs if the username exists.
export async function saveUser(input: { username: string; name: string; password: string; tabs: GrantableTab[] }): Promise<DashboardUser> {
  if (!pool) noDb();
  const r = await pool.query(
    `INSERT INTO dashboard_users (username, name, pass_hash, tabs)
     VALUES ($1, $2, $3, $4::jsonb)
     ON CONFLICT (username) DO UPDATE
       SET name = EXCLUDED.name, pass_hash = EXCLUDED.pass_hash, tabs = EXCLUDED.tabs,
           active = TRUE, updated_at = NOW()
     RETURNING id, username, name, pass_hash, tabs, active`,
    [input.username.toLowerCase(), input.name, hashPassword(input.password), JSON.stringify(input.tabs)]
  );
  return mapRow(r.rows[0]);
}

export async function deleteUser(username: string): Promise<boolean> {
  if (!pool) noDb();
  const r = await pool.query('DELETE FROM dashboard_users WHERE username = $1', [username.toLowerCase()]);
  return (r.rowCount ?? 0) > 0;
}

// Returns the user when the username + password are right and the login is on.
export async function checkLogin(username: string, password: string): Promise<DashboardUser | null> {
  if (!pool) return null;
  const r = await pool.query(
    'SELECT id, username, name, pass_hash, tabs, active FROM dashboard_users WHERE username = $1',
    [username.toLowerCase()]
  );
  const row = r.rows[0] as Row | undefined;
  if (!row || !row.active) return null;
  if (!verifyPassword(password, row.pass_hash)) return null;
  return mapRow(row);
}
