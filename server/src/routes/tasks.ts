import { Router, type Request, type Response, type NextFunction } from 'express';
import type { AuthedRequest } from '../middleware/requireAuth.js';
import {
  listTasks, listAssignees, createTask, updateTask, setTaskStatus, deleteTask,
  setAssigneeHidden, setAssigneeExtra,
  type TaskInput, type TaskPriority,
} from '../services/tasks.js';

const router = Router();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PRIORITIES: TaskPriority[] = ['low', 'normal', 'high'];
// Finished tasks stay on the page this long, then drop off the list.
const DONE_DAYS = 30;

const meta = () => ({ source: 'db', cachedAt: new Date().toISOString() });

// Changing who appears in "Assign to" is the owner's call, not a team login's.
function ownerOnly(req: Request, res: Response, next: NextFunction): void {
  if ((req as AuthedRequest).authRole !== 'admin') {
    res.status(403).json({ error: 'Only the owner can change this.' });
    return;
  }
  next();
}

function parseId(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function parseBody(body: unknown): { input: TaskInput } | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const title = String(b.title ?? '').trim();
  if (!title) return { error: 'title is required.' };
  if (title.length > 300) return { error: 'title is too long (300 characters max).' };

  const dueRaw = String(b.dueDate ?? '').trim().slice(0, 10);
  if (dueRaw && !DATE_RE.test(dueRaw)) return { error: 'dueDate must be YYYY-MM-DD.' };

  const priorityRaw = String(b.priority ?? 'normal') as TaskPriority;
  if (!PRIORITIES.includes(priorityRaw)) return { error: 'priority must be low, normal or high.' };

  const notes = String(b.notes ?? '').trim();
  const assignee = String(b.assignee ?? '').trim();
  return {
    input: {
      title,
      notes: notes || null,
      assignee: assignee || null,
      dueDate: dueRaw || null,
      priority: priorityRaw,
    },
  };
}

// GET /api/tasks -> { rows, assignees, doneDays }
router.get('/tasks', async (_req, res, next) => {
  try {
    const [rows, assignees] = await Promise.all([listTasks(DONE_DAYS), listAssignees()]);
    res.json({ data: { rows, assignees, doneDays: DONE_DAYS }, meta: meta() });
  } catch (err) {
    next(err);
  }
});

// PUT /api/tasks/assignees/hidden  { name, hidden }
// Takes a name off (or puts it back on) the "Assign to" suggestions.
router.put('/tasks/assignees/hidden', ownerOnly, async (req, res, next) => {
  try {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const name = String(b.name ?? '').trim();
    if (!name) {
      res.status(400).json({ error: 'name is required.' });
      return;
    }
    res.json({ data: { hidden: await setAssigneeHidden(name, b.hidden !== false) }, meta: meta() });
  } catch (err) {
    next(err);
  }
});

// PUT /api/tasks/assignees/extra  { name, present }
// Adds (or removes) a name that is always offered in "Assign to".
router.put('/tasks/assignees/extra', ownerOnly, async (req, res, next) => {
  try {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const name = String(b.name ?? '').trim();
    if (!name) {
      res.status(400).json({ error: 'name is required.' });
      return;
    }
    res.json({ data: { extra: await setAssigneeExtra(name, b.present !== false) }, meta: meta() });
  } catch (err) {
    next(err);
  }
});

// POST /api/tasks
router.post('/tasks', async (req, res, next) => {
  try {
    const parsed = parseBody(req.body);
    if ('error' in parsed) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    res.status(201).json({ data: await createTask(parsed.input), meta: meta() });
  } catch (err) {
    next(err);
  }
});

// PUT /api/tasks/:id
router.put('/tasks/:id', async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'A valid task id is required.' });
      return;
    }
    const parsed = parseBody(req.body);
    if ('error' in parsed) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const row = await updateTask(id, parsed.input);
    if (!row) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    res.json({ data: row, meta: meta() });
  } catch (err) {
    next(err);
  }
});

// PUT /api/tasks/:id/status  { status: 'open' | 'done' }
router.put('/tasks/:id/status', async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'A valid task id is required.' });
      return;
    }
    const status = (req.body ?? {}).status;
    if (status !== 'open' && status !== 'done') {
      res.status(400).json({ error: 'status must be open or done.' });
      return;
    }
    const row = await setTaskStatus(id, status);
    if (!row) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    res.json({ data: row, meta: meta() });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/tasks/:id
router.delete('/tasks/:id', async (req, res, next) => {
  try {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'A valid task id is required.' });
      return;
    }
    if (!(await deleteTask(id))) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    res.json({ data: { id }, meta: meta() });
  } catch (err) {
    next(err);
  }
});

export default router;
