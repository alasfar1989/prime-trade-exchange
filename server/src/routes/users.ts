import { Router } from 'express';
import { env } from '../config/env.js';
import { listUsers, saveUser, deleteUser, cleanTabs, GRANTABLE_TABS } from '../services/users.js';

// Owner-only management of the limited dashboard logins (mounted behind
// requireAuth, which admits the owner and nobody else).
const router = Router();
const meta = () => ({ source: 'db', cachedAt: new Date().toISOString() });

// GET /api/users
router.get('/users', async (_req, res, next) => {
  try {
    res.json({ data: { rows: await listUsers(), grantableTabs: GRANTABLE_TABS }, meta: meta() });
  } catch (err) {
    next(err);
  }
});

// POST /api/users  { username, name, password, tabs }
// Creates the login, or resets it if the username already exists.
router.post('/users', async (req, res, next) => {
  try {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const username = String(b.username ?? '').trim().toLowerCase();
    const name = String(b.name ?? '').trim();
    const password = String(b.password ?? '');
    const tabs = cleanTabs(b.tabs);
    if (!/^[a-z0-9._-]{2,32}$/.test(username)) {
      res.status(400).json({ error: 'username must be 2-32 letters, numbers, dots, dashes or underscores.' });
      return;
    }
    if (username === env.AUTH.USER.toLowerCase()) {
      res.status(400).json({ error: 'That username belongs to the owner login.' });
      return;
    }
    if (!name) {
      res.status(400).json({ error: 'name is required.' });
      return;
    }
    if (password.length < 8) {
      res.status(400).json({ error: 'password must be at least 8 characters.' });
      return;
    }
    if (!tabs.length) {
      res.status(400).json({ error: `tabs must include at least one of: ${GRANTABLE_TABS.join(', ')}.` });
      return;
    }
    res.status(201).json({ data: await saveUser({ username, name, password, tabs }), meta: meta() });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/users/:username
router.delete('/users/:username', async (req, res, next) => {
  try {
    if (!(await deleteUser(String(req.params.username)))) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    res.json({ data: { username: String(req.params.username).toLowerCase() }, meta: meta() });
  } catch (err) {
    next(err);
  }
});

export default router;
