import { useCallback, useEffect, useState } from 'react';
import { copyText, navigateExternalWindow, prepareExternalWindow } from './clipboard';
import { formatDateTime, formatFullDateTime, isImageMedia, STATUS_LABEL } from './format';
import { ImageLightbox } from './ImageLightbox';
import type { PreviewImage } from './ImageLightbox';
import type { MessageSnapshot, QueueItem, TaskDetail, TaskStatus } from './types';

interface Props {
  task: TaskDetail | null;
  loading: boolean;
  actionBusy: string | null;
  hasWorkday: boolean;
  linkableMessages: QueueItem[];
  onUpdateTask: (id: string, payload: { title?: string; status?: TaskStatus; note?: string | null }) => Promise<boolean>;
  onUpdateMessage: (
    taskId: string,
    messageId: string,
    payload: { keywordOverride?: string | null; primary?: boolean },
  ) => Promise<boolean>;
  onAttachMessage: (taskId: string, messageId: string) => Promise<boolean>;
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
  taskId,
  message,
  actionBusy,
  onUpdateMessage,
  onPreview,
}: {
  taskId: string;
  message: MessageSnapshot;
  actionBusy: string | null;
  onUpdateMessage: Props['onUpdateMessage'];
  onPreview: (image: PreviewImage) => void;
}) {
  const [keywordEditing, setKeywordEditing] = useState(false);
  const [keywordValue, setKeywordValue] = useState(message.keyword ?? '');
  const messageBusy = actionBusy === `message:${message.openMessageId}`;

  useEffect(() => {
    setKeywordValue(message.keyword ?? '');
  }, [message.keyword]);

  return (
    <article className={`message-card ${message.primary ? 'primary' : ''}`}>
      <div className="message-meta">
        <div>
          <strong>{message.senderName || '未知发送人'}</strong>
          <span>{message.groupTitle || '未知群聊'}</span>
        </div>
        <div className="message-meta-right">
          {message.primary && <span className="primary-badge">主引用</span>}
          {!message.sourceValid && <span className="invalid-badge">来源已失效 · 显示快照</span>}
          <time dateTime={message.msgTime ?? undefined}>{formatFullDateTime(message.msgTime)}</time>
        </div>
      </div>
      <p className="message-text">{message.text || '该消息没有文本快照。'}</p>
      <MediaView message={message} onPreview={onPreview} />
      {message.keyword && (
        <div className="message-keyword">
          <span>定位词</span>
          <code>{message.keyword}</code>
        </div>
      )}
      <div className="message-actions">
        <button type="button" className="mini-action" onClick={() => setKeywordEditing((value) => !value)}>
          {keywordEditing ? '收起定位词' : '修改定位词'}
        </button>
        {!message.primary && (
          <button
            type="button"
            className="mini-action"
            disabled={messageBusy}
            onClick={() => void onUpdateMessage(taskId, message.openMessageId, { primary: true })}
          >
            {messageBusy ? '切换中…' : '设为主引用'}
          </button>
        )}
      </div>
      {keywordEditing && (
        <form
          className="keyword-edit-form"
          aria-label="修改定位词"
          onSubmit={(event) => {
            event.preventDefault();
            void onUpdateMessage(taskId, message.openMessageId, {
              keywordOverride: keywordValue.trim() || null,
            }).then((ok) => { if (ok) setKeywordEditing(false); });
          }}
        >
          <input
            aria-label="任务定位词"
            value={keywordValue}
            maxLength={60}
            onChange={(event) => setKeywordValue(event.target.value)}
            placeholder="留空恢复自动定位词"
          />
          <button type="submit" className="mini-action primary" disabled={messageBusy}>
            {messageBusy ? '保存中…' : '保存定位词'}
          </button>
          <button type="button" className="mini-action" onClick={() => setKeywordEditing(false)}>取消</button>
        </form>
      )}
    </article>
  );
}

