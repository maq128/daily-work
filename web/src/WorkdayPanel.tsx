import { useEffect, useState } from 'react';
import { formatDateLabel, formatDateTime, STATUS_LABEL } from './format';
import { TaskTagBadges } from './TaskTags';
import { TooltipButton } from './TooltipButton';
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
        <TooltipButton
          className="day-remove"
          tip="解除当天引用"
          placement="bottom"
          anchorClassName="tooltip-align-right day-remove-anchor"
          disabled={actionBusy === `remove:${workLogId}`}
          onClick={() => onRemoveWorkLog(workLogId, task.id)}
        >
          {actionBusy === `remove:${workLogId}` ? '…' : '移出'}
        </TooltipButton>
      )}
    </div>
  );
}

const DRAWER_TRANSITION_MS = 220;

function DayDrawer({
  day,
  expanded,
  isToday,
  focusTaskId,
  actionBusy,
  onToggleDate,
  onSelectTask,
  onRemoveWorkLog,
}: {
  day: WorkdayGroup;
  expanded: boolean;
  isToday: boolean;
  focusTaskId: string | null;
  actionBusy: string | null;
  onToggleDate: (date: string) => void;
  onSelectTask: (id: string, status: TaskSummary['status']) => void;
  onRemoveWorkLog: (workLogId: string, taskId: string) => void;
}) {
  const [rendered, setRendered] = useState(expanded);
  const [open, setOpen] = useState(expanded);

  useEffect(() => {
    let timer: number | null = null;
    let frame1: number | null = null;
    let frame2: number | null = null;
    const nextFrame = (callback: () => void) => (
      typeof window.requestAnimationFrame === 'function'
        ? window.requestAnimationFrame(callback)
        : window.setTimeout(callback, 16)
    );
    const cancelFrame = (id: number) => {
      if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(id);
      else window.clearTimeout(id);
    };

    if (expanded) {
      setRendered(true);
      if (rendered) {
        setOpen(true);
      } else {
        frame1 = nextFrame(() => {
          frame1 = null;
          frame2 = nextFrame(() => {
            frame2 = null;
            setOpen(true);
          });
        });
      }
    } else {
      setOpen(false);
      if (rendered) {
        timer = window.setTimeout(() => {
          timer = null;
          setRendered(false);
        }, DRAWER_TRANSITION_MS);
      }
    }

    return () => {
      if (timer !== null) window.clearTimeout(timer);
      if (frame1 !== null) cancelFrame(frame1);
      if (frame2 !== null) cancelFrame(frame2);
    };
  }, [expanded]);

  return (
    <section className={`day-drawer ${expanded ? 'expanded' : ''} ${isToday ? 'today' : ''}`}>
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
      {rendered && (
        <div className={`day-body-shell ${open ? 'open' : ''}`} aria-hidden={!open}>
          <div className="day-body-clip">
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
          </div>
        </div>
      )}
    </section>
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
            <DayDrawer
              key={day.workDate}
              day={day}
              expanded={expanded}
              isToday={isToday}
              focusTaskId={focusTaskId}
              actionBusy={actionBusy}
              onToggleDate={onToggleDate}
              onSelectTask={onSelectTask}
              onRemoveWorkLog={onRemoveWorkLog}
            />
          );
        })}
      </div>
    </aside>
  );
}
