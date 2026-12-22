import { formatDateTime, formatFullDateTime, isImageMedia, STATUS_LABEL } from './format';
import type { MessageSnapshot, TaskDetail } from './types';

interface Props {
  task: TaskDetail | null;
  loading: boolean;
}

function MediaView({ message }: { message: MessageSnapshot }) {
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
          <a key={media.key} className="media-image-link" href={url} target="_blank" rel="noreferrer">
            <img src={url} alt={`消息附件 ${index + 1}`} />
          </a>
        ) : (
          <a key={media.key} className="media-file-link" href={url} target="_blank" rel="noreferrer">
            打开附件 {index + 1}
          </a>
        );
      })}
    </div>
  );
}

function MessageCard({ message }: { message: MessageSnapshot }) {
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
      <MediaView message={message} />
      {message.keyword && (
        <div className="message-keyword">
          <span>定位词</span>
          <code>{message.keyword}</code>
        </div>
      )}
    </article>
  );
}

export function TaskDetailPanel({ task, loading }: Props) {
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
          <p className="eyebrow">C · 任务详情</p>
          <h2>{task.title}</h2>
          <span className="detail-id">{task.id}</span>
        </div>
        <div className="detail-summary">
          <span className={`status-pill status-${task.status}`}>{STATUS_LABEL[task.status]}</span>
          <span className="source-pill">{task.source === 'manual' ? '手动任务' : '收藏转入'}</span>
          {task.favoriteCleared && <span className="source-pill">收藏已清理</span>}
        </div>
      </header>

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
            {task.messages.length === 0 ? (
              <p className="note-text empty">该任务尚未关联聊天消息。</p>
            ) : (
              <div className="message-list">
                {task.messages.map((message) => <MessageCard key={message.id} message={message} />)}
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
    </section>
  );
}
