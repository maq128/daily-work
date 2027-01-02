import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App, { splitterGridTemplates } from './App';
import { cancelHandoffClose } from './clipboard';
import type { DesktopAction, DesktopConfig, DesktopDwsStatus, DesktopThemeState } from './desktop';
import type { BoardResponse, ProviderInfo, SyncImportPlan, TaskDetail, TaskSummary, TaskTag, WorkdayGroup } from './types';

const TODAY = '2026-12-22';
const TOMORROW = '2026-12-23';

function workDateText(workDate: string, includeYear = true): string {
  const [year, month, day] = workDate.split('-').map(Number);
  return includeYear ? `${year}年${month}月${day}日` : `${month}月${day}日`;
}

function taskSummary(overrides: Partial<TaskSummary> = {}): TaskSummary {
  return {
    id: 't1',
    title: '任务一',
    status: 'todo',
    note: null,
    sourceKind: 'external',
    sourceProviderId: 'dingtalk',
    createdAt: '2026-12-22T01:00:00.000Z',
    updatedAt: '2026-12-22T01:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    openSession: null,
    tags: [],
    workLogId: null,
    workDate: null,
    cardMessage: {
      id: 'm1',
      providerId: 'dingtalk',
      externalId: 'msg-1==',
      containerId: 'cid-1==',
      containerName: '示例群',
      senderName: '成员甲',
      itemTime: '2026-12-22T09:00:00+08:00',
      itemType: 'text',
      text: '请跟进示例任务',
      locator: '示例任务',
      sourceValid: true,
    },
    ...overrides,
  };
}

function taskDetail(overrides: Partial<TaskDetail> = {}): TaskDetail {
  const base = taskSummary();
  return {
    ...base,
    allTags: [],
    sessions: [],
    messages: [{
      id: 'm1',
      providerId: 'dingtalk',
      externalId: 'msg-1==',
      containerId: 'cid-1==',
      containerName: '示例群',
      senderName: '成员甲',
      itemTime: '2026-12-22T09:00:00+08:00',
      itemType: 'text',
      text: '请跟进示例任务',
      media: [],
      locator: '示例任务',
      sourceValid: true,
      role: 'source',
    }],
    history: [{ from: null, to: 'todo', reason: 'edit', at: '2026-12-22T01:00:00.000Z' }],
    workLogs: [],
    ...overrides,
  };
}

interface MockState {
  board: BoardResponse;
  workdays: WorkdayGroup[];
  tasks: Record<'todo' | 'doing' | 'done' | 'hold', TaskSummary[]>;
  detail: TaskDetail;
  tags: TaskTag[];
  providers: ProviderInfo[];
  prefs: Record<string, unknown>;
  syncPlan?: SyncImportPlan;
  identityMissing?: boolean;
  calls: Array<{ url: string; method: string; headers: Headers; body: unknown }>;
}

function initialQueue() {
  return {
    itemId: 'item-q',
    providerId: 'dingtalk',
    externalId: 'msg-q==',
    containerId: 'cid-q==',
    containerName: '示例群',
    senderName: '成员乙',
    itemTime: '2026-12-22T10:00:00+08:00',
    itemType: 'text',
    text: '请把这条消息转成任务',
    media: [],
    locator: '示例消息',
    firstSeenAt: '2026-12-22T02:00:00.000Z',
    degraded: { level: 'ok', hint: null },
    alternatives: [],
    suggestion: '请把这条消息转成任务',
    existingTask: null,
  };
}

function makeState(): MockState {
  const task = taskSummary();
  const detail = taskDetail();
  return {
    board: {
      today: TODAY,
      hasWorkday: false,
      items: [],
      counts: { todo: 1, doing: 0, done: 0, hold: 0 },
      queue: [initialQueue()],
      queueCount: 1,
    },
    workdays: [],
    tasks: { todo: [task], doing: [], done: [], hold: [] },
    detail,
    tags: [],
    providers: [{
      id: 'dingtalk',
      displayName: '钉钉',
      enabled: true,
      capabilities: ['sync', 'detail', 'acknowledge', 'handoff', 'identity', 'runtime'],
      labels: { sync: '同步钉钉收藏', acknowledge: '移除钉钉收藏', acknowledgeShort: '钉钉收藏' },
      status: { configured: true, healthy: true, message: 'dws 可用' },
    }],
    prefs: { splitter: { vRatio: 0.34, hRatio: 0.57 } },
    calls: [],
  };
}

function reply(data: unknown, status = 200): Promise<Response> {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => data,
    text: async () => JSON.stringify(data),
  } as Response);
}

function installFetch(state: MockState) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
    state.calls.push({ url, method, headers, body });
    const parsed = new URL(url, 'http://127.0.0.1');
    const pathname = parsed.pathname;

    if (pathname === '/api/board' && method === 'GET') return reply(state.board);
    if (pathname === '/api/providers' && method === 'GET') return reply({ items: state.providers });
    if (pathname === '/api/workdays' && method === 'GET') return reply({ items: state.workdays });
    if (pathname === '/api/prefs' && method === 'GET') return reply(state.prefs);
    if (pathname === '/api/prefs' && method === 'PUT') {
      state.prefs = { ...state.prefs, ...(body as Record<string, unknown>) };
      return reply({ ok: true });
    }
    if (pathname === '/api/tasks' && method === 'GET') {
      const status = parsed.searchParams.get('status') as keyof MockState['tasks'];
      const needle = (parsed.searchParams.get('q') || '').trim().toLowerCase();
      const tagIds = parsed.searchParams.getAll('tagId');
      const allTasks = Object.values(state.tasks).flat();
      const totalCounts = { todo: 0, doing: 0, done: 0, hold: 0 };
      for (const task of allTasks) totalCounts[task.status] += 1;
      const matching = allTasks.filter((task) => {
        if (tagIds.length && !task.tags.some((tag) => tagIds.includes(tag.id))) return false;
        if (!needle) return true;
        return [task.title, task.note, task.cardMessage?.text]
          .some((value) => String(value ?? '').toLowerCase().includes(needle));
      });
      const counts = { todo: 0, doing: 0, done: 0, hold: 0 };
      for (const task of matching) counts[task.status] += 1;
      return reply({
        items: status ? matching.filter((task) => task.status === status) : matching,
        counts,
        totalCounts,
      });
    }
    if (pathname === '/api/workday/open' && method === 'POST') {
      state.board.hasWorkday = true;
      state.workdays = [{ workDate: TODAY, openAt: '2026-12-22T02:00:00.000Z', closeAt: null, items: [] }];
      return reply({ work_date: TODAY });
    }
    if (pathname === '/api/tasks' && method === 'POST') {
      const payload = body as {
        providerId?: string;
        externalId?: string;
        title?: string;
        note?: string | null;
        enterToday?: boolean;
        keepExternal?: boolean;
      };
      const manual = !payload.externalId;
      const next = taskDetail({
        id: manual ? 't-manual' : 't-new',
        title: payload.title || '新任务',
        note: payload.note ?? null,
        sourceKind: manual ? 'manual' : 'external',
        sourceProviderId: manual ? null : payload.providerId || null,
        updatedAt: '2026-12-22T03:00:00.000Z',
        messages: manual ? [] : [{
          id: 'm-new',
          providerId: payload.providerId || 'dingtalk',
          externalId: payload.externalId || 'msg-q==',
          containerId: 'cid-q==',
          containerName: '示例群',
          senderName: '成员乙',
          itemTime: '2026-12-22T10:00:00+08:00',
          itemType: 'text',
          text: '请把这条消息转成任务',
          media: [],
          locator: '示例消息',
          sourceValid: true,
          role: 'source',
        }],
      });
      state.detail = next;
      state.tasks.todo.unshift(next);
      if (!manual) {
        state.board.queue = [];
        state.board.queueCount = 0;
      }
      state.board.counts.todo = 2;
      return reply({
        task: { id: next.id },
        detail: next,
        acknowledge: manual ? undefined : payload.keepExternal ? { attempted: false } : { attempted: true, ok: true },
      });
    }
    const enterMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/enter$/);
    if (enterMatch && method === 'POST') {
      const id = decodeURIComponent(enterMatch[1]);
      const open = { id: 's-open', startAt: '2026-12-22T02:10:00.000Z', workDate: TODAY };
      const nextDetail = {
        ...state.detail,
        id,
        status: 'doing' as const,
        openSession: open,
        startedAt: open.startAt,
        updatedAt: '2026-12-22T02:10:00.000Z',
        sessions: [{ ...open, workDate: TODAY, endAt: null, open: true, closeReason: null, zeroLength: false }],
        workLogs: [{ id: 'wl-1', workDate: TODAY, createdAt: open.startAt }],
      };
      state.detail = nextDetail;
      const summary = taskSummary({ ...nextDetail, workLogId: 'wl-1', workDate: TODAY });
      state.tasks.todo = state.tasks.todo.filter((task) => task.id !== id);
      state.tasks.doing = [summary];
      state.workdays = [
        ...state.workdays.filter((day) => day.workDate !== TODAY),
        { workDate: TODAY, openAt: '2026-12-22T02:00:00.000Z', closeAt: null, items: [summary] },
      ];
      state.board.items = [summary];
      return reply(nextDetail);
    }
    const deleteMatch = pathname.match(/^\/api\/work-logs\/([^/]+)$/);
    if (deleteMatch && method === 'DELETE') {
      state.workdays = state.workdays.map((day) => ({ ...day, items: [] }));
      state.board.items = [];
      state.detail = { ...state.detail, workLogs: [] };
      return reply({ workLogId: decodeURIComponent(deleteMatch[1]), sessionDeleted: false });
    }
    const attachMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/items$/);
    if (attachMatch && method === 'POST') {
      const payload = body as { providerId: string; externalId: string };
      const item = state.board.queue.find((entry) => (
        entry.providerId === payload.providerId && entry.externalId === payload.externalId
      ));
      if (!item) return reply({ error: 'EXTERNAL_ITEM_NOT_FOUND' }, 404);
      const added = {
        id: `m-${payload.externalId}`,
        providerId: item.providerId,
        externalId: item.externalId,
        containerId: item.containerId,
        containerName: item.containerName,
        senderName: item.senderName,
        itemTime: item.itemTime,
        itemType: item.itemType,
        text: item.text,
        media: item.media,
        locator: item.locator,
        sourceValid: true,
        role: 'context',
      };
      state.detail = {
        ...state.detail,
        messages: [...state.detail.messages, added],
        updatedAt: '2026-12-22T05:00:00.000Z',
      };
      state.board.queue = state.board.queue.filter((entry) => entry.externalId !== payload.externalId);
      state.board.queueCount = state.board.queue.length;
      return reply({ detail: state.detail, acknowledge: { attempted: true, ok: true } });
    }
    const tagMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/tags$/);
    if (tagMatch && method === 'PUT') {
      const id = decodeURIComponent(tagMatch[1]);
      const draft = (body as {
        tags: Array<{ id: string | null; name: string; selected: boolean }>;
      }).tags;
      const existingIds = new Set(state.detail.allTags.map((tag) => tag.id));
      const allTags = draft.map((tag, index) => ({
        id: tag.id ?? `tag-new-${existingIds.size + index + 1}`,
        name: tag.name,
      }));
      const selectedIds = new Set(draft.flatMap((tag, index) => tag.selected ? [allTags[index].id] : []));
      const selectedTags = allTags.filter((tag) => selectedIds.has(tag.id));
      const orderExisting = (tags: TaskSummary['tags']) => {
        const selected = new Set(tags.map((tag) => tag.id));
        return allTags.filter((tag) => selected.has(tag.id));
      };
      const applyTags = (task: TaskSummary): TaskSummary => ({
        ...task,
        tags: task.id === id ? selectedTags : orderExisting(task.tags),
      });
      state.detail = { ...state.detail, id, allTags, tags: selectedTags };
      state.tags = allTags.map(({ id: tagId, name }) => ({ id: tagId, name }));
      for (const status of ['todo', 'doing', 'done', 'hold'] as const) {
        state.tasks[status] = state.tasks[status].map(applyTags);
      }
      state.board.items = state.board.items.map(applyTags);
      state.workdays = state.workdays.map((day) => ({ ...day, items: day.items.map(applyTags) }));
      return reply(state.detail);
    }
    if (pathname === '/api/tags' && method === 'GET') {
      return reply({ items: state.tags });
    }
    const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);
    if (taskMatch && method === 'DELETE') {
      const id = decodeURIComponent(taskMatch[1]);
      const allTasks = Object.values(state.tasks).flat();
      const target = allTasks.find((task) => task.id === id) || (state.detail.id === id ? state.detail : null);
      if (!target || (body as { confirmTitle?: string } | null)?.confirmTitle !== target.title) {
        return reply({ error: 'CONFIRM_MISMATCH' }, 400);
      }
      for (const status of ['todo', 'doing', 'done', 'hold'] as const) {
        state.tasks[status] = state.tasks[status].filter((task) => task.id !== id);
      }
      state.board.items = state.board.items.filter((task) => task.id !== id);
      state.workdays = state.workdays.map((day) => ({
        ...day,
        items: day.items.filter((task) => task.id !== id),
      }));
      return reply({
        taskId: id,
        deletedItems: [],
        deletedMediaKeys: [],
        mediaCleanupFailures: [],
      });
    }
    if (taskMatch && method === 'GET') return reply(state.detail);
    if (taskMatch && method === 'PATCH') {
      const payload = body as { title?: string; note?: string | null; status?: TaskSummary['status'] };
      state.detail = {
        ...state.detail,
        ...payload,
        status: payload.status ?? state.detail.status,
        updatedAt: '2026-12-22T04:00:00.000Z',
      };
      const summary = taskSummary({
        ...state.detail,
        workLogId: state.detail.workLogs[0]?.id ?? null,
        workDate: state.detail.workLogs[0]?.workDate ?? null,
      });
      state.tasks = { todo: [], doing: [], done: [], hold: [] };
      state.tasks[state.detail.status] = [summary];
      return reply(state.detail);
    }
    if (pathname === '/api/queue/ignore' && method === 'POST') {
      const payload = body as { externalId: string };
      state.board.queue = state.board.queue.filter((item) => item.externalId !== payload.externalId);
      state.board.queueCount = state.board.queue.length;
      return reply({ ok: true });
    }
    if (pathname === '/api/queue/refresh' && method === 'POST') {
      return reply({
        providers: [{ providerId: 'dingtalk', ok: true, ingest: { read: 1, incomplete: false } }],
        queueCount: state.board.queueCount,
      });
    }
    if (pathname === '/api/sync/export' && method === 'GET') {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-disposition': 'attachment; filename="tray-export.dw"' }),
        blob: async () => new Blob([new Uint8Array([0x50, 0x4b])]),
      } as Response;
    }
    if (pathname === '/api/sync/import/inspect' && method === 'POST') {
      if (state.identityMissing) {
        return reply({ error: 'PROVIDER_NOT_CONFIGURED', hint: '未配置钉钉身份 DWQ_PROFILE，不能导出或导入 .dw' }, 409);
      }
      const plan = state.syncPlan ?? {
        mode: 'seed',
        localRevision: '0'.repeat(64),
        localClean: false,
        sameDataset: false,
        package: {
          datasetId: 'dataset-test',
          baseRevision: null,
          revision: 'a'.repeat(64),
          schemaVersion: '007_sync_state',
          exportedAt: '2026-12-25T04:00:00.000Z',
          counts: {},
          mediaCount: 0,
        },
      };
      return reply(plan);
    }
    if (pathname === '/api/sync/import/apply' && method === 'POST') {
      const plan = state.syncPlan;
      const overwrite = parsed.searchParams.get('overwrite') === '1';
      return reply({
        mode: plan?.mode ?? 'seed',
        imported: true,
        package: plan?.package ?? {
          datasetId: 'dataset-test',
          baseRevision: null,
          revision: 'a'.repeat(64),
          schemaVersion: '007_sync_state',
          exportedAt: '2026-12-25T04:00:00.000Z',
          counts: {},
          mediaCount: 0,
        },
        backup: overwrite ? 'backups/pre-import-test' : null,
        mediaRemoved: [],
        mediaCleanupFailures: [],
      });
    }
    return reply({ error: 'NOT_FOUND' }, 404);
  }));
}

