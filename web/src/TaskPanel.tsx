import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { FormEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { STATUS_LABEL, STATUS_ORDER, formatDateTime } from './format';
import { TaskTagBadges } from './TaskTags';
import { TooltipButton } from './TooltipButton';
import type { QueueItem, TaskStatus, TaskSummary, TaskTag } from './types';
import { useMessageHandoff } from './useMessageHandoff';

interface Props {
  activeStatus: TaskStatus;
  counts: Partial<Record<TaskStatus, number>>;
  totalCounts: Partial<Record<TaskStatus, number>>;
  tasks: TaskSummary[];
  focusTaskId: string | null;
  sort: 'updated' | 'created';
  filter: string;
  availableTags: TaskTag[];
  tagFilterEnabled: boolean;
  selectedTagIds: string[];
  queue: QueueItem[];
  queueCount: number;
  currentTaskId: string | null;
  loading: boolean;
  actionBusy: string | null;
  manualOpen: boolean;
  onManualOpenChange: (open: boolean) => void;
  hasWorkday: boolean;
  enteredTodayIds: Set<string>;
  activeTodayIds: Set<string>;
  onStatusChange: (status: TaskStatus) => void;
  onSortChange: (sort: 'updated' | 'created') => void;
  onFilterChange: (value: string) => void;
  onTagFilterEnabledChange: (enabled: boolean) => void;
  onTagSelect: (tagId: string, additive: boolean) => void;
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
  totalCounts,
  tasks,
  focusTaskId,
  sort,
  filter,
  availableTags,
  tagFilterEnabled,
  selectedTagIds,
  queue,
  queueCount,
  currentTaskId,
  loading,
  actionBusy,
  manualOpen,
  onManualOpenChange,
  hasWorkday,
  enteredTodayIds,
  activeTodayIds,
  onStatusChange,
  onSortChange,
  onFilterChange,
  onTagFilterEnabledChange,
  onTagSelect,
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
  const [convertRemoveFavorite, setConvertRemoveFavorite] = useState(true);
  const convertTitleRef = useRef<HTMLInputElement>(null);
  const [manualTitle, setManualTitle] = useState('');
  const [manualNote, setManualNote] = useState('');
  const manualTitleRef = useRef<HTMLInputElement>(null);
  const [deleteTarget, setDeleteTarget] = useState<TaskSummary | null>(null);
  const [deleteConfirmTitle, setDeleteConfirmTitle] = useState('');
  const deleteConfirmRef = useRef<HTMLInputElement>(null);
  const [searchDraft, setSearchDraft] = useState(filter);
  const searchComposingRef = useRef(false);
  const committedFilterRef = useRef(filter);
  const [tagFilterPointer, setTagFilterPointer] = useState<{ x: number; y: number } | null>(null);
  const [ctrlSelecting, setCtrlSelecting] = useState(false);
  const { handoffHint, manualKeyword, handoffMessage } = useMessageHandoff();

  useEffect(() => {
    committedFilterRef.current = filter;
    setSearchDraft(filter);
  }, [filter]);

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

  useEffect(() => {
    if (!tagFilterEnabled) {
      setCtrlSelecting(false);
      setTagFilterPointer(null);
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Control') setCtrlSelecting(true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Control') setCtrlSelecting(false);
    };
    const onBlur = () => {
      setCtrlSelecting(false);
      setTagFilterPointer(null);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [tagFilterEnabled]);

  const openConvert = (item: QueueItem) => {
    setConvertingId(item.openMessageId);
    setConvertTitle(item.suggestion || '');
    setConvertRemoveFavorite(true);
  };

  const submitConvert = async (item: QueueItem, enterToday: boolean) => {
    if (actionBusy === `convert:${item.openMessageId}`) return;
    const id = await onConvert({
      openMessageId: item.openMessageId,
      title: convertTitle.trim() || undefined,
      enterToday: hasWorkday && enterToday,
      keepFavorite: !convertRemoveFavorite,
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
      onManualOpenChange(false);
      setManualTitle('');
      setManualNote('');
    }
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
  const hasActiveFilters = Boolean(filter.trim())
    || (tagFilterEnabled && selectedTagIds.length > 0);

  const commitFilter = (value: string) => {
    if (value === committedFilterRef.current) return;
    committedFilterRef.current = value;
    onFilterChange(value);
  };

  const updateSearchDraft = (value: string) => {
    setSearchDraft(value);
    if (!searchComposingRef.current) commitFilter(value);
  };

  const updateTagFilterPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') return;
    setTagFilterPointer({ x: event.clientX, y: event.clientY });
    setCtrlSelecting(event.ctrlKey);
  };

  const clearTagFilterPointer = () => {
    setTagFilterPointer(null);
    setCtrlSelecting(false);
  };

  return (
    <section className="panel task-panel" aria-label="任务列表">
      {manualOpen && (
        <form className="manual-task-form" aria-label="新建任务" onSubmit={(event) => void submitManual(event)}>
          <label className="manual-title-field">
            <span>任务标题</span>
            <input
              ref={manualTitleRef}
              value={manualTitle}
              onChange={(event) => setManualTitle(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Escape') onManualOpenChange(false); }}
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
              onKeyDown={(event) => { if (event.key === 'Escape') onManualOpenChange(false); }}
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
            <TooltipButton
              type="submit"
              name="manual-intent"
              value="today"
              className="mini-action"
              tip={hasWorkday ? '创建后立即排入今天' : '今天尚未开工'}
              placement="bottom"
              disabled={!hasWorkday || actionBusy === 'create-manual'}
            >
              排入今天
            </TooltipButton>
            <button type="button" className="mini-action" onClick={() => onManualOpenChange(false)}>取消</button>
          </div>
        </form>
      )}

      <div className="panel-heading">
        <div>
          <h1>任务清单</h1>
        </div>
      </div>

      <div className="toolbar">
        <TooltipButton
          className={`tag-filter-toggle ${tagFilterEnabled ? 'active' : ''}`}
          tip={'点击开启或关闭标签筛选。\n开启后普通点击标签为单选；按住 Ctrl 点击可多选；\n多选时匹配任一选中标签。关闭会清空已选标签。'}
          placement="bottom"
          anchorClassName="tag-filter-anchor"
          dismissOnClick
          aria-label="按标签筛选"
          aria-pressed={tagFilterEnabled}
          onClick={() => onTagFilterEnabledChange(!tagFilterEnabled)}
        >
          标签筛选
        </TooltipButton>
        <input
          className="search-input"
          type="search"
          value={searchDraft}
          placeholder="对任务进行文字筛选（匹配标题、备注和消息快照）"
          aria-label="对任务进行文字筛选"
          onCompositionStart={() => { searchComposingRef.current = true; }}
          onCompositionEnd={(event) => {
            searchComposingRef.current = false;
            const value = event.currentTarget.value;
            setSearchDraft(value);
            commitFilter(value);
          }}
          onChange={(event) => updateSearchDraft(event.target.value)}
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

      {tagFilterEnabled && (
        <div
          className="tag-filter-list"
          role="group"
          aria-label="按标签筛选"
          onPointerEnter={updateTagFilterPointer}
          onPointerMove={updateTagFilterPointer}
          onPointerLeave={clearTagFilterPointer}
          onPointerCancel={clearTagFilterPointer}
        >
          {availableTags.length === 0 ? (
            <span className="tag-filter-empty">暂无可用标签</span>
          ) : availableTags.map((tag) => (
            <button
              key={tag.id}
              type="button"
              className={`tag-filter-chip ${selectedTagIds.includes(tag.id) ? 'selected' : ''}`}
              aria-pressed={selectedTagIds.includes(tag.id)}
              onClick={(event) => onTagSelect(tag.id, event.ctrlKey)}
            >
              {tag.name}
            </button>
          ))}
        </div>
      )}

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
              <span className="tab-count">
                {hasActiveFilters
                  ? (
                    <>
                      <strong className="tab-count-filtered">{counts[status] ?? 0}</strong>
                      <span className="tab-count-divider">/</span>
                      <span className="tab-count-total">{totalCounts[status] ?? 0}</span>
                    </>
                  )
                  : counts[status] ?? 0}
              </span>
            </span>
          </button>
        ))}
      </div>

      <div className="task-list" aria-busy={loading}>
        {loading && <div className="empty-state">正在读取任务…</div>}
        {!loading && tasks.length === 0 && (
          <div className="empty-state">
            <strong>这里还没有任务</strong>
            <span>当前筛选条件下没有匹配项。</span>
          </div>
        )}
        {!loading && tasks.map((task) => {
          const enteredToday = enteredTodayIds.has(task.id);
          const activeToday = activeTodayIds.has(task.id);
          const enterBusy = actionBusy === `enter:${task.id}`;
          let enterDisabled;
          let enterTitle;
          let enterLabel;
          if (task.status === 'done') {
            enterDisabled = true;
            enterTitle = activeToday ? '任务今天处于活跃时段' : '任务已处理';
            enterLabel = activeToday ? '处理中' : STATUS_LABEL[task.status];
          } else if (task.status === 'hold') {
            enterDisabled = activeToday ? true : (!hasWorkday || enterBusy);
            enterTitle = activeToday
              ? '任务今天处于活跃时段'
              : hasWorkday ? '排入今天的工作日' : '请先在工作日面板点击「开工」';
            enterLabel = activeToday ? '处理中' : (enterBusy ? '排入中…' : '排入今天');
          } else {
            enterDisabled = !hasWorkday || enteredToday || enterBusy;
            enterTitle = enteredToday ? '该任务已排入今天' : hasWorkday ? '排入今天的工作日' : '请先在工作日面板点击「开工」';
            enterLabel = enterBusy ? '排入中…' : enteredToday ? '已排入今天' : '排入今天';
          }
          return (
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
              <TooltipButton
                className="mini-action primary"
                tip={enterTitle}
                placement="bottom"
                anchorClassName="task-card-action-anchor tooltip-align-right"
                disabled={enterDisabled}
                onClick={() => onEnterToday(task.id)}
              >
                {enterLabel}
              </TooltipButton>
              <button
                type="button"
                className="mini-action danger"
                onClick={() => openDelete(task)}
              >
                删除
              </button>
            </div>
            </article>
          );
        })}
      </div>

      <div className="queue-tray">
        <div className="queue-heading">
          <h2>待归类钉钉收藏</h2>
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
                      const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
                      void submitConvert(item, submitter?.value === 'today');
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
                        checked={convertRemoveFavorite}
                        onChange={(event) => setConvertRemoveFavorite(event.target.checked)}
                      />
                      <span>移除钉钉收藏</span>
                    </label>
                    <div className="convert-actions">
                      <TooltipButton
                        type="submit"
                        name="convert-intent"
                        value="todo"
                        tip={'创建待处理任务；\n默认移除钉钉原生收藏，\n取消勾选可保留'}
                        className="mini-action primary"
                        disabled={actionBusy === `convert:${item.openMessageId}`}
                      >
                        {actionBusy === `convert:${item.openMessageId}` ? '创建中…' : '创建待处理任务'}
                      </TooltipButton>
                      <TooltipButton
                        type="submit"
                        name="convert-intent"
                        value="today"
                        tip={'创建任务并立即排入今天的工作日；\n默认移除钉钉原生收藏，\n未开工时不可用'}
                        className="mini-action"
                        disabled={!hasWorkday || actionBusy === `convert:${item.openMessageId}`}
                      >
                        排入今天
                      </TooltipButton>
                      <TooltipButton
                        tip={'关闭转任务表单；\n不创建任务，也不修改钉钉收藏'}
                        className="mini-action"
                        onClick={() => setConvertingId(null)}
                      >
                        取消
                      </TooltipButton>
                    </div>
                  </form>
                ) : (
                  <div className="queue-actions">
                    <TooltipButton
                      tip={'创建新任务；\n默认移除该钉钉收藏，\n取消勾选可保留'}
                      className="mini-action primary"
                      onClick={() => openConvert(item)}
                    >
                      转为任务
                    </TooltipButton>
                    <TooltipButton
                      tip={!currentTaskId
                        ? '将收藏关联到当前任务并取消钉钉原生收藏；\n请先在 C 区选择任务'
                        : '将收藏关联到当前任务，\n并取消钉钉原生收藏'}
                      className="mini-action"
                      disabled={!currentTaskId || actionBusy === `attach:${currentTaskId}:${item.openMessageId}`}
                      onClick={() => onAttachToCurrentTask(item.openMessageId)}
                    >
                      {currentTaskId && actionBusy === `attach:${currentTaskId}:${item.openMessageId}`
                        ? '关联中…'
                        : '关联到当前任务'}
                    </TooltipButton>
                    <TooltipButton
                      tip={'复制定位词并打开原群入口；\n不修改钉钉收藏状态'}
                      className="mini-action"
                      onClick={() => void handoffMessage({ openMessageId: item.openMessageId, keyword: item.keyword })}
                    >
                      回原群
                    </TooltipButton>
                    <TooltipButton
                      tip={'仅在本机隐藏这条待归类钉钉收藏；\n不会取消或修改钉钉收藏'}
                      className="mini-action"
                      disabled={actionBusy === `ignore:${item.openMessageId}`}
                      onClick={() => onIgnore(item.openMessageId)}
                    >
                      {actionBusy === `ignore:${item.openMessageId}` ? '忽略中…' : '忽略'}
                    </TooltipButton>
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
      {tagFilterEnabled && ctrlSelecting && tagFilterPointer && createPortal(
        <span
          className="tag-filter-add-badge"
          style={{ left: tagFilterPointer.x, top: tagFilterPointer.y }}
          aria-hidden="true"
        />,
        document.body,
      )}
    </section>
  );
}
