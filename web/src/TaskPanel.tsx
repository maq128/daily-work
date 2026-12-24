import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { STATUS_LABEL, STATUS_ORDER, formatDateTime } from './format';
import { TaskTagBadges } from './TaskTags';
import type { QueueItem, TaskStatus, TaskSummary } from './types';
import { useMessageHandoff } from './useMessageHandoff';

interface Props {
  activeStatus: TaskStatus;
  counts: Partial<Record<TaskStatus, number>>;
  tasks: TaskSummary[];
  focusTaskId: string | null;
  sort: 'updated' | 'created';
  filter: string;
  queue: QueueItem[];
  queueCount: number;
  currentTaskId: string | null;
  loading: boolean;
  actionBusy: string | null;
  hasWorkday: boolean;
  enteredTodayIds: Set<string>;
  onStatusChange: (status: TaskStatus) => void;
  onSortChange: (sort: 'updated' | 'created') => void;
  onFilterChange: (value: string) => void;
  onSelectTask: (id: string) => void;
  onEnterToday: (id: string) => void;
  onConvert: (payload: {
    openMessageId: string;
    title?: string;
    enterToday?: boolean;
    keepFavorite?: boolean;
  }) => Promise<string | null>;
  onIgnore: (id: string) => void;
  onAttachToCurrentTask: (openMessageId: string) => void;
  onCreateManual: (payload: { title: string; note?: string | null; enterToday?: boolean }) => Promise<string | null>;
  onDeleteTask: (id: string, confirmTitle: string) => Promise<boolean>;
}

function CompactMessageCard({
  message,
  fallbackText,
  className = '',
  children,
}: {
  message: Pick<QueueItem, 'senderName' | 'groupTitle' | 'msgTime' | 'text'>;
  fallbackText?: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div className={`compact-message-card ${className}`}>
      <div className="compact-message-meta">
        <div>
          <strong>{message.senderName || '未知发送人'}</strong>
          <span>{message.groupTitle || '未知群聊'}</span>
        </div>
        {message.msgTime && (
          <time dateTime={message.msgTime}>{formatDateTime(message.msgTime)}</time>
        )}
      </div>
      <p className="compact-message-text">{message.text || fallbackText || '该消息没有文本快照。'}</p>
      {children}
    </div>
  );
}