export function TaskDetailPanel({
  task,
  loading,
  actionBusy,
  hasWorkday,
  linkableMessages,
  onUpdateTask,
  onUpdateMessage,
  onAttachMessage,
  onEnterToday,
}: Props) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [status, setStatus] = useState<TaskStatus>('todo');
  const [attachMessageId, setAttachMessageId] = useState('');
  const [previewImage, setPreviewImage] = useState<PreviewImage | null>(null);
  const [handoffHint, setHandoffHint] = useState<string | null>(null);
  const [manualKeyword, setManualKeyword] = useState<string | null>(null);
  const primaryMessage = task?.messages.find((message) => message.primary) ?? null;
  const primaryKeyword = primaryMessage?.keyword?.trim() || '';
  const closePreview = useCallback(() => setPreviewImage(null), []);

  useEffect(() => {
    setPreviewImage(null);
    setHandoffHint(null);
    setManualKeyword(null);
    if (!task) {
      setEditing(false);
      return;
    }
    setTitle(task.title);
    setNote(task.note ?? '');
    setStatus(task.status);
    setEditing(false);
    setAttachMessageId('');
  }, [task?.id, task?.updatedAt]);

  const handleHandoff = async () => {
    if (!primaryMessage) return;
    if (!primaryKeyword) {
      const opened = navigateExternalWindow(primaryMessage.openMessageId);
      setManualKeyword(null);
      setHandoffHint(opened
        ? '该消息没有定位词，已在新窗口打开原群入口；交接窗口会自动关闭，进群后可按发送人 + 日期查找。'
        : '浏览器阻止了新窗口，请允许弹出窗口后重试。');
      return;
    }
    const handoffWindow = prepareExternalWindow();
    const copied = await copyText(primaryKeyword);
    if (!copied) {
      try { handoffWindow?.close(); } catch { /* 窗口可能已被浏览器关闭 */ }
      setManualKeyword(primaryKeyword);
      setHandoffHint('自动复制失败，请手动复制下面的定位词。');
      return;
    }
    setManualKeyword(null);
    const opened = navigateExternalWindow(primaryMessage.openMessageId, handoffWindow);
    setHandoffHint(opened
      ? '定位词已复制，已在新窗口打开原群入口；交接窗口会自动关闭，原应用页面保持不变。'
      : '定位词已复制，但浏览器阻止了新窗口。请允许弹出窗口后重试。');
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
          <h2>{task.title}</h2>
          <span className="detail-id">{task.id}</span>
        </div>
        <div className="detail-summary">
          {primaryMessage && (
            <button
              type="button"
              className="mini-action primary handoff-button"
              onClick={() => void handleHandoff()}
            >
              复制定位词并打开原群
            </button>
          )}
          <span className={`status-pill status-${task.status}`}>{STATUS_LABEL[task.status]}</span>
          <span className="source-pill">{task.source === 'manual' ? '手动任务' : '收藏转入'}</span>
          {task.favoriteCleared && <span className="source-pill">收藏已清理</span>}
          <button
            type="button"
            className="mini-action primary"
            disabled={!hasWorkday || actionBusy === `enter:${task.id}`}
            title={hasWorkday ? '排入今天的工作日' : '请先在工作日面板点击「开工」'}
            onClick={() => onEnterToday(task.id)}
          >
            {actionBusy === `enter:${task.id}` ? '排入中…' : '排入今天'}
          </button>
          <button type="button" className="mini-action" onClick={() => setEditing((value) => !value)}>
            {editing ? '收起编辑' : '编辑'}
          </button>
        </div>
      </header>

      {handoffHint && <p className="copy-hint handoff-hint" role="status">{handoffHint}</p>}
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

      {editing && (
        <form
          className="task-edit-form"
          aria-label="编辑任务"
          onSubmit={(event) => {
            event.preventDefault();
            if (!title.trim()) return;
            void onUpdateTask(task.id, {
              title: title.trim(),
              note: note.trim() ? note : null,
              ...(status !== task.status ? { status } : {}),
            }).then((ok) => { if (ok) setEditing(false); });
          }}
        >
          <label className="edit-title-field">
            <span>标题</span>
            <input value={title} onChange={(event) => setTitle(event.target.value)} required />
          </label>
          <label>
            <span>状态</span>
            <select value={status} onChange={(event) => setStatus(event.target.value as TaskStatus)}>
              <option value="todo">待处理</option>
              <option value="doing" disabled>处理中（由排入工作日产生）</option>
              <option value="done">已处理</option>
              <option value="hold">搁置</option>
            </select>
          </label>
          <label className="edit-note-field">
            <span>备注</span>
            <textarea value={note} rows={2} onChange={(event) => setNote(event.target.value)} placeholder="补充上下文或后续动作" />
          </label>
          <div className="edit-actions">
            <button type="submit" className="mini-action primary" disabled={actionBusy === `update:${task.id}`}>
              {actionBusy === `update:${task.id}` ? '保存中…' : '保存'}
            </button>
            <button type="button" className="mini-action" onClick={() => setEditing(false)}>取消</button>
          </div>
        </form>
      )}

      <div className="detail-content">
        <div className="detail-main">
          <section className="detail-section">
            <h3>备注</h3>
            <p className={task.note ? 'note-text' : 'note-text empty'}>{task.note || '暂无备注。'}</p>
          </section>

          <section className="detail-section">
            <div className="section-heading-row">
              <h3>聊天记录快照</h3>
              <span>{task.messages.length} 条</span>
            </div>
            {linkableMessages.length > 0 && (
              <div className="attach-message-box">
                <select
                  aria-label="选择要关联的收藏消息"
                  value={attachMessageId}
                  onChange={(event) => setAttachMessageId(event.target.value)}
                >
                  <option value="">选择待归类收藏…</option>
                  {linkableMessages.map((item) => (
                    <option key={item.openMessageId} value={item.openMessageId}>
                      {item.groupTitle || '未知群聊'} · {item.suggestion || item.text || '无文本'}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="mini-action"
                  disabled={!attachMessageId || actionBusy === `attach:${task.id}`}
                  onClick={() => {
                    void onAttachMessage(task.id, attachMessageId).then((ok) => { if (ok) setAttachMessageId(''); });
                  }}
                >
                  {actionBusy === `attach:${task.id}` ? '关联中…' : '关联到任务'}
                </button>
              </div>
            )}
            {task.messages.length === 0 ? (
              <p className="note-text empty">该任务尚未关联聊天消息。</p>
            ) : (
              <div className="message-list">
                {task.messages.map((message) => (
                  <MessageCard
                    key={message.id}
                    taskId={task.id}
                    message={message}
                    actionBusy={actionBusy}
                    onUpdateMessage={onUpdateMessage}
                    onPreview={setPreviewImage}
                  />
                ))}
              </div>
            )}
          </section>

          <section className="detail-section">
            <div className="section-heading-row">
              <h3>投入时段</h3>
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
                    <span className="session-arrow">→</span>
                    <time>{session.endAt ? formatDateTime(session.endAt) : '进行中'}</time>
                    {session.zeroLength && <span className="session-tag">零长完成</span>}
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
              <h3>状态历史</h3>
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
