import { useState, useEffect, useCallback } from 'react';
import { fetchApi, postApi, putApi, deleteApi } from '../lib/api';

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
  completedAt: string | null;
  createdAt: string;
}

export interface TaskInput {
  title: string;
  notes?: string | null;
  assignee?: string | null;
  dueDate?: string | null;
  priority: TaskPriority;
}

export interface TasksData {
  rows: Task[];
  assignees: string[];  // names to suggest in the "Assigned to" box
  doneDays: number;     // how long finished tasks stay listed
}

// Mutations re-fetch the list so ordering and the name suggestions stay in
// step with the rows.
export function useTasks() {
  const [data, setData] = useState<TasksData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchApi<TasksData>('/tasks');
      setData(res.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load tasks');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // These throw on failure so the caller can show the message.
  const create = useCallback(async (input: TaskInput) => {
    await postApi<Task>('/tasks', input);
    await load();
  }, [load]);

  const update = useCallback(async (id: number, input: TaskInput) => {
    await putApi<Task>(`/tasks/${id}`, input);
    await load();
  }, [load]);

  const setStatus = useCallback(async (id: number, status: TaskStatus) => {
    await putApi<Task>(`/tasks/${id}/status`, { status });
    await load();
  }, [load]);

  const remove = useCallback(async (id: number) => {
    await deleteApi<{ id: number }>(`/tasks/${id}`);
    await load();
  }, [load]);

  return { data, loading, error, refresh: load, create, update, setStatus, remove };
}
