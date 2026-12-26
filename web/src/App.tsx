import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, PointerEvent as ReactPointerEvent } from 'react';
import { ApiError, api } from './api';
import type { DesktopAction, DesktopConfig, DesktopDwsStatus } from './desktop';
import { TaskDetailPanel } from './TaskDetailPanel';
import { TaskPanel } from './TaskPanel';
import { WorkdayPanel } from './WorkdayPanel';
import { formatDateLabel, STATUS_ORDER } from './format';
import type { TaskTagDraft } from './TaskTags';
import type {
  BoardResponse,
  SyncImportPlan,
  TaskDetail,
  TaskStatus,
  TaskSummary,
  TaskTag,
  WorkdayGroup,
} from './types';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '请求失败';
}

interface SplitterRatio {
  vRatio: number;
  hRatio: number;
}

const DEFAULT_SPLITTER: SplitterRatio = { vRatio: 0.34, hRatio: 0.57 };

function validSplitter(value: unknown): SplitterRatio {
  if (!value || typeof value !== 'object') return DEFAULT_SPLITTER;
  const raw = value as Partial<SplitterRatio>;
  const vRatio = Number(raw.vRatio);
  const hRatio = Number(raw.hRatio);
  if (!Number.isFinite(vRatio) || !Number.isFinite(hRatio)) return DEFAULT_SPLITTER;
  return {
    vRatio: Math.min(0.7, Math.max(0.22, vRatio)),
    hRatio: Math.min(0.78, Math.max(0.35, hRatio)),
  };
}

