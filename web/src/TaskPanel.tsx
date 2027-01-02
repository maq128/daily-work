import { useEffect, useRef, useState } from 'react';
import type { FormEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { STATUS_LABEL, STATUS_ORDER, formatDateTime, formatMonthLabel } from './format';
import { TaskTagBadges } from './TaskTags';
import { TooltipButton } from './TooltipButton';
import { ProviderMark } from './ProviderMark';
import type { ProviderInfo, QueueItem, TaskStatus, TaskSummary, TaskTag } from './types';
import { QUEUE_HANDOFF_TOOLTIP, useMessageHandoff } from './useMessageHandoff';

interface Props {
  activeStatus: TaskStatus;
  today: string | null;
  counts: Partial<Record<TaskStatus, number>>;
  totalCounts: Partial<Record<TaskStatus, number>>;
  tasks: TaskSummary[];
  focusTaskId: string | null;
  sort: 'updated' | 'created';
  filter: string;
  availableTags: TaskTag[];
  tagFilterEnabled: boolean;
  selectedTagIds: string[];
  doneOpenMonths: string[];
  queue: QueueItem[];
  queueCount: number;
  providers: ProviderInfo[];
  currentTaskId: string | null;
  loading: boolean;
  actionBusy: string | null;
  manualOpen: boolean;
  onManualOpenChange: (open: boolean) => void;
  hasWorkday: boolean;
  onStatusChange: (status: TaskStatus) => void;
  onSortChange: (sort: 'updated' | 'created') => void;
  onFilterChange: (value: string) => void;
  onTagFilterEnabledChange: (enabled: boolean) => void;
  onTagSelect: (tagId: string, additive: boolean) => void;
  onToggleDoneMonth: (month: string) => void;
  onSelectTask: (id: string) => void;
  onConvert: (payload: {
    providerId: string;
    externalId: string;
    title?: string;
    enterToday?: boolean;
    keepExternal?: boolean;
  }) => Promise<string | null>;
  onIgnore: (providerId: string, externalId: string) => void;
  onAttachToCurrentTask: (providerId: string, externalId: string) => void;
  onShowExistingTask: (taskId: string, status: TaskStatus) => void;
  onCreateManual: (payload: { title: string; note?: string | null; enterToday?: boolean }) => Promise<string | null>;
}

function CompactMessageCard({
  message,
  fallbackText,
  className = '',
  groupAction,
  children,
}: {
  message: Pick<QueueItem, 'providerId' | 'senderName' | 'containerName' | 'itemTime' | 'text'>;
  fallbackText?: string;
  className?: string;
  groupAction?: { tip: string; onClick: () => void };
  children?: ReactNode;
}) {
  return (
    <div className={`compact-message-card ${className}`}>
      <div className="compact-message-meta">
        <div>
          <ProviderMark providerId={message.providerId} />
          <strong>{message.senderName || '未知发送人'}</strong>
          {groupAction ? (
            <TooltipButton
              type="button"
              className="mini-action compact-message-group-button"
              tip={groupAction.tip}
              onClick={groupAction.onClick}
            >
              {message.containerName || '未知来源'}
            </TooltipButton>
          ) : (
            <span>{message.containerName || '未知来源'}</span>
          )}
        </div>
        {message.itemTime && (
          <time dateTime={message.itemTime}>{formatDateTime(message.itemTime)}</time>
        )}
      </div>
      <p className="compact-message-text">{message.text || fallbackText || '该消息没有文本快照。'}</p>
      {children}
    </div>
  );
}

function TaskCard({
  task,
  focused,
  onSelect,
}: {
  task: TaskSummary;
  focused: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <article className={`task-card ${focused ? 'focused' : ''}`}>
      <button
        type="button"
        className="task-card-main"
        aria-pressed={focused}
        onClick={() => onSelect(task.id)}
      >
        <div className="task-card-top">
          <span className={`status-dot status-${task.status}`} aria-hidden="true" />
          <TaskTagBadges tags={task.tags} />
          <strong>{task.title}</strong>
          <time dateTime={task.updatedAt}>更新于 {formatDateTime(task.updatedAt)}</time>
        </div>
        {task.note && <p className="task-note">{task.note}</p>}
        {task.cardMessage && (
          <CompactMessageCard message={task.cardMessage} />
        )}
      </button>
    </article>
  );
}

function queueItemKey(item: Pick<QueueItem, 'providerId' | 'externalId'>): string {
  return `${item.providerId}:${item.externalId}`;
}

function monthFromTimestamp(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function taskMonth(task: TaskSummary, sort: 'updated' | 'created'): string | null {
  return monthFromTimestamp(sort === 'created' ? task.createdAt : task.updatedAt);
}

function DoneMonthDrawer({
  month,
  tasks,
  expanded,
  focusTaskId,
  onToggleMonth,
  onSelectTask,
}: {
  month: string;
  tasks: TaskSummary[];
  expanded: boolean;
  focusTaskId: string | null;
  onToggleMonth: (month: string) => void;
  onSelectTask: (id: string) => void;
}) {
  const monthLabel = formatMonthLabel(month);
  const actionLabel = expanded ? '折叠' : '展开';
  return (
    <section className={`done-month-drawer ${expanded ? 'expanded' : ''}`}>
      <button
        type="button"
        className="done-month-rail"
        aria-expanded={expanded}
        aria-label={`${actionLabel} ${monthLabel}已处理任务`}
        onClick={() => onToggleMonth(month)}
      >
        <span className="done-month-rail-indicator" aria-hidden="true">
          <span className={`drawer-chevron ${expanded ? 'expanded' : ''}`} />
        </span>
      </button>
      <div className="done-month-main">
        <button
          type="button"
          className="done-month-header"
          aria-expanded={expanded}
          onClick={() => onToggleMonth(month)}
        >
          <span className="done-month-title">{monthLabel}</span>
          <span className="done-month-count">{tasks.length} 项</span>
        </button>
        {expanded && (
          <div className="done-month-body">
            {tasks.map((task) => (
              <TaskCard
                key={task.id}
                task={task}
                focused={focusTaskId === task.id}
                onSelect={onSelectTask}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

export function TaskPanel({
  activeStatus,
  today,
  counts,
  totalCounts,
  tasks,
  focusTaskId,
  sort,
  filter,
  availableTags,
  tagFilterEnabled,
  selectedTagIds,
  doneOpenMonths,
  queue,
  queueCount,
  providers,
  currentTaskId,
  loading,
  actionBusy,
  manualOpen,
  onManualOpenChange,
  hasWorkday,
  onStatusChange,
  onSortChange,
  onFilterChange,
  onTagFilterEnabledChange,
  onTagSelect,
  onToggleDoneMonth,
  onSelectTask,
  onConvert,
  onIgnore,
  onAttachToCurrentTask,
  onShowExistingTask,
  onCreateManual,
}: Props) {
  const [convertingId, setConvertingId] = useState<string | null>(null);
  const [convertTitle, setConvertTitle] = useState('');
  const [convertAcknowledge, setConvertAcknowledge] = useState(true);
  const convertTitleRef = useRef<HTMLInputElement>(null);
  const [manualTitle, setManualTitle] = useState('');
  const [manualNote, setManualNote] = useState('');
  const manualTitleRef = useRef<HTMLInputElement>(null);
  const [searchDraft, setSearchDraft] = useState(filter);
  const searchComposingRef = useRef(false);
  const committedFilterRef = useRef(filter);
  const [ctrlSelecting, setCtrlSelecting] = useState(false);
  const { handoffError, handoffErrorMessageId, manualKeyword, handoffMessage } = useMessageHandoff();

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
    if (!tagFilterEnabled) {
      setCtrlSelecting(false);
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
    setConvertingId(queueItemKey(item));
    setConvertTitle(item.suggestion || '');
    setConvertAcknowledge(true);
  };

  const submitConvert = async (item: QueueItem, enterToday: boolean) => {
    if (actionBusy === `convert:${queueItemKey(item)}`) return;
    const id = await onConvert({
      providerId: item.providerId,
      externalId: item.externalId,
      title: convertTitle.trim() || undefined,
      enterToday: hasWorkday && enterToday,
      keepExternal: !convertAcknowledge,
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

  const syncCtrlSelecting = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') return;
    setCtrlSelecting(event.ctrlKey);
  };

  const currentMonth = today?.slice(0, 7) ?? '';
  const directTasks: TaskSummary[] = [];
  const pastDoneByMonth = new Map<string, TaskSummary[]>();
  if (activeStatus === 'done' && currentMonth) {
    for (const task of tasks) {
      const month = taskMonth(task, sort);
      if (month && month < currentMonth) {
        const monthTasks = pastDoneByMonth.get(month) ?? [];
        monthTasks.push(task);
        pastDoneByMonth.set(month, monthTasks);
      } else {
        directTasks.push(task);
      }
    }
  } else {
    directTasks.push(...tasks);
  }
  const pastDoneMonths = Array.from(pastDoneByMonth, ([month, monthTasks]) => ({
    month,
    tasks: monthTasks,
  })).sort((left, right) => right.month.localeCompare(left.month));
  const providerMap = new Map(providers.map((provider) => [provider.id, provider]));
  const sourceName = (providerId: string) => providerMap.get(providerId)?.displayName || providerId;
  const acknowledgeLabel = (providerId: string) => (
    providerMap.get(providerId)?.labels?.acknowledge || '标记来源已处理'
  );

  return (
    <section className="panel task-panel" aria-label="任务列表">
      {manualOpen && (
        <form className="manual-task-form" aria-label="新建任务" onSubmit={(event) => void submitManual(event)}>
          <label className="manual-title-field">
            <span>任务标题</span>
            <input
              ref={manualTitleRef}
              spellCheck={false}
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
              spellCheck={false}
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

      {queue.length > 0 && (
        <div className="queue-tray">
          <div className="queue-heading">
            <h2>待归类外部事项</h2>
            <span className="queue-count">{queueCount}</span>
          </div>
          <div className="queue-items">
            {queue.slice(0, 5).map((item) => {
              const itemKey = queueItemKey(item);
              const providerName = sourceName(item.providerId);
              const acknowledge = acknowledgeLabel(item.providerId);
              return (
              <CompactMessageCard
                key={itemKey}
                message={item}
                fallbackText={item.suggestion || '无可搜索文本的消息'}
                className="queue-item"
                groupAction={{
                  tip: QUEUE_HANDOFF_TOOLTIP,
                  onClick: () => void handoffMessage({
                    providerId: item.providerId,
                    externalId: item.externalId,
                    containerId: item.containerId,
                    locator: item.locator,
                  }),
                }}
              >
                {convertingId === itemKey ? (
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
                        spellCheck={false}
                        value={convertTitle}
                        onChange={(event) => setConvertTitle(event.target.value)}
                        onKeyDown={(event) => { if (event.key === 'Escape') setConvertingId(null); }}
                        placeholder="任务标题"
                      />
                    </label>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={convertAcknowledge}
                        onChange={(event) => setConvertAcknowledge(event.target.checked)}
                      />
                      <span>{acknowledge}</span>
                    </label>
                    <div className="convert-actions">
                      <TooltipButton
                        type="submit"
                        name="convert-intent"
                        value="todo"
                        tip={`创建待处理任务；\n默认${acknowledge}，\n取消勾选可保留来源条目`}
                        className="mini-action primary"
                        disabled={actionBusy === `convert:${itemKey}`}
                      >
                        {actionBusy === `convert:${itemKey}` ? '创建中…' : '创建待处理任务'}
                      </TooltipButton>
                      <TooltipButton
                        type="submit"
                        name="convert-intent"
                        value="today"
                        tip={`创建任务并立即排入今天的工作日；\n默认${acknowledge}，\n未开工时不可用`}
                        className="mini-action"
                        disabled={!hasWorkday || actionBusy === `convert:${itemKey}`}
                      >
                        排入今天
                      </TooltipButton>
                      <TooltipButton
                        tip={`关闭转任务表单；\n不创建任务，也不修改${providerName}来源条目`}
                        className="mini-action"
                        onClick={() => setConvertingId(null)}
                      >
                        取消
                      </TooltipButton>
                    </div>
                  </form>
                ) : (
                  <div className="queue-actions">
                    {item.existingTask ? (
                      <TooltipButton
                        tip={`打开该来源条目已关联的任务；\n不修改任务状态与${providerName}来源条目`}
                        className="mini-action primary"
                        onClick={() => {
                          const task = item.existingTask;
                          if (task) onShowExistingTask(task.id, task.status);
                        }}
                      >
                        显示已有任务
                      </TooltipButton>
                    ) : (
                      <TooltipButton
                        tip={`创建新任务；\n默认${acknowledge}，\n取消勾选可保留来源条目`}
                        className="mini-action primary"
                        onClick={() => openConvert(item)}
                      >
                        转为任务
                      </TooltipButton>
                    )}
                    <TooltipButton
                      tip={item.existingTask
                        ? '该来源条目已关联到已有任务；\n请点击“显示已有任务”查看'
                        : !currentTaskId
                          ? `将来源条目关联到当前任务并${acknowledge}；\n请先在 C 区选择任务`
                          : `将来源条目关联到当前任务，\n并${acknowledge}`}
                      className="mini-action"
                      disabled={Boolean(item.existingTask) || !currentTaskId || actionBusy === `attach:${currentTaskId}:${itemKey}`}
                      onClick={() => onAttachToCurrentTask(item.providerId, item.externalId)}
                    >
                      {currentTaskId && actionBusy === `attach:${currentTaskId}:${itemKey}`
                        ? '关联中…'
                        : '关联到当前任务'}
                    </TooltipButton>
                    <TooltipButton
                      tip={`仅在本机隐藏这条待归类${providerName}来源条目；\n不会修改来源中的条目状态`}
                      className="mini-action"
                      disabled={actionBusy === `ignore:${itemKey}`}
                      onClick={() => onIgnore(item.providerId, item.externalId)}
                    >
                      {actionBusy === `ignore:${itemKey}` ? '忽略中…' : '忽略'}
                    </TooltipButton>
                    {handoffError && handoffErrorMessageId === item.externalId && (
                      <span className="handoff-failure" role="status">{handoffError}</span>
                    )}
                  </div>
                )}
              </CompactMessageCard>
              );
            })}
            {queueCount > 5 && <p className="queue-more">另有 {queueCount - 5} 条待处理</p>}
          </div>
          {manualKeyword && (
            <label className="manual-copy-box handoff-manual-copy">
              <span>手动复制定位词</span>
              <input
                aria-label="手动复制定位词"
                readOnly
                spellCheck={false}
                value={manualKeyword}
                onFocus={(event) => event.currentTarget.select()}
                onClick={(event) => event.currentTarget.select()}
              />
            </label>
          )}
        </div>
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
          spellCheck={false}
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
          className={`tag-filter-list ${ctrlSelecting ? 'ctrl-selecting' : ''}`}
          role="group"
          aria-label="按标签筛选"
          onPointerEnter={syncCtrlSelecting}
          onPointerMove={syncCtrlSelecting}
          onPointerLeave={() => setCtrlSelecting(false)}
          onPointerCancel={() => setCtrlSelecting(false)}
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
        {!loading && directTasks.map((task) => (
          <TaskCard
            key={task.id}
            task={task}
            focused={focusTaskId === task.id}
            onSelect={onSelectTask}
          />
        ))}
        {!loading && pastDoneMonths.map(({ month, tasks: monthTasks }) => (
          <DoneMonthDrawer
            key={month}
            month={month}
            tasks={monthTasks}
            expanded={doneOpenMonths.includes(month)}
            focusTaskId={focusTaskId}
            onToggleMonth={onToggleDoneMonth}
            onSelectTask={onSelectTask}
          />
        ))}
      </div>

    </section>
  );
}