export function TaskPanel({
  activeStatus,
  counts,
  tasks,
  focusTaskId,
  sort,
  filter,
  queue,
  queueCount,
  currentTaskId,
  loading,
  actionBusy,
  hasWorkday,
  enteredTodayIds,
  onStatusChange,
  onSortChange,
  onFilterChange,
  onSelectTask,
  onEnterToday,
  onConvert,
  onIgnore,
  onAttachToCurrentTask,
  onCreateManual,
  onDeleteTask,
}: Props) {
  const [convertingId, setConvertingId] = useState<string | null>(null);
  const [convertTitle, setConvertTitle] = useState('');
  const [convertEnterToday, setConvertEnterToday] = useState(false);
  const [convertKeepFavorite, setConvertKeepFavorite] = useState(false);
  const convertTitleRef = useRef<HTMLInputElement>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualTitle, setManualTitle] = useState('');
  const [manualNote, setManualNote] = useState('');
  const manualTitleRef = useRef<HTMLInputElement>(null);
  const [deleteTarget, setDeleteTarget] = useState<TaskSummary | null>(null);
  const [deleteConfirmTitle, setDeleteConfirmTitle] = useState('');
  const deleteConfirmRef = useRef<HTMLInputElement>(null);
  const { handoffHint, manualKeyword, handoffMessage } = useMessageHandoff();

  useEffect(() => {
    if (manualOpen) manualTitleRef.current?.focus();
  }, [manualOpen]);

  useEffect(() => {
    if (convertingId) {
      convertTitleRef.current?.focus();
      convertTitleRef.current?.select();
    }
  }, [convertingId]);

  useEffect(() => {
    if (deleteTarget) deleteConfirmRef.current?.focus();
  }, [deleteTarget]);

  const openConvert = (item: QueueItem) => {
    setConvertingId(item.openMessageId);
    setConvertTitle(item.suggestion || '');
    setConvertEnterToday(false);
    setConvertKeepFavorite(false);
  };

  const submitConvert = async (item: QueueItem) => {
    if (actionBusy === `convert:${item.openMessageId}`) return;
    const id = await onConvert({
      openMessageId: item.openMessageId,
      title: convertTitle.trim() || undefined,
      enterToday: convertEnterToday,
      keepFavorite: convertKeepFavorite,
    });
    if (id) setConvertingId(null);
  };

  const submitManual = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!manualTitle.trim()) return;
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const id = await onCreateManual({
      title: manualTitle.trim(),
      note: manualNote.trim() ? manualNote : null,
      enterToday: hasWorkday && submitter?.value === 'today',
    });
    if (id) {
      setManualOpen(false);
      setManualTitle('');
      setManualNote('');
    }
  };

  const toggleManual = () => {
    setManualOpen(!manualOpen);
  };

  const openDelete = (task: TaskSummary) => {
    setDeleteConfirmTitle('');
    setDeleteTarget(task);
  };

  const closeDelete = () => {
    if (deleteTarget && actionBusy === `delete:${deleteTarget.id}`) return;
    setDeleteTarget(null);
    setDeleteConfirmTitle('');
  };

  const confirmDelete = async () => {
    if (!deleteTarget || deleteConfirmTitle !== deleteTarget.title) return;
    const deleted = await onDeleteTask(deleteTarget.id, deleteConfirmTitle);
    if (deleted) {
      setDeleteTarget(null);
      setDeleteConfirmTitle('');
    }
  };

  const deleting = Boolean(deleteTarget && actionBusy === `delete:${deleteTarget.id}`);

  return (
    <section className="panel task-panel" aria-label="任务列表">
      <div className="panel-heading-actions">
        <button type="button" className="mini-action primary" onClick={toggleManual}>
          {manualOpen ? '收起' : '新建任务'}
        </button>
      </div>

      {manualOpen && (
        <form className="manual-task-form" aria-label="新建任务" onSubmit={(event) => void submitManual(event)}>
          <label className="manual-title-field">
            <span>任务标题</span>
            <input
              ref={manualTitleRef}
              value={manualTitle}
              onChange={(event) => setManualTitle(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Escape') setManualOpen(false); }}
              placeholder="例如：整理本周待跟进事项"
              required
            />
          </label>
          <label className="manual-note-field">
            <span>备注</span>
            <textarea
              value={manualNote}
              rows={2}
              onChange={(event) => setManualNote(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Escape') setManualOpen(false); }}
              placeholder="可选"
            />
          </label>
          <div className="convert-actions">
            <button
              type="submit"
              name="manual-intent"
              value="todo"
              className="mini-action primary"
              disabled={actionBusy === 'create-manual'}
            >
              {actionBusy === 'create-manual' ? '创建中…' : '创建待处理任务'}
            </button>
            <button
              type="submit"
              name="manual-intent"
              value="today"
              className="mini-action"
              disabled={!hasWorkday || actionBusy === 'create-manual'}
              title={hasWorkday ? '创建后立即排入今天' : '今天尚未开工'}
            >
              排入今天
            </button>
            <button type="button" className="mini-action" onClick={() => setManualOpen(false)}>取消</button>
          </div>
        </form>
      )}

      <div className="panel-heading">
        <div>
          <p className="eyebrow">任务</p>
          <h1>日常清单</h1>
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
                <TaskTagBadges tags={task.tags} />
                <strong>{task.title}</strong>
              </div>
              <div className="task-status-row">
                <span className={`task-status-label status-${task.status}`}>
                  {task.status === 'doing' && task.openSession
                    ? `进行中 · 开始于 ${formatDateTime(task.openSession.startAt)}`
                    : STATUS_LABEL[task.status]}
                </span>
                <time dateTime={task.updatedAt}>更新于 {formatDateTime(task.updatedAt)}</time>
              </div>
              {task.note && <p className="task-note">{task.note}</p>}
              {task.cardMessage && (
                <CompactMessageCard message={task.cardMessage} />
              )}
            </button>
            <div className="task-card-actions">
              <button
                type="button"
                className="mini-action primary"
                disabled={!hasWorkday || enteredTodayIds.has(task.id) || actionBusy === `enter:${task.id}`}
                title={enteredTodayIds.has(task.id) ? '该任务已排入今天' : hasWorkday ? '排入今天的工作日' : '请先在工作日面板点击「开工」'}
                onClick={() => onEnterToday(task.id)}
              >
                {actionBusy === `enter:${task.id}` ? '排入中…' : enteredTodayIds.has(task.id) ? '已排入今天' : '排入今天'}
              </button>
              <button
                type="button"
                className="mini-action danger"
                onClick={() => openDelete(task)}
              >
                删除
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
              <CompactMessageCard
                key={item.openMessageId}
                message={item}
                fallbackText={item.suggestion || '无可搜索文本的消息'}
                className="queue-item"
              >
                {convertingId === item.openMessageId ? (
                  <form
                    className="convert-form"
                    aria-label="转为任务"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void submitConvert(item);
                    }}
                  >
                    <label>
                      <span>任务标题</span>
                      <input
                        ref={convertTitleRef}
                        value={convertTitle}
                        onChange={(event) => setConvertTitle(event.target.value)}
                        onKeyDown={(event) => { if (event.key === 'Escape') setConvertingId(null); }}
                        placeholder="任务标题"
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
                        type="submit"
                        className="mini-action primary"
                        disabled={actionBusy === `convert:${item.openMessageId}`}
                      >
                        {actionBusy === `convert:${item.openMessageId}` ? '创建中…' : '确认创建'}
                      </button>
                      <button type="button" className="mini-action" onClick={() => setConvertingId(null)}>
                        取消
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="queue-actions">
                    <button type="button" className="mini-action primary" onClick={() => openConvert(item)}>
                      转为任务
                    </button>
                    <button
                      type="button"
                      className="mini-action"
                      disabled={!currentTaskId || actionBusy === `attach:${currentTaskId}:${item.openMessageId}`}
                      title={!currentTaskId ? '请先在任务列表或工作日中选择任务' : '关联到当前详情中的任务'}
                      onClick={() => onAttachToCurrentTask(item.openMessageId)}
                    >
                      {currentTaskId && actionBusy === `attach:${currentTaskId}:${item.openMessageId}`
                        ? '关联中…'
                        : '关联到当前任务'}
                    </button>
                    <button
                      type="button"
                      className="mini-action"
                      onClick={() => void handoffMessage({ openMessageId: item.openMessageId, keyword: item.keyword })}
                    >
                      回原群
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
              </CompactMessageCard>
            ))}
            {queueCount > 5 && <p className="queue-more">另有 {queueCount - 5} 条待处理</p>}
          </div>
        )}
        {handoffHint && <p className="copy-hint handoff-hint" role="status">{handoffHint}</p>}
        {manualKeyword && (
          <label className="manual-copy-box handoff-manual-copy">
            <span>手动复制定位词</span>
            <input
              aria-label="手动复制定位词"
              readOnly
              value={manualKeyword}
              onFocus={(event) => event.currentTarget.select()}
              onClick={(event) => event.currentTarget.select()}
            />
          </label>
        )}
      </div>

      {deleteTarget && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => { if (event.target === event.currentTarget) closeDelete(); }}
          onKeyDown={(event) => { if (event.key === 'Escape') closeDelete(); }}
        >
          <section
            className="danger-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-task-title"
            aria-describedby="delete-task-description"
          >
            <p className="eyebrow">危险操作</p>
            <h2 id="delete-task-title">彻底删除任务？</h2>
            <p id="delete-task-description">
              将永久删除任务 <strong>{deleteTarget.title}</strong> 及其投入时段、工作日引用、状态历史，以及仅属于该任务的聊天快照和媒体文件。其他任务共用的消息会保留。此操作无法撤销。
            </p>
            <label className="danger-confirm-field">
              <span>输入任务标题以确认</span>
              <input
                ref={deleteConfirmRef}
                value={deleteConfirmTitle}
                onChange={(event) => setDeleteConfirmTitle(event.target.value)}
                placeholder={deleteTarget.title}
              />
            </label>
            <div className="danger-dialog-actions">
              <button
                type="button"
                className="mini-action danger-solid"
                disabled={deleting || deleteConfirmTitle !== deleteTarget.title}
                onClick={() => void confirmDelete()}
              >
                {deleting ? '删除中…' : '永久删除'}
              </button>
              <button type="button" className="mini-action" disabled={deleting} onClick={closeDelete}>
                取消
              </button>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}
