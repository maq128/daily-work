export type TaskStatus = 'todo' | 'doing' | 'done' | 'hold';

export interface MediaSnapshot {
  mediaId?: string | null;
  type?: string | null;
  key?: string;
  sha256?: string;
  size?: number;
}

export interface MessageSnapshot {
  id: string;
  providerId: string;
  externalId: string;
  containerId: string | null;
  containerName: string | null;
  senderName: string | null;
  itemTime: string | null;
  itemType?: string | null;
  text: string | null;
  media?: MediaSnapshot[];
  locator: string | null;
  sourceValid: boolean;
  role?: string;
}

export interface SessionItem {
  id: string;
  workDate: string;
  startAt: string;
  endAt: string | null;
  open: boolean;
  closeReason: string | null;
  zeroLength: boolean;
}

export interface HistoryItem {
  from: TaskStatus | null;
  to: TaskStatus;
  reason: string | null;
  at: string;
}

export interface WorkLogItem {
  id: string;
  workDate: string;
  createdAt: string;
}

export interface TaskTag {
  id: string;
  name: string;
}

export interface TaskSummary {
  id: string;
  title: string;
  status: TaskStatus;
  note: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  openSession: { id: string; startAt: string; workDate: string } | null;
  sourceKind: 'manual' | 'external';
  sourceProviderId: string | null;
  tags: TaskTag[];
  workLogId: string | null;
  workDate: string | null;
  cardMessage: {
    id: string;
    providerId: string;
    externalId: string;
    containerId: string | null;
    containerName: string | null;
    senderName: string | null;
    itemTime: string | null;
    itemType?: string | null;
    text: string | null;
    locator: string | null;
    sourceValid: boolean;
  } | null;
}

export interface TaskDetail extends TaskSummary {
  allTags: TaskTag[];
  sessions: SessionItem[];
  messages: MessageSnapshot[];
  history: HistoryItem[];
  workLogs: WorkLogItem[];
}

export interface QueueItem {
  itemId: string;
  providerId: string;
  externalId: string;
  containerId: string | null;
  containerName: string | null;
  senderName: string | null;
  itemTime: string | null;
  itemType: string | null;
  text: string | null;
  media: MediaSnapshot[];
  locator: string | null;
  firstSeenAt: string;
  degraded: { level: string; hint: string | null };
  alternatives: string[];
  suggestion: string | null;
  existingTask: { id: string; title: string | null; status: TaskStatus } | null;
}

export interface ProviderInfo {
  id: string;
  displayName: string;
  enabled: boolean;
  capabilities: string[];
  labels: Record<string, string>;
  status: {
    configured: boolean;
    healthy: boolean;
    message: string;
  };
}

export interface BoardResponse {
  today: string;
  hasWorkday: boolean;
  items: TaskSummary[];
  counts: Partial<Record<TaskStatus, number>>;
  queue: QueueItem[];
  queueCount: number;
}

export interface WorkdayGroup {
  workDate: string;
  openAt: string;
  closeAt: string | null;
  items: TaskSummary[];
}

export interface WorkdaysResponse {
  items: WorkdayGroup[];
}

export interface TasksResponse {
  items: TaskSummary[];
  counts: Partial<Record<TaskStatus, number>>;
  totalCounts: Partial<Record<TaskStatus, number>>;
}

export type SyncImportMode = 'seed' | 'fast-forward' | 'already-current' | 'overwrite-required';

export interface SyncPackageMeta {
  datasetId: string;
  baseRevision: string | null;
  revision: string;
  schemaVersion: string;
  exportedAt: string;
  counts: Record<string, number>;
  mediaCount: number;
}

export interface SyncImportPlan {
  mode: SyncImportMode;
  localRevision: string;
  localClean: boolean;
  sameDataset: boolean;
  package: SyncPackageMeta;
}

export interface SyncImportResult {
  mode: SyncImportMode;
  imported: boolean;
  package: SyncPackageMeta;
  backup: string | null;
  mediaRemoved: string[];
  mediaCleanupFailures: Array<{ key: string; code: string }>;
}
