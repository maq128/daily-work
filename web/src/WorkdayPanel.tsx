import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { formatMonthLabel, formatWeekdayLabel, formatWorkDateLabel, STATUS_LABEL } from './format';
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

function useDrawerVisibility(expanded: boolean) {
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

  return { rendered, open };
}

function DrawerBody({
  expanded,
  className,
  children,
}: {
  expanded: boolean;
  className: string;
  children: ReactNode;
}) {
  const { rendered, open } = useDrawerVisibility(expanded);
  if (!rendered) return null;
  return (
    <div className={`${className}-shell ${open ? 'open' : ''}`} aria-hidden={!open}>
      <div className={`${className}-clip`}>
        <div className={className}>{children}</div>
      </div>
    </div>
  );
}

function monthKey(workDate: string): string {
  return workDate.slice(0, 7);
}

function DayDrawer({
  day,
  expanded,
  isToday,
  hollowChevron = false,
  nested = false,
  focusTaskId,
  actionBusy,
  onToggleDate,
  onSelectTask,
  onRemoveWorkLog,
}: {
  day: WorkdayGroup;
  expanded: boolean;
  isToday: boolean;
  hollowChevron?: boolean;
  nested?: boolean;
  focusTaskId: string | null;
  actionBusy: string | null;
  onToggleDate: (date: string) => void;
  onSelectTask: (id: string, status: TaskSummary['status']) => void;
  onRemoveWorkLog: (workLogId: string, taskId: string) => void;
}) {
  return (
    <section className={`day-drawer ${expanded ? 'expanded' : ''} ${isToday ? 'today' : ''}`}>
      <button
        type="button"
        className="day-header"
        aria-expanded={expanded}
        onClick={() => onToggleDate(day.workDate)}
      >
        <span className={`drawer-chevron ${expanded ? 'expanded' : ''} ${hollowChevron ? 'hollow' : ''}`} aria-hidden="true">
          {hollowChevron && (
            <svg viewBox="0 0 8 8" aria-hidden="true" focusable="false">
              <path d="M2.3 0.7 7.4 4 2.3 7.3Z" />
            </svg>
          )}
        </span>
        <span className="day-date">{formatWorkDateLabel(day.workDate, !nested)}</span>
        <span className="day-label">
          {isToday ? <span className="today-tag">今天</span> : formatWeekdayLabel(day.workDate)}
        </span>
        <span className="day-count">{day.items.length}</span>
      </button>
      <DrawerBody expanded={expanded} className="day-body">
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
      </DrawerBody>
    </section>
  );
}

function TodayPlaceholderDrawer({
  today,
  actionBusy,
  onOpenWorkday,
}: {
  today: string;
  actionBusy: string | null;
  onOpenWorkday: () => void;
}) {
  return (
    <section className="day-drawer today unopened" aria-label={`${formatWorkDateLabel(today)} 未开工`}>
      <div className="day-header day-header-static">
        <span className="drawer-chevron disabled" aria-hidden="true" />
        <span className="day-date">{formatWorkDateLabel(today)}</span>
        <span className="day-label">{formatWeekdayLabel(today)}·今天</span>
        <button
          type="button"
          className="open-workday-button day-open-workday-button"
          disabled={actionBusy === 'open-workday'}
          onClick={onOpenWorkday}
        >
          {actionBusy === 'open-workday' ? '开工中…' : '开工'}
        </button>
      </div>
    </section>
  );
}

