import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { formatDateTime, formatFullDateTime, formatTime, isImageMedia, STATUS_LABEL, STATUS_ORDER } from './format';
import { ImageLightbox } from './ImageLightbox';
import type { PreviewImage } from './ImageLightbox';
import { TaskTagEditor } from './TaskTags';
import type { TaskTagDraft } from './TaskTags';
import type { MessageSnapshot, TaskDetail, TaskStatus } from './types';
import { useMessageHandoff } from './useMessageHandoff';

const statusDescription = (status: TaskStatus, hasWorkday: boolean) => {
  if (status === 'doing') {
    return hasWorkday
      ? '点击会将任务排入今天的工作日，并进入处理中'
      : '今天尚未开工，请先在工作日面板开工';
  }
  if (status === 'done') return '标记为已处理，并结束当前投入时段';
  if (status === 'hold') return '暂时搁置，并移除当前未结束时段';
  return '尚未开始处理；从处理中切回会结束当前未结束时段';
};

interface Props {
  task: TaskDetail | null;
  loading: boolean;
  actionBusy: string | null;
  hasWorkday: boolean;
  enteredToday: boolean;
  onUpdateTask: (id: string, payload: { title?: string; status?: TaskStatus; note?: string | null }) => Promise<boolean>;
  onSaveTaskTags: (id: string, tags: TaskTagDraft[]) => Promise<boolean>;
  onEnterToday: (id: string) => void;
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
  handoffHint,
}: {
  message: MessageSnapshot;
  onPreview: (image: PreviewImage) => void;
  onHandoff: (message: MessageSnapshot) => void;
  handoffHint?: string | null;
}) {
  const tooltipId = useId();
  return (
    <article className="message-card">
      <div className="message-meta">
        <div className="message-meta-main">
          <strong>{message.senderName || '未知发送人'}</strong>
          <span>{message.groupTitle || '未知群聊'}</span>
          <div className="handoff-tooltip-anchor">
            <button
              type="button"
              className="mini-action primary message-handoff-button"
              aria-describedby={tooltipId}
              onClick={() => onHandoff(message)}
            >
              复制定位词并打开原群
            </button>
            <div id={tooltipId} className="hover-tooltip" role="tooltip">
              {handoffHint ?? '复制定位词并在新窗口打开原群，进群后粘贴到搜索框查找原消息。'}
            </div>
          </div>
        </div>
        <div className="message-meta-right">
          {!message.sourceValid && <span className="invalid-badge">来源已失效 · 显示快照</span>}
          <time dateTime={message.msgTime ?? undefined}>{formatFullDateTime(message.msgTime)}</time>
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
  enteredToday,
  onUpdateTask,
  onSaveTaskTags,
  onEnterToday,
}: Props) {
  const [titleDraft, setTitleDraft] = useState('');
  const [noteDraft, setNoteDraft] = useState('');
  const [statusDraft, setStatusDraft] = useState<TaskStatus>('todo');
  const [previewImage, setPreviewImage] = useState<PreviewImage | null>(null);
  const statusTooltipPrefix = useId();
  const cancelTitleBlurRef = useRef(false);
  const cancelNoteBlurRef = useRef(false);
  const { handoffHint, handoffHintMessageId, manualKeyword, handoffMessage } = useMessageHandoff(task?.id);
  const closePreview = useCallback(() => setPreviewImage(null), []);

  useEffect(() => {
    setPreviewImage(null);
    if (task) {
      setTitleDraft(task.title);
      setNoteDraft(task.note ?? '');
    }
  }, [task?.id]);

  useEffect(() => {
    if (task) setStatusDraft(task.status);
  }, [task?.id, task?.status]);

  const updateBusy = Boolean(task && actionBusy === `update:${task.id}`);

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
    const ok = await onUpdateTask(task.id, { status: next });
    if (!ok) setStatusDraft(task.status);
  };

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
  return (
    <section className="panel detail-panel" aria-label="任务详情">
      <header className="detail-header">
        <div className="detail-title-block">
          <p className="eyebrow">任务详情</p>
          <div className="detail-title-row">
            <input
              className="inline-title-input"
              aria-label="任务标题"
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
            <TaskTagEditor
              taskId={task.id}
              selectedTags={task.tags}
              allTags={task.allTags}
              saving={actionBusy === `tags:${task.id}`}
              onSave={onSaveTaskTags}
            />
          </div>
          <span className="detail-id">{task.id}</span>
        </div>
        <div className="detail-summary">
          <div className="status-segmented" role="radiogroup" aria-label="任务状态">
            {STATUS_ORDER.map((status) => {
              const active = statusDraft === status;
              const disabled = active || (status === 'doing' && !hasWorkday) || updateBusy;
              const tooltipId = `${statusTooltipPrefix}-${status}`;
              return (
                <div
                  key={status}
                  className={`status-segment-wrap ${active ? 'active' : ''} ${disabled ? 'disabled' : ''}`}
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
                  <div id={tooltipId} className="status-tooltip" role="tooltip">
                    {statusDescription(status, hasWorkday)}
                  </div>
                </div>
              );
            })}
          </div>
          {!enteredToday && (
            <button
              type="button"
              className="mini-action primary"
              disabled={!hasWorkday || actionBusy === `enter:${task.id}`}
              title={hasWorkday ? '排入今天的工作日' : '请先在工作日面板点击「开工」'}
              onClick={() => onEnterToday(task.id)}
            >
              {actionBusy === `enter:${task.id}` ? '排入中…' : '排入今天'}
            </button>
          )}
        </div>
      </header>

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

          <section className="detail-section">
            <div className="section-heading-row">
              <h3>聊天记录快照</h3>
              <span>{task.messages.length} 条</span>
            </div>
            {task.messages.length === 0 ? (
              <p className="note-text empty">该任务尚未关联聊天消息。</p>
            ) : (
              <div className="message-list">
                {task.messages.map((message) => (
                  <MessageCard
                    key={message.id}
                    message={message}
                    onPreview={setPreviewImage}
                    onHandoff={(selected) => void handoffMessage(selected)}
                    handoffHint={handoffHintMessageId === message.openMessageId ? handoffHint : null}
                  />
                ))}
              </div>
            )}
          </section>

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
      {previewImage && <ImageLightbox image={previewImage} onClose={closePreview} />}
    </section>
  );
}