let state: MockState;

async function findDetailTitle(expected?: string) {
  const detail = await screen.findByLabelText('任务详情');
  const input = await within(detail).findByLabelText('任务标题');
  if (expected !== undefined) await waitFor(() => expect(input).toHaveValue(expected));
  return input;
}

function mockTagChipRects(editor: HTMLElement) {
  const chips = Array.from(editor.querySelectorAll<HTMLElement>('.tag-editor-chip'));
  for (const chip of chips) {
    chip.getBoundingClientRect = () => {
      const index = Array.from(editor.querySelectorAll<HTMLElement>('.tag-editor-chip')).indexOf(chip);
      const left = index * 60;
      return {
        x: left, y: 0, left, top: 0, right: left + 50, bottom: 24,
        width: 50, height: 24, toJSON: () => ({}),
      } as DOMRect;
    };
  }
}

let restoreDesktopBridge: (() => void) | null = null;

function installDesktopBridge(overrides: Partial<NonNullable<Window['dailyWorkDesktop']>> = {}) {
  const original = window.dailyWorkDesktop;
  let actionHandler: (action: DesktopAction) => void = () => {};
  let statusHandler: (status: DesktopDwsStatus) => void = () => {};
  let themeHandler: (state: DesktopThemeState) => void = () => {};
  const config: DesktopConfig = {
    providerId: 'dingtalk',
    profile: 'desktop-corp:desktop-user',
    timeoutSec: 45,
    theme: 'system',
    configFile: 'C:\\Users\\demo\\AppData\\Local\\daily-work\\config.env',
  };
  const dws: DesktopDwsStatus = {
    providerId: 'dingtalk',
    status: 'ready',
    source: 'system',
    location: 'C:\\tools\\dws.cmd',
    version: null,
    error: null,
  };
  const bridge: NonNullable<Window['dailyWorkDesktop']> = {
    isDesktop: true,
    openSource: vi.fn(async () => ({ ok: true })),
    getProviderConfig: vi.fn(async () => ({ ok: true, config, dws })),
    saveProviderConfig: vi.fn(async (_providerId, next) => ({ ok: true, config: { ...config, ...next }, dws })),
    retryProviderRuntime: vi.fn(async () => ({ ok: true, dws })),
    pickDwFile: vi.fn(async () => ({ ok: false, canceled: true })),
    saveDwFile: vi.fn(async () => ({ ok: true, fileName: 'tray-export.dw' })),
    getTheme: vi.fn(async () => ({ ok: true, theme: 'system' as const, resolvedTheme: 'light' as const })),
    onAction: (callback) => { actionHandler = callback; },
    onProviderStatus: (callback) => { statusHandler = callback; },
    onThemeChanged: (callback) => { themeHandler = callback; },
    ...overrides,
  };
  window.dailyWorkDesktop = bridge;
  restoreDesktopBridge = () => {
    if (original) window.dailyWorkDesktop = original;
    else delete window.dailyWorkDesktop;
  };
  return {
    bridge,
    emitAction: async (action: DesktopAction) => {
      await act(async () => { actionHandler(action); });
    },
    emitDwsStatus: async (status: DesktopDwsStatus) => {
      await act(async () => { statusHandler(status); });
    },
    emitTheme: async (state: DesktopThemeState) => {
      await act(async () => { themeHandler(state); });
    },
  };
}

beforeEach(() => {
  state = makeState();
  installFetch(state);
});

afterEach(() => {
  restoreDesktopBridge?.();
  restoreDesktopBridge = null;
  vi.useRealTimers();
});

