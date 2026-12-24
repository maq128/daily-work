import { formatDateLabel, formatDateTime, STATUS_LABEL } from './format';
import { TaskTagBadges } from './TaskTags';
import type { BoardResponse, TaskSummary, WorkdayGroup } from './types';

interface Props {
  board: BoardResponse | null;
  workdays: WorkdayGroup[];
  expandedDate: string | null;
  focusTaskId: string | null;
  actionBusy: string | null;
  onToggleDate: (date: string) => void;
  onSelectTask: (id: string, status: TaskSummary['status']) => void;
  onOpenWorkday: () => void;
  onRemoveWorkLog: (workLogId: string, taskId: string) => void;
}

function TaskRow({
  task,
  focused,
  workLogId,
  actionBusy,
  onSelect,
  onRemoveWorkLog,
}: {
  task: TaskSummary;
  focused: boolean;
  workLogId?: string | null;
  actionBusy?: string | null;
  onSelect: (id: string, status: TaskSummary['status']) => void;
  onRemoveWorkLog?: (workLogId: string, taskId: string) => void;
}) {
  return (
    <div className={`day-task ${focused ? 'focused' : ''}`}>
      <button
        type="button"
        className="day-task-main"
        aria-pressed={focused}
        onClick={() => onSelect(task.id, task.status)}
      >
        <span className={`status-dot status-${task.status}`} aria-hidden="true" />
        <span className="day-task-content">
          <TaskTagBadges tags={task.tags} />
          <span className="day-task-title">{task.title}</span>
        </span>
        <span className={`status-chip status-${task.status}`}>{STATUS_LABEL[task.status]}</span>
      </button>
      {workLogId && onRemoveWorkLog && (
        <button
          type="button"
          className="day-remove"
          disabled={actionBusy === `remove:${workLogId}`}
          title="解除当天引用"
          onClick={() => onRemoveWorkLog(workLogId, task.id)}
        >
          {actionBusy === `remove:${workLogId}` ? '…' : '移出'}
        </button>
      )}
    </div>
  );
}

export function WorkdayPanel({
  board,
  workdays,
  expandedDate,
  focusTaskId,
  actionBusy,
  onToggleDate,
  onSelectTask,
  onOpenWorkday,
  onRemoveWorkLog,
}: Props) {
  return (
    <aside className="panel workday-panel" aria-label="每日任务情况">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">每日情况</p>
          <h2>工作日</h2>
        </div>
        {board?.hasWorkday ? (
          <div className="workday-indicator">
            <span aria-hidden="true" />
            今日已开工
          </div>
        ) : (
          <button
            type="button"
            className="open-workday-button"
            disabled={!board || actionBusy === 'open-workday'}
            onClick={onOpenWorkday}
          >
            {actionBusy === 'open-workday' ? '开工中…' : '开工'}
          </button>
        )}
      </div>

      <div className="workday-list">
        {workdays.length === 0 && (
          <div className="empty-state">
            <strong>还没有开工记录</strong>
            <span>点击「开工」后，这里会出现当天的工作日抽屉。</span>
          </div>
        )}
        {workdays.map((day) => {
          const expanded = expandedDate === day.workDate;
          const isToday = day.workDate === board?.today;
          return (
            <section key={day.workDate} className={`day-drawer ${expanded ? 'expanded' : ''} ${isToday ? 'today' : ''}`}>
              <button
                type="button"
                className="day-header"
                aria-expanded={expanded}
                onClick={() => onToggleDate(day.workDate)}
              >
                <span className="day-chevron" aria-hidden="true">{expanded ? '▾' : '▸'}</span>
                <span className="day-date">{day.workDate}</span>
                <span className="day-label">
                  {isToday ? <span className="today-tag">今天</span> : formatDateLabel(day.workDate)}
                </span>
                <span className="day-count">{day.items.length}</span>
              </button>
              {expanded && (
                <div className="day-body">
                  <p className="day-opened">开工于 {formatDateTime(day.openAt)}</p>
                  {day.items.length === 0 ? (
                    <p className="queue-empty">当天还没有排入任务。</p>
                  ) : (
                    <div className="day-task-list">
                      {day.items.map((task) => (
                        <TaskRow
                          key={task.id}
                          task={task}
                          focused={focusTaskId === task.id}
                          workLogId={task.workLogId}
                          actionBusy={actionBusy}
                          onSelect={onSelectTask}
                          onRemoveWorkLog={onRemoveWorkLog}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </aside>
  );
}
