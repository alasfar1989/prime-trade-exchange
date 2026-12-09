// Client-side auth: stores the login token and talks to /auth/login.
const TOKEN_KEY = 'pte_auth_token';

const API_BASE = import.meta.env.VITE_API_URL || 'http://localhost:3002/api';
const API_KEY = import.meta.env.VITE_API_KEY || 'pte-api-2026-secret';

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

// Locally decode the token's expiry so we don't send obviously-dead tokens.
export function isAuthenticated(): boolean {
  const token = getToken();
  if (!token) return false;
  const [data] = token.split('.');
  if (!data) return false;
  try {
    const json = atob(data.replace(/-/g, '+').replace(/_/g, '/'));
    const payload = JSON.parse(json) as { exp?: number };
    if (typeof payload.exp === 'number' && payload.exp < Date.now() / 1000) {
      clearToken();
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

// Who is signed in, read from the token. The owner sees every tab; a team
// member ("member") sees only the tabs listed on their login. This only
// decides what the page shows — the server checks access on every request.
export interface Session {
  role: 'admin' | 'member';
  name: string;
  tabs: string[];
}

export function getSession(): Session {
  const fallback: Session = { role: 'admin', name: '', tabs: [] };
  const token = getToken();
  const data = token?.split('.')[0];
  if (!data) return fallback;
  try {
    const json = atob(data.replace(/-/g, '+').replace(/_/g, '/'));
    const p = JSON.parse(json) as { role?: string; name?: string; tabs?: unknown };
    if (p.role !== 'member') return fallback;
    return {
      role: 'member',
      name: String(p.name ?? ''),
      tabs: Array.isArray(p.tabs) ? p.tabs.map(String) : [],
    };
  } catch {
    return fallback;
  }
}

export async function login(username: string, password: string): Promise<void> {
  const res = await fetch(`${API_BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': API_KEY },
    body: JSON.stringify({ username, password }),
  });
  if (!res.ok) {
    let msg = 'Login failed';
    try {
      const j = await res.json();
      if (j?.error) msg = j.error;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  const { token } = (await res.json()) as { token: string };
  setToken(token);
}
