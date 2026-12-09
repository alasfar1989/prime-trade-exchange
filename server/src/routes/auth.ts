import { Router } from 'express';
import { env } from '../config/env.js';
import { signToken, safeEqual } from '../services/auth.js';
import { checkLogin } from '../services/users.js';

const router = Router();

router.post('/auth/login', async (req, res, next) => {
  try {
    const { username, password } = (req.body ?? {}) as { username?: string; password?: string };
    const userOk = safeEqual(String(username ?? ''), env.AUTH.USER);
    const passOk = env.AUTH.PASS.length > 0 && safeEqual(String(password ?? ''), env.AUTH.PASS);
    if (userOk && passOk) {
      res.json({ token: signToken({ sub: env.AUTH.USER, role: 'admin' }) });
      return;
    }
    // Not the owner — maybe a team member with a limited login. Their token
    // carries the tabs they may open; every data route checks it server-side.
    const member = userOk ? null : await checkLogin(String(username ?? ''), String(password ?? ''));
    if (member) {
      res.json({ token: signToken({ sub: member.username, role: 'member', name: member.name, tabs: member.tabs }) });
      return;
    }
    res.status(401).json({ error: 'Invalid username or password' });
  } catch (err) {
    next(err);
  }
});

export default router;
