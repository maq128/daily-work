import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { cancelHandoffClose } from './clipboard';
import type { BoardResponse, TaskDetail, TaskSummary, WorkdayGroup } from './types';

const TODAY = '2026-12-22';

function taskSummary(overrides: Partial<TaskSummary> = {}): TaskSummary {
  return {
    id: 't1',
    title: '任务一',
    status: 'todo',
    note: null,
    source: 'favorite',
    createdAt: '2026-12-22T01:00:00.000Z',
    updatedAt: '2026-12-22T01:00:00.000Z',
    startedAt: null,
    finishedAt: null,
    openSession: null,
    favoriteCleared: true,
    favorLater: false,
    workLogId: null,
    workDate: null,
    primaryMessage: {
      id: 'm1',
      openMessageId: 'msg-1==',
      openConversationId: 'cid-1==',
      groupTitle: '示例群',
      senderName: '成员甲',
      msgTime: '2026-12-22T09:00:00+08:00',
      text: '请跟进示例任务',
      keyword: '示例任务',
      sourceValid: true,
    },
    ...overrides,
  };
}

function taskDetail(overrides: Partial<TaskDetail> = {}): TaskDetail {
  const base = taskSummary();
  return {
    ...base,
    sessions: [],
    messages: [{
      id: 'm1',
      openMessageId: 'msg-1==',
      openConversationId: 'cid-1==',
      groupTitle: '示例群',
      senderName: '成员甲',
      msgTime: '2026-12-22T09:00:00+08:00',
      msgType: 'text',
      text: '请跟进示例任务',
      media: [],
      keyword: '示例任务',
      primary: true,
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
  prefs: Record<string, unknown>;
  calls: Array<{ url: string; method: string; headers: Headers; body: unknown }>;
}

function initialQueue() {
  return {
    openMessageId: 'msg-q==',
    openConversationId: 'cid-q==',
    groupTitle: '示例群',
    senderName: '成员乙',
    msgTime: '2026-12-22T10:00:00+08:00',
    msgType: 'text',
    text: '请把这条消息转成任务',
    media: [],
    keyword: '示例消息',
    firstSeenAt: '2026-12-22T02:00:00.000Z',
    degraded: { level: 'ok', hint: null },
    alternatives: [],
    suggestion: '请把这条消息转成任务',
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
      carried: [],
      counts: { todo: 1, doing: 0, done: 0, hold: 0 },
      queue: [initialQueue()],
      queueCount: 1,
    },
    workdays: [],
    tasks: { todo: [task], doing: [], done: [], hold: [] },
    detail,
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
    if (pathname === '/api/workdays' && method === 'GET') return reply({ items: state.workdays });
    if (pathname === '/api/prefs' && method === 'GET') return reply(state.prefs);
    if (pathname === '/api/prefs' && method === 'PUT') {
      state.prefs = { ...state.prefs, ...(body as Record<string, unknown>) };
      return reply({ ok: true });
    }
    if (pathname === '/api/tasks' && method === 'GET') {
      const status = parsed.searchParams.get('status') as keyof MockState['tasks'];
      return reply({ items: state.tasks[status] ?? [] });
    }
    if (pathname === '/api/workday/open' && method === 'POST') {
      state.board.hasWorkday = true;
      state.workdays = [{ workDate: TODAY, openAt: '2026-12-22T02:00:00.000Z', closeAt: null, items: [] }];
      return reply({ work_date: TODAY });
    }
    if (pathname === '/api/tasks' && method === 'POST') {
      const payload = body as {
        openMessageId?: string;
        title?: string;
        note?: string | null;
        enterToday?: boolean;
        keywordOverride?: string;
        keepFavorite?: boolean;
      };
      const manual = !payload.openMessageId;
      const next = taskDetail({
        id: manual ? 't-manual' : 't-new',
        title: payload.title || '新任务',
        note: payload.note ?? null,
        source: manual ? 'manual' : 'favorite',
        updatedAt: '2026-12-22T03:00:00.000Z',
        messages: manual ? [] : [{
          id: 'm-new',
          openMessageId: 'msg-q==',
          openConversationId: 'cid-q==',
          groupTitle: '示例群',
          senderName: '成员乙',
          msgTime: '2026-12-22T10:00:00+08:00',
          msgType: 'text',
          text: '请把这条消息转成任务',
          media: [],
          keyword: payload.keywordOverride || '示例消息',
          primary: true,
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
        favoriteCancel: manual ? undefined : payload.keepFavorite ? { attempted: false } : { attempted: true, ok: true },
      });
    }
    const enterMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/enter$/);
    if (enterMatch && method === 'POST') {
      const id = decodeURIComponent(enterMatch[1]);
      const open = { id: 's-open', startAt: '2026-12-22T02:10:00.000Z' };
      const nextDetail = {
        ...state.detail,
        id,
        status: 'doing' as const,
        openSession: open,
        startedAt: open.startAt,
        updatedAt: '2026-12-22T02:10:00.000Z',
        sessions: [{ ...open, endAt: null, open: true, zeroLength: false }],
        workLogs: [{ id: 'wl-1', workDate: TODAY, createdAt: open.startAt }],
      };
      state.detail = nextDetail;
      const summary = taskSummary({ ...nextDetail, workLogId: 'wl-1', workDate: TODAY });
      state.tasks.todo = state.tasks.todo.filter((task) => task.id !== id);
      state.tasks.doing = [summary];
      state.workdays = [{ workDate: TODAY, openAt: '2026-12-22T02:00:00.000Z', closeAt: null, items: [summary] }];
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
    const attachMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/messages$/);
    if (attachMatch && method === 'POST') {
      const payload = body as { messageId: string };
      const item = state.board.queue.find((entry) => entry.openMessageId === payload.messageId);
      if (!item) return reply({ error: 'MESSAGE_NOT_FOUND' }, 404);
      const added = {
        id: `m-${payload.messageId}`,
        openMessageId: item.openMessageId,
        openConversationId: item.openConversationId,
        groupTitle: item.groupTitle,
        senderName: item.senderName,
        msgTime: item.msgTime,
        msgType: item.msgType,
        text: item.text,
        media: item.media,
        keyword: item.keyword,
        primary: false,
        sourceValid: true,
        role: 'context',
      };
      state.detail = {
        ...state.detail,
        messages: [...state.detail.messages, added],
        updatedAt: '2026-12-22T05:00:00.000Z',
      };
      state.board.queue = state.board.queue.filter((entry) => entry.openMessageId !== payload.messageId);
      state.board.queueCount = state.board.queue.length;
      return reply(state.detail);
    }
    const messageMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/messages\/([^/]+)$/);
    if (messageMatch && method === 'PATCH') {
      const messageId = decodeURIComponent(messageMatch[2]);
      const payload = body as { keywordOverride?: string | null; primary?: boolean };
      let messages = state.detail.messages.map((message) => {
        if (message.openMessageId !== messageId) return message;
        if (Object.prototype.hasOwnProperty.call(payload, 'keywordOverride')) {
          return { ...message, keyword: payload.keywordOverride ?? null };
        }
        return message;
      });
      if (payload.primary) {
        messages = messages.map((message) => ({ ...message, primary: message.openMessageId === messageId }));
      }
      state.detail = { ...state.detail, messages, updatedAt: '2026-12-22T05:00:00.000Z' };
      return reply(state.detail);
    }
    const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);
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
      state.board.queue = state.board.queue.filter((item) => item.openMessageId !== (body as { openMessageId: string }).openMessageId);
      state.board.queueCount = state.board.queue.length;
      return reply({ ok: true });
    }
    if (pathname === '/api/queue/refresh' && method === 'POST') {
      return reply({ ingest: { read: 1, incomplete: false }, queueCount: state.board.queueCount });
    }
    return reply({ error: 'NOT_FOUND' }, 404);
  }));
}

