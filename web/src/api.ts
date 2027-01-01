import type {
  BoardResponse,
  SyncImportPlan,
  SyncImportResult,
  TaskDetail,
  TaskTag,
  TasksResponse,
  TaskStatus,
  WorkdaysResponse,
} from './types';

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = init?.method ?? 'GET';
  const headers = new Headers(init?.headers);
  if (method !== 'GET' && method !== 'HEAD') {
    headers.set('X-DWQ-Request', '1');
    if (init?.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(path, { ...init, method, headers });
  const contentType = response.headers.get('content-type') ?? '';
  const payload = contentType.includes('application/json')
    ? await response.json().catch(() => null)
    : await response.text().catch(() => '');
  if (!response.ok) {
    const code = payload && typeof payload === 'object' && 'error' in payload ? String(payload.error) : `HTTP_${response.status}`;
    const hint = payload && typeof payload === 'object' && 'hint' in payload ? String(payload.hint) : '';
    throw new ApiError(response.status, code, hint || code);
  }
  return payload as T;
}

async function parseError(response: Response): Promise<never> {
  const contentType = response.headers.get('content-type') ?? '';
  const payload = contentType.includes('application/json')
    ? await response.json().catch(() => null)
    : await response.text().catch(() => '');
  const code = payload && typeof payload === 'object' && 'error' in payload ? String(payload.error) : `HTTP_${response.status}`;
  const hint = payload && typeof payload === 'object' && 'hint' in payload ? String(payload.hint) : '';
  throw new ApiError(response.status, code, hint || code);
}

export const api = {
  board: () => request<BoardResponse>('/api/board'),
  workdays: () => request<WorkdaysResponse>('/api/workdays'),
  prefs: () => request<Record<string, unknown>>('/api/prefs'),
  savePrefs: (prefs: Record<string, unknown>) => request<{ ok: true }>('/api/prefs', {
    method: 'PUT',
    body: JSON.stringify(prefs),
  }),
  tasks: (status: TaskStatus, sort: 'updated' | 'created', q = '', tagIds: string[] = []) => {
    const params = new URLSearchParams({ status, sort });
    if (q.trim()) params.set('q', q.trim());
    for (const tagId of tagIds) {
      if (tagId) params.append('tagId', tagId);
    }
    return request<TasksResponse>(`/api/tasks?${params.toString()}`);
  },
  tags: () => request<{ items: TaskTag[] }>('/api/tags'),
  task: (id: string) => request<TaskDetail>(`/api/tasks/${encodeURIComponent(id)}`),
  openWorkday: () => request<Record<string, unknown>>('/api/workday/open', { method: 'POST', body: '{}' }),
  enterToday: (id: string) => request<TaskDetail>(`/api/tasks/${encodeURIComponent(id)}/enter`, {
    method: 'POST',
    body: '{}',
  }),
  removeWorkLog: (id: string) => request<{ workLogId: string; sessionDeleted: boolean }>(
    `/api/work-logs/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  ),
  createTask: (payload: {
    openMessageId?: string;
    title?: string;
    note?: string | null;
    enterToday?: boolean;
    keepFavorite?: boolean;
  }) => request<{
    task: { id: string };
    detail: TaskDetail;
    favoriteCancel?: { attempted: boolean; ok?: boolean; code?: string | null };
  }>('/api/tasks', { method: 'POST', body: JSON.stringify(payload) }),
  updateTask: (id: string, payload: { title?: string; status?: TaskStatus; note?: string | null }) => (
    request<TaskDetail>(`/api/tasks/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    })
  ),
  saveTaskTags: (
    id: string,
    tags: Array<{ id: string | null; name: string; selected: boolean }>,
  ) => request<TaskDetail>(`/api/tasks/${encodeURIComponent(id)}/tags`, {
    method: 'PUT',
    body: JSON.stringify({ tags }),
  }),
  deleteTask: (id: string, confirmTitle: string) => (
    request<{
      taskId: string;
      deletedMessageIds: string[];
      deletedMediaKeys: string[];
      mediaCleanupFailures: Array<{ key: string; code: string }>;
    }>(`/api/tasks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      body: JSON.stringify({ confirmTitle }),
    })
  ),
  addTaskMessage: (taskId: string, messageId: string, cancelFavorite = false) => (
    request<{
      detail: TaskDetail;
      favoriteCancel?: { attempted: boolean; ok?: boolean; code?: string | null };
    }>(`/api/tasks/${encodeURIComponent(taskId)}/messages`, {
      method: 'POST',
      body: JSON.stringify({ messageId, role: 'context', cancelFavorite }),
    })
  ),
  ignoreQueue: (openMessageId: string) => request<{ ok: true }>('/api/queue/ignore', {
    method: 'POST',
    body: JSON.stringify({ openMessageId }),
  }),
  refreshQueue: () => request<{ ingest: { read: number; incomplete: boolean }; queueCount: number }>(
    '/api/queue/refresh',
    { method: 'POST', body: '{}' },
  ),
  exportDw: async () => {
    const response = await fetch('/api/sync/export');
    if (!response.ok) await parseError(response);
    const disposition = response.headers.get('content-disposition') || '';
    const filename = disposition.match(/filename="([^"]+)"/)?.[1] || 'daily-work.dw';
    return { blob: await response.blob(), filename };
  },
  inspectDw: (buffer: ArrayBuffer) => request<SyncImportPlan>('/api/sync/import/inspect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: buffer,
  }),
  applyDw: (buffer: ArrayBuffer, overwrite = false) => request<SyncImportResult>(
    `/api/sync/import/apply${overwrite ? '?overwrite=1' : ''}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: buffer,
    },
  ),
  mutate: <T>(path: string, method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', body?: unknown) => request<T>(path, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  }),
};
