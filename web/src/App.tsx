import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './api';
import { TaskDetailPanel } from './TaskDetailPanel';
import { TaskPanel } from './TaskPanel';
import { WorkdayPanel } from './WorkdayPanel';
import { formatDateLabel } from './format';
import type {
  BoardResponse,
  TaskDetail,
  TaskStatus,
  TaskSummary,
  WorkdayGroup,
} from './types';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '请求失败';
}

export default function App() {
  const [activeStatus, setActiveStatus] = useState<TaskStatus>('todo');
  const [sort, setSort] = useState<'updated' | 'created'>('updated');
  const [filter, setFilter] = useState('');
  const [board, setBoard] = useState<BoardResponse | null>(null);
  const [workdays, setWorkdays] = useState<WorkdayGroup[]>([]);
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [focusTaskId, setFocusTaskId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [expandedDate, setExpandedDate] = useState<string | null>(null);
  const [loadingTasks, setLoadingTasks] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadTasks = useCallback(async () => {
    setLoadingTasks(true);
    try {
      const result = await api.tasks(activeStatus, sort, filter);
      setTasks(result.items);
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setLoadingTasks(false);
    }
  }, [activeStatus, sort, filter]);

  const loadOverview = useCallback(async () => {
    setRefreshing(true);
    try {
      const [nextBoard, nextWorkdays] = await Promise.all([api.board(), api.workdays()]);
      setBoard(nextBoard);
      setWorkdays(nextWorkdays.items);
      setExpandedDate((current) => {
        if (current && nextWorkdays.items.some((day) => day.workDate === current)) return current;
        if (nextWorkdays.items.some((day) => day.workDate === nextBoard.today)) return nextBoard.today;
        return nextWorkdays.items[0]?.workDate ?? null;
      });
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadTasks();
  }, [loadTasks]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const refreshAll = async () => {
    await Promise.all([loadOverview(), loadTasks()]);
    if (focusTaskId) await selectTask(focusTaskId);
  };

  const selectTask = async (id: string) => {
    setFocusTaskId(id);
    setLoadingDetail(true);
    try {
      const nextDetail = await api.task(id);
      setDetail(nextDetail);
      setError(null);
    } catch (reason) {
      setDetail(null);
      setError(errorMessage(reason));
    } finally {
      setLoadingDetail(false);
    }
  };

  const focusStatus = useMemo<TaskStatus | null>(() => {
    if (!focusTaskId) return null;
    if (detail?.id === focusTaskId) return detail.status;
    return tasks.find((task) => task.id === focusTaskId)?.status
      ?? board?.items.find((task) => task.id === focusTaskId)?.status
      ?? board?.carried.find((task) => task.id === focusTaskId)?.status
      ?? workdays.flatMap((day) => day.items).find((task) => task.id === focusTaskId)?.status
      ?? null;
  }, [board, detail, focusTaskId, tasks, workdays]);

  const visibleTasks = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return tasks;
    return tasks.filter((task) => [task.title, task.note, task.primaryMessage?.text]
      .some((value) => String(value ?? '').toLowerCase().includes(needle)));
  }, [filter, tasks]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-block">
          <span className="brand-mark" aria-hidden="true">日</span>
          <div>
            <strong>日常工作记录</strong>
            <span>{board ? `${board.today} · ${formatDateLabel(board.today)}` : '本机工作台'}</span>
          </div>
        </div>
        <div className="topbar-actions">
          {board && (
            <span className="queue-summary">
              待归类 <strong>{board.queueCount}</strong>
            </span>
          )}
          <button type="button" className="refresh-button" onClick={() => void refreshAll()} disabled={refreshing}>
            {refreshing ? '刷新中…' : '刷新'}
          </button>
        </div>
      </header>

      {error && (
        <div className="error-banner" role="alert">
          <span>读取失败：{error}</span>
          <button type="button" onClick={() => setError(null)}>关闭</button>
        </div>
      )}

      <main className="workspace">
        <WorkdayPanel
          board={board}
          workdays={workdays}
          expandedDate={expandedDate}
          focusTaskId={focusTaskId}
          onToggleDate={(date) => setExpandedDate((current) => (current === date ? null : date))}
          onSelectTask={(id) => void selectTask(id)}
        />
        <div className="vertical-split" aria-hidden="true" />
        <TaskPanel
          activeStatus={activeStatus}
          counts={board?.counts ?? {}}
          tasks={visibleTasks}
          focusStatus={focusStatus}
          focusTaskId={focusTaskId}
          sort={sort}
          filter={filter}
          queue={board?.queue ?? []}
          queueCount={board?.queueCount ?? 0}
          loading={loadingTasks}
          onStatusChange={setActiveStatus}
          onSortChange={setSort}
          onFilterChange={setFilter}
          onSelectTask={(id) => void selectTask(id)}
        />
        <div className="horizontal-split" aria-hidden="true" />
        <div className="detail-wrap">
          <TaskDetailPanel task={detail} loading={loadingDetail} />
        </div>
      </main>
    </div>
  );
}