function MonthDrawer({
  month,
  days,
  expanded,
  expandedDate,
  today,
  focusTaskId,
  actionBusy,
  onToggleMonth,
  onToggleDate,
  onSelectTask,
  onRemoveWorkLog,
}: {
  month: string;
  days: WorkdayGroup[];
  expanded: boolean;
  expandedDate: string | null;
  today: string | undefined;
  focusTaskId: string | null;
  actionBusy: string | null;
  onToggleMonth: (month: string) => void;
  onToggleDate: (date: string) => void;
  onSelectTask: (id: string, status: TaskSummary['status']) => void;
  onRemoveWorkLog: (workLogId: string, taskId: string) => void;
}) {
  const itemCount = days.reduce((total, day) => total + day.items.length, 0);
  const monthLabel = formatMonthLabel(month);
  return (
    <section className={`month-drawer ${expanded ? 'expanded' : ''}`}>
      <button
        type="button"
        className="month-rail"
        aria-expanded={expanded}
        aria-label={`${expanded ? '折叠' : '展开'} ${monthLabel}`}
        onClick={() => onToggleMonth(month)}
      >
        <span className="month-rail-indicator" aria-hidden="true">
          <span className={`drawer-chevron ${expanded ? 'expanded' : ''}`} />
        </span>
      </button>
      <div className="month-main">
        <button
          type="button"
          className="month-header"
          aria-expanded={expanded}
          onClick={() => onToggleMonth(month)}
        >
          <span className="month-label">{monthLabel}</span>
          <span className="month-summary">{days.length} 个工作日</span>
          <span className="month-count">{itemCount} 项</span>
        </button>
        <DrawerBody expanded={expanded} className="month-body">
          <div className="month-day-list">
            {days.map((day) => (
              <DayDrawer
                key={day.workDate}
                day={day}
                expanded={expandedDate === day.workDate}
                isToday={day.workDate === today}
                hollowChevron
                nested
                focusTaskId={focusTaskId}
                actionBusy={actionBusy}
                onToggleDate={onToggleDate}
                onSelectTask={onSelectTask}
                onRemoveWorkLog={onRemoveWorkLog}
              />
            ))}
          </div>
        </DrawerBody>
      </div>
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
  const [expandedMonths, setExpandedMonths] = useState<Set<string>>(() => new Set());
  const currentMonth = board?.today ? monthKey(board.today) : '';

  const toggleMonth = (month: string) => {
    setExpandedMonths((current) => {
      const next = new Set(current);
      if (next.has(month)) next.delete(month);
      else next.add(month);
      return next;
    });
  };

  const currentDays: WorkdayGroup[] = [];
  const daysByMonth = new Map<string, WorkdayGroup[]>();
  for (const day of workdays) {
    const month = monthKey(day.workDate);
    if (currentMonth && month < currentMonth) {
      const days = daysByMonth.get(month) ?? [];
      days.push(day);
      daysByMonth.set(month, days);
    } else {
      currentDays.push(day);
    }
  }
  const pastMonths = Array.from(daysByMonth, ([month, days]) => ({ month, days }))
    .sort((left, right) => right.month.localeCompare(left.month));
  const today = board?.today ?? null;
  const showTodayPlaceholder = Boolean(
    today
    && !board?.hasWorkday
    && !currentDays.some((day) => day.workDate === today),
  );

  return (
    <aside className="panel workday-panel" aria-label="每日任务情况">
      <div className="panel-heading">
        <div>
          <h2>工作日</h2>
        </div>
        {board?.hasWorkday && (
          <div className="workday-indicator">
            <span aria-hidden="true" />
            今日已开工
          </div>
        )}
      </div>

      <div className="workday-list">
        {showTodayPlaceholder && today && (
          <TodayPlaceholderDrawer
            today={today}
            actionBusy={actionBusy}
            onOpenWorkday={onOpenWorkday}
          />
        )}
        {currentDays.map((day) => {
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
        {pastMonths.map(({ month, days }) => (
          <MonthDrawer
            key={month}
            month={month}
            days={days}
            expanded={expandedMonths.has(month)}
            expandedDate={expandedDate}
            today={board?.today}
            focusTaskId={focusTaskId}
            actionBusy={actionBusy}
            onToggleMonth={toggleMonth}
            onToggleDate={onToggleDate}
            onSelectTask={onSelectTask}
            onRemoveWorkLog={onRemoveWorkLog}
          />
        ))}
      </div>
    </aside>
  );
}
