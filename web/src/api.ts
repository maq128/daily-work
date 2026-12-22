import type {
  BoardResponse,
  TaskDetail,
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

export const api = {
  board: () => request<BoardResponse>('/api/board'),
  workdays: () => request<WorkdaysResponse>('/api/workdays'),
  tasks: (status: TaskStatus, sort: 'updated' | 'created', q = '') => {
    const params = new URLSearchParams({ status, sort });
    if (q.trim()) params.set('q', q.trim());
    return request<TasksResponse>(`/api/tasks?${params.toString()}`);
  },
  task: (id: string) => request<TaskDetail>(`/api/tasks/${encodeURIComponent(id)}`),
  mutate: <T>(path: string, method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', body?: unknown) => request<T>(path, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
  }),
};
