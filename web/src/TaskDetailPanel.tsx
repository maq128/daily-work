import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { formatDateTime, formatFullDateTime, formatTime, isImageMedia, STATUS_LABEL, STATUS_ORDER } from './format';
import { ImageLightbox } from './ImageLightbox';
import type { PreviewImage } from './ImageLightbox';
import { TaskTagEditor } from './TaskTags';
import type { TaskTagDraft } from './TaskTags';
import { TooltipButton } from './TooltipButton';
import { ProviderMark } from './ProviderMark';
import type { MessageSnapshot, ProviderInfo, TaskDetail, TaskStatus } from './types';
import { HANDOFF_TOOLTIP, useMessageHandoff } from './useMessageHandoff';

const statusDescription = (status: TaskStatus, hasWorkday: boolean) => {
  if (status === 'doing') {
    return hasWorkday
      ? '点击会将任务排入今天的工作日，\n并进入处理中'
      : '今天尚未开工，\n请先在工作日面板开工';
  }
  if (status === 'done') return '标记为已处理，\n并结束当前投入时段';
  if (status === 'hold') return '暂时搁置，\n并移除当前未结束时段';
  return '尚未开始处理；\n从处理中切回会移除当前未结束时段';
};

interface Props {
  task: TaskDetail | null;
  loading: boolean;
  actionBusy: string | null;
  hasWorkday: boolean;
  providers: ProviderInfo[];
  onUpdateTask: (id: string, payload: { title?: string; status?: TaskStatus; note?: string | null }) => Promise<boolean>;
  onSaveTaskTags: (id: string, tags: TaskTagDraft[]) => Promise<boolean>;
  onEnterToday: (id: string) => Promise<boolean>;
  onDeleteTask: (id: string, confirmTitle: string) => Promise<boolean>;
}

function MediaView({ message, onPreview }: { message: MessageSnapshot; onPreview: (image: PreviewImage) => void }) {
  if (!message.media?.length) return null;
  return (
    <div className="media-grid">
      {message.media.map((media, index) => {
        if (!media.key) {
          return (
            <span key={`${media.mediaId ?? index}-missing`} className="media-missing">
              媒体未落盘
            </span>
          );
        }
        const url = `/api/media/${encodeURIComponent(media.key)}`;
        return isImageMedia(media.type, media.key) ? (
          <button
            key={media.key}
            type="button"
            className="media-image-link"
            aria-label={`预览图片 ${index + 1}`}
            onClick={() => onPreview({ src: url, alt: `消息附件 ${index + 1}` })}
          >
            <img src={url} alt={`消息附件 ${index + 1}`} />
          </button>
        ) : (
          <a key={media.key} className="media-file-link" href={url} target="_blank" rel="noreferrer">
            打开附件 {index + 1}
          </a>
        );
      })}
    </div>
  );
}

function MessageCard({
  message,
  onPreview,
  onHandoff,
  handoffError,
}: {
  message: MessageSnapshot;
  onPreview: (image: PreviewImage) => void;
  onHandoff: (message: MessageSnapshot) => void;
  handoffError?: string | null;
}) {
  return (
    <article className="message-card">
      <div className="message-meta">
        <div className="message-meta-main">
          <ProviderMark providerId={message.providerId} />
          <strong>{message.senderName || '未知发送人'}</strong>
          <TooltipButton
            type="button"
            className="mini-action primary message-handoff-button"
            tip={HANDOFF_TOOLTIP}
            placement="bottom"
            onClick={() => onHandoff(message)}
          >
            {message.containerName || '未知来源'}
          </TooltipButton>
          {handoffError && <span className="handoff-failure" role="status">{handoffError}</span>}
        </div>
        <div className="message-meta-right">
          {!message.sourceValid && <span className="invalid-badge">来源已失效 · 显示快照</span>}
          <time dateTime={message.itemTime ?? undefined}>{formatFullDateTime(message.itemTime)}</time>
        </div>
      </div>
      <p className="message-text">{message.text || '该消息没有文本快照。'}</p>
      <MediaView message={message} onPreview={onPreview} />
    </article>
  );
}