export default function App() {
  const [activeStatus, setActiveStatus] = useState<TaskStatus>('todo');
  const [sort, setSort] = useState<'updated' | 'created'>('updated');
  const [filter, setFilter] = useState('');
  const [board, setBoard] = useState<BoardResponse | null>(null);
  const [workdays, setWorkdays] = useState<WorkdayGroup[]>([]);
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [taskCounts, setTaskCounts] = useState<Partial<Record<TaskStatus, number>>>({});
  const [totalTaskCounts, setTotalTaskCounts] = useState<Partial<Record<TaskStatus, number>>>({});
  const [availableTags, setAvailableTags] = useState<TaskTag[]>([]);
  const [tagFilterEnabled, setTagFilterEnabled] = useState(false);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [focusTaskId, setFocusTaskId] = useState<string | null>(null);
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [expandedDate, setExpandedDate] = useState<string | null>(null);
  const [loadingTasks, setLoadingTasks] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncTransferBusy, setSyncTransferBusy] = useState<'export' | 'inspect' | 'apply' | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [pendingImport, setPendingImport] = useState<{
    buffer: ArrayBuffer;
    plan: SyncImportPlan;
    fileName: string;
  } | null>(null);
  const [desktopConfigOpen, setDesktopConfigOpen] = useState(false);
  const [desktopConfigSaving, setDesktopConfigSaving] = useState(false);
  const [desktopConfigError, setDesktopConfigError] = useState<string | null>(null);
  const [desktopConfigDraft, setDesktopConfigDraft] = useState<Pick<DesktopConfig, 'profile' | 'timeoutSec'> & {
    configFile: string;
  }>({ profile: '', timeoutSec: 45, configFile: '' });
  const [desktopDws, setDesktopDws] = useState<DesktopDwsStatus | null>(null);
  const [dwsRetrying, setDwsRetrying] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [splitter, setSplitter] = useState<SplitterRatio>(DEFAULT_SPLITTER);
  const splitterRef = useRef<SplitterRatio>(DEFAULT_SPLITTER);
  const workspaceRef = useRef<HTMLElement | null>(null);
  const dragRef = useRef<{ axis: 'v' | 'h'; pointerId: number } | null>(null);
  const preferredDateRef = useRef<string | null | undefined>(undefined);
  const tasksRequestIdRef = useRef(0);

  const openDesktopConfig = useCallback(async () => {
    if (!window.dailyWorkDesktop) return;
    setDesktopConfigOpen(true);
    setDesktopConfigError(null);
    try {
      const result = await window.dailyWorkDesktop.getConfig();
      if (!result.ok || !result.config) {
        setDesktopConfigError(result.error || '读取桌面配置失败');
        return;
      }
      setDesktopConfigDraft(result.config);
      setDesktopDws(result.dws ?? null);
    } catch (reason) {
      setDesktopConfigError(errorMessage(reason));
    }
  }, []);

  useEffect(() => {
    if (!window.dailyWorkDesktop) return;
    window.dailyWorkDesktop.onDwsStatus((status) => setDesktopDws(status));
  }, [openDesktopConfig]);

  const saveDesktopConfig = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!window.dailyWorkDesktop || desktopConfigSaving) return;
    setDesktopConfigSaving(true);
    setDesktopConfigError(null);
    try {
      const result = await window.dailyWorkDesktop.saveConfig({
        profile: desktopConfigDraft.profile.trim(),
        timeoutSec: Number(desktopConfigDraft.timeoutSec),
      });
      if (!result.ok || !result.config) {
        setDesktopConfigError(result.error || '保存桌面配置失败');
        return;
      }
      setDesktopConfigDraft(result.config);
      setDesktopDws(result.dws ?? desktopDws);
      setDesktopConfigOpen(false);
      setError(null);
      setSyncNotice('桌面配置已保存并立即生效。');
    } catch (reason) {
      setDesktopConfigError(errorMessage(reason));
    } finally {
      setDesktopConfigSaving(false);
    }
  };

  const retryDwsInstall = async () => {
    if (!window.dailyWorkDesktop || dwsRetrying) return;
    setDwsRetrying(true);
    setDesktopConfigError(null);
    try {
      const result = await window.dailyWorkDesktop.retryDwsInstall();
      if (!result.ok) {
        setDesktopConfigError(result.error || '重试安装 dws 失败');
        return;
      }
      if (result.dws) setDesktopDws(result.dws);
    } catch (reason) {
      setDesktopConfigError(errorMessage(reason));
    } finally {
      setDwsRetrying(false);
    }
  };

  const loadTags = useCallback(async () => {
    try {
      const result = await api.tags();
      setAvailableTags(result.items);
      setSelectedTagIds((current) => {
        const next = current.filter((id) => result.items.some((tag) => tag.id === id));
        return next.length === current.length ? current : next;
      });
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }, []);

  const loadTasksFor = useCallback(async (status: TaskStatus) => {
    const requestId = ++tasksRequestIdRef.current;
    const result = await api.tasks(status, sort, filter, tagFilterEnabled ? selectedTagIds : []);
    if (requestId !== tasksRequestIdRef.current) return;
    setTasks(result.items);
    setTaskCounts(result.counts ?? {});
    setTotalTaskCounts(result.totalCounts ?? {});
  }, [filter, selectedTagIds, sort, tagFilterEnabled]);

  const loadTasks = useCallback(async () => {
    setLoadingTasks(true);
    try {
      await loadTasksFor(activeStatus);
      setError(null);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setLoadingTasks(false);
    }
  }, [activeStatus, loadTasksFor]);

  const loadOverview = useCallback(async () => {
    setRefreshing(true);
    try {
      const [nextBoard, nextWorkdays] = await Promise.all([api.board(), api.workdays()]);
      setBoard(nextBoard);
      setWorkdays(nextWorkdays.items);
      setExpandedDate((current) => {
        if (preferredDateRef.current !== undefined) return preferredDateRef.current;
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
    void loadTags();
  }, [loadTags]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    let cancelled = false;
    api.prefs().then((prefs) => {
      if (!cancelled) {
        const next = validSplitter(prefs.splitter);
        splitterRef.current = next;
        setSplitter(next);
        if (typeof prefs.aTab === 'string' && STATUS_ORDER.includes(prefs.aTab as TaskStatus)) {
          setActiveStatus(prefs.aTab as TaskStatus);
        }
        if (typeof prefs.bOpenDate === 'string' || prefs.bOpenDate === null) {
          preferredDateRef.current = prefs.bOpenDate as string | null;
          setExpandedDate(prefs.bOpenDate as string | null);
        }
      }
    }).catch(() => { /* 偏好读取失败时保留默认布局 */ });
    return () => { cancelled = true; };
  }, []);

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

  const runAction = async <T,>(key: string, action: () => Promise<T>): Promise<T | null> => {
    setActionBusy(key);
    try {
      const result = await action();
      setError(null);
      return result;
    } catch (reason) {
      setError(errorMessage(reason));
      return null;
    } finally {
      setActionBusy(null);
    }
  };

  const reloadTask = async (id: string) => {
    const next = await api.task(id);
    setDetail(next);
  };

  const openWorkday = async () => {
    await runAction('open-workday', async () => {
      await api.openWorkday();
      await loadOverview();
    });
  };

  const enterToday = async (id: string) => {
    await runAction(`enter:${id}`, async () => {
      await api.enterToday(id);
      await Promise.all([loadOverview(), loadTasks(), reloadTask(id)]);
    });
  };

  const removeWorkLog = async (workLogId: string, taskId: string) => {
    await runAction(`remove:${workLogId}`, async () => {
      await api.removeWorkLog(workLogId);
      await Promise.all([loadOverview(), loadTasks(), reloadTask(taskId)]);
    });
  };

  const updateTask = async (id: string, payload: { title?: string; status?: TaskStatus; note?: string | null }) => {
    const updated = await runAction(`update:${id}`, async () => {
      const next = await api.updateTask(id, payload);
      setDetail(next);
      await Promise.all([loadOverview(), loadTasks()]);
      return next;
    });
    return Boolean(updated);
  };

  const saveTaskTags = async (id: string, tags: TaskTagDraft[]) => {
    const updated = await runAction(`tags:${id}`, async () => {
      const next = await api.saveTaskTags(id, tags);
      setDetail(next);
      await Promise.all([loadOverview(), loadTags(), loadTasks()]);
      return next;
    });
    return Boolean(updated);
  };

  const deleteTask = async (id: string, confirmTitle: string) => {
    const result = await runAction(`delete:${id}`, async () => {
      const deleted = await api.deleteTask(id, confirmTitle);
      if (detail?.id === id) {
        setDetail(null);
        setFocusTaskId(null);
      }
      await Promise.all([loadOverview(), loadTasks()]);
      return deleted;
    });
    if (result?.mediaCleanupFailures?.length) {
      setError(`任务已删除，但有 ${result.mediaCleanupFailures.length} 个媒体文件未能清理，请手动检查媒体目录。`);
    }
    return Boolean(result);
  };

  const attachMessage = async (messageId: string) => {
    const taskId = detail?.id;
    if (!taskId) return;
    const result = await runAction(`attach:${taskId}:${messageId}`, async () => {
      const attached = await api.addTaskMessage(taskId, messageId, true);
      setDetail(attached.detail);
      await Promise.all([loadOverview(), loadTasks()]);
      return attached;
    });
    if (result?.favoriteCancel?.attempted && !result.favoriteCancel.ok) {
      setError(`消息已关联到当前任务，但取消钉钉收藏失败（${result.favoriteCancel.code || '未知原因'}）。可稍后在钉钉中手动取消收藏。`);
    }
  };

  const convertQueueItem = async (payload: {
    openMessageId: string;
    title?: string;
    enterToday?: boolean;
    keepFavorite?: boolean;
  }) => {
    const result = await runAction(`convert:${payload.openMessageId}`, async () => {
      const result = await api.createTask(payload);
      setActiveStatus('todo');
      setFocusTaskId(result.task.id);
      setDetail(result.detail);
      await Promise.all([loadOverview(), loadTasksFor('todo')]);
      return result;
    });
    if (result?.favoriteCancel?.attempted && !result.favoriteCancel.ok) {
      setError(`任务已创建，但取消钉钉收藏失败（${result.favoriteCancel.code || '未知原因'}）。可稍后在钉钉中手动取消收藏。`);
    }
    return result?.task.id ?? null;
  };

  const ignoreQueueItem = async (openMessageId: string) => {
    await runAction(`ignore:${openMessageId}`, async () => {
      await api.ignoreQueue(openMessageId);
      await loadOverview();
    });
  };

  const createManualTask = async (payload: { title: string; note?: string | null; enterToday?: boolean }) => {
    const result = await runAction('create-manual', async () => {
      const created = await api.createTask(payload);
      setActiveStatus('todo');
      setFocusTaskId(created.task.id);
      setDetail(created.detail);
      await Promise.all([loadOverview(), loadTasksFor('todo')]);
      return created;
    });
    return result?.task.id ?? null;
  };

  const changeStatus = async (status: TaskStatus) => {
    setActiveStatus(status);
    try {
      await api.savePrefs({ aTab: status });
    } catch (reason) {
      setError(`页签偏好保存失败：${errorMessage(reason)}`);
    }
  };

  const selectTaskFromB = async (id: string, status: TaskStatus) => {
    await changeStatus(status);
    await selectTask(id);
  };

  const toggleDate = async (date: string) => {
    const next = expandedDate === date ? null : date;
    preferredDateRef.current = next;
    setExpandedDate(next);
    try {
      await api.savePrefs({ bOpenDate: next });
    } catch (reason) {
      setError(`日期偏好保存失败：${errorMessage(reason)}`);
    }
  };

  const syncQueue = async () => {
    setSyncing(true);
    try {
      const result = await api.refreshQueue();
      await refreshAll();
      if (result.ingest.incomplete) setError('采集结果可能不完整，请检查 dws 输出与队列状态。');
      else setError(null);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSyncing(false);
    }
  };

  const applyDwImport = async (buffer: ArrayBuffer, overwrite: boolean, detail: string) => {
    setSyncTransferBusy('apply');
    try {
      const result = await api.applyDw(buffer, overwrite);
      setPendingImport(null);
      setFocusTaskId(null);
      setDetail(null);
      await Promise.all([loadOverview(), loadTasks()]);
      setError(null);
      setSyncNotice(result.backup ? `${detail}，并已自动备份本机原数据。` : `${detail}。`);
    } catch (reason) {
      setError(`导入失败：${errorMessage(reason)}`);
    } finally {
      setSyncTransferBusy(null);
    }
  };

  const exportDw = async () => {
    if (syncTransferBusy) return;
    setSyncTransferBusy('export');
    setError(null);
    setSyncNotice(null);
    try {
      const { blob, filename } = await api.exportDw();
      if (window.dailyWorkDesktop) {
        const saved = await window.dailyWorkDesktop.saveDwFile(filename, new Uint8Array(await blob.arrayBuffer()));
        if (saved.canceled) return;
        if (!saved.ok) throw new Error(saved.error || '保存导出文件失败');
        setSyncNotice(`已导出 ${saved.fileName || filename}。`);
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
      setSyncNotice(`已导出 ${filename}。`);
    } catch (reason) {
      if (reason instanceof ApiError && reason.code === 'IDENTITY_NOT_CONFIGURED') {
        setError('导出失败：请先在桌面配置中填写钉钉身份 DWQ_PROFILE。');
        await openDesktopConfig();
      } else {
        setError(`导出失败：${errorMessage(reason)}`);
      }
    } finally {
      setSyncTransferBusy(null);
    }
  };

  const inspectDwImport = async (fileName: string, buffer: ArrayBuffer) => {
    if (syncTransferBusy) return;
    setSyncTransferBusy('inspect');
    setError(null);
    setSyncNotice(null);
    try {
      const plan = await api.inspectDw(buffer);
      if (plan.mode === 'already-current') {
        setSyncNotice('本机已经是这个 .dw 文件的版本，无需导入。');
        return;
      }
      if (plan.mode === 'overwrite-required') {
        setPendingImport({ buffer, plan, fileName });
        return;
      }
      await applyDwImport(
        buffer,
        false,
        plan.mode === 'seed' ? '已导入 .dw 文件作为初始数据' : '已完成交替同步导入',
      );
    } catch (reason) {
      if (reason instanceof ApiError && reason.code === 'IDENTITY_NOT_CONFIGURED') {
        setError('导入失败：请先在桌面配置中填写钉钉身份 DWQ_PROFILE。');
        await openDesktopConfig();
      } else {
        setError(`导入失败：${errorMessage(reason)}`);
      }
    } finally {
      setSyncTransferBusy((current) => current === 'inspect' ? null : current);
    }
  };

  const pickDwImport = async () => {
    if (!window.dailyWorkDesktop || syncTransferBusy) return;
    setError(null);
    setSyncNotice(null);
    try {
      const picked = await window.dailyWorkDesktop.pickDwFile();
      if (!picked.ok) {
        if (!picked.canceled) setError(`导入失败：${picked.error || '选择 .dw 文件失败'}`);
        return;
      }
      if (!picked.fileName || !picked.data) {
        setError('导入失败：未读取到 .dw 文件内容');
        return;
      }
      const bytes = picked.data instanceof Uint8Array ? picked.data : new Uint8Array(picked.data);
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      await inspectDwImport(picked.fileName, buffer);
    } catch (reason) {
      setError(`导入失败：${errorMessage(reason)}`);
    }
  };

  const updateRatio = (axis: 'v' | 'h', clientX: number, clientY: number) => {
    const element = workspaceRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const current = splitterRef.current;
    let next: SplitterRatio;
    if (axis === 'v') {
      const usable = Math.max(1, rect.width - 8);
      const minRatio = Math.min(0.45, 240 / usable);
      const maxRatio = Math.max(0.55, 1 - 240 / usable);
      const ratio = Math.min(maxRatio, Math.max(minRatio, (clientX - rect.left) / usable));
      next = { ...current, vRatio: ratio };
    } else {
      const usable = Math.max(1, rect.height - 8);
      const minRatio = Math.min(0.55, 300 / usable);
      const maxRatio = Math.max(0.65, 1 - 180 / usable);
      const ratio = Math.min(maxRatio, Math.max(minRatio, (clientY - rect.top) / usable));
      next = { ...current, hRatio: ratio };
    }
    splitterRef.current = next;
    setSplitter(next);
  };

  const startDrag = (axis: 'v' | 'h', event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragRef.current = { axis, pointerId: event.pointerId };
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* 测试环境或浏览器不支持捕获 */ }
  };

  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    updateRatio(drag.axis, event.clientX, event.clientY);
  };

  const endDrag = async (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    try { event.currentTarget.releasePointerCapture?.(event.pointerId); } catch { /* 已释放 */ }
    try {
      await api.savePrefs({ splitter: splitterRef.current });
    } catch (reason) {
      setError(`布局偏好保存失败：${errorMessage(reason)}`);
    }
  };

  const resetSplitter = async () => {
    splitterRef.current = DEFAULT_SPLITTER;
    setSplitter(DEFAULT_SPLITTER);
    try {
      await api.savePrefs({ splitter: DEFAULT_SPLITTER });
    } catch (reason) {
      setError(`布局偏好保存失败：${errorMessage(reason)}`);
    }
  };

  const enteredTodayIds = useMemo(() => new Set(
    (board?.items ?? [])
      .filter((task) => task.workDate === board?.today)
      .map((task) => task.id),
  ), [board]);

  const activeTodayIds = useMemo(() => new Set(
    (board?.items ?? [])
      .filter((task) => task.openSession?.workDate === board?.today)
      .map((task) => task.id),
  ), [board]);

  const detailEnteredToday = Boolean(
    detail && board?.today && (
      enteredTodayIds.has(detail.id)
      || detail.workLogs.some((log) => log.workDate === board.today)
    ),
  );

  const changeTagFilterEnabled = (enabled: boolean) => {
    setTagFilterEnabled(enabled);
    if (!enabled) setSelectedTagIds([]);
  };

  const selectTagFilter = (tagId: string, additive: boolean) => {
    setSelectedTagIds((current) => {
      if (additive) {
        return current.includes(tagId)
          ? current.filter((id) => id !== tagId)
          : [...current, tagId];
      }
      if (current.length === 1 && current[0] === tagId) return [];
      return [tagId];
    });
  };

  useEffect(() => {
    if (!window.dailyWorkDesktop) return;
    window.dailyWorkDesktop.onAction((action: DesktopAction) => {
      if (action === 'config') void openDesktopConfig();
      else if (action === 'export') void exportDw();
      else if (action === 'import') void pickDwImport();
    });
  });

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
          <button
            type="button"
            className={`new-task-button ${manualOpen ? 'active' : ''}`}
            aria-expanded={manualOpen}
            onClick={() => setManualOpen((current) => !current)}
          >
            <span>{manualOpen ? '收起' : '新建任务'}</span>
            <span className="new-task-plus" aria-hidden="true" />
          </button>
          <button type="button" className="sync-button" onClick={() => void syncQueue()} disabled={syncing || refreshing}>
            {syncing ? '同步中…' : '同步钉钉收藏'}
          </button>
        </div>
      </header>

      {error && (
        <div className="error-banner" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)}>关闭</button>
        </div>
      )}
      {syncNotice && (
        <div className="notice-banner" role="status">
          <span>{syncNotice}</span>
          <button type="button" onClick={() => setSyncNotice(null)}>关闭</button>
        </div>
      )}

      <main
        ref={workspaceRef}
        className="workspace"
        style={{
          gridTemplateColumns: `minmax(min(240px, 38vw), ${splitter.vRatio}fr) 8px minmax(min(240px, 38vw), ${1 - splitter.vRatio}fr)`,
          gridTemplateRows: `minmax(300px, ${splitter.hRatio}fr) 8px minmax(180px, ${1 - splitter.hRatio}fr)`,
        }}
      >
        <WorkdayPanel
          board={board}
          workdays={workdays}
          expandedDate={expandedDate}
          focusTaskId={focusTaskId}
          actionBusy={actionBusy}
          onToggleDate={(date) => void toggleDate(date)}
          onSelectTask={(id, status) => void selectTaskFromB(id, status)}
          onOpenWorkday={() => void openWorkday()}
          onRemoveWorkLog={(workLogId, taskId) => void removeWorkLog(workLogId, taskId)}
        />
        <div
          className="vertical-split"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整工作日与任务列表宽度，双击恢复默认"
          onPointerDown={(event) => startDrag('v', event)}
          onPointerMove={moveDrag}
          onPointerUp={(event) => void endDrag(event)}
          onPointerCancel={(event) => void endDrag(event)}
          onDoubleClick={() => void resetSplitter()}
        />
        <TaskPanel
          activeStatus={activeStatus}
          counts={taskCounts}
          totalCounts={totalTaskCounts}
          tasks={tasks}
          focusTaskId={focusTaskId}
          sort={sort}
          filter={filter}
          availableTags={availableTags}
          tagFilterEnabled={tagFilterEnabled}
          selectedTagIds={selectedTagIds}
          queue={board?.queue ?? []}
          queueCount={board?.queueCount ?? 0}
          currentTaskId={detail?.id ?? null}
          loading={loadingTasks}
          actionBusy={actionBusy}
          hasWorkday={Boolean(board?.hasWorkday)}
          enteredTodayIds={enteredTodayIds}
          activeTodayIds={activeTodayIds}
          onStatusChange={(status) => void changeStatus(status)}
          onSortChange={setSort}
          onFilterChange={setFilter}
          onTagFilterEnabledChange={changeTagFilterEnabled}
          onTagSelect={selectTagFilter}
          onSelectTask={(id) => void selectTask(id)}
          onEnterToday={(id) => void enterToday(id)}
          onConvert={(payload) => convertQueueItem(payload)}
          onIgnore={(id) => void ignoreQueueItem(id)}
          onAttachToCurrentTask={(openMessageId) => void attachMessage(openMessageId)}
          manualOpen={manualOpen}
          onManualOpenChange={setManualOpen}
          onCreateManual={createManualTask}
          onDeleteTask={deleteTask}
        />
        <div
          className="horizontal-split"
          role="separator"
          aria-orientation="horizontal"
          aria-label="调整上方区域与详情高度，双击恢复默认"
          onPointerDown={(event) => startDrag('h', event)}
          onPointerMove={moveDrag}
          onPointerUp={(event) => void endDrag(event)}
          onPointerCancel={(event) => void endDrag(event)}
          onDoubleClick={() => void resetSplitter()}
        />
        <div className="detail-wrap">
          <TaskDetailPanel
            task={detail}
            loading={loadingDetail}
            actionBusy={actionBusy}
            hasWorkday={Boolean(board?.hasWorkday)}
            enteredToday={detailEnteredToday}
            onUpdateTask={updateTask}
            onSaveTaskTags={saveTaskTags}
            onEnterToday={(id) => void enterToday(id)}
          />
        </div>
      </main>
      {desktopConfigOpen && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !desktopConfigSaving) setDesktopConfigOpen(false);
          }}
        >
          <section
            className="config-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="desktop-config-title"
          >
            <p className="eyebrow">桌面设置</p>
            <h2 id="desktop-config-title">连接配置</h2>
            <form className="desktop-config-form" onSubmit={(event) => void saveDesktopConfig(event)}>
              <label>
                <span>钉钉身份（DWQ_PROFILE）</span>
                <input
                  autoFocus
                  value={desktopConfigDraft.profile}
                  placeholder="corpId:userId"
                  disabled={desktopConfigSaving}
                  onChange={(event) => setDesktopConfigDraft((current) => ({
                    ...current, profile: event.target.value,
                  }))}
                />
              </label>
              <p className="config-help">
                可由命令 <code>dws profile list</code> 获取。未配置时无法导出或导入 .dw；导入还要求两台电脑的钉钉身份一致。
              </p>
              <label>
                <span>dws 超时（秒）</span>
                <input
                  type="number"
                  min={1}
                  max={600}
                  value={desktopConfigDraft.timeoutSec}
                  disabled={desktopConfigSaving}
                  onChange={(event) => setDesktopConfigDraft((current) => ({
                    ...current, timeoutSec: Number(event.target.value),
                  }))}
                />
              </label>
              <div className="config-dws-info">
                <span>dws 安装位置</span>
                <code>{desktopDws?.location || '检测中…'}</code>
                <div className="config-dws-status-row">
                  <span className={`config-dws-status ${desktopDws?.status || 'installing'}`}>
                    {desktopDws?.status === 'ready' && (desktopDws.source === 'system' ? '已就绪 · 系统安装' : '已就绪 · 应用自动安装')}
                    {desktopDws?.status === 'installing' && '正在自动安装…'}
                    {desktopDws?.status === 'error' && '自动安装失败'}
                  </span>
                  {desktopDws?.status === 'error' && (
                    <button
                      type="button"
                      className="mini-action"
                      disabled={dwsRetrying}
                      onClick={() => void retryDwsInstall()}
                    >
                      {dwsRetrying ? '重试中…' : '重试安装'}
                    </button>
                  )}
                </div>
                {desktopDws?.status === 'error' && desktopDws.error && (
                  <p className="config-error">{desktopDws.error}</p>
                )}
              </div>
              <p className="config-file-path">
                <span>配置文件</span>
                <code>{desktopConfigDraft.configFile}</code>
              </p>
              {desktopConfigError && <p className="config-error" role="alert">{desktopConfigError}</p>}
              <div className="config-dialog-actions">
                <button type="submit" className="mini-action primary" disabled={desktopConfigSaving}>
                  {desktopConfigSaving ? '保存中…' : '保存配置'}
                </button>
                <button
                  type="button"
                  className="mini-action"
                  disabled={desktopConfigSaving}
                  onClick={() => setDesktopConfigOpen(false)}
                >
                  取消
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
      {pendingImport && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && syncTransferBusy !== 'apply') setPendingImport(null);
          }}
        >
          <section
            className="danger-dialog sync-import-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="sync-overwrite-title"
            aria-describedby="sync-overwrite-description"
          >
            <p className="eyebrow">覆盖确认</p>
            <h2 id="sync-overwrite-title">覆盖本机同步数据？</h2>
            <p id="sync-overwrite-description">
              文件 <strong>{pendingImport.fileName}</strong> 与本机存在并行修改。继续会用包内数据替换本机的任务、标签、工作日、时段、状态历史和任务消息快照。
            </p>
            <p>
              本机的界面偏好、待归类队列、忽略名单、运行日志和钉钉身份会保留。本机尚未导出的修改将被丢弃，覆盖前会自动备份数据库与媒体。
            </p>
            <div className="danger-dialog-actions">
              <button
                type="button"
                className="mini-action danger-solid"
                disabled={syncTransferBusy === 'apply'}
                onClick={() => void applyDwImport(
                  pendingImport.buffer,
                  true,
                  '已覆盖导入 .dw 文件',
                )}
              >
                {syncTransferBusy === 'apply' ? '覆盖中…' : '确认覆盖'}
              </button>
              <button
                type="button"
                className="mini-action"
                disabled={syncTransferBusy === 'apply'}
                onClick={() => setPendingImport(null)}
              >
                取消
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
