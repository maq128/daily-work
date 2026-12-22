import { useState } from 'react';
import type { FormEvent } from 'react';
import { STATUS_LABEL, STATUS_ORDER, formatDateTime } from './format';
import type { QueueItem, TaskStatus, TaskSummary } from './types';

interface Props {
  activeStatus: TaskStatus;
  counts: Partial<Record<TaskStatus, number>>;
  tasks: TaskSummary[];
  focusStatus: TaskStatus | null;
  focusTaskId: string | null;
  sort: 'updated' | 'created';
  filter: string;
  queue: QueueItem[];
  queueCount: number;
  loading: boolean;
  actionBusy: string | null;
  hasWorkday: boolean;
  onStatusChange: (status: TaskStatus) => void;
  onSortChange: (sort: 'updated' | 'created') => void;
  onFilterChange: (value: string) => void;
  onSelectTask: (id: string) => void;
  onEnterToday: (id: string) => void;
  onConvert: (payload: {
    openMessageId: string;
    title?: string;
    keywordOverride?: string | null;
    enterToday?: boolean;
    keepFavorite?: boolean;
  }) => Promise<string | null>;
  onIgnore: (id: string) => void;
  onCreateManual: (payload: { title: string; note?: string | null; enterToday?: boolean }) => Promise<string | null>;
}

