import { useEffect, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';

const INITIAL_VIEW = { scale: 1, x: 0, y: 0 };

export default function ImagePreviewPane({
  src,
  alt,
  onDismiss,
  onLoadError,
  presentation = 'panel',
}: {
  src: string;
  alt: string;
  onDismiss?: () => void;
  onLoadError?: () => void;
  presentation?: 'panel' | 'lightbox';
}) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ id: number; x: number; y: number; startX: number; startY: number; outside: boolean; moved: boolean } | null>(null);
  const [view, setView] = useState(INITIAL_VIEW);
  const [dragging, setDragging] = useState(false);
  const lightbox = presentation === 'lightbox';

  useEffect(() => {
    setView(INITIAL_VIEW);
    dragRef.current = null;
    setDragging(false);
  }, [src]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const bounds = viewport.getBoundingClientRect();
      const x = event.clientX - bounds.left - bounds.width / 2;
      const y = event.clientY - bounds.top - bounds.height / 2;
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1);
      setView((previous) => {
        const scale = Math.min(16, Math.max(0.1, previous.scale * Math.exp(-delta * 0.002)));
        const ratio = scale / previous.scale;
        return { scale, x: x - (x - previous.x) * ratio, y: y - (y - previous.y) * ratio };
      });
    };
    // React delegates wheel events passively; a native listener can prevent page scrolling.
    viewport.addEventListener('wheel', onWheel, { passive: false });
    return () => viewport.removeEventListener('wheel', onWheel);
  }, []);

  const zoomBy = (factor: number) => {
    setView((previous) => ({
      ...previous,
      scale: Math.min(16, Math.max(0.1, previous.scale * factor)),
    }));
  };

  return (
    <div className={lightbox ? 'relative flex h-full min-h-0 w-full flex-1 flex-col bg-transparent' : 'flex min-h-0 flex-1 flex-col bg-bg'}>
      {!lightbox && (
        <div className="flex shrink-0 items-center gap-3 border-b border-border-soft px-3 py-1.5 text-[11px] text-fg-faint"
          onClick={(event) => { if (!(event.target as Element).closest('button')) onDismiss?.(); }}>
          <span>滚轮缩放 · 按住左键拖动{onDismiss && ' · 点击空白关闭'}</span>
          <output aria-label="图片缩放比例" className="ml-auto tabular-nums">{Math.round(view.scale * 100)}%</output>
          <button
            type="button"
            className="rounded px-2 py-1 hover:bg-border-soft hover:text-fg"
            onClick={() => setView(INITIAL_VIEW)}
            title="恢复初始大小和位置"
          >复位</button>
        </div>
      )}
      <div
        ref={viewportRef}
        className={lightbox
          ? 'ai-image-preview-viewport relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-transparent px-3 pb-14 pt-14'
          : 'ai-image-preview-viewport relative flex min-h-0 flex-1 items-center justify-center overflow-hidden'}
        style={{ cursor: dragging ? 'grabbing' : 'grab', touchAction: 'none', userSelect: 'none' }}
        onContextMenu={(event) => event.preventDefault()}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          dragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, outside: event.target === event.currentTarget, moved: false };
          setDragging(true);
        }}
        onPointerMove={(event) => {
          const drag = dragRef.current;
          if (!drag || drag.id !== event.pointerId) return;
          const dx = event.clientX - drag.x;
          const dy = event.clientY - drag.y;
          dragRef.current = { ...drag, x: event.clientX, y: event.clientY, moved: drag.moved || Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 4 };
          setView((previous) => ({ ...previous, x: previous.x + dx, y: previous.y + dy }));
        }}
        onPointerUp={(event) => {
          const drag = dragRef.current;
          if (!drag || drag.id !== event.pointerId) return;
          dragRef.current = null;
          setDragging(false);
          if (event.currentTarget.hasPointerCapture(event.pointerId)) {
            event.currentTarget.releasePointerCapture(event.pointerId);
          }
          if (drag.outside && !drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) <= 4) onDismiss?.();
        }}
        onPointerCancel={() => { dragRef.current = null; setDragging(false); }}
        onLostPointerCapture={() => { dragRef.current = null; setDragging(false); }}
      >
        <img
          src={src}
          alt={alt}
          draggable={false}
          onError={() => onLoadError?.()}
          className={lightbox
            ? 'ai-file-preview-image block shrink-0 object-contain shadow-2xl'
            : 'ai-file-preview-image block shrink-0 object-contain'}
          style={{
            maxWidth: lightbox ? '100%' : 'calc(100% - 32px)',
            maxHeight: lightbox ? '100%' : 'calc(100% - 32px)',
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
            transformOrigin: 'center',
          }}
        />
      </div>
      {lightbox && (
        <div
          title="滚轮缩放 · 按住左键拖动 · 点空白处关闭"
          className="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-0.5 rounded-full border border-white/10 bg-black/45 px-2 py-0.5 text-xs text-white/90 shadow-lg backdrop-blur-md"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            aria-label="缩小"
            title="缩小"
            className="flex h-6 w-6 items-center justify-center rounded-full hover:bg-white/10"
            onClick={() => zoomBy(1 / 1.25)}
          ><Minus size={13} /></button>
          <output aria-label="图片缩放比例" className="min-w-11 text-center tabular-nums">{Math.round(view.scale * 100)}%</output>
          <button
            type="button"
            aria-label="放大"
            title="放大"
            className="flex h-6 w-6 items-center justify-center rounded-full hover:bg-white/10"
            onClick={() => zoomBy(1.25)}
          ><Plus size={13} /></button>
          <button
            type="button"
            className="rounded-full px-2 py-1 hover:bg-white/10"
            onClick={() => setView(INITIAL_VIEW)}
            title="恢复初始大小和位置"
          >复位</button>
        </div>
      )}
    </div>
  );
}