describe('M2 三面板交互', () => {
  it('展示 A/B/C 只读数据并加载任务详情', async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByText('任务一')).toBeInTheDocument();
    expect(within(screen.getByLabelText('每日任务情况')).getByRole('button', { name: '开工' })).toBeEnabled();
    expect(screen.getByText('请把这条消息转成任务')).toBeInTheDocument();

    const taskPanel = screen.getByLabelText('任务列表');
    const queueTray = taskPanel.querySelector<HTMLElement>('.queue-tray');
    const taskHeading = within(taskPanel).getByRole('heading', { name: '任务清单' });
    expect(queueTray).not.toBeNull();
    expect(queueTray!.compareDocumentPosition(taskHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(within(taskPanel).getByRole('button', { name: /任务一/ }));
    expect(await findDetailTitle('任务一')).toHaveValue('任务一');
    const detail = screen.getByLabelText('任务详情');
    for (const field of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input:not([type="checkbox"]), textarea')) {
      expect(field).toHaveAttribute('spellcheck', 'false');
    }
    expect(within(detail).getByText('请跟进示例任务')).toBeInTheDocument();
    const statusGroup = within(detail).getByRole('radiogroup', { name: '任务状态' });
    expect(within(statusGroup).getAllByRole('radio').map((button) => button.textContent))
      .toEqual(['待处理', '处理中', '已处理', '搁置']);
    const doingStatus = within(statusGroup).getByRole('radio', { name: '处理中' });
    expect(within(statusGroup).getByRole('radio', { name: '待处理' })).toBeDisabled();
    expect(doingStatus).toBeDisabled();
    const doingTooltip = document.getElementById(doingStatus.getAttribute('aria-describedby') ?? '');
    expect(doingTooltip?.textContent).toContain('今天尚未开工，\n请先在工作日面板开工');
    expect(screen.queryByText('收藏转入')).not.toBeInTheDocument();
    expect(screen.queryByText('收藏已清理')).not.toBeInTheDocument();
    expect(screen.queryByText('已排入今天')).not.toBeInTheDocument();
    expect(screen.queryByText('主引用')).not.toBeInTheDocument();
    expect(within(taskPanel).queryByText('焦点')).not.toBeInTheDocument();
    expect(document.querySelector('.message-keyword')).toBeNull();
  });

  it('未开工时今天显示为不可展开抽屉，开工按钮位于任务数量位置', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const workdayPanel = screen.getByLabelText('每日任务情况');
    const todayDrawer = workdayPanel.querySelector<HTMLElement>('.day-drawer.today.unopened');
    expect(todayDrawer).not.toBeNull();
    expect(todayDrawer).not.toHaveClass('expanded');
    expect(within(todayDrawer!).getByText('2026年12月22日')).toBeInTheDocument();
    expect(within(todayDrawer!).getByText('星期二·今天')).toBeInTheDocument();
    expect(todayDrawer!.querySelector('.today-tag')).toBeNull();
    expect(todayDrawer!.querySelector('.day-body-shell')).toBeNull();
    const header = todayDrawer!.querySelector<HTMLElement>('.day-header-static');
    expect(header).not.toBeNull();
    const openButton = within(header!).getByRole('button', { name: '开工' });
    expect(openButton).toBeEnabled();
    expect(header!.lastElementChild).toBe(openButton);
    expect(workdayPanel.querySelector('.panel-heading .open-workday-button')).toBeNull();
    await user.click(within(todayDrawer!).getByText('2026年12月22日'));
    expect(todayDrawer!.querySelector('.day-body-shell')).toBeNull();
  });

  it('A 区选择任务时不切换 B 区抽屉，只在当前抽屉高亮', async () => {
    state.board.hasWorkday = true;
    const todayTask = taskSummary({ workLogId: 'wl-today', workDate: TODAY });
    const oldTask = taskSummary({ workLogId: 'wl-old', workDate: '2026-12-21' });
    state.board.items = [todayTask];
    state.workdays = [
      { workDate: '2026-12-21', openAt: '2026-12-21T01:00:00.000Z', closeAt: null, items: [oldTask] },
      { workDate: TODAY, openAt: '2026-12-22T01:00:00.000Z', closeAt: null, items: [todayTask] },
    ];
    const user = userEvent.setup();
    render(<App />);
    const taskPanel = screen.getByLabelText('任务列表');
    await within(taskPanel).findByRole('button', { name: /任务一/ });
    const workdayPanel = screen.getByLabelText('每日任务情况');
    const oldHeader = within(workdayPanel).getByRole('button', { name: new RegExp(workDateText('2026-12-21')) });
    const todayHeader = within(workdayPanel).getByRole('button', { name: new RegExp(workDateText(TODAY)) });
    expect(oldHeader).toHaveAttribute('aria-expanded', 'false');
    expect(todayHeader).toHaveAttribute('aria-expanded', 'true');

    await user.click(within(taskPanel).getByRole('button', { name: /任务一/ }));
    await findDetailTitle('任务一');
    expect(oldHeader).toHaveAttribute('aria-expanded', 'false');
    expect(todayHeader).toHaveAttribute('aria-expanded', 'true');
    expect(document.querySelector('.day-drawer.expanded .day-task.focused')).not.toBeNull();
    expect(document.querySelectorAll('.day-drawer:not(.expanded) .day-task.focused')).toHaveLength(0);
  });

  it('C 区投入时段按记录展示，跨日和进行中结束为空，零长只显示一个时间点', async () => {
    state.detail = taskDetail({
      sessions: [
        {
          id: 's-active', workDate: TODAY, startAt: '2026-12-22T02:00:00.000Z',
          endAt: null, open: true, closeReason: null, zeroLength: false,
        },
        {
          id: 's-rollover', workDate: '2026-12-21', startAt: '2026-12-21T02:00:00.000Z',
          endAt: null, open: false, closeReason: 'day_rollover', zeroLength: false,
        },
        {
          id: 's-closed', workDate: TODAY, startAt: '2026-12-22T02:10:00.000Z',
          endAt: '2026-12-22T04:30:00.000Z', open: false, closeReason: null, zeroLength: false,
        },
        {
          id: 's-zero', workDate: TODAY, startAt: '2026-12-22T03:00:00.000Z',
          endAt: '2026-12-22T03:00:00.000Z', open: false, closeReason: null, zeroLength: true,
        },
      ],
    });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    await user.click(within(screen.getByLabelText('任务列表')).getByRole('button', { name: /任务一/ }));
    await findDetailTitle('任务一');
    const detail = screen.getByLabelText('任务详情');
    const sortArrows = Array.from(detail.querySelectorAll<HTMLElement>('.section-sort-arrow'));
    expect(sortArrows.map((arrow) => arrow.textContent)).toEqual(['↓', '↓']);
    expect(sortArrows.every((arrow) => arrow.getAttribute('title') === '按时间倒序')).toBe(true);
    const rows = Array.from(detail.querySelectorAll<HTMLElement>('.session-row'));
    expect(rows).toHaveLength(4);
    expect(rows[0].querySelectorAll('time')).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('→');
    expect(rows[0]).not.toHaveTextContent('进行中');
    expect(rows[1].querySelectorAll('time')).toHaveLength(1);
    expect(rows[1]).toHaveTextContent('→');
    const closedTimes = rows[2].querySelectorAll('time');
    expect(closedTimes).toHaveLength(2);
    expect(closedTimes[0]).toHaveTextContent('/');
    expect(closedTimes[1]).not.toHaveTextContent('/');
    expect(rows[3].querySelectorAll('time')).toHaveLength(1);
    expect(rows[3]).not.toHaveTextContent('→');
    expect(rows[3]).not.toHaveTextContent('零长完成');
  });

  it('B 区选择任务时 A 区自动切换状态页签并高亮', async () => {
    const doneTask = taskSummary({ status: 'done', workLogId: 'wl-old', workDate: '2026-12-21' });
    state.board.counts = { todo: 0, doing: 0, done: 1, hold: 0 };
    state.tasks = { todo: [], doing: [], done: [doneTask], hold: [] };
    state.detail = taskDetail({ ...doneTask });
    state.workdays = [{
      workDate: '2026-12-21', openAt: '2026-12-21T01:00:00.000Z', closeAt: null, items: [doneTask],
    }];
    const user = userEvent.setup();
    render(<App />);
    const workdayPanel = screen.getByLabelText('每日任务情况');
    const taskRow = await within(workdayPanel).findByRole('button', { name: /任务一/ });
    await user.click(taskRow);
    const taskPanel = screen.getByLabelText('任务列表');
    await waitFor(() => expect(within(taskPanel).getByRole('tab', { name: /已处理/ })).toHaveAttribute('aria-selected', 'true'));
    await waitFor(() => expect(document.querySelector('.task-panel .task-card.focused')).not.toBeNull());
    expect(await findDetailTitle('任务一')).toHaveValue('任务一');
  });

  it('月份抽屉可独立开合，日期抽屉仍全局单开且月份状态不持久化', async () => {
    state.board.hasWorkday = true;
    state.workdays = [
      { workDate: '2026-12-21', openAt: '2026-12-21T01:00:00.000Z', closeAt: null, items: [] },
      { workDate: '2026-11-30', openAt: '2026-11-30T01:00:00.000Z', closeAt: null, items: [] },
      { workDate: '2026-11-12', openAt: '2026-11-12T01:00:00.000Z', closeAt: null, items: [] },
      { workDate: '2026-10-15', openAt: '2026-10-15T01:00:00.000Z', closeAt: null, items: [] },
    ];
    const user = userEvent.setup();
    render(<App />);
    const workdayPanel = screen.getByLabelText('每日任务情况');
    const currentDay = await within(workdayPanel).findByRole('button', { name: new RegExp(workDateText('2026-12-21')) });
    const novemberHeader = within(workdayPanel).getByRole('button', { name: /^2026年11月/ });
    const novemberRail = within(workdayPanel).getByRole('button', { name: '展开 2026年11月' });
    const octoberHeader = within(workdayPanel).getByRole('button', { name: /^2026年10月/ });

    expect(currentDay).toHaveAttribute('aria-expanded', 'true');
    expect(within(currentDay).getByText('2026年12月21日')).toBeInTheDocument();
    expect(within(currentDay).getByText('星期一')).toBeInTheDocument();
    expect(currentDay.closest('.day-drawer')?.querySelector('.drawer-chevron')).not.toHaveClass('hollow');
    expect(novemberHeader).toHaveAttribute('aria-expanded', 'false');
    expect(novemberRail).toHaveAttribute('aria-expanded', 'false');
    expect(octoberHeader).toHaveAttribute('aria-expanded', 'false');
    expect(within(workdayPanel).queryByRole('button', { name: new RegExp(workDateText('2026-11-30', false)) })).not.toBeInTheDocument();

    await user.click(novemberRail);
    await waitFor(() => expect(novemberRail).toHaveAttribute('aria-expanded', 'true'));
    expect(currentDay).toHaveAttribute('aria-expanded', 'true');
    const november30 = await within(workdayPanel).findByRole('button', { name: new RegExp(workDateText('2026-11-30', false)) });
    const november12 = within(workdayPanel).getByRole('button', { name: new RegExp(workDateText('2026-11-12', false)) });
    expect(within(november30).getByText('11月30日')).toBeInTheDocument();
    const nestedChevron = november30.closest('.day-drawer')?.querySelector('.drawer-chevron');
    expect(nestedChevron).toHaveClass('hollow');
    expect(nestedChevron?.querySelector('path')).not.toBeNull();

    await user.click(november30);
    await waitFor(() => expect(november30).toHaveAttribute('aria-expanded', 'true'));
    expect(november30.closest('.day-drawer')?.querySelector('.day-opened')).toBeNull();
    expect(currentDay).toHaveAttribute('aria-expanded', 'false');
    expect(november12).toHaveAttribute('aria-expanded', 'false');
    expect(novemberHeader).toHaveAttribute('aria-expanded', 'true');

    await user.click(november12);
    await waitFor(() => expect(november12).toHaveAttribute('aria-expanded', 'true'));
    expect(november30).toHaveAttribute('aria-expanded', 'false');
    expect(novemberHeader).toHaveAttribute('aria-expanded', 'true');

    await user.click(octoberHeader);
    await waitFor(() => expect(octoberHeader).toHaveAttribute('aria-expanded', 'true'));
    expect(novemberHeader).toHaveAttribute('aria-expanded', 'true');
    expect(november12).toHaveAttribute('aria-expanded', 'true');
    expect(document.querySelectorAll('.month-drawer.expanded')).toHaveLength(2);

    const october15 = await within(workdayPanel).findByRole('button', { name: new RegExp(workDateText('2026-10-15', false)) });
    await user.click(october15);
    await waitFor(() => expect(october15).toHaveAttribute('aria-expanded', 'true'));
    expect(november12).toHaveAttribute('aria-expanded', 'false');
    expect(octoberHeader).toHaveAttribute('aria-expanded', 'true');
    expect(novemberHeader).toHaveAttribute('aria-expanded', 'true');
    expect(document.querySelectorAll('.month-drawer.expanded')).toHaveLength(2);
    expect(document.querySelectorAll('.day-drawer.expanded')).toHaveLength(1);

    await user.click(within(workdayPanel).getByRole('button', { name: '折叠 2026年11月' }));
    await waitFor(() => expect(novemberHeader).toHaveAttribute('aria-expanded', 'false'));
    expect(octoberHeader).toHaveAttribute('aria-expanded', 'true');
    expect(october15).toHaveAttribute('aria-expanded', 'true');
  });

  it('日期抽屉不读取持久化展开状态，月份抽屉只按操作开合', async () => {
    state.board.hasWorkday = true;
    state.workdays = [
      { workDate: '2026-12-21', openAt: '2026-12-21T01:00:00.000Z', closeAt: null, items: [] },
      { workDate: '2026-11-30', openAt: '2026-11-30T01:00:00.000Z', closeAt: null, items: [] },
      { workDate: '2026-11-12', openAt: '2026-11-12T01:00:00.000Z', closeAt: null, items: [] },
    ];
    state.prefs = { splitter: { vRatio: 0.34, hRatio: 0.57 }, bOpenDate: '2026-11-30' };
    const user = userEvent.setup();
    render(<App />);
    const workdayPanel = screen.getByLabelText('每日任务情况');
    const novemberHeader = await within(workdayPanel).findByRole('button', { name: /^2026年11月/ });
    expect(novemberHeader).toHaveAttribute('aria-expanded', 'false');
    expect(within(workdayPanel).queryByRole('button', { name: new RegExp(workDateText('2026-11-30', false)) })).not.toBeInTheDocument();
    await user.click(within(workdayPanel).getByRole('button', { name: '展开 2026年11月' }));
    await waitFor(() => expect(novemberHeader).toHaveAttribute('aria-expanded', 'true'));
    const november30 = await within(workdayPanel).findByRole('button', { name: new RegExp(workDateText('2026-11-30', false)) });
    expect(november30).toHaveAttribute('aria-expanded', 'false');
    expect(november30.closest('.month-drawer')).toHaveClass('expanded');
    expect(within(workdayPanel).getByRole('button', { name: new RegExp(workDateText('2026-12-21')) })).toHaveAttribute('aria-expanded', 'true');
  });

  it('启动时默认展开最近一个工作日抽屉', async () => {
    state.board.hasWorkday = true;
    state.workdays = [
      { workDate: '2026-11-30', openAt: '2026-11-30T01:00:00.000Z', closeAt: null, items: [] },
      { workDate: '2026-11-12', openAt: '2026-11-12T01:00:00.000Z', closeAt: null, items: [] },
      { workDate: '2026-10-15', openAt: '2026-10-15T01:00:00.000Z', closeAt: null, items: [] },
    ];
    const user = userEvent.setup();
    render(<App />);
    const workdayPanel = screen.getByLabelText('每日任务情况');
    const novemberHeader = await within(workdayPanel).findByRole('button', { name: /^2026年11月/ });
    expect(novemberHeader).toHaveAttribute('aria-expanded', 'false');
    await user.click(within(workdayPanel).getByRole('button', { name: '展开 2026年11月' }));
    const november30 = await within(workdayPanel).findByRole('button', { name: new RegExp(workDateText('2026-11-30', false)) });
    const november12 = within(workdayPanel).getByRole('button', { name: new RegExp(workDateText('2026-11-12', false)) });
    expect(november30).toHaveAttribute('aria-expanded', 'true');
    expect(november12).toHaveAttribute('aria-expanded', 'false');
    expect(within(workdayPanel).getByRole('button', { name: /^2026年10月/ })).toHaveAttribute('aria-expanded', 'false');
  });

  it('开工后可将任务排入今天并从工作日移出', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const workdayPanel = screen.getByLabelText('每日任务情况');
    await user.click(within(workdayPanel).getByRole('button', { name: '开工' }));
    expect(await screen.findByText('今日已开工')).toBeInTheDocument();
    expect(within(workdayPanel).queryByRole('button', { name: '已开工' })).not.toBeInTheDocument();

    const taskPanel = screen.getByLabelText('任务列表');
    const taskCard = within(taskPanel).getByRole('button', { name: /任务一/ }).closest<HTMLElement>('.task-card');
    expect(taskCard).not.toBeNull();
    expect(within(taskCard!).getAllByRole('button')).toHaveLength(1);
    expect(taskCard!.querySelector('.task-card-actions')).toBeNull();
    await user.click(within(taskPanel).getByRole('button', { name: /任务一/ }));
    await findDetailTitle('任务一');
    const detail = screen.getByLabelText('任务详情');
    await user.click(within(detail).getByRole('radio', { name: '处理中' }));
    await waitFor(() => expect(state.calls.some((call) => call.url.endsWith('/enter') && call.method === 'POST')).toBe(true));
    expect(within(detail).getByRole('radio', { name: '处理中' })).toHaveAttribute('aria-checked', 'true');
    const removeButton = await within(workdayPanel).findByRole('button', { name: '移出' });
    await user.click(removeButton);
    await waitFor(() => expect(state.calls.some((call) => call.method === 'DELETE')).toBe(true));

    const writes = state.calls.filter((call) => call.method !== 'GET');
    expect(writes.every((call) => call.headers.get('x-dwq-request') === '1')).toBe(true);
  });

  it('开工后强制展开今天抽屉', async () => {
    const yesterday = '2026-12-21';
    state.workdays = [{ workDate: yesterday, openAt: `${yesterday}T02:00:00.000Z`, closeAt: null, items: [] }];
    state.prefs = { splitter: { vRatio: 0.34, hRatio: 0.57 }, bOpenDate: yesterday };
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const workdayPanel = screen.getByLabelText('每日任务情况');
    const oldHeader = await within(workdayPanel).findByRole('button', { name: new RegExp(workDateText(yesterday)) });
    expect(oldHeader).toHaveAttribute('aria-expanded', 'true');

    await user.click(within(workdayPanel).getByRole('button', { name: '开工' }));
    const todayHeader = await within(workdayPanel).findByRole('button', { name: new RegExp(workDateText(TODAY)) });
    await waitFor(() => expect(todayHeader).toHaveAttribute('aria-expanded', 'true'));
    expect(todayHeader.closest('.day-drawer')?.querySelector('.day-body-shell')).toHaveClass('open');
  });

  it('任务排入今天后展开今天抽屉', async () => {
    const yesterday = '2026-12-21';
    state.board.hasWorkday = true;
    state.workdays = [
      { workDate: yesterday, openAt: `${yesterday}T02:00:00.000Z`, closeAt: null, items: [] },
      { workDate: TODAY, openAt: `${TODAY}T02:00:00.000Z`, closeAt: null, items: [] },
    ];
    state.prefs = { splitter: { vRatio: 0.34, hRatio: 0.57 }, bOpenDate: yesterday };
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const workdayPanel = screen.getByLabelText('每日任务情况');
    const oldHeader = await within(workdayPanel).findByRole('button', { name: new RegExp(workDateText(yesterday)) });
    const todayHeader = within(workdayPanel).getByRole('button', { name: new RegExp(workDateText(TODAY)) });
    expect(oldHeader).toHaveAttribute('aria-expanded', 'false');
    expect(todayHeader).toHaveAttribute('aria-expanded', 'true');

    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('button', { name: /任务一/ }));
    await findDetailTitle('任务一');
    const detail = screen.getByLabelText('任务详情');
    await user.click(within(detail).getByRole('radio', { name: '处理中' }));
    await waitFor(() => expect(todayHeader).toHaveAttribute('aria-expanded', 'true'));
    expect(oldHeader).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(todayHeader.closest('.day-drawer')?.querySelector('.day-body-shell')).toHaveClass('open'));
  });

  it('运行到第二天后定时检查并主动刷新日期与任务列表', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<App />);
    await screen.findByText('任务一');
    expect(document.querySelector('.brand-block div > span')?.textContent).toContain(TODAY);

    state.board.today = TOMORROW;
    state.board.hasWorkday = false;
    state.workdays = [];
    state.tasks.todo = [taskSummary({ id: 't-next', title: '次日任务' })];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });

    await waitFor(() => expect(document.querySelector('.brand-block div > span')?.textContent).toContain(TOMORROW));
    expect(await screen.findByText('次日任务')).toBeInTheDocument();
    expect(state.calls.filter((call) => call.url === '/api/board' && call.method === 'GET').length).toBeGreaterThan(1);
  });

  it('窗口恢复焦点时立即检查跨日并刷新页面', async () => {
    render(<App />);
    await screen.findByText('任务一');
    state.board.today = TOMORROW;
    state.tasks.todo = [taskSummary({ id: 't-resume', title: '恢复后任务' })];
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => expect(document.querySelector('.brand-block div > span')?.textContent).toContain(TOMORROW));
    expect(await screen.findByText('恢复后任务')).toBeInTheDocument();
  });

  it('A 区任务卡片无状态行和右侧操作区，更新于时间位于标题行', async () => {
    state.board.hasWorkday = true;
    const doingTask = taskSummary({
      id: 'doing-1', title: '正在处理', status: 'doing',
      openSession: { id: 's-doing', startAt: '2026-12-22T02:00:00.000Z', workDate: TODAY },
    });
    state.board.counts = { todo: 0, doing: 1, done: 0, hold: 0 };
    state.tasks = { todo: [], doing: [doingTask], done: [], hold: [] };
    state.detail = taskDetail({ ...doingTask });
    const user = userEvent.setup();
    render(<App />);
    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('tab', { name: /处理中/ }));
    const card = (await within(taskPanel).findByText('正在处理')).closest<HTMLElement>('.task-card');
    expect(card).not.toBeNull();
    expect(card!.querySelector('.task-card-actions')).toBeNull();
    expect(card!.querySelector('.task-status-row')).toBeNull();
    expect(card!.querySelector('.task-status-label')).toBeNull();
    expect(within(card!).getAllByRole('button')).toHaveLength(1);
    const snapshot = card!.querySelector<HTMLElement>('.compact-message-card');
    expect(snapshot).not.toBeNull();
    const providerIcon = snapshot!.querySelector('.provider-mark-dingtalk');
    const senderName = within(snapshot!).getByText('成员甲');
    expect(providerIcon).not.toBeNull();
    expect(providerIcon!.compareDocumentPosition(senderName) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const titleRow = card!.querySelector<HTMLElement>('.task-card-top');
    expect(titleRow).not.toBeNull();
    expect(within(titleRow!).getByText('正在处理')).toBeInTheDocument();
    expect(titleRow!.querySelector('time')?.textContent).toMatch(/^更新于 /);
    expect(within(card!).queryByText('处理中')).not.toBeInTheDocument();
    expect(card!.textContent).not.toMatch(/进行中|开始于/);
  });

  it('A 区搁置任务不显示快捷排入按钮，改由 C 区状态分段器排入今天', async () => {
    state.board.hasWorkday = true;
    const holdOther = taskSummary({
      id: 'hold-other', title: '历史搁置', status: 'hold', workLogId: null, workDate: null,
    });
    state.tasks.hold = [holdOther];
    state.detail = taskDetail({ ...holdOther });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('tab', { name: /搁置/ }));
    const card = (await within(taskPanel).findByText('历史搁置')).closest<HTMLElement>('.task-card');
    expect(card).not.toBeNull();
    expect(card!.querySelector('.task-card-actions')).toBeNull();
    expect(within(card!).getAllByRole('button')).toHaveLength(1);
    expect(within(card!).queryByRole('button', { name: '排入今天' })).not.toBeInTheDocument();
    await user.click(within(card!).getByRole('button', { name: /历史搁置/ }));
    await findDetailTitle('历史搁置');
    const detail = screen.getByLabelText('任务详情');
    await user.click(within(detail).getByRole('radio', { name: '处理中' }));
    await waitFor(() => expect(state.calls.some((call) => (
      call.method === 'POST' && call.url === '/api/tasks/hold-other/enter'
    ))).toBe(true));
  });

  it('标题、状态和备注均就地编辑并自动保存', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('button', { name: /任务一/ }));
    await findDetailTitle('任务一');
    const detail = screen.getByLabelText('任务详情');
    expect(within(detail).queryByRole('button', { name: '编辑' })).not.toBeInTheDocument();
    expect(within(detail).queryByRole('form', { name: '编辑任务' })).not.toBeInTheDocument();

    const title = within(detail).getByLabelText('任务标题');
    const statusGroup = within(detail).getByRole('radiogroup', { name: '任务状态' });
    const note = within(detail).getByLabelText('任务备注');
    expect(note).toHaveAttribute('spellcheck', 'false');
    await user.clear(title);
    await user.type(title, '任务一改名');
    await user.tab();
    await waitFor(() => expect(state.calls.some((call) => (
      call.method === 'PATCH' && call.body && (call.body as { title?: string }).title === '任务一改名'
    ))).toBe(true));

    const doneStatus = within(statusGroup).getByRole('radio', { name: '已处理' });
    await user.click(doneStatus);
    await waitFor(() => expect(state.calls.some((call) => (
      call.method === 'PATCH' && call.body && (call.body as { status?: string }).status === 'done'
    ))).toBe(true));

    await user.clear(note);
    await user.type(note, '补充备注');
    await user.tab();
    await waitFor(() => expect(state.calls.some((call) => (
      call.method === 'PATCH' && call.body && (call.body as { note?: string }).note === '补充备注'
    ))).toBe(true));
    expect(title).toHaveValue('任务一改名');
    expect(doneStatus).toHaveAttribute('aria-checked', 'true');
    expect(note).toHaveValue('补充备注');
  });

  it('工作日开工后可从状态分段器点击进入处理中', async () => {
    const yesterday = '2026-12-21';
    state.board.hasWorkday = true;
    state.workdays = [
      { workDate: yesterday, openAt: `${yesterday}T02:00:00.000Z`, closeAt: null, items: [] },
      { workDate: TODAY, openAt: `${TODAY}T02:00:00.000Z`, closeAt: null, items: [] },
    ];
    state.prefs = { splitter: { vRatio: 0.34, hRatio: 0.57 }, bOpenDate: yesterday };
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('button', { name: /任务一/ }));
    await findDetailTitle('任务一');
    const detail = screen.getByLabelText('任务详情');
    expect(within(detail).queryByRole('button', { name: '排入今天' })).not.toBeInTheDocument();
    const statusGroup = within(detail).getByRole('radiogroup', { name: '任务状态' });
    const doingStatus = within(statusGroup).getByRole('radio', { name: '处理中' });
    expect(doingStatus).toBeEnabled();
    const tooltip = document.getElementById(doingStatus.getAttribute('aria-describedby') ?? '');
    expect(tooltip?.textContent).toContain('点击会将任务排入今天的工作日，\n并进入处理中');
    const workdayPanel = screen.getByLabelText('每日任务情况');
    const todayHeader = await within(workdayPanel).findByRole('button', { name: new RegExp(workDateText(TODAY)) });
    expect(todayHeader).toHaveAttribute('aria-expanded', 'true');
    await user.click(doingStatus);
    await waitFor(() => expect(state.calls.some((call) => (
      call.method === 'POST'
      && call.url === '/api/tasks/t1/enter'
    ))).toBe(true));
    expect(state.calls.some((call) => (
      call.method === 'PATCH'
      && call.url === '/api/tasks/t1'
      && (call.body as { status?: string }).status === 'doing'
    ))).toBe(false);
    expect(doingStatus).toHaveAttribute('aria-checked', 'true');
    await waitFor(() => expect(todayHeader).toHaveAttribute('aria-expanded', 'true'));
    await waitFor(() => expect(todayHeader.closest('.day-drawer')?.querySelector('.day-body-shell')).toHaveClass('open'));
  });

  it('把待归类钉钉收藏转为任务并保留收藏', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('button', { name: '转为任务' }));
    const convertTitle = within(taskPanel).getByLabelText('任务标题') as HTMLInputElement;
    const convertForm = within(taskPanel).getByRole('form', { name: '转为任务' });
    expect(Array.from(convertForm.querySelectorAll('.convert-actions button')).map((button) => button.textContent))
      .toEqual(['创建待处理任务', '排入今天', '取消']);
    expect(within(convertForm).queryByRole('checkbox', { name: '同时排入今天' })).not.toBeInTheDocument();
    expect(convertTitle).toHaveFocus();
    expect(convertTitle.selectionStart).toBe(0);
    expect(convertTitle.selectionEnd).toBe(convertTitle.value.length);
    await user.clear(convertTitle);
    await user.type(convertTitle, '新任务');
    const removeFavorite = within(taskPanel).getByLabelText('移除钉钉收藏');
    expect(removeFavorite).toBeChecked();
    await user.click(removeFavorite);
    expect(removeFavorite).not.toBeChecked();
    await user.click(convertTitle);
    await user.type(convertTitle, '{enter}');

    await findDetailTitle('新任务');
    const create = state.calls.find((call) => call.url === '/api/tasks' && call.method === 'POST');
    expect(create?.body).toMatchObject({
      providerId: 'dingtalk',
      externalId: 'msg-q==',
      title: '新任务',
      enterToday: false,
      keepExternal: true,
    });
  });

  it('待归类钉钉收藏可直接创建并排入今天', async () => {
    const yesterday = '2026-12-21';
    state.board.hasWorkday = true;
    state.workdays = [
      { workDate: yesterday, openAt: `${yesterday}T02:00:00.000Z`, closeAt: null, items: [] },
      { workDate: TODAY, openAt: `${TODAY}T02:00:00.000Z`, closeAt: null, items: [] },
    ];
    state.prefs = { splitter: { vRatio: 0.34, hRatio: 0.57 }, bOpenDate: yesterday };
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    const workdayPanel = screen.getByLabelText('每日任务情况');
    const todayHeader = await within(workdayPanel).findByRole('button', { name: new RegExp(workDateText(TODAY)) });
    expect(await within(workdayPanel).findByRole('button', { name: new RegExp(workDateText(yesterday)) }))
      .toHaveAttribute('aria-expanded', 'false');
    expect(todayHeader).toHaveAttribute('aria-expanded', 'true');
    await user.click(within(taskPanel).getByRole('button', { name: '转为任务' }));
    const form = within(taskPanel).getByRole('form', { name: '转为任务' });
    const enterToday = within(form).getByRole('button', { name: '排入今天' });
    expect(enterToday).toBeEnabled();
    await user.click(enterToday);
    await waitFor(() => expect(state.calls.some((call) => call.url === '/api/tasks' && call.method === 'POST')).toBe(true));
    const create = state.calls.find((call) => call.url === '/api/tasks' && call.method === 'POST');
    expect(create?.body).toMatchObject({ providerId: 'dingtalk', externalId: 'msg-q==', enterToday: true, keepExternal: false });
    await waitFor(() => expect(todayHeader).toHaveAttribute('aria-expanded', 'true'));
    await waitFor(() => expect(todayHeader.closest('.day-drawer')?.querySelector('.day-body-shell')).toHaveClass('open'));
  });

  it('忽略收藏并持久化分隔条默认比例', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('button', { name: '忽略' }));
    await waitFor(() => expect(state.board.queueCount).toBe(0));
    await waitFor(() => expect(within(taskPanel).queryByText('待归类外部事项')).not.toBeInTheDocument());
    expect(taskPanel.querySelector('.queue-tray')).toBeNull();
    const ignore = state.calls.find((call) => call.url === '/api/queue/ignore');
    expect(ignore?.body).toEqual({ providerId: 'dingtalk', externalId: 'msg-q==' });

    await user.dblClick(screen.getByRole('separator', { name: /调整工作日/ }));
    await waitFor(() => expect(state.calls.some((call) => call.url === '/api/prefs' && call.method === 'PUT')).toBe(true));
    const prefCall = state.calls.find((call) => call.url === '/api/prefs' && call.method === 'PUT');
    expect(prefCall?.body).toEqual({ splitter: { vRatio: 0.34, hRatio: 0.57 } });
  });

  it('分隔条达到限位时另一侧仍填满剩余空间', async () => {
    const templates = splitterGridTemplates({ vRatio: 0.7, hRatio: 0.78 });
    expect(templates.gridTemplateRows).toContain('calc((100% - 8px) * 0.78)');
    expect(templates.gridTemplateRows).toContain('minmax(180px, 1fr)');
    expect(templates.gridTemplateColumns).toContain('calc((100% - 8px) * 0.7)');
    expect(templates.gridTemplateColumns).toContain('minmax(min(240px, 38vw), 1fr)');
  });

  it('点击快照群名复制定位词并打开原群，原页面不跳转', async () => {
    const user = userEvent.setup();
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const fakePopup = {
      closed: false,
      opener: window,
      document: { title: '', body: { innerHTML: '' } },
      location: { href: '' },
      close: vi.fn(),
    };
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => fakePopup as unknown as Window);
    try {
      render(<App />);
      await screen.findByText('任务一');
      const taskPanel = screen.getByLabelText('任务列表');
      await user.click(within(taskPanel).getByRole('button', { name: /任务一/ }));
      await findDetailTitle('任务一');
      const detail = screen.getByLabelText('任务详情');
      expect(within(detail).getByRole('heading', { name: '钉钉聊天记录快照' })).toBeInTheDocument();
      const detailSnapshot = detail.querySelector<HTMLElement>('.message-card');
      expect(detailSnapshot).not.toBeNull();
      const detailProviderIcon = detailSnapshot!.querySelector('.provider-mark-dingtalk');
      const detailSender = within(detailSnapshot!).getByText('成员甲');
      expect(detailProviderIcon).not.toBeNull();
      expect(detailProviderIcon!.compareDocumentPosition(detailSender) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      const handoffButton = within(detail).getByRole('button', { name: '示例群' });
      const tooltip = document.getElementById(handoffButton.getAttribute('aria-describedby') ?? '');
      expect(tooltip).toHaveAttribute('role', 'tooltip');
      expect(tooltip?.textContent).toBe('复制定位信息并打开来源上下文，\n在原会话或页面中查找该条目。');
      expect(handoffButton).toHaveTextContent('示例群');
      expect(within(detail).queryByRole('button', { name: '复制定位信息并打开来源上下文' })).not.toBeInTheDocument();
      expect(handoffButton.closest('.message-card')).not.toBeNull();
      await user.click(handoffButton);
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('示例任务'));
      expect(openSpy).toHaveBeenCalledWith('about:blank', 'dwq-dingtalk-handoff', expect.stringContaining('popup=yes'));
      expect(fakePopup.location.href).toBe('/handoff/dingtalk/msg-1%3D%3D');
      expect(tooltip?.textContent).toBe('复制定位信息并打开来源上下文，\n在原会话或页面中查找该条目。');
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    } finally {
      cancelHandoffClose();
      openSpy.mockRestore();
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    }
  });

  it('桌面版未检测到钉钉时在按钮右侧说明且保持悬停提示', async () => {
    const user = userEvent.setup();
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const openSource = vi.fn(async () => ({ ok: false, reason: 'DINGTALK_NOT_INSTALLED' as const }));
    installDesktopBridge({ openSource });
    const openSpy = vi.spyOn(window, 'open');
    try {
      render(<App />);
      await screen.findByText('任务一');
      const taskPanel = screen.getByLabelText('任务列表');
      await user.click(within(taskPanel).getByRole('button', { name: /任务一/ }));
      await findDetailTitle('任务一');
      const detail = screen.getByLabelText('任务详情');
      const handoffButton = within(detail).getByRole('button', { name: '示例群' });
      const tooltip = document.getElementById(handoffButton.getAttribute('aria-describedby') ?? '');
      expect(tooltip?.textContent).toBe('复制定位信息并打开来源上下文，\n在原会话或页面中查找该条目。');
      await user.click(handoffButton);
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('示例任务'));
      const status = await screen.findByRole('status');
      expect(status).toHaveTextContent('定位词已复制，未检测到钉钉客户端');
      expect(handoffButton.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(tooltip?.textContent).toBe('复制定位信息并打开来源上下文，\n在原会话或页面中查找该条目。');
      expect(openSource).toHaveBeenCalledWith(
        'dingtalk', 'msg-1==', 'cid-1==', expect.stringMatching(/\/handoff\/dingtalk\/msg-1%3D%3D$/),
      );
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      openSpy.mockRestore();
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    }
  });

  it('桌面版成功打开原群时保持默认悬停提示且不显示额外说明', async () => {
    const user = userEvent.setup();
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const openSource = vi.fn(async () => ({ ok: true }));
    installDesktopBridge({ openSource });
    const openSpy = vi.spyOn(window, 'open');
    try {
      render(<App />);
      await screen.findByText('任务一');
      const taskPanel = screen.getByLabelText('任务列表');
      await user.click(within(taskPanel).getByRole('button', { name: /任务一/ }));
      await findDetailTitle('任务一');
      const detail = screen.getByLabelText('任务详情');
      const handoffButton = within(detail).getByRole('button', { name: '示例群' });
      const tooltip = document.getElementById(handoffButton.getAttribute('aria-describedby') ?? '');
      await user.click(handoffButton);
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('示例任务'));
      await waitFor(() => expect(openSource).toHaveBeenCalledWith(
        'dingtalk', 'msg-1==', 'cid-1==', expect.stringMatching(/\/handoff\/dingtalk\/msg-1%3D%3D$/),
      ));
      expect(tooltip?.textContent).toBe('复制定位信息并打开来源上下文，\n在原会话或页面中查找该条目。');
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      openSpy.mockRestore();
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    }
  });

  it('组合复制失败时关闭预开窗口并展示手动复制', async () => {
    const user = userEvent.setup();
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
      configurable: true,
    });
    const fakePopup = {
      closed: false,
      opener: window,
      document: { title: '', body: { innerHTML: '' } },
      location: { href: '' },
      close: vi.fn(),
    };
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => fakePopup as unknown as Window);
    try {
      render(<App />);
      await screen.findByText('任务一');
      const taskPanel = screen.getByLabelText('任务列表');
      await user.click(within(taskPanel).getByRole('button', { name: /任务一/ }));
      await findDetailTitle('任务一');
      await user.click(within(screen.getByLabelText('任务详情')).getByRole('button', { name: '示例群' }));
      expect(await screen.findByLabelText('手动复制定位词')).toHaveValue('示例任务');
      expect(await screen.findByRole('status')).toHaveTextContent('自动复制失败，请手动复制定位词');
      expect(fakePopup.close).toHaveBeenCalled();
      expect(fakePopup.location.href).toBe('');
      expect(openSpy).toHaveBeenCalledTimes(1);
    } finally {
      openSpy.mockRestore();
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    }
  });

  it('待归类卡片使用紧凑格式并由群名按钮触发回原群', async () => {
    const user = userEvent.setup();
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const fakePopup = {
      closed: false,
      opener: window,
      document: { title: '', body: { innerHTML: '' } },
      location: { href: '' },
      close: vi.fn(),
    };
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => fakePopup as unknown as Window);
    try {
      render(<App />);
      await screen.findByText('任务一');
      const taskPanel = screen.getByLabelText('任务列表');
      const queueCard = within(taskPanel).getByText('请把这条消息转成任务').closest<HTMLElement>('.queue-item');
      expect(queueCard).not.toBeNull();
      expect(queueCard).toHaveClass('compact-message-card');
      expect(within(queueCard!).getAllByText('请把这条消息转成任务')).toHaveLength(1);
      expect(queueCard!.querySelector('code')).toBeNull();
      const sender = within(queueCard!).getByText('成员乙');
      const group = within(queueCard!).getByRole('button', { name: '示例群' });
      expect(group).toHaveTextContent('示例群');
      expect(sender.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      const metaRow = sender.closest<HTMLElement>('.compact-message-meta');
      const contentRow = within(queueCard!).getByText('请把这条消息转成任务');
      expect(metaRow).not.toBeNull();
      expect(metaRow!.compareDocumentPosition(contentRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(within(queueCard!).getAllByRole('button').map((button) => button.textContent))
        .toEqual(['示例群', '转为任务', '关联到当前任务', '忽略']);
      expect(within(queueCard!).queryByRole('button', { name: '回原群' })).not.toBeInTheDocument();
      const actionTips = Array.from(queueCard!.querySelectorAll('.button-tooltip')).map((tip) => tip.textContent);
      expect(actionTips).toHaveLength(4);
      expect(actionTips[0]).toBe('复制定位信息并打开来源上下文，\n在原会话或页面中查找该条目。\n不修改来源中的条目状态。');
      expect(actionTips[1]).toContain('钉钉收藏');
      expect(actionTips[2]).toContain('移除钉钉收藏');
      expect(actionTips[3]).toContain('不会修改来源中的条目状态');
      await user.click(group);
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('示例消息'));
      expect(fakePopup.location.href).toBe('/handoff/dingtalk/msg-q%3D%3D');
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    } finally {
      cancelHandoffClose();
      openSpy.mockRestore();
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    }
  });

  it('待归类群名按钮回原群失败时在忽略右侧说明并保持统一的悬停提示', async () => {
    const user = userEvent.setup();
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const openSource = vi.fn(async () => ({ ok: false, reason: 'DINGTALK_NOT_INSTALLED' as const }));
    installDesktopBridge({ openSource });
    const openSpy = vi.spyOn(window, 'open');
    try {
      render(<App />);
      await screen.findByText('任务一');
      const taskPanel = screen.getByLabelText('任务列表');
      const queueCard = within(taskPanel).getByText('请把这条消息转成任务').closest<HTMLElement>('.queue-item');
      expect(queueCard).not.toBeNull();
      const actions = queueCard!.querySelector<HTMLElement>('.queue-actions');
      const returnButton = within(queueCard!).getByRole('button', { name: '示例群' });
      const tooltip = document.getElementById(returnButton.getAttribute('aria-describedby') ?? '');
      const tipText = '复制定位信息并打开来源上下文，\n在原会话或页面中查找该条目。\n不修改来源中的条目状态。';
      expect(tooltip?.textContent).toBe(tipText);
      await user.click(returnButton);
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('示例消息'));
      const status = await screen.findByRole('status');
      expect(status).toHaveTextContent('定位词已复制，未检测到钉钉客户端');
      expect(tooltip?.textContent).toBe(tipText);
      expect(actions?.lastElementChild).toBe(status);
      const ignoreAnchor = within(queueCard!).getByRole('button', { name: '忽略' }).parentElement!;
      expect(ignoreAnchor.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(openSource).toHaveBeenCalledWith(
        'dingtalk', 'msg-q==', 'cid-q==', expect.stringMatching(/\/handoff\/dingtalk\/msg-q%3D%3D$/),
      );
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      openSpy.mockRestore();
      if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
      else Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    }
  });

  it('点击详情图片在本页浮层预览并可缩放关闭', async () => {
    const user = userEvent.setup();
    state.detail.messages[0].media = [{
      mediaId: 'media-1', type: 'mediaId', key: 'abc.png', sha256: 'a'.repeat(64), size: 123,
    }];
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('button', { name: /任务一/ }));
    await findDetailTitle('任务一');
    await user.click(screen.getByRole('button', { name: '预览图片 1' }));
    const dialog = await screen.findByRole('dialog', { name: '图片预览' });
    expect(within(dialog).getByRole('img', { name: '消息附件 1' })).toHaveAttribute('src', '/api/media/abc.png');
    expect(within(dialog).getByLabelText('当前缩放比例')).toHaveTextContent('100%');
    await user.click(within(dialog).getByRole('button', { name: '放大' }));
    expect(within(dialog).getByLabelText('当前缩放比例')).toHaveTextContent('125%');
    await user.click(within(dialog).getByRole('button', { name: '关闭图片预览' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '图片预览' })).not.toBeInTheDocument());
  });

  it('支持手动创建纯文本待处理任务并显示详情', async () => {
    state.board.hasWorkday = true;
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    expect(within(taskPanel).queryByText(/\d+\s*项/)).not.toBeInTheDocument();
    const topbar = screen.getByRole('banner');
    expect(within(topbar).queryByRole('button', { name: /刷新/ })).not.toBeInTheDocument();
    expect(within(topbar).queryByText(/待归类/)).not.toBeInTheDocument();
    expect(within(topbar).queryByRole('button', { name: /导出/ })).not.toBeInTheDocument();
    expect(within(topbar).queryByRole('button', { name: /导入/ })).not.toBeInTheDocument();
    expect(within(topbar).queryByRole('button', { name: '配置' })).not.toBeInTheDocument();
    expect(within(topbar).getByText(`${TODAY} · 星期二`)).toBeInTheDocument();
    expect(within(topbar).queryByText(/12月22日/)).not.toBeInTheDocument();
    const syncButton = within(topbar).getByRole('button', { name: '同步钉钉收藏' });
    const newTaskButton = within(topbar).getByRole('button', { name: '新建任务' });
    expect(newTaskButton.compareDocumentPosition(syncButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(newTaskButton.lastElementChild).toHaveClass('new-task-plus');
    expect(newTaskButton.querySelector('.new-task-plus')).toBeInTheDocument();
    await user.click(newTaskButton);
    const form = screen.getByRole('form', { name: '新建任务' });
    const heading = within(taskPanel).getByRole('heading', { name: '任务清单' });
    expect(taskPanel.querySelector('.panel-heading .eyebrow')).toBeNull();
    expect(screen.getByLabelText('每日任务情况').querySelector('.panel-heading .eyebrow')).toBeNull();
    expect(taskPanel.contains(form)).toBe(true);
    expect(form.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const titleInput = within(form).getByLabelText('任务标题');
    expect(titleInput).toHaveFocus();
    expect(within(form).queryByRole('checkbox')).not.toBeInTheDocument();
    expect(Array.from(form.querySelectorAll('.convert-actions button')).map((button) => button.textContent))
      .toEqual(['创建待处理任务', '排入今天', '取消']);
    await user.type(titleInput, '整理纯文本任务');
    const noteInput = within(form).getByLabelText('备注');
    expect(noteInput.tagName).toBe('TEXTAREA');
    await user.type(noteInput, '第一行{enter}第二行');
    expect(noteInput).toHaveValue('第一行\n第二行');
    expect(state.calls.some((call) => call.url === '/api/tasks' && call.method === 'POST')).toBe(false);
    await user.click(titleInput);
    await user.keyboard('{Enter}');
    await findDetailTitle('整理纯文本任务');
    expect(screen.queryByText('手动任务')).not.toBeInTheDocument();
    expect(within(screen.getByLabelText('任务详情')).getByLabelText('任务备注')).toHaveValue('第一行\n第二行');
    const create = state.calls.find((call) => call.url === '/api/tasks' && call.method === 'POST');
    expect(create?.body).toEqual({ title: '整理纯文本任务', note: '第一行\n第二行', enterToday: false });
  });

  it('A 区搜索与排序位于页签上方，筛选结果跨页签更新数量', async () => {
    const todoTask = taskSummary({ id: 't-todo', title: '整理周报' });
    const doingTask = taskSummary({ id: 't-doing', status: 'doing', title: '编写代码', tags: [] });
    const doneTask = taskSummary({
      id: 't-done', status: 'done', title: '归档周报', workLogId: 'wl-done', workDate: '2026-12-21', tags: [],
    });
    state.tasks = { todo: [todoTask], doing: [doingTask], done: [doneTask], hold: [] };
    state.detail = taskDetail(todoTask);
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('整理周报');
    const taskPanel = screen.getByLabelText('任务列表');
    const tagToggle = within(taskPanel).getByRole('button', { name: '按标签筛选' });
    const search = within(taskPanel).getByLabelText('对任务进行文字筛选');
    const sort = within(taskPanel).getByLabelText('任务排序');
    const tabs = within(taskPanel).getByRole('tablist', { name: '任务状态' });
    expect(search).toHaveAttribute('placeholder', '对任务进行文字筛选（匹配标题、备注和消息快照）');
    expect(tagToggle.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(search.compareDocumentPosition(sort) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(search.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(sort.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tagToggle.parentElement?.querySelector('.button-tooltip'))
      .toHaveTextContent('按住 Ctrl 点击可多选');

    const countOf = (label: string) => {
      const tab = within(tabs).getByRole('tab', { name: new RegExp(label) });
      return tab.querySelector('.tab-count')?.textContent;
    };
    await waitFor(() => {
      expect(countOf('待处理')).toBe('1');
      expect(countOf('处理中')).toBe('1');
      expect(countOf('已处理')).toBe('1');
      expect(countOf('搁置')).toBe('0');
    });

    await user.type(search, '周报');
    await waitFor(() => {
      const last = state.calls.filter((call) => call.method === 'GET' && call.url.startsWith('/api/tasks?')).at(-1);
      expect(new URLSearchParams(last?.url.split('?')[1]).get('q')).toBe('周报');
      expect(countOf('待处理')).toBe('1/1');
      expect(countOf('处理中')).toBe('0/1');
      expect(countOf('已处理')).toBe('1/1');
      expect(countOf('搁置')).toBe('0/0');
    });
    const todoTab = within(tabs).getByRole('tab', { name: /待处理/ });
    expect(todoTab.querySelector('.tab-count-filtered')).toHaveTextContent('1');
    expect(todoTab.querySelector('.tab-count-total')).toHaveTextContent('1');
    expect(within(taskPanel).queryByText('编写代码')).not.toBeInTheDocument();

    await user.click(within(tabs).getByRole('tab', { name: /已处理/ }));
    expect(await within(taskPanel).findByText('归档周报')).toBeInTheDocument();
    expect(countOf('待处理')).toBe('1/1');
    expect(countOf('已处理')).toBe('1/1');
    await user.clear(search);
    await waitFor(() => {
      expect(countOf('待处理')).toBe('1');
      expect(countOf('处理中')).toBe('1');
      expect(countOf('已处理')).toBe('1');
      expect(countOf('搁置')).toBe('0');
    });
    expect(within(tabs).getByRole('tab', { name: /待处理/ }).querySelector('.tab-count-filtered')).toBeNull();
  });

  it('已处理任务按当前排序字段所在月份分组，月份抽屉默认折叠并通过左侧轨道持久化切换', async () => {
    const currentDone = taskSummary({
      id: 'done-current', status: 'done', title: '本月完成',
      createdAt: '2026-12-20T08:00:00.000Z', updatedAt: '2026-12-20T08:00:00.000Z',
    });
    const novemberDone = taskSummary({
      id: 'done-november', status: 'done', title: '十一月更新', finishedAt: '2026-12-18T08:00:00.000Z',
      createdAt: '2026-10-10T08:00:00.000Z', updatedAt: '2026-11-15T08:00:00.000Z',
    });
    const octoberDone = taskSummary({
      id: 'done-october', status: 'done', title: '十月更新', finishedAt: '2026-12-17T08:00:00.000Z',
      createdAt: '2026-09-10T08:00:00.000Z', updatedAt: '2026-10-10T08:00:00.000Z',
    });
    state.tasks = { todo: [], doing: [], done: [currentDone, novemberDone, octoberDone], hold: [] };
    state.detail = taskDetail(currentDone);
    const user = userEvent.setup();
    render(<App />);
    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('tab', { name: /已处理/ }));
    const currentTitle = await within(taskPanel).findByText('本月完成');
    expect(currentTitle.closest('.done-month-drawer')).toBeNull();
    expect(within(taskPanel).queryByText('十一月更新')).not.toBeInTheDocument();
    expect(within(taskPanel).queryByText('十月更新')).not.toBeInTheDocument();

    const novemberHeader = within(taskPanel).getByRole('button', { name: /^2026年11月/ });
    const novemberRail = within(taskPanel).getByRole('button', { name: '展开 2026年11月已处理任务' });
    const novemberChevron = novemberRail.querySelector('.drawer-chevron');
    expect(novemberHeader).toHaveAttribute('aria-expanded', 'false');
    expect(novemberHeader.querySelector('.drawer-chevron')).toBeNull();
    expect(novemberRail).toHaveAttribute('aria-expanded', 'false');
    expect(novemberChevron).not.toHaveClass('expanded');

    await user.click(novemberHeader);
    expect(await within(taskPanel).findByText('十一月更新')).toBeInTheDocument();
    expect(novemberHeader).toHaveAttribute('aria-expanded', 'true');
    expect(novemberHeader.querySelector('.drawer-chevron')).toBeNull();
    expect(novemberRail).toHaveAttribute('aria-expanded', 'true');
    expect(novemberRail).toHaveAttribute('aria-label', '折叠 2026年11月已处理任务');
    expect(novemberChevron).toHaveClass('expanded');
    await waitFor(() => {
      const write = state.calls.filter((call) => (
        call.method === 'PUT' && call.url === '/api/prefs'
        && Object.prototype.hasOwnProperty.call(call.body ?? {}, 'aDoneOpenMonths')
      )).at(-1);
      expect((write?.body as { aDoneOpenMonths?: string[] }).aDoneOpenMonths).toEqual(['2026-11']);
    });

    await user.click(novemberRail);
    expect(within(taskPanel).queryByText('十一月更新')).not.toBeInTheDocument();
    expect(novemberHeader).toHaveAttribute('aria-expanded', 'false');
    expect(novemberRail).toHaveAttribute('aria-expanded', 'false');
    expect(novemberRail).toHaveAttribute('aria-label', '展开 2026年11月已处理任务');
    await waitFor(() => {
      const write = state.calls.filter((call) => (
        call.method === 'PUT' && call.url === '/api/prefs'
        && Object.prototype.hasOwnProperty.call(call.body ?? {}, 'aDoneOpenMonths')
      )).at(-1);
      expect((write?.body as { aDoneOpenMonths?: string[] }).aDoneOpenMonths).toEqual([]);
    });

    await user.click(novemberRail);
    expect(await within(taskPanel).findByText('十一月更新')).toBeInTheDocument();
    expect(novemberRail).toHaveAttribute('aria-expanded', 'true');

    await user.selectOptions(within(taskPanel).getByLabelText('任务排序'), 'created');
    await waitFor(() => expect(within(taskPanel).queryByRole('button', { name: /^2026年11月/ })).not.toBeInTheDocument());
    const octoberHeader = within(taskPanel).getByRole('button', { name: /^2026年10月/ });
    await user.click(octoberHeader);
    expect(await within(taskPanel).findByText('十一月更新')).toBeInTheDocument();
    expect(within(taskPanel).getByRole('button', { name: /^2026年9月/ })).toBeInTheDocument();
  });

  it('已处理月份抽屉从本机偏好恢复展开状态', async () => {
    const currentDone = taskSummary({
      id: 'done-current', status: 'done', title: '本月完成',
      createdAt: '2026-12-20T08:00:00.000Z', updatedAt: '2026-12-20T08:00:00.000Z',
    });
    const novemberDone = taskSummary({
      id: 'done-november', status: 'done', title: '十一月完成',
      createdAt: '2026-11-10T08:00:00.000Z', updatedAt: '2026-11-15T08:00:00.000Z',
    });
    const octoberDone = taskSummary({
      id: 'done-october', status: 'done', title: '十月完成',
      createdAt: '2026-10-05T08:00:00.000Z', updatedAt: '2026-10-10T08:00:00.000Z',
    });
    state.prefs = {
      splitter: { vRatio: 0.34, hRatio: 0.57 },
      aDoneOpenMonths: ['2026-11'],
    };
    state.tasks = { todo: [], doing: [], done: [currentDone, novemberDone, octoberDone], hold: [] };
    state.detail = taskDetail(currentDone);
    const user = userEvent.setup();
    render(<App />);
    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('tab', { name: /已处理/ }));
    expect(await within(taskPanel).findByText('十一月完成')).toBeInTheDocument();
    expect(within(taskPanel).getByRole('button', { name: '折叠 2026年11月已处理任务' }))
      .toHaveAttribute('aria-expanded', 'true');
    expect(within(taskPanel).getByRole('button', { name: '展开 2026年10月已处理任务' }))
      .toHaveAttribute('aria-expanded', 'false');
    expect(within(taskPanel).queryByText('十月完成')).not.toBeInTheDocument();
    expect(within(taskPanel).getByText('本月完成').closest('.done-month-drawer')).toBeNull();
  });

  it('A 区标签筛选支持普通点击单选、Ctrl 点击多选和关闭清除', async () => {
    const urgent: TaskTag = { id: 'tag-urgent', name: '紧急' };
    const backend: TaskTag = { id: 'tag-backend', name: '后端' };
    const todoTask = taskSummary({ id: 't-todo', title: '紧急周报', tags: [urgent] });
    const doingTask = taskSummary({ id: 't-doing', status: 'doing', title: '后端开发', tags: [backend] });
    const doneTask = taskSummary({ id: 't-done', status: 'done', title: '紧急发布', tags: [urgent, backend] });
    state.tags = [urgent, backend];
    state.tasks = { todo: [todoTask], doing: [doingTask], done: [doneTask], hold: [] };
    state.detail = taskDetail(todoTask);
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('紧急周报');
    const taskPanel = screen.getByLabelText('任务列表');
    const toggle = within(taskPanel).getByRole('button', { name: '按标签筛选' });
    const toggleAnchor = toggle.parentElement!;
    expect(within(taskPanel).queryByRole('group', { name: '按标签筛选' })).not.toBeInTheDocument();
    expect(toggleAnchor).not.toHaveClass('tooltip-dismissed');
    await user.click(toggle);
    expect(toggleAnchor).toHaveClass('tooltip-dismissed');
    expect(toggle).not.toHaveFocus();
    fireEvent.mouseLeave(toggleAnchor);
    expect(toggleAnchor).not.toHaveClass('tooltip-dismissed');
    const tagGroup = within(taskPanel).getByRole('group', { name: '按标签筛选' });
    expect(within(tagGroup).getAllByRole('button').map((button) => button.textContent)).toEqual(['紧急', '后端']);
    expect(tagGroup).not.toHaveClass('ctrl-selecting');
    fireEvent.pointerMove(tagGroup, { pointerType: 'mouse', ctrlKey: true });
    expect(tagGroup).toHaveClass('ctrl-selecting');
    fireEvent.pointerLeave(tagGroup);
    expect(tagGroup).not.toHaveClass('ctrl-selecting');
    await user.keyboard('{Control>}');
    expect(tagGroup).toHaveClass('ctrl-selecting');
    await user.keyboard('{/Control}');
    expect(tagGroup).not.toHaveClass('ctrl-selecting');
    const countOf = (label: string) => (
      within(taskPanel).getByRole('tab', { name: new RegExp(label) }).querySelector('.tab-count')?.textContent
    );
    const lastTagIds = () => {
      const last = state.calls.filter((call) => call.method === 'GET' && call.url.startsWith('/api/tasks?')).at(-1);
      return new URLSearchParams(last?.url.split('?')[1]).getAll('tagId');
    };

    const urgentButton = within(tagGroup).getByRole('button', { name: '紧急' });
    const backendButton = within(tagGroup).getByRole('button', { name: '后端' });
    await user.click(urgentButton);
    await waitFor(() => {
      expect(lastTagIds()).toEqual([urgent.id]);
      expect(countOf('待处理')).toBe('1/1');
      expect(countOf('处理中')).toBe('0/1');
      expect(countOf('已处理')).toBe('1/1');
      expect(countOf('搁置')).toBe('0/0');
    });
    expect(urgentButton).toHaveAttribute('aria-pressed', 'true');
    expect(backendButton).toHaveAttribute('aria-pressed', 'false');
    expect(within(taskPanel).queryByText('后端开发')).not.toBeInTheDocument();

    await user.keyboard('{Control>}');
    expect(tagGroup).toHaveClass('ctrl-selecting');
    await user.click(backendButton);
    expect(tagGroup).toHaveClass('ctrl-selecting');
    await user.keyboard('{/Control}');
    expect(tagGroup).not.toHaveClass('ctrl-selecting');
    await user.keyboard('{Control>}');
    expect(tagGroup).toHaveClass('ctrl-selecting');
    fireEvent.blur(window);
    expect(tagGroup).not.toHaveClass('ctrl-selecting');
    await user.keyboard('{/Control}');
    await waitFor(() => {
      expect(lastTagIds()).toEqual([urgent.id, backend.id]);
      expect(countOf('待处理')).toBe('1/1');
      expect(countOf('处理中')).toBe('1/1');
      expect(countOf('已处理')).toBe('1/1');
      expect(countOf('搁置')).toBe('0/0');
    });
    expect(urgentButton).toHaveAttribute('aria-pressed', 'true');
    expect(backendButton).toHaveAttribute('aria-pressed', 'true');

    await user.keyboard('{Control>}');
    await user.click(urgentButton);
    await user.keyboard('{/Control}');
    await waitFor(() => {
      expect(lastTagIds()).toEqual([backend.id]);
      expect(countOf('待处理')).toBe('0/1');
      expect(countOf('处理中')).toBe('1/1');
      expect(countOf('已处理')).toBe('1/1');
    });
    expect(urgentButton).toHaveAttribute('aria-pressed', 'false');
    expect(backendButton).toHaveAttribute('aria-pressed', 'true');

    await user.keyboard('{Control>}');
    await user.click(urgentButton);
    await user.keyboard('{/Control}');
    await waitFor(() => expect(lastTagIds()).toEqual([backend.id, urgent.id]));
    await user.click(backendButton);
    await waitFor(() => {
      expect(lastTagIds()).toEqual([backend.id]);
      expect(urgentButton).toHaveAttribute('aria-pressed', 'false');
      expect(backendButton).toHaveAttribute('aria-pressed', 'true');
    });

    await user.click(toggle);
    expect(within(taskPanel).queryByRole('group', { name: '按标签筛选' })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(lastTagIds()).toEqual([]);
      expect(countOf('处理中')).toBe('1');
      expect(countOf('已处理')).toBe('1');
    });
    await user.click(toggle);
    expect(within(taskPanel).getByRole('button', { name: '后端' })).toHaveAttribute('aria-pressed', 'false');
    expect(within(taskPanel).getByRole('button', { name: '紧急' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('文字筛选在中文输入法组合期间不生效，完成上屏后才筛选', async () => {
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    const search = within(taskPanel).getByLabelText('对任务进行文字筛选');
    const taskQueries = () => state.calls.filter((call) => (
      call.method === 'GET' && call.url.startsWith('/api/tasks?')
    ));
    const before = taskQueries().length;

    fireEvent.compositionStart(search);
    fireEvent.change(search, { target: { value: 'renwu' } });
    fireEvent.change(search, { target: { value: '任务' } });
    expect(search).toHaveValue('任务');
    expect(taskQueries()).toHaveLength(before);

    fireEvent.compositionEnd(search, { data: '任务' });
    await waitFor(() => {
      const last = taskQueries().at(-1);
      expect(new URLSearchParams(last?.url.split('?')[1]).get('q')).toBe('任务');
    });
    const committedCount = taskQueries().length;
    fireEvent.change(search, { target: { value: '任务' } });
    expect(taskQueries()).toHaveLength(committedCount);
  });

  it('新建任务表单可通过“排入今天”按钮直接创建并排入今天', async () => {
    const yesterday = '2026-12-21';
    state.board.hasWorkday = true;
    state.workdays = [
      { workDate: yesterday, openAt: `${yesterday}T02:00:00.000Z`, closeAt: null, items: [] },
      { workDate: TODAY, openAt: `${TODAY}T02:00:00.000Z`, closeAt: null, items: [] },
    ];
    state.prefs = { splitter: { vRatio: 0.34, hRatio: 0.57 }, bOpenDate: yesterday };
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const workdayPanel = screen.getByLabelText('每日任务情况');
    const todayHeader = await within(workdayPanel).findByRole('button', { name: new RegExp(workDateText(TODAY)) });
    expect(await within(workdayPanel).findByRole('button', { name: new RegExp(workDateText(yesterday)) }))
      .toHaveAttribute('aria-expanded', 'false');
    expect(todayHeader).toHaveAttribute('aria-expanded', 'true');
    await user.click(within(screen.getByRole('banner')).getByRole('button', { name: '新建任务' }));
    const form = screen.getByRole('form', { name: '新建任务' });
    await user.type(within(form).getByLabelText('任务标题'), '今天要做的任务');
    await user.click(within(form).getByRole('button', { name: '排入今天' }));
    await waitFor(() => expect(state.calls.some((call) => (
      call.url === '/api/tasks' && call.method === 'POST'
    ))).toBe(true));
    const create = state.calls.find((call) => call.url === '/api/tasks' && call.method === 'POST');
    expect(create?.body).toEqual({ title: '今天要做的任务', note: null, enterToday: true });
    await waitFor(() => expect(todayHeader).toHaveAttribute('aria-expanded', 'true'));
    await waitFor(() => expect(todayHeader.closest('.day-drawer')?.querySelector('.day-body-shell')).toHaveClass('open'));
  });

  it('按 ESC 取消新建、转任务和详情编辑且不提交', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');

    await user.click(within(screen.getByRole('banner')).getByRole('button', { name: '新建任务' }));
    const manualTitle = within(taskPanel).getByLabelText('任务标题');
    await user.type(manualTitle, '临时草稿');
    await user.keyboard('{Escape}');
    expect(within(taskPanel).queryByRole('form', { name: '新建任务' })).not.toBeInTheDocument();

    await user.click(within(taskPanel).getByRole('button', { name: '转为任务' }));
    const convertTitle = within(taskPanel).getByLabelText('任务标题');
    await user.type(convertTitle, '临时任务');
    await user.keyboard('{Escape}');
    expect(within(taskPanel).queryByRole('form', { name: '转为任务' })).not.toBeInTheDocument();

    await user.click(within(taskPanel).getByRole('button', { name: /任务一/ }));
    const detailTitle = await findDetailTitle('任务一');
    await user.type(detailTitle, '改名');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(detailTitle).toHaveValue('任务一'));
    const note = within(screen.getByLabelText('任务详情')).getByLabelText('任务备注');
    await user.type(note, '临时备注');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(note).toHaveValue(''));

    expect(state.calls.some((call) => call.method === 'POST' && call.url === '/api/tasks')).toBe(false);
    expect(state.calls.some((call) => call.method === 'PATCH' && call.url === '/api/tasks/t1')).toBe(false);
  });

  it('彻底删除任务需输入标题二次确认并清空当前详情', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    const taskCard = within(taskPanel).getByRole('button', { name: /任务一/ }).closest<HTMLElement>('.task-card');
    expect(within(taskCard!).queryByRole('button', { name: '删除' })).not.toBeInTheDocument();
    await user.click(within(taskPanel).getByRole('button', { name: /任务一/ }));
    await findDetailTitle('任务一');
    const detail = screen.getByLabelText('任务详情');
    const deleteButton = within(detail).getByRole('button', { name: '彻底删除任务' });
    const statusGroup = within(detail).getByRole('radiogroup', { name: '任务状态' });
    expect(statusGroup.compareDocumentPosition(deleteButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const deleteTooltip = document.getElementById(deleteButton.getAttribute('aria-describedby') ?? '');
    expect(deleteTooltip?.textContent).toBe('彻底删除当前任务；\n需要输入任务标题确认');
    await user.click(deleteButton);
    const dialog = screen.getByRole('dialog', { name: '彻底删除任务？' });
    expect(within(dialog).getByText('任务一', { selector: 'strong' })).toBeInTheDocument();
    const confirm = within(dialog).getByRole('button', { name: '永久删除' });
    expect(confirm).toBeDisabled();
    const input = within(dialog).getByLabelText('输入任务标题以确认');
    expect(input).toHaveFocus();
    await user.type(input, '错误标题');
    expect(confirm).toBeDisabled();
    await user.clear(input);
    await user.type(input, '任务一');
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(state.calls.some((call) => (
      call.method === 'DELETE' && call.url === '/api/tasks/t1'
    ))).toBe(true));
    const request = state.calls.find((call) => call.method === 'DELETE' && call.url === '/api/tasks/t1');
    expect(request?.body).toEqual({ confirmTitle: '任务一' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '彻底删除任务？' })).not.toBeInTheDocument());
    expect(within(taskPanel).queryByRole('button', { name: /任务一/ })).not.toBeInTheDocument();
    expect(await screen.findByText('选择一条任务查看详情')).toBeInTheDocument();
  });

  it('切换页签持久化视图状态，日期抽屉折叠不写入偏好', async () => {
    state.board.hasWorkday = true;
    state.workdays = [{ workDate: TODAY, openAt: '2026-12-22T02:00:00.000Z', closeAt: null, items: [] }];
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('tab', { name: /已处理/ }));
    await waitFor(() => expect(state.calls.some((call) => call.method === 'PUT' && (call.body as { aTab?: string }).aTab === 'done')).toBe(true));

    const workdayPanel = screen.getByLabelText('每日任务情况');
    const dateButton = await within(workdayPanel).findByRole('button', { name: new RegExp(workDateText(TODAY)) });
    const todayDrawer = dateButton.closest<HTMLElement>('.day-drawer');
    expect(todayDrawer).not.toBeNull();
    expect(todayDrawer).toHaveClass('today');
    expect(within(todayDrawer!).getByText('今天')).toBeInTheDocument();
    expect(todayDrawer!.querySelector('.day-body-shell')).toHaveClass('open');
    await user.click(dateButton);
    expect(dateButton).toHaveAttribute('aria-expanded', 'false');
    expect(todayDrawer).toHaveClass('today');
    expect(within(todayDrawer!).getByText('今天')).toBeInTheDocument();
    expect(todayDrawer!.querySelector('.day-body-shell')).not.toHaveClass('open');
    expect(todayDrawer!.querySelector('.day-body-shell')).toHaveAttribute('aria-hidden', 'true');
    await waitFor(() => expect(todayDrawer!.querySelector('.day-body-shell')).not.toBeInTheDocument());
    await user.click(dateButton);
    await waitFor(() => expect(todayDrawer!.querySelector('.day-body-shell')).toHaveClass('open'));
    expect(state.calls.some((call) => (
      call.method === 'PUT' && Object.prototype.hasOwnProperty.call(call.body ?? {}, 'bOpenDate')
    ))).toBe(false);
  });

  it('取消主引用后每条快照独立保留群名回跳按钮且不提供定位词编辑入口', async () => {
    state.detail.messages.push({
      id: 'm2',
      providerId: 'dingtalk',
      externalId: 'msg-2==',
      containerId: 'cid-1==',
      containerName: '示例群',
      senderName: '成员乙',
      itemTime: '2026-12-22T09:10:00+08:00',
      itemType: 'text',
      text: '补充消息',
      media: [],
      locator: '补充词',
      sourceValid: true,
      role: 'context',
    });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('button', { name: /任务一/ }));
    await findDetailTitle('任务一');
    const detail = screen.getByLabelText('任务详情');

    expect(within(detail).queryByRole('button', { name: '修改定位词' })).not.toBeInTheDocument();
    expect(within(detail).queryByText('主引用')).not.toBeInTheDocument();
    expect(within(detail).queryByRole('button', { name: '设为主引用' })).not.toBeInTheDocument();
    const cards = detail.querySelectorAll('.message-card');
    expect(cards).toHaveLength(2);
    cards.forEach((card) => {
      expect(within(card as HTMLElement).getByRole('button', { name: '示例群' })).toBeInTheDocument();
    });
  });

  it('从待归类卡片把收藏关联到当前任务', async () => {
    state.tasks.todo = [taskSummary({ note: '卡片备注' })];
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    const taskCard = within(taskPanel).getByRole('button', { name: /任务一/ }).closest<HTMLElement>('.task-card');
    expect(taskCard).not.toBeNull();
    const titleRow = within(taskCard!).getByText(/更新于/).closest<HTMLElement>('.task-card-top');
    const note = within(taskCard!).getByText('卡片备注');
    expect(note).toHaveClass('task-note');
    expect(titleRow).not.toBeNull();
    expect(within(titleRow!).getByText('任务一')).toBeInTheDocument();
    expect(titleRow!.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const snapshot = within(taskCard!).getByText('请跟进示例任务').closest<HTMLElement>('.compact-message-card');
    expect(snapshot).not.toBeNull();
    expect(within(snapshot!).queryByRole('img')).not.toBeInTheDocument();
    expect(within(snapshot!).queryByRole('button')).not.toBeInTheDocument();
    const disabledAttach = within(taskPanel).getByRole('button', { name: '关联到当前任务' });
    expect(disabledAttach).toBeDisabled();
    expect(within(disabledAttach.closest<HTMLElement>('.queue-actions')!).getAllByRole('button').map((button) => button.textContent))
      .toEqual(['转为任务', '关联到当前任务', '忽略']);
    await user.click(within(taskPanel).getByRole('button', { name: /任务一/ }));
    await findDetailTitle('任务一');
    const detail = screen.getByLabelText('任务详情');
    expect(within(detail).queryByLabelText('选择要关联的收藏消息')).not.toBeInTheDocument();
    const attachButton = within(taskPanel).getByRole('button', { name: '关联到当前任务' });
    expect(attachButton).toBeEnabled();
    await user.click(attachButton);
    await waitFor(() => expect(state.calls.some((call) => (
      call.method === 'POST' && call.url === '/api/tasks/t1/items'
    ))).toBe(true));
    const attach = state.calls.find((call) => call.method === 'POST' && call.url === '/api/tasks/t1/items');
    expect(attach?.body).toEqual({ providerId: 'dingtalk', externalId: 'msg-q==', role: 'context', acknowledge: true });
    expect(await within(detail).findByText('请把这条消息转成任务')).toBeInTheDocument();
    await waitFor(() => expect(within(taskPanel).queryByRole('button', { name: '关联到当前任务' })).not.toBeInTheDocument());
    expect(within(taskPanel).queryByText('请把这条消息转成任务')).not.toBeInTheDocument();
    expect(within(taskPanel).getByText('请跟进示例任务')).toBeInTheDocument();
    expect(within(taskPanel).getByText('卡片备注')).toBeInTheDocument();
  });

  it('再次收藏的条目可显示已有任务，且关联到当前任务按钮禁用', async () => {
    const existing = taskSummary({ id: 't-existing', title: '已有任务', status: 'doing' });
    state.tasks = { todo: [taskSummary()], doing: [existing], done: [], hold: [] };
    state.detail = taskDetail({ ...existing });
    state.board.queue = [{
      ...initialQueue(),
      externalId: 'msg-refavorite==',
      text: '重新收藏的消息',
      existingTask: { id: 't-existing', title: '已有任务', status: 'doing' },
    }];
    state.board.queueCount = 1;
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    const queueCard = within(taskPanel).getByText('重新收藏的消息').closest<HTMLElement>('.queue-item');
    expect(queueCard).not.toBeNull();
    expect(within(queueCard!).queryByRole('button', { name: '转为任务' })).not.toBeInTheDocument();
    expect(within(queueCard!).getAllByRole('button').map((button) => button.textContent))
      .toEqual(['示例群', '显示已有任务', '关联到当前任务', '忽略']);
    expect(within(queueCard!).getByRole('button', { name: '关联到当前任务' })).toBeDisabled();
    const tips = Array.from(queueCard!.querySelectorAll('.button-tooltip')).map((tip) => tip.textContent);
    expect(tips[0]).toBe('复制定位信息并打开来源上下文，\n在原会话或页面中查找该条目。\n不修改来源中的条目状态。');
    expect(tips[1]).toBe('打开该来源条目已关联的任务；\n不修改任务状态与钉钉来源条目');
    expect(tips[2]).toBe('该来源条目已关联到已有任务；\n请点击“显示已有任务”查看');
    await user.click(within(queueCard!).getByRole('button', { name: '显示已有任务' }));
    await waitFor(() => expect(within(taskPanel).getByRole('tab', { name: /处理中/ })).toHaveAttribute('aria-selected', 'true'));
    expect(await findDetailTitle('已有任务')).toHaveValue('已有任务');
    await waitFor(() => expect(document.querySelector('.task-panel .task-card.focused')).not.toBeNull());
  });

  it('A/B 任务卡片在标题前按标签顺序展示', async () => {
    const tags = [
      { id: 'tag-a', name: '紧急' },
      { id: 'tag-b', name: '开发' },
    ];
    const tagged = taskSummary({ tags });
    state.board.hasWorkday = true;
    state.board.items = [tagged];
    state.tasks.todo = [tagged];
    state.workdays = [{ workDate: TODAY, openAt: '2026-12-22T02:00:00.000Z', closeAt: null, items: [tagged] }];
    render(<App />);
    await screen.findAllByText('任务一');

    const taskPanel = screen.getByLabelText('任务列表');
    const taskCard = taskPanel.querySelector<HTMLElement>('.task-card');
    expect(taskCard).not.toBeNull();
    expect(Array.from(taskCard!.querySelectorAll('.task-tag')).map((tag) => tag.textContent)).toEqual(['紧急', '开发']);
    const cardTitle = within(taskCard!).getByText('任务一');
    expect(taskCard!.querySelectorAll('.task-tag')[1].compareDocumentPosition(cardTitle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const workdayPanel = screen.getByLabelText('每日任务情况');
    const dayTask = workdayPanel.querySelector<HTMLElement>('.day-task');
    expect(dayTask).not.toBeNull();
    expect(Array.from(dayTask!.querySelectorAll('.task-tag')).map((tag) => tag.textContent)).toEqual(['紧急', '开发']);
    const dayTitle = within(dayTask!).getByText('任务一');
    expect(dayTask!.querySelectorAll('.task-tag')[1].compareDocumentPosition(dayTitle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('C 区空标签进入编辑，支持选择、新增校验并仅在保存后落库', async () => {
    const existing = [
      { id: 'tag-a', name: '紧急' },
      { id: 'tag-b', name: '待评审' },
    ];
    state.detail = taskDetail({ tags: [], allTags: existing });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    await user.click(within(screen.getByLabelText('任务列表')).getByRole('button', { name: /任务一/ }));
    await findDetailTitle('任务一');
    const detail = screen.getByLabelText('任务详情');
    await user.click(within(detail).getByRole('button', { name: '添加标签' }));

    const editor = within(detail).getByRole('group', { name: '编辑任务标签' });
    const urgent = within(editor).getByRole('button', { name: '紧急' });
    const review = within(editor).getByRole('button', { name: '待评审' });
    expect(urgent).toHaveAttribute('aria-pressed', 'false');
    await user.click(urgent);
    expect(urgent).toHaveAttribute('aria-pressed', 'true');
    await user.click(review);
    expect(review).toHaveAttribute('aria-pressed', 'true');

    const input = within(editor).getByLabelText('新增标签');
    await user.type(input, '新 标签{Enter}');
    expect(within(editor).getByRole('alert')).toHaveTextContent('标签不能包含空格');
    await user.clear(input);
    await user.type(input, '新标签{Enter}');
    expect(within(editor).getByRole('button', { name: '新标签' })).toHaveAttribute('aria-pressed', 'true');
    expect(state.calls.some((call) => call.method === 'PUT' && call.url === '/api/tasks/t1/tags')).toBe(false);

    await user.click(within(editor).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(state.calls.some((call) => (
      call.method === 'PUT' && call.url === '/api/tasks/t1/tags'
    ))).toBe(true));
    const request = state.calls.find((call) => call.method === 'PUT' && call.url === '/api/tasks/t1/tags');
    expect(request?.body).toEqual({
      tags: [
        { id: 'tag-a', name: '紧急', selected: true },
        { id: 'tag-b', name: '待评审', selected: true },
        { id: null, name: '新标签', selected: true },
      ],
    });
    await waitFor(() => expect(within(detail).queryByRole('group', { name: '编辑任务标签' })).not.toBeInTheDocument());
    expect(within(detail).getByRole('button', { name: '新标签' })).toBeInTheDocument();
    await waitFor(() => expect(Array.from(
      screen.getByLabelText('任务列表').querySelectorAll('.task-card .task-tag'),
    ).map((tag) => tag.textContent)).toEqual(['紧急', '待评审', '新标签']));
    await waitFor(() => expect(state.calls.some((call) => call.method === 'GET' && call.url === '/api/tags')).toBe(true));
    await user.click(within(screen.getByLabelText('任务列表')).getByRole('button', { name: '按标签筛选' }));
    expect(within(screen.getByRole('group', { name: '按标签筛选' })).getAllByRole('button')
      .map((button) => button.textContent)).toEqual(['紧急', '待评审', '新标签']);
  });

  it('C 区标签编辑支持拖拽排序、强确认删除和取消不落库', async () => {
    const tags = [
      { id: 'tag-1', name: '标签一' },
      { id: 'tag-2', name: '标签二' },
      { id: 'tag-3', name: '标签三' },
    ];
    state.detail = taskDetail({ tags, allTags: tags });
    state.tasks.todo = [taskSummary({ tags })];
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    await user.click(within(screen.getByLabelText('任务列表')).getByRole('button', { name: /任务一/ }));
    await findDetailTitle('任务一');
    const detail = screen.getByLabelText('任务详情');
    const titleInput = within(detail).getByLabelText('任务标题');
    const firstTag = within(detail).getByRole('button', { name: '标签一' });
    expect(firstTag.compareDocumentPosition(titleInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(Array.from(detail.querySelectorAll('.task-tag-display .task-tag')).map((tag) => tag.textContent))
      .toEqual(['标签一', '标签二', '标签三']);
    await user.click(firstTag);

    const editor = within(detail).getByRole('group', { name: '编辑任务标签' });
    expect(Array.from(detail.querySelectorAll('.task-tag-display .task-tag')).map((tag) => tag.textContent))
      .toEqual(['标签一', '标签二', '标签三']);
    expect(firstTag.compareDocumentPosition(titleInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(titleInput.compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const detailId = detail.querySelector('.detail-id')!;
    expect(detailId.compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const chipNames = () => Array.from(editor.querySelectorAll('.tag-editor-toggle')).map((chip) => chip.textContent);
    expect(chipNames()).toEqual(['标签一', '标签二', '标签三']);
    const draggedChip = editor.querySelectorAll<HTMLElement>('.tag-editor-chip')[2];
    mockTagChipRects(editor);
    expect(draggedChip).not.toHaveAttribute('draggable');
    fireEvent.pointerDown(draggedChip, { pointerId: 1, pointerType: 'mouse', button: 0, clientX: 145, clientY: 12 });
    fireEvent.pointerMove(window, { pointerId: 1, pointerType: 'mouse', clientX: 5, clientY: 12 });
    expect(draggedChip).toHaveClass('dragging');
    expect(document.body).toHaveClass('tag-dragging');
    const preview = document.querySelector<HTMLElement>('.tag-drag-preview');
    expect(preview).toHaveTextContent('标签三');
    expect(preview).toHaveClass('selected');
    expect(preview?.style.left).toBe('-20px');
    expect(preview?.style.top).toBe('0px');
    expect(chipNames()).toEqual(['标签三', '标签一', '标签二']);
    fireEvent.pointerUp(window, { pointerId: 1, pointerType: 'mouse', clientX: 5, clientY: 12 });
    expect(draggedChip).not.toHaveClass('dragging');
    expect(document.body).not.toHaveClass('tag-dragging');
    expect(document.querySelector('.tag-drag-preview')).toBeNull();

    await user.click(within(editor).getByRole('button', { name: '删除标签 标签二' }));
    let dialog = screen.getByRole('dialog', { name: '删除标签？' });
    const confirm = within(dialog).getByRole('button', { name: '确认删除' });
    expect(confirm).toBeDisabled();
    const confirmInput = within(dialog).getByLabelText('输入标签名称以确认');
    expect(confirmInput).toHaveFocus();
    await user.type(confirmInput, '标签三');
    expect(confirm).toBeDisabled();
    await user.clear(confirmInput);
    await user.type(confirmInput, '标签二');
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    expect(screen.queryByRole('dialog', { name: '删除标签？' })).not.toBeInTheDocument();
    expect(chipNames()).toEqual(['标签三', '标签一']);
    const input = within(editor).getByLabelText('新增标签');
    await user.type(input, '临时{Enter}');
    const unsaved = within(editor).getByRole('button', { name: '临时' }).closest('.tag-editor-chip');
    expect(unsaved).toHaveClass('unsaved');
    await user.click(within(editor).getByRole('button', { name: '删除标签 临时' }));
    expect(screen.queryByRole('dialog', { name: '删除标签？' })).not.toBeInTheDocument();
    expect(chipNames()).toEqual(['标签三', '标签一']);
    expect(state.calls.some((call) => call.method === 'PUT' && call.url === '/api/tasks/t1/tags')).toBe(false);
    await user.click(within(editor).getByRole('button', { name: '取消' }));
    expect(Array.from(detail.querySelectorAll('.task-tag-display .task-tag')).map((tag) => tag.textContent))
      .toEqual(['标签一', '标签二', '标签三']);
    expect(state.calls.some((call) => call.method === 'PUT' && call.url === '/api/tasks/t1/tags')).toBe(false);

    await user.click(within(detail).getByRole('button', { name: '标签二' }));
    const secondEditor = within(detail).getByRole('group', { name: '编辑任务标签' });
    mockTagChipRects(secondEditor);
    fireEvent.pointerDown(secondEditor.querySelectorAll('.tag-editor-chip')[2], {
      pointerId: 2, pointerType: 'mouse', button: 0, clientX: 145, clientY: 12,
    });
    fireEvent.pointerMove(window, { pointerId: 2, pointerType: 'mouse', clientX: 5, clientY: 12 });
    fireEvent.pointerUp(window, { pointerId: 2, pointerType: 'mouse', clientX: 5, clientY: 12 });
    await user.click(within(secondEditor).getByRole('button', { name: '删除标签 标签二' }));
    dialog = screen.getByRole('dialog', { name: '删除标签？' });
    await user.type(within(dialog).getByLabelText('输入标签名称以确认'), '标签二');
    await user.click(within(dialog).getByRole('button', { name: '确认删除' }));
    await user.click(within(secondEditor).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(state.calls.some((call) => (
      call.method === 'PUT' && call.url === '/api/tasks/t1/tags'
    ))).toBe(true));
    const request = state.calls.find((call) => call.method === 'PUT' && call.url === '/api/tasks/t1/tags');
    expect(request?.body).toEqual({
      tags: [
        { id: 'tag-3', name: '标签三', selected: true },
        { id: 'tag-1', name: '标签一', selected: true },
      ],
    });
    await waitFor(() => expect(within(detail).queryByRole('group', { name: '编辑任务标签' })).not.toBeInTheDocument());
    expect(Array.from(detail.querySelectorAll('.task-tag-display .task-tag')).map((tag) => tag.textContent))
      .toEqual(['标签三', '标签一']);
  });

  it('托盘导入 .dw 文件并刷新界面', async () => {
    const revision = 'b'.repeat(64);
    state.syncPlan = {
      mode: 'fast-forward',
      localRevision: 'a'.repeat(64),
      localClean: true,
      sameDataset: true,
      package: {
        datasetId: 'dataset-test',
        baseRevision: 'a'.repeat(64),
        revision,
        schemaVersion: '007_sync_state',
        exportedAt: '2026-12-25T04:00:00.000Z',
        counts: { task: 1 },
        mediaCount: 0,
      },
    };
    const pickDwFile = vi.fn(async () => ({
      ok: true,
      fileName: 'peer.dw',
      data: new Uint8Array([0x50, 0x4b]),
    }));
    const { emitAction } = installDesktopBridge({ pickDwFile });
    render(<App />);
    await screen.findByText('任务一');
    await emitAction('import');
    await waitFor(() => expect(state.calls.some((call) => (
      call.method === 'POST' && call.url === '/api/sync/import/apply'
    ))).toBe(true));
    expect(pickDwFile).toHaveBeenCalledTimes(1);
    const inspect = state.calls.find((call) => call.url === '/api/sync/import/inspect');
    const apply = state.calls.find((call) => call.url === '/api/sync/import/apply');
    expect(inspect?.headers.get('x-dwq-request')).toBe('1');
    expect(inspect?.headers.get('content-type')).toBe('application/octet-stream');
    expect(apply?.headers.get('x-dwq-request')).toBe('1');
    expect(await screen.findByRole('status')).toHaveTextContent('已完成交替同步导入');
    expect(state.calls.filter((call) => call.method === 'GET' && call.url.startsWith('/api/board')).length)
      .toBeGreaterThanOrEqual(2);
  });

  it('并行导入必须确认覆盖，确认后自动备份', async () => {
    const revision = 'c'.repeat(64);
    state.syncPlan = {
      mode: 'overwrite-required',
      localRevision: revision,
      localClean: false,
      sameDataset: true,
      package: {
        datasetId: 'dataset-test',
        baseRevision: 'b'.repeat(64),
        revision: 'd'.repeat(64),
        schemaVersion: '007_sync_state',
        exportedAt: '2026-12-25T04:00:00.000Z',
        counts: { task: 2 },
        mediaCount: 1,
      },
    };
    const { emitAction } = installDesktopBridge({
      pickDwFile: vi.fn(async () => ({
        ok: true,
        fileName: 'parallel.dw',
        data: new Uint8Array([0x50, 0x4b]),
      })),
    });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    await emitAction('import');
    const dialog = await screen.findByRole('dialog', { name: '覆盖本机同步数据？' });
    expect(within(dialog).getByText('parallel.dw', { selector: 'strong' })).toBeInTheDocument();
    expect(within(dialog).getByText(/待归类队列、忽略名单、运行日志和钉钉身份会保留/)).toBeInTheDocument();
    expect(state.calls.some((call) => call.url.startsWith('/api/sync/import/apply'))).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: '确认覆盖' }));
    await waitFor(() => expect(state.calls.some((call) => (
      call.method === 'POST' && call.url === '/api/sync/import/apply?overwrite=1'
    ))).toBe(true));
    expect(await screen.findByRole('status')).toHaveTextContent('已自动备份本机原数据');
  });

  it('托盘导出同步数据并调用桌面保存', async () => {
    const saveDwFile = vi.fn(async (_fileName: string, _data: Uint8Array) => ({ ok: true, fileName: 'tray-export.dw' }));
    const { emitAction } = installDesktopBridge({ saveDwFile });
    render(<App />);
    await screen.findByText('任务一');
    await emitAction('export');
    await waitFor(() => expect(saveDwFile).toHaveBeenCalledTimes(1));
    expect(saveDwFile.mock.calls[0][0]).toBe('tray-export.dw');
    expect(Array.from(saveDwFile.mock.calls[0][1] as Uint8Array)).toEqual([0x50, 0x4b]);
    expect(await screen.findByRole('status')).toHaveTextContent('已导出 tray-export.dw');
  });

  it('配置窗口显示 dws 安装位置、失败原因并可重试安装', async () => {
    const failed: DesktopDwsStatus = {
      providerId: 'dingtalk',
      status: 'error',
      source: 'managed',
      location: 'C:\\Users\\demo\\AppData\\Local\\daily-work\\tools\\dws\\dws.exe',
      version: null,
      error: '下载 dws 失败：网络中断',
    };
    const retryProviderRuntime = vi.fn(async () => ({
      ok: true,
      dws: { ...failed, status: 'installing' as const, error: null },
    }));
    const { emitAction, emitDwsStatus } = installDesktopBridge({
      getProviderConfig: vi.fn(async () => ({
        ok: true,
        config: { providerId: 'dingtalk', profile: '', timeoutSec: 45, theme: 'system' as const, configFile: 'config.env' },
        dws: failed,
      })),
      retryProviderRuntime,
    });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    await emitAction('config');
    const dialog = await screen.findByRole('dialog', { name: '连接配置' });
    expect(within(dialog).getByText('C:\\Users\\demo\\AppData\\Local\\daily-work\\tools\\dws\\dws.exe')).toBeInTheDocument();
    expect(within(dialog).getByText('自动安装失败')).toBeInTheDocument();
    expect(within(dialog).getByText('下载 dws 失败：网络中断')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '重试安装' }));
    await waitFor(() => expect(retryProviderRuntime).toHaveBeenCalledWith('dingtalk'));
    expect(await within(dialog).findByText('正在自动安装…')).toBeInTheDocument();
    await emitDwsStatus({ ...failed, status: 'ready', version: '1.0.74', error: null });
    expect(await within(dialog).findByText('已就绪 · 应用自动安装')).toBeInTheDocument();
  });

  it('桌面托盘导入缺少身份时打开配置并显示 dws 安装位置', async () => {
    state.identityMissing = true;
    let storedConfig: DesktopConfig = {
      providerId: 'dingtalk',
      profile: '',
      timeoutSec: 45,
      theme: 'system',
      configFile: 'D:\\portable-user\\config.env',
    };
    const dws: DesktopDwsStatus = {
      providerId: 'dingtalk',
      status: 'ready',
      source: 'managed',
      location: 'D:\\portable-user\\tools\\dws\\dws.exe',
      version: '1.2.3',
      error: null,
    };
    const getProviderConfig = vi.fn(async () => ({ ok: true, config: storedConfig, dws }));
    const saveProviderConfig = vi.fn(async (_providerId: string, payload: Pick<DesktopConfig, 'profile' | 'timeoutSec' | 'theme'>) => {
      storedConfig = { ...storedConfig, ...payload };
      state.identityMissing = false;
      return { ok: true, config: storedConfig, dws };
    });
    const { emitAction } = installDesktopBridge({
      getProviderConfig,
      saveProviderConfig,
      pickDwFile: vi.fn(async () => ({
        ok: true,
        fileName: 'fresh.dw',
        data: new Uint8Array([0x50, 0x4b]),
      })),
    });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    await emitAction('import');
    const dialog = await screen.findByRole('dialog', { name: '连接配置' });
    expect(screen.getByRole('alert')).toHaveTextContent('请先完成外部来源配置');
    expect(await within(dialog).findByText('D:\\portable-user\\tools\\dws\\dws.exe')).toBeInTheDocument();
    expect(within(dialog).getByText('已就绪 · 应用自动安装')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/DWQ_DWS_BIN/)).not.toBeInTheDocument();
    await user.type(within(dialog).getByLabelText('钉钉身份（DWQ_PROFILE）'), 'corp-user:member-user');
    const timeout = within(dialog).getByLabelText('dws 超时（秒）');
    await user.clear(timeout);
    await user.type(timeout, '30');
    await user.selectOptions(within(dialog).getByLabelText('界面主题'), 'dark');
    await user.click(within(dialog).getByRole('button', { name: '保存配置' }));
    await waitFor(() => expect(saveProviderConfig).toHaveBeenCalledWith('dingtalk', {
      profile: 'corp-user:member-user',
      timeoutSec: 30,
      theme: 'dark',
    }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '连接配置' })).not.toBeInTheDocument());
    expect(await screen.findByRole('status')).toHaveTextContent('桌面配置已保存并立即生效');
    await emitAction('import');
    await waitFor(() => expect(state.calls.some((call) => call.url === '/api/sync/import/apply')).toBe(true));
  });

  it('桌面主题按主进程解析结果应用并随主题变化事件更新', async () => {
    const { emitTheme } = installDesktopBridge({
      getTheme: vi.fn(async () => ({ ok: true, theme: 'system' as const, resolvedTheme: 'dark' as const })),
    });
    render(<App />);
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
    await emitTheme({ theme: 'light', resolvedTheme: 'light' });
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
  });

  it('配置对话框点击背景不关闭，只能通过保存或取消结束', async () => {
    const { emitAction } = installDesktopBridge();
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    await emitAction('config');
    const dialog = await screen.findByRole('dialog', { name: '连接配置' });
    const backdrop = dialog.parentElement;
    expect(backdrop).toHaveClass('modal-backdrop');
    fireEvent.mouseDown(backdrop!);
    fireEvent.click(backdrop!);
    expect(screen.getByRole('dialog', { name: '连接配置' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '连接配置' })).not.toBeInTheDocument());
  });
});