let state: MockState;

beforeEach(() => {
  state = makeState();
  installFetch(state);
});

describe('M2 三面板交互', () => {
  it('展示 A/B/C 只读数据并加载任务详情', async () => {
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByText('任务一')).toBeInTheDocument();
    expect(screen.getByText('今日未开工')).toBeInTheDocument();
    expect(screen.getByText('请把这条消息转成任务')).toBeInTheDocument();

    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('button', { name: /任务一/ }));
    expect(await screen.findByRole('heading', { name: '任务一' })).toBeInTheDocument();
    expect(within(screen.getByLabelText('任务详情')).getByText('请跟进示例任务')).toBeInTheDocument();
    expect(screen.getByText('主引用')).toBeInTheDocument();
  });

  it('开工后可将任务排入今天并从工作日移出', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const workdayPanel = screen.getByLabelText('每日任务情况');
    await user.click(within(workdayPanel).getByRole('button', { name: '开工' }));
    expect(await screen.findByText('今日已开工')).toBeInTheDocument();

    const taskPanel = screen.getByLabelText('任务列表');
    const enterButton = within(taskPanel).getByRole('button', { name: '排入今天' });
    expect(enterButton).toBeEnabled();
    await user.click(enterButton);
    await waitFor(() => expect(state.calls.some((call) => call.url.endsWith('/enter') && call.method === 'POST')).toBe(true));
    const removeButton = await within(workdayPanel).findByRole('button', { name: '移出' });
    await user.click(removeButton);
    await waitFor(() => expect(state.calls.some((call) => call.method === 'DELETE')).toBe(true));

    const writes = state.calls.filter((call) => call.method !== 'GET');
    expect(writes.every((call) => call.headers.get('x-dwq-request') === '1')).toBe(true);
  });

  it('编辑任务标题、状态和备注并通过 PATCH 保存', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('button', { name: /任务一/ }));
    await screen.findByRole('heading', { name: '任务一' });
    await user.click(screen.getByRole('button', { name: '编辑' }));

    const form = screen.getByRole('form', { name: '编辑任务' });
    const title = within(form).getByLabelText('标题');
    await user.clear(title);
    await user.type(title, '任务一改名');
    await user.selectOptions(within(form).getByLabelText('状态'), 'done');
    await user.type(within(form).getByLabelText('备注'), '补充备注');
    await user.click(within(form).getByRole('button', { name: '保存' }));

    expect(await screen.findByRole('heading', { name: '任务一改名' })).toBeInTheDocument();
    const patch = state.calls.find((call) => call.method === 'PATCH');
    expect(patch?.body).toEqual({ title: '任务一改名', note: '补充备注', status: 'done' });
  });

  it('把待归类收藏转为任务，支持任务级定位词并保留收藏', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('button', { name: '转为任务' }));
    const convertTitle = within(taskPanel).getByLabelText('任务标题');
    await user.clear(convertTitle);
    await user.type(convertTitle, '新任务');
    const keyword = within(taskPanel).getByLabelText('定位词');
    await user.clear(keyword);
    await user.type(keyword, '专属定位词');
    await user.click(within(taskPanel).getByLabelText('保留钉钉收藏'));
    await user.click(within(taskPanel).getByRole('button', { name: '确认创建' }));

    expect(await screen.findByRole('heading', { name: '新任务' })).toBeInTheDocument();
    const create = state.calls.find((call) => call.url === '/api/tasks' && call.method === 'POST');
    expect(create?.body).toMatchObject({
      openMessageId: 'msg-q==',
      title: '新任务',
      keywordOverride: '专属定位词',
      keepFavorite: true,
    });
  });

  it('忽略收藏并持久化分隔条默认比例', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('button', { name: '忽略' }));
    await waitFor(() => expect(state.board.queueCount).toBe(0));
    expect(await within(taskPanel).findByText('当前没有待归类条目。')).toBeInTheDocument();
    const ignore = state.calls.find((call) => call.url === '/api/queue/ignore');
    expect(ignore?.body).toEqual({ openMessageId: 'msg-q==' });

    await user.dblClick(screen.getByRole('separator', { name: /调整工作日/ }));
    await waitFor(() => expect(state.calls.some((call) => call.url === '/api/prefs' && call.method === 'PUT')).toBe(true));
    const prefCall = state.calls.find((call) => call.url === '/api/prefs' && call.method === 'PUT');
    expect(prefCall?.body).toEqual({ splitter: { vRatio: 0.34, hRatio: 0.57 } });
  });

  it('顶部唯一按钮复制定位词并打开原群，原页面不跳转', async () => {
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
      await screen.findByRole('heading', { name: '任务一' });
      const handoffButtons = screen.getAllByRole('button', { name: '复制定位词并打开原群' });
      expect(handoffButtons).toHaveLength(1);
      await user.click(handoffButtons[0]);
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('示例任务'));
      expect(openSpy).toHaveBeenCalledWith('about:blank', 'dwq-dingtalk-handoff', expect.stringContaining('popup=yes'));
      expect(fakePopup.location.href).toBe('/go/msg-1%3D%3D');
      expect(await screen.findByRole('status')).toHaveTextContent('原应用页面保持不变');
    } finally {
      cancelHandoffClose();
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
      await screen.findByRole('heading', { name: '任务一' });
      await user.click(screen.getByRole('button', { name: '复制定位词并打开原群' }));
      expect(await screen.findByLabelText('手动复制定位词')).toHaveValue('示例任务');
      expect(fakePopup.close).toHaveBeenCalled();
      expect(fakePopup.location.href).toBe('');
      expect(openSpy).toHaveBeenCalledTimes(1);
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
    await screen.findByRole('heading', { name: '任务一' });
    await user.click(screen.getByRole('button', { name: '预览图片 1' }));
    const dialog = await screen.findByRole('dialog', { name: '图片预览' });
    expect(within(dialog).getByRole('img', { name: '消息附件 1' })).toHaveAttribute('src', '/api/media/abc.png');
    expect(within(dialog).getByLabelText('当前缩放比例')).toHaveTextContent('100%');
    await user.click(within(dialog).getByRole('button', { name: '放大' }));
    expect(within(dialog).getByLabelText('当前缩放比例')).toHaveTextContent('125%');
    await user.click(within(dialog).getByRole('button', { name: '关闭图片预览' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '图片预览' })).not.toBeInTheDocument());
  });

  it('支持手动创建纯文本任务并显示详情', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('button', { name: '新建任务' }));
    const form = screen.getByRole('form', { name: '新建任务' });
    await user.type(within(form).getByLabelText('任务标题'), '整理纯文本任务');
    await user.type(within(form).getByLabelText('备注'), '无消息引用');
    await user.click(within(form).getByRole('button', { name: '创建任务' }));
    expect(await screen.findByRole('heading', { name: '整理纯文本任务' })).toBeInTheDocument();
    expect(screen.getByText('手动任务')).toBeInTheDocument();
    expect(screen.getByText('无消息引用')).toBeInTheDocument();
    const create = state.calls.find((call) => call.url === '/api/tasks' && call.method === 'POST');
    expect(create?.body).toEqual({ title: '整理纯文本任务', note: '无消息引用', enterToday: false });
  });

  it('切换页签和折叠工作日时持久化视图状态', async () => {
    state.board.hasWorkday = true;
    state.workdays = [{ workDate: TODAY, openAt: '2026-12-22T02:00:00.000Z', closeAt: null, items: [] }];
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('tab', { name: /已处理/ }));
    await waitFor(() => expect(state.calls.some((call) => call.method === 'PUT' && (call.body as { aTab?: string }).aTab === 'done')).toBe(true));

    const workdayPanel = screen.getByLabelText('每日任务情况');
    const dateButton = await within(workdayPanel).findByRole('button', { name: /2026-12-22/ });
    await user.click(dateButton);
    await waitFor(() => expect(state.calls.some((call) => (
      call.method === 'PUT' && Object.prototype.hasOwnProperty.call(call.body ?? {}, 'bOpenDate')
    ))).toBe(true));
  });

  it('按任务修改定位词并切换主引用', async () => {
    state.detail.messages.push({
      id: 'm2',
      openMessageId: 'msg-2==',
      openConversationId: 'cid-1==',
      groupTitle: '示例群',
      senderName: '成员乙',
      msgTime: '2026-12-22T09:10:00+08:00',
      msgType: 'text',
      text: '补充消息',
      media: [],
      keyword: '补充词',
      primary: false,
      sourceValid: true,
      role: 'context',
    });
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('button', { name: /任务一/ }));
    await screen.findByRole('heading', { name: '任务一' });
    const detail = screen.getByLabelText('任务详情');

    await user.click(within(detail).getAllByRole('button', { name: '修改定位词' })[0]);
    const keywordInput = within(detail).getByLabelText('任务定位词');
    await user.clear(keywordInput);
    await user.type(keywordInput, '新定位词');
    await user.click(within(detail).getByRole('button', { name: '保存定位词' }));
    await waitFor(() => expect(state.calls.some((call) => (
      call.method === 'PATCH' && call.url.includes('/messages/msg-1%3D%3D')
    ))).toBe(true));
    expect(state.calls.find((call) => call.url.includes('/messages/msg-1%3D%3D'))?.body)
      .toEqual({ keywordOverride: '新定位词' });

    await user.click(within(detail).getByRole('button', { name: '设为主引用' }));
    await waitFor(() => expect(state.detail.messages.find((message) => message.openMessageId === 'msg-2==')?.primary).toBe(true));
    expect(state.calls.find((call) => call.url.includes('/messages/msg-2%3D%3D'))?.body).toEqual({ primary: true });
  });

  it('把待归类收藏关联到已有任务', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText('任务一');
    const taskPanel = screen.getByLabelText('任务列表');
    await user.click(within(taskPanel).getByRole('button', { name: /任务一/ }));
    await screen.findByRole('heading', { name: '任务一' });
    const detail = screen.getByLabelText('任务详情');
    await user.selectOptions(within(detail).getByLabelText('选择要关联的收藏消息'), 'msg-q==');
    await user.click(within(detail).getByRole('button', { name: '关联到任务' }));
    await waitFor(() => expect(state.calls.some((call) => (
      call.method === 'POST' && call.url === '/api/tasks/t1/messages'
    ))).toBe(true));
    const attach = state.calls.find((call) => call.method === 'POST' && call.url === '/api/tasks/t1/messages');
    expect(attach?.body).toEqual({ messageId: 'msg-q==', role: 'context', primary: false });
    expect(await within(detail).findByText('请把这条消息转成任务')).toBeInTheDocument();
  });
});