export function TaskPanel({
  activeStatus,
  counts,
  tasks,
  focusStatus,
  focusTaskId,
  sort,
  filter,
  queue,
  queueCount,
  loading,
  actionBusy,
  hasWorkday,
  onStatusChange,
  onSortChange,
  onFilterChange,
  onSelectTask,
  onEnterToday,
  onConvert,
  onIgnore,
  onCreateManual,
}: Props) {
  const [convertingId, setConvertingId] = useState<string | null>(null);
  const [convertTitle, setConvertTitle] = useState('');
  const [convertKeyword, setConvertKeyword] = useState('');
  const [convertEnterToday, setConvertEnterToday] = useState(false);
  const [convertKeepFavorite, setConvertKeepFavorite] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualTitle, setManualTitle] = useState('');
  const [manualNote, setManualNote] = useState('');
  const [manualEnterToday, setManualEnterToday] = useState(false);

  const openConvert = (item: QueueItem) => {
    setConvertingId(item.openMessageId);
    setConvertTitle(item.suggestion || '');
    setConvertKeyword(item.keyword || '');
    setConvertEnterToday(false);
    setConvertKeepFavorite(false);
  };

  const submitConvert = async (item: QueueItem) => {
    const id = await onConvert({
      openMessageId: item.openMessageId,
      title: convertTitle.trim() || undefined,
      keywordOverride: convertKeyword.trim() || null,
      enterToday: convertEnterToday,
      keepFavorite: convertKeepFavorite,
    });
    if (id) setConvertingId(null);
  };

  const submitManual = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!manualTitle.trim()) return;
    const id = await onCreateManual({
      title: manualTitle.trim(),
      note: manualNote.trim() ? manualNote : null,
      enterToday: manualEnterToday,
    });
    if (id) {
      setManualOpen(false);
      setManualTitle('');
      setManualNote('');
      setManualEnterToday(false);
    }
  };

  return (
    <section className="panel task-panel" aria-label="任务列表">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">A · 任务</p>
          <h1>日常清单</h1>
        </div>
        <div className="panel-heading-actions">
          <button type="button" className="mini-action primary" onClick={() => setManualOpen((value) => !value)}>
            {manualOpen ? '收起' : '新建任务'}
          </button>
          <span className="muted-count">{tasks.length} 项</span>
        </div>
      </div>

      <div className="status-tabs" role="tablist" aria-label="任务状态">
        {STATUS_ORDER.map((status) => (
          <button
            key={status}
            type="button"
            role="tab"
            aria-selected={activeStatus === status}
            className={`status-tab status-${status} ${activeStatus === status ? 'active' : ''}`}
            onClick={() => onStatusChange(status)}
          >
            <span>{STATUS_LABEL[status]}</span>
            <span className="tab-meta">
              {focusStatus === status && <span className="focus-badge">焦点</span>}
              <span className="tab-count">{counts[status] ?? 0}</span>
            </span>
          </button>
        ))}
      </div>

      <div className="toolbar">
        <input
          className="search-input"
          type="search"
          value={filter}
          placeholder="筛选当前页签"
          aria-label="筛选当前页签"
          onChange={(event) => onFilterChange(event.target.value)}
        />
        <select
          className="sort-select"
          value={sort}
          aria-label="任务排序"
          onChange={(event) => onSortChange(event.target.value as 'updated' | 'created')}
        >
          <option value="updated">最近更新</option>
          <option value="created">创建时间</option>
        </select>
      </div>

      {manualOpen && (
        <form className="manual-task-form" aria-label="新建任务" onSubmit={(event) => void submitManual(event)}>
          <label>
            <span>任务标题</span>
            <input
              value={manualTitle}
              onChange={(event) => setManualTitle(event.target.value)}
              placeholder="例如：整理本周待跟进事项"
              required
            />
          </label>
          <label>
            <span>备注</span>
            <input
              value={manualNote}
              onChange={(event) => setManualNote(event.target.value)}
              placeholder="可选"
            />
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={manualEnterToday}
              disabled={!hasWorkday}
              onChange={(event) => setManualEnterToday(event.target.checked)}
            />
            <span>{hasWorkday ? '创建后立即排入今天' : '今天尚未开工'}</span>
          </label>
          <div className="convert-actions">
            <button type="submit" className="mini-action primary" disabled={actionBusy === 'create-manual'}>
              {actionBusy === 'create-manual' ? '创建中…' : '创建任务'}
            </button>
            <button type="button" className="mini-action" onClick={() => setManualOpen(false)}>取消</button>
          </div>
        </form>
      )}

      <div className="task-list" aria-busy={loading}>
        {loading && <div className="empty-state">正在读取任务…</div>}
        {!loading && tasks.length === 0 && (
          <div className="empty-state">
            <strong>这里还没有任务</strong>
            <span>当前页签没有匹配项。</span>
          </div>
        )}
        {!loading && tasks.map((task) => (
          <article
            key={task.id}
            className={`task-card ${focusTaskId === task.id ? 'focused' : ''}`}
          >
            <button
              type="button"
              className="task-card-main"
              aria-pressed={focusTaskId === task.id}
              onClick={() => onSelectTask(task.id)}
            >
              <div className="task-card-top">
                <span className={`status-dot status-${task.status}`} aria-hidden="true" />
                <strong>{task.title}</strong>
                {focusTaskId === task.id && <span className="focus-badge">焦点</span>}
              </div>
              {task.status === 'doing' && task.openSession && (
                <span className="task-running">进行中 · 开始于 {formatDateTime(task.openSession.startAt)}</span>
              )}
              {task.primaryMessage?.text && <p className="task-snippet">{task.primaryMessage.text}</p>}
              <div className="task-card-foot">
                <span>{task.primaryMessage?.groupTitle || '无关联消息'}</span>
                <time dateTime={task.updatedAt}>{formatDateTime(task.updatedAt)}</time>
              </div>
            </button>
            <div className="task-card-actions">
              <button
                type="button"
                className="mini-action primary"
                disabled={!hasWorkday || actionBusy === `enter:${task.id}`}
                title={hasWorkday ? '排入今天的工作日' : '请先在 B 面板点击「开工」'}
                onClick={() => onEnterToday(task.id)}
              >
                {actionBusy === `enter:${task.id}` ? '排入中…' : '排入今天'}
              </button>
            </div>
          </article>
        ))}
      </div>

      <div className="queue-tray">
        <div className="queue-heading">
          <div>
            <p className="eyebrow">收件箱</p>
            <h2>待归类收藏</h2>
          </div>
          <span className="queue-count">{queueCount}</span>
        </div>
        {queue.length === 0 ? (
          <p className="queue-empty">当前没有待归类条目。</p>
        ) : (
          <div className="queue-items">
            {queue.slice(0, 5).map((item) => (
              <article key={item.openMessageId} className="queue-item">
                <div className="queue-item-top">
                  <span>{item.groupTitle || '未知群聊'}</span>
                  <span>{item.senderName || '未知发送人'}</span>
                </div>
                <p>{item.suggestion || item.text || '无可搜索文本的消息'}</p>
                {item.keyword && <code>{item.keyword}</code>}
                {convertingId === item.openMessageId ? (
                  <div className="convert-form">
                    <label>
                      <span>任务标题</span>
                      <input
                        value={convertTitle}
                        onChange={(event) => setConvertTitle(event.target.value)}
                        placeholder="任务标题"
                      />
                    </label>
                    <label>
                      <span>定位词</span>
                      <input
                        value={convertKeyword}
                        onChange={(event) => setConvertKeyword(event.target.value)}
                        placeholder="可留空自动提取"
                      />
                    </label>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={convertEnterToday}
                        disabled={!hasWorkday}
                        onChange={(event) => setConvertEnterToday(event.target.checked)}
                      />
                      <span>{hasWorkday ? '同时排入今天' : '今天尚未开工'}</span>
                    </label>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={convertKeepFavorite}
                        onChange={(event) => setConvertKeepFavorite(event.target.checked)}
                      />
                      <span>保留钉钉收藏</span>
                    </label>
                    <div className="convert-actions">
                      <button
                        type="button"
                        className="mini-action primary"
                        disabled={actionBusy === `convert:${item.openMessageId}`}
                        onClick={() => void submitConvert(item)}
                      >
                        {actionBusy === `convert:${item.openMessageId}` ? '创建中…' : '确认创建'}
                      </button>
                      <button type="button" className="mini-action" onClick={() => setConvertingId(null)}>
                        取消
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="queue-actions">
                    <button type="button" className="mini-action primary" onClick={() => openConvert(item)}>
                      转为任务
                    </button>
                    <button
                      type="button"
                      className="mini-action"
                      disabled={actionBusy === `ignore:${item.openMessageId}`}
                      onClick={() => onIgnore(item.openMessageId)}
                    >
                      {actionBusy === `ignore:${item.openMessageId}` ? '忽略中…' : '忽略'}
                    </button>
                  </div>
                )}
              </article>
            ))}
            {queueCount > 5 && <p className="queue-more">另有 {queueCount - 5} 条待处理</p>}
          </div>
        )}
      </div>
    </section>
  );
}
