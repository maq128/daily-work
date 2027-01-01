import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import type { TaskTag } from './types';

export interface TaskTagDraft {
  id: string | null;
  name: string;
  selected: boolean;
}

const draftKey = (tag: TaskTagDraft) => tag.id ?? `new:${tag.name}`;

interface DragPreview {
  name: string;
  selected: boolean;
  unsaved: boolean;
  x: number;
  y: number;
  offsetX: number;
  offsetY: number;
}

export function TaskTagBadges({ tags, className = '' }: { tags: TaskTag[]; className?: string }) {
  if (tags.length === 0) return null;
  return (
    <span className={`task-tag-list ${className}`}>
      {tags.map((tag) => <span key={tag.id} className="task-tag">{tag.name}</span>)}
    </span>
  );
}

export function TaskTagEditor({
  taskId,
  selectedTags,
  allTags,
  saving,
  onSave,
  children,
}: {
  taskId: string;
  selectedTags: TaskTag[];
  allTags: TaskTag[];
  saving: boolean;
  onSave: (taskId: string, tags: TaskTagDraft[]) => Promise<boolean>;
  children: (parts: { display: ReactNode; editor: ReactNode }) => ReactNode;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<TaskTagDraft[]>([]);
  const [newTagName, setNewTagName] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const [dragPreview, setDragPreview] = useState<DragPreview | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TaskTagDraft | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const deleteConfirmRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const draftRef = useRef<TaskTagDraft[]>([]);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);
  draftRef.current = draft;

  useEffect(() => {
    dragCleanupRef.current?.();
    setEditing(false);
    setDraft([]);
    setNewTagName('');
    setInputError(null);
    setDraggingKey(null);
    setDragPreview(null);
    setDeleteTarget(null);
    setDeleteConfirm('');
  }, [taskId]);

  useEffect(() => () => dragCleanupRef.current?.(), []);

  useEffect(() => {
    if (deleteTarget) deleteConfirmRef.current?.focus();
  }, [deleteTarget]);

  const beginEditing = () => {
    if (editing || saving) return;
    const selectedIds = new Set(selectedTags.map((tag) => tag.id));
    const next = allTags.map((tag) => ({ ...tag, selected: selectedIds.has(tag.id) }));
    draftRef.current = next;
    setDraft(next);
    setNewTagName('');
    setInputError(null);
    setDraggingKey(null);
    setDragPreview(null);
    setEditing(true);
  };

  const cancelEditing = () => {
    if (saving) return;
    setEditing(false);
    draftRef.current = [];
    setDraft([]);
    setNewTagName('');
    setInputError(null);
    setDraggingKey(null);
    setDragPreview(null);
    setDeleteTarget(null);
    setDeleteConfirm('');
  };

  const addTag = () => {
    if (saving) return;
    const name = newTagName.trim();
    if (!name) {
      setInputError('请输入标签名称');
      return;
    }
    if (/\s/u.test(name)) {
      setInputError('标签不能包含空格');
      return;
    }
    if (draft.some((tag) => tag.name === name)) {
      setInputError('标签已存在');
      return;
    }
    setDraft((current) => [...current, { id: null, name, selected: true }]);
    setNewTagName('');
    setInputError(null);
  };

  const addTagOnEnter = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    addTag();
  };

  const toggleTag = (index: number) => {
    if (saving) return;
    setDraft((current) => current.map((tag, currentIndex) => (
      currentIndex === index ? { ...tag, selected: !tag.selected } : tag
    )));
  };

  const moveTag = (from: number, to: number) => {
    const current = draftRef.current;
    if (from === to || from < 0 || to < 0 || from >= current.length || to > current.length) return;
    const next = [...current];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    draftRef.current = next;
    setDraft(next);
  };

  const insertionIndexAtPoint = (clientX: number, clientY: number, draggedKey: string) => {
    const chips = Array.from(listRef.current?.querySelectorAll<HTMLElement>('.tag-editor-chip') ?? [])
      .filter((chip) => chip.dataset.tagKey !== draggedKey);
    let index = 0;
    for (const chip of chips) {
      const rect = chip.getBoundingClientRect();
      if (clientY < rect.top) break;
      if (clientY > rect.bottom) {
        index += 1;
        continue;
      }
      if (clientX > rect.left + rect.width / 2) index += 1;
      else break;
    }
    return index;
  };

  const startPointerDrag = (event: ReactPointerEvent<HTMLDivElement>, tag: TaskTagDraft) => {
    if (saving || (event.pointerType === 'mouse' && event.button !== 0)) return;
    if ((event.target as HTMLElement).closest('.tag-editor-delete')) return;
    dragCleanupRef.current?.();
    const chipRect = event.currentTarget.getBoundingClientRect();

    const session = {
      pointerId: event.pointerId,
      key: draftKey(tag),
      name: tag.name,
      selected: tag.selected,
      unsaved: tag.id === null,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: event.clientX - chipRect.left,
      offsetY: event.clientY - chipRect.top,
      moved: false,
    };
    const removeListeners = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
    };
    const cleanup = () => {
      removeListeners();
      document.body.classList.remove('tag-dragging');
      dragCleanupRef.current = null;
      setDraggingKey(null);
      setDragPreview(null);
    };
    const finishDrag = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== session.pointerId) return;
      if (session.moved) {
        suppressClickRef.current = true;
        window.setTimeout(() => { suppressClickRef.current = false; }, 0);
      }
      cleanup();
    };
    const handleMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== session.pointerId) return;
      if (!session.moved && Math.hypot(moveEvent.clientX - session.startX, moveEvent.clientY - session.startY) < 5) return;
      moveEvent.preventDefault();
      if (!session.moved) {
        session.moved = true;
        setDraggingKey(session.key);
        document.body.classList.add('tag-dragging');
      }
      setDragPreview({
        name: session.name,
        selected: session.selected,
        unsaved: session.unsaved,
        x: moveEvent.clientX,
        y: moveEvent.clientY,
        offsetX: session.offsetX,
        offsetY: session.offsetY,
      });
      const target = insertionIndexAtPoint(moveEvent.clientX, moveEvent.clientY, session.key);
      const from = draftRef.current.findIndex((item) => draftKey(item) === session.key);
      if (from >= 0 && target !== from) moveTag(from, target);
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', handleMove, { passive: false });
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
  };

  const openDelete = (tag: TaskTagDraft) => {
    if (saving) return;
    if (tag.id === null) {
      const key = draftKey(tag);
      setDraft((current) => current.filter((item) => draftKey(item) !== key));
      return;
    }
    setDeleteTarget(tag);
    setDeleteConfirm('');
  };

  const closeDelete = () => {
    setDeleteTarget(null);
    setDeleteConfirm('');
  };

  const confirmDelete = () => {
    if (!deleteTarget || deleteConfirm !== deleteTarget.name) return;
    const key = draftKey(deleteTarget);
    setDraft((current) => current.filter((tag) => draftKey(tag) !== key));
    closeDelete();
  };

  const save = async () => {
    if (saving) return;
    const saved = await onSave(taskId, draft);
    if (saved) {
      setEditing(false);
      draftRef.current = [];
      setDraft([]);
      setNewTagName('');
      setInputError(null);
      setDraggingKey(null);
      setDragPreview(null);
    }
  };

  const display = (
    <div className="task-tag-display">
      {selectedTags.length === 0 ? (
        <button type="button" className="task-tag task-tag-empty" aria-label="添加标签" onClick={beginEditing}>
          ＋
        </button>
      ) : selectedTags.map((tag) => (
        <button key={tag.id} type="button" className="task-tag task-tag-button" onClick={beginEditing}>
          {tag.name}
        </button>
      ))}
    </div>
  );

  const editor = editing ? (
    <>
      <div className="task-tag-editor" role="group" aria-label="编辑任务标签">
        <div
          ref={listRef}
          className="tag-editor-list"
          onClickCapture={(event) => {
            if (!suppressClickRef.current) return;
            event.preventDefault();
            event.stopPropagation();
            suppressClickRef.current = false;
          }}
        >
          {draft.map((tag, index) => (
            <div
              key={draftKey(tag)}
              data-tag-key={draftKey(tag)}
              className={`tag-editor-chip ${tag.id === null ? 'unsaved' : ''} ${tag.selected ? 'selected' : ''} ${draggingKey === draftKey(tag) ? 'dragging' : ''}`}
              onPointerDown={(event) => startPointerDrag(event, tag)}
            >
              <button
                type="button"
                className="tag-editor-toggle"
                aria-pressed={tag.selected}
                disabled={saving}
                onClick={() => toggleTag(index)}
              >
                {tag.name}
              </button>
              <button
                type="button"
                className="tag-editor-delete"
                aria-label={`删除标签 ${tag.name}`}
                disabled={saving}
                onClick={() => openDelete(tag)}
              >
                ×
              </button>
            </div>
          ))}
          <input
            className="tag-new-input"
            aria-label="新增标签"
            spellCheck={false}
            value={newTagName}
            disabled={saving}
            placeholder="新增标签，回车完成"
            onChange={(event) => {
              setNewTagName(event.target.value);
              if (inputError) setInputError(null);
            }}
            onKeyDown={addTagOnEnter}
          />
        </div>
        {inputError && <p className="tag-editor-error" role="alert">{inputError}</p>}
        <div className="tag-editor-footer">
          <span className="tag-editor-tip">拖拽调整顺序</span>
          <div className="tag-editor-actions">
            <button type="button" className="mini-action primary" disabled={saving} onClick={() => void save()}>
              {saving ? '保存中…' : '保存'}
            </button>
            <button type="button" className="mini-action" disabled={saving} onClick={cancelEditing}>
              取消
            </button>
          </div>
        </div>
      </div>

      {dragPreview && createPortal(
        <div
          aria-hidden="true"
          className={`tag-editor-chip tag-drag-preview ${dragPreview.unsaved ? 'unsaved' : ''} ${dragPreview.selected ? 'selected' : ''}`}
          style={{
            left: dragPreview.x - dragPreview.offsetX,
            top: dragPreview.y - dragPreview.offsetY,
          }}
        >
          {dragPreview.name}
        </div>,
        document.body,
      )}

      {deleteTarget && (
        <div
          className="modal-backdrop"
          onMouseDown={(event) => { if (event.target === event.currentTarget) closeDelete(); }}
          onKeyDown={(event) => { if (event.key === 'Escape') closeDelete(); }}
        >
          <section
            className="danger-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-tag-title"
            aria-describedby="delete-tag-description"
          >
            <p className="eyebrow">危险操作</p>
            <h2 id="delete-tag-title">删除标签？</h2>
            <p id="delete-tag-description">
              标签 <strong>{deleteTarget.name}</strong> 将从所有任务中移除，点击“保存”后生效且无法撤销。
            </p>
            <label className="danger-confirm-field">
              <span>输入标签名称以确认</span>
              <input
                ref={deleteConfirmRef}
                spellCheck={false}
                value={deleteConfirm}
                onChange={(event) => setDeleteConfirm(event.target.value)}
                placeholder={deleteTarget.name}
              />
            </label>
            <div className="danger-dialog-actions">
              <button
                type="button"
                className="mini-action danger-solid"
                disabled={deleteConfirm !== deleteTarget.name}
                onClick={confirmDelete}
              >
                确认删除
              </button>
              <button type="button" className="mini-action" onClick={closeDelete}>
                取消
              </button>
            </div>
          </section>
        </div>
      )}
    </>
  ) : null;

  return (
    <>
      {children({ display, editor })}
    </>
  );
}
