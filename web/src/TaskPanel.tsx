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
  onStatusChange: (status: TaskStatus) => void;
  onSortChange: (sort: 'updated' | 'created') => void;
  onFilterChange: (value: string) => void;
  onSelectTask: (id: string) => void;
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
  onStatusChange,
  onSortChange,
  onFilterChange,
  onSelectTask,
}: Props) {
  return (
    <section className="panel task-panel" aria-label="任务列表">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">A · 任务</p>
          <h1>日常清单</h1>
        </div>
        <span className="muted-count">{tasks.length} 项</span>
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

      <div className="task-list" aria-busy={loading}>
        {loading && <div className="empty-state">正在读取任务…</div>}
        {!loading && tasks.length === 0 && (
          <div className="empty-state">
            <strong>这里还没有任务</strong>
            <span>当前页签没有匹配项。</span>
          </div>
        )}
        {!loading && tasks.map((task) => (
          <button
            key={task.id}
            type="button"
            className={`task-card ${focusTaskId === task.id ? 'focused' : ''}`}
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
              </article>
            ))}
            {queueCount > 5 && <p className="queue-more">另有 {queueCount - 5} 条待处理</p>}
          </div>
        )}
      </div>
    </section>
  );
}
