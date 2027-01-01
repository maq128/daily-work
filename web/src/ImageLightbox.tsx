import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';

export interface PreviewImage {
  src: string;
  alt: string;
}

interface Props {
  image: PreviewImage;
  onClose: () => void;
}

interface ViewState {
  scale: number;
  x: number;
  y: number;
}

const MIN_SCALE = 0.5;
const MAX_SCALE = 5;

export function ImageLightbox({ image, onClose }: Props) {
  const [view, setView] = useState<ViewState>({ scale: 1, x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(null);

  useEffect(() => {
    setView({ scale: 1, x: 0, y: 0 });
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [image.src, onClose]);

  const zoomAt = (factor: number, centerX = 0, centerY = 0) => {
    setView((current) => {
      const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, current.scale * factor));
      const ratio = scale / current.scale;
      return {
        scale,
        x: centerX - (centerX - current.x) * ratio,
        y: centerY - (centerY - current.y) * ratio,
      };
    });
  };

  const reset = () => setView({ scale: 1, x: 0, y: 0 });

  const endDrag = (event: ReactPointerEvent<HTMLImageElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDragging(false);
    try { event.currentTarget.releasePointerCapture?.(event.pointerId); } catch { /* 已释放 */ }
  };

  return createPortal(
    <div className="image-lightbox" role="dialog" aria-modal="true" aria-label="图片预览" onClick={onClose}>
      <div className="lightbox-toolbar" onClick={(event) => event.stopPropagation()}>
        <button type="button" aria-label="缩小" onClick={() => zoomAt(0.8)}>−</button>
        <span className="lightbox-zoom" aria-label="当前缩放比例">{Math.round(view.scale * 100)}%</span>
        <button type="button" aria-label="放大" onClick={() => zoomAt(1.25)}>＋</button>
        <button type="button" onClick={reset}>重置</button>
        <button type="button" aria-label="关闭图片预览" onClick={onClose}>关闭</button>
      </div>
      <div
        className="lightbox-stage"
        onClick={onClose}
        onWheel={(event) => {
          event.preventDefault();
          const rect = event.currentTarget.getBoundingClientRect();
          const centerX = event.clientX - (rect.left + rect.width / 2);
          const centerY = event.clientY - (rect.top + rect.height / 2);
          zoomAt(event.deltaY < 0 ? 1.15 : 0.87, centerX, centerY);
        }}
      >
        <img
          className={`lightbox-image ${dragging ? 'dragging' : ''}`}
          src={image.src}
          alt={image.alt}
          draggable={false}
          style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => {
            event.stopPropagation();
            setView((current) => (current.scale > 1
              ? { scale: 1, x: 0, y: 0 }
              : { scale: 2, x: 0, y: 0 }));
          }}
          onPointerDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            dragRef.current = {
              pointerId: event.pointerId,
              startX: event.clientX,
              startY: event.clientY,
              originX: view.x,
              originY: view.y,
            };
            setDragging(true);
            try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* 测试环境 */ }
          }}
          onPointerMove={(event) => {
            const drag = dragRef.current;
            if (!drag || drag.pointerId !== event.pointerId) return;
            setView((current) => ({
              ...current,
              x: drag.originX + event.clientX - drag.startX,
              y: drag.originY + event.clientY - drag.startY,
            }));
          }}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        />
      </div>
    </div>,
    document.body,
  );
}