export function TaskDetailPanel({
  task,
  loading,
  actionBusy,
  hasWorkday,
  providers,
  onUpdateTask,
  onSaveTaskTags,
  onEnterToday,
  onDeleteTask,
}: Props) {
  const [titleDraft, setTitleDraft] = useState('');
  const [noteDraft, setNoteDraft] = useState('');
  const [statusDraft, setStatusDraft] = useState<TaskStatus>('todo');
  const [previewImage, setPreviewImage] = useState<PreviewImage | null>(null);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteConfirmTitle, setDeleteConfirmTitle] = useState('');
  const statusTooltipPrefix = useId();
  const cancelTitleBlurRef = useRef(false);
  const cancelNoteBlurRef = useRef(false);
  const deleteConfirmRef = useRef<HTMLInputElement>(null);
  const { handoffError, handoffErrorMessageId, manualKeyword, handoffMessage } = useMessageHandoff(task?.id);
  const closePreview = useCallback(() => setPreviewImage(null), []);

  useEffect(() => {
    setPreviewImage(null);
    setDeleteDialogOpen(false);
    setDeleteConfirmTitle('');
    if (task) {
      setTitleDraft(task.title);
      setNoteDraft(task.note ?? '');
    }
  }, [task?.id]);

  useEffect(() => {
    if (task) setStatusDraft(task.status);
  }, [task?.id, task?.status]);

  useEffect(() => {
    if (deleteDialogOpen) deleteConfirmRef.current?.focus();
  }, [deleteDialogOpen]);

  const updateBusy = Boolean(task && actionBusy === `update:${task.id}`);
  const enterBusy = Boolean(task && actionBusy === `enter:${task.id}`);

  const saveTitle = async () => {
    if (!task) return;
    if (cancelTitleBlurRef.current) {
      cancelTitleBlurRef.current = false;
      return;
    }
    const next = titleDraft.trim();
    if (!next) {
      setTitleDraft(task.title);
      return;
    }
    if (next === task.title) return;
    await onUpdateTask(task.id, { title: next });
  };

  const saveNote = async () => {
    if (!task) return;
    if (cancelNoteBlurRef.current) {
      cancelNoteBlurRef.current = false;
      return;
    }
    const next = noteDraft.trim() ? noteDraft : null;
    if ((task.note ?? null) === next) return;
    await onUpdateTask(task.id, { note: next });
  };

  const changeStatus = async (next: TaskStatus) => {
    if (!task) return;
    if (next === 'doing' && !hasWorkday) return;
    if (next === task.status) {
      setStatusDraft(task.status);
      return;
    }
    setStatusDraft(next);
    if (next === 'doing') {
      const ok = await onEnterToday(task.id);
      if (!ok) setStatusDraft(task.status);
      return;
    }
    const ok = await onUpdateTask(task.id, { status: next });
    if (!ok) setStatusDraft(task.status);
  };

  const openDelete = () => {
    if (!task) return;
    setDeleteConfirmTitle('');
    setDeleteDialogOpen(true);
  };

  const closeDelete = () => {
    if (task && actionBusy === `delete:${task.id}`) return;
    setDeleteDialogOpen(false);
    setDeleteConfirmTitle('');
  };

  const confirmDelete = async () => {
    if (!task || deleteConfirmTitle !== task.title) return;
    const deleted = await onDeleteTask(task.id, deleteConfirmTitle);
    if (deleted) {
      setDeleteDialogOpen(false);
      setDeleteConfirmTitle('');
    }
  };

  const deleting = Boolean(task && actionBusy === `delete:${task.id}`);

  if (loading) {
    return (
      <section className="panel detail-panel" aria-label="任务详情">
        <div className="empty-state detail-empty">正在读取任务详情…</div>
      </section>
    );
  }
  if (!task) {
    return (
      <section className="panel detail-panel" aria-label="任务详情">
        <div className="empty-state detail-empty">
          <strong>选择一条任务查看详情</strong>
          <span>消息快照、时段和状态历史会显示在这里。</span>
        </div>
      </section>
    );
  }
  const providerMap = new Map(providers.map((provider) => [provider.id, provider]));
  const messageGroups = Array.from(task.messages.reduce((groups, message) => {
    const current = groups.get(message.providerId) || [];
    current.push(message);
    groups.set(message.providerId, current);
    return groups;
  }, new Map<string, MessageSnapshot[]>())).map(([providerId, messages]) => ({
    providerId,
    providerName: providerMap.get(providerId)?.displayName || providerId,
    messages,
  }));
  return (
    <section className="panel detail-panel" aria-label="任务详情">
      <header className="detail-header">
        <TaskTagEditor
          taskId={task.id}
          selectedTags={task.tags}
          allTags={task.allTags}
          saving={actionBusy === `tags:${task.id}`}
          onSave={onSaveTaskTags}
        >
          {({ display, editor }) => (
            <div className="detail-title-block">
              <p className="eyebrow">任务详情</p>
              <div className="detail-title-row">
                {display}
                <input
                  className="inline-title-input"
                  aria-label="任务标题"
                  spellCheck={false}
                  value={titleDraft}
                  onChange={(event) => setTitleDraft(event.target.value)}
                  onBlur={() => void saveTitle()}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      event.currentTarget.blur();
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      cancelTitleBlurRef.current = true;
                      setTitleDraft(task.title);
                      event.currentTarget.blur();
                    }
                  }}
                  placeholder="任务标题"
                />
              </div>
              <span className="detail-id">{task.id}</span>
              {editor}
            </div>
          )}
        </TaskTagEditor>
        <div className="detail-summary">
          <div className="status-segmented" role="radiogroup" aria-label="任务状态">
            {STATUS_ORDER.map((status) => {
              const active = statusDraft === status;
              const disabled = active || (status === 'doing' && !hasWorkday) || updateBusy || enterBusy;
              const tooltipId = `${statusTooltipPrefix}-${status}`;
              return (
                <div
                  key={status}
                  className={`status-segment-wrap tooltip-bottom ${active ? 'active' : ''} ${disabled ? 'disabled' : ''}`}
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-describedby={tooltipId}
                    className={`status-segment status-${status} ${active ? 'active' : ''}`}
                    disabled={disabled}
                    onClick={() => void changeStatus(status)}
                  >
                    {STATUS_LABEL[status]}
                  </button>
                  <div id={tooltipId} className="button-tooltip" role="tooltip">
                    {statusDescription(status, hasWorkday)}
                  </div>
                </div>
              );
            })}
          </div>
          <TooltipButton
            type="button"
            className="mini-action danger detail-delete-button"
            aria-label="彻底删除任务"
            tip={'彻底删除当前任务；\n需要输入任务标题确认'}
            placement="bottom"
            anchorClassName="detail-delete-anchor tooltip-align-right"
            onClick={openDelete}
          >
            <svg viewBox="2.2 2.2 11.6 11.6" width="24" height="24" aria-hidden="true" focusable="false">
              <path
                d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8h5.8l.6-8M6.8 7v3.5M9.2 7v3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="0.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </TooltipButton>
        </div>
      </header>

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

      <div className="detail-content">
        <div className="detail-main">
          <section className="detail-section">
            <div className="section-heading-row">
              <h3>备注</h3>
              <span className="inline-save-hint">{updateBusy ? '保存中…' : '修改后失焦自动保存'}</span>
            </div>
            <textarea
              className="inline-note-input"
              aria-label="任务备注"
              spellCheck={false}
              value={noteDraft}
              rows={Math.max(2, noteDraft.split('\n').length)}
              onChange={(event) => setNoteDraft(event.target.value)}
              onBlur={() => void saveNote()}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  cancelNoteBlurRef.current = true;
                  setNoteDraft(task.note ?? '');
                  event.currentTarget.blur();
                }
              }}
              placeholder="填写备注…"
            />
          </section>

          {messageGroups.length === 0 ? (
            <section className="detail-section">
              <div className="section-heading-row">
                <h3>外部来源快照</h3>
                <span>0 条</span>
              </div>
              <p className="note-text empty">该任务尚未关联外部来源条目。</p>
            </section>
          ) : messageGroups.map((group) => (
            <section key={group.providerId} className="detail-section">
              <div className="section-heading-row">
                <h3>{group.providerName}聊天记录快照</h3>
                <span>{group.messages.length} 条</span>
              </div>
              <div className="message-list">
                {group.messages.map((message) => (
                  <MessageCard
                    key={message.id}
                    message={message}
                    onPreview={setPreviewImage}
                    onHandoff={(selected) => void handoffMessage(selected)}
                    handoffError={handoffErrorMessageId === message.externalId ? handoffError : null}
                  />
                ))}
              </div>
            </section>
          ))}

          <section className="detail-section">
            <div className="section-heading-row">
              <h3>
                投入时段
                <span className="section-sort-arrow" title="按时间倒序" aria-label="按时间倒序">↓</span>
              </h3>
              <span>{task.sessions.length} 段</span>
            </div>
            {task.sessions.length === 0 ? (
              <p className="note-text empty">尚未产生投入时段。</p>
            ) : (
              <div className="session-list">
                {task.sessions.map((session) => (
                  <div key={session.id} className={`session-row ${session.open ? 'open' : ''}`}>
                    <span className="session-dot" aria-hidden="true" />
                    <time>{formatDateTime(session.startAt)}</time>
                    {!session.zeroLength && (
                      <>
                        <span className="session-arrow">→</span>
                        {session.endAt && <time>{formatTime(session.endAt)}</time>}
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <aside className="detail-side">
          <section className="detail-section compact">
            <h3>时间信息</h3>
            <dl className="meta-list">
              <div><dt>创建</dt><dd>{formatFullDateTime(task.createdAt)}</dd></div>
              <div><dt>更新</dt><dd>{formatFullDateTime(task.updatedAt)}</dd></div>
              <div><dt>开始</dt><dd>{formatFullDateTime(task.startedAt)}</dd></div>
              <div><dt>完成</dt><dd>{formatFullDateTime(task.finishedAt)}</dd></div>
            </dl>
          </section>

          <section className="detail-section compact">
            <div className="section-heading-row">
              <h3>工作日引用</h3>
              <span>{task.workLogs.length} 天</span>
            </div>
            {task.workLogs.length === 0 ? (
              <p className="note-text empty">尚未排入工作日。</p>
            ) : (
              <div className="worklog-chips">
                {task.workLogs.map((log) => <span key={log.id}>{log.workDate}</span>)}
              </div>
            )}
          </section>

          <section className="detail-section compact">
            <div className="section-heading-row">
              <h3>
                状态历史
                <span className="section-sort-arrow" title="按时间倒序" aria-label="按时间倒序">↓</span>
              </h3>
              <span>{task.history.length} 条</span>
            </div>
            {task.history.length === 0 ? (
              <p className="note-text empty">暂无状态变更记录。</p>
            ) : (
              <ol className="history-list">
                {task.history.map((item, index) => (
                  <li key={`${item.at}-${index}`}>
                    <span className="history-time">{formatDateTime(item.at)}</span>
                    <span>
                      {item.from ? `${STATUS_LABEL[item.from]} → ` : ''}
                      {STATUS_LABEL[item.to]}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </aside>
      </div>
      {deleteDialogOpen && (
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
              将永久删除任务 <strong>{task.title}</strong> 及其投入时段、工作日引用、状态历史，以及仅属于该任务的聊天快照和媒体文件。其他任务共用的消息会保留。此操作无法撤销。
            </p>
            <label className="danger-confirm-field">
              <span>输入任务标题以确认</span>
              <input
                ref={deleteConfirmRef}
                spellCheck={false}
                value={deleteConfirmTitle}
                onChange={(event) => setDeleteConfirmTitle(event.target.value)}
                placeholder={task.title}
              />
            </label>
            <div className="danger-dialog-actions">
              <button
                type="button"
                className="mini-action danger-solid"
                disabled={deleting || deleteConfirmTitle !== task.title}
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
      {previewImage && <ImageLightbox image={previewImage} onClose={closePreview} />}
    </section>
  );
}
