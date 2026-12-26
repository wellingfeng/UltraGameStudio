import { Minus, Plus, RotateCcw } from 'lucide-react';
import { MAX_PREVIEW_ZOOM, MIN_PREVIEW_ZOOM, PREVIEW_ZOOM_STEP } from '@/lib/wheelZoom';

export const PREVIEW_FLOATING_BAR_CLASS =
  'absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-white/10 bg-neutral-900/65 px-2 py-1 text-xs text-white/90 shadow-xl backdrop-blur-md';

export default function PreviewZoomControls({ zoom, onZoom, floating = false }: { zoom: number; onZoom: (value: number) => void; floating?: boolean }) {
  const button = floating
    ? 'flex h-6 w-6 items-center justify-center rounded-full text-white/85 transition-colors hover:bg-white/15 hover:text-white disabled:opacity-35'
    : 'flex h-6 w-6 items-center justify-center rounded text-fg-dim hover:bg-panel-2 hover:text-fg disabled:opacity-40';
  const root = floating
    ? 'flex shrink-0 items-center gap-0.5 text-[11px] text-white/90'
    : 'flex shrink-0 items-center gap-1 text-xs text-fg-dim';
  return <div className={root} title="按住 Ctrl 并滚动鼠标滚轮缩放">
    <button type="button" className={button} aria-label="缩小预览" disabled={zoom <= MIN_PREVIEW_ZOOM} onClick={() => onZoom(zoom / PREVIEW_ZOOM_STEP)}><Minus size={13} /></button>
    <output aria-label="预览缩放比例" className="w-10 text-center tabular-nums">{Math.round(zoom * 100)}%</output>
    <button type="button" className={button} aria-label="放大预览" disabled={zoom >= MAX_PREVIEW_ZOOM} onClick={() => onZoom(zoom * PREVIEW_ZOOM_STEP)}><Plus size={13} /></button>
    <button type="button" className={button} aria-label="重置预览缩放" onClick={() => onZoom(1)}><RotateCcw size={12} /></button>
  </div>;
}
