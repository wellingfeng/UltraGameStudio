import { useEffect, useLayoutEffect, useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import { createPortal } from 'react-dom';
import { Equal, LayoutGrid } from 'lucide-react';
import { setBrowserOverlayOpen } from '@/lib/browserOverlay';
import { splitTranslator, type SplitI18nKey } from '@/lib/splitI18n';
import { useSplitLayoutBridge } from '@/lib/splitLayoutBridge';
import {
  SPLIT_LAYOUT_MODES,
  getSplitLayoutModeSpec,
  type SplitLayoutMode,
  type SplitPreset,
} from '@/store/splitLayout';
import { useStore } from '@/store/useStore';
import type { SplitTranslate } from './SplitSurfaces';

export const LAYOUT_MODE_LABEL_KEY: Record<SplitLayoutMode, SplitI18nKey> = {
  focus: 'modeFocus',
  'grid-2x1': 'mode2x1',
  'grid-1x2': 'mode1x2',
  'grid-3x1': 'mode3x1',
  'layout-1-2': 'mode1Plus2',
  'layout-2-1': 'mode2Plus1',
  'layout-1-over-2': 'mode1Over2',
  'layout-2-over-1': 'mode2Over1',
  'grid-2x2': 'mode2x2',
};

export const LAYOUT_MODE_KEYWORDS: Record<SplitLayoutMode, string> = {
  focus: '1x1 1X1 focus single 单屏 专注',
  'grid-2x1': '2x1 2X1 pair columns 左右 双栏 两列',
  'grid-1x2': '1x2 1X2 rows stack 上下 双屏 两行',
  'grid-3x1': '3x1 3X1 three columns 三列 三屏 并排',
  'layout-1-2': '1+2 left main right two 左一右二 主左 从右 三屏',
  'layout-2-1': '2+1 left two right main 左二右一 左双 右主 三屏',
  'layout-1-over-2': '1/2 top main bottom two 上一下二 上一 下二 三屏',
  'layout-2-over-1': '2/1 top two bottom main 上二下一 上二 下一 三屏',
  'grid-2x2': '2x2 2X2 grid four quad 四宫格 四屏 网格',
};

export function SplitLayoutGlyph({
  mode,
  width = 36,
  height = 24,
  activeSlot = null,
}: {
  mode: SplitLayoutMode;
  width?: number;
  height?: number;
  activeSlot?: number | null;
}) {
  const spec = getSplitLayoutModeSpec(mode);
  const gap = 4.5;
  const pad = 2;
  const innerW = 100 - pad * 2;
  const innerH = 100 - pad * 2;
  return (
    <svg
      className="ugs-split-layout-glyph"
      width={width}
      height={height}
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {spec.slots.map((slot, index) => {
        const x = pad + (slot.x / 100) * innerW + gap / 2;
        const y = pad + (slot.y / 100) * innerH + gap / 2;
        const w = Math.max(4, (slot.w / 100) * innerW - gap);
        const h = Math.max(4, (slot.h / 100) * innerH - gap);
        return (
          <rect
            key={index}
            x={x}
            y={y}
            width={w}
            height={h}
            rx={6}
            ry={6}
            className={activeSlot === index ? 'ugs-split-glyph-slot is-active' : 'ugs-split-glyph-slot'}
          />
        );
      })}
    </svg>
  );
}

export function SplitLayoutPopover({
  open,
  anchorEl,
  currentPreset,
  leafCount,
  isDefaultSingle,
  t,
  onSelect,
  onEqualize,
  onClose,
}: {
  open: boolean;
  anchorEl: HTMLElement | null;
  currentPreset: SplitPreset | null;
  leafCount: number;
  isDefaultSingle: boolean;
  t: SplitTranslate;
  onSelect: (mode: SplitLayoutMode) => void;
  onEqualize: () => void;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const [coords, setCoords] = useState<{ top: number; left: number }>({ top: 44, left: 12 });

  useEffect(() => {
    if (!open) return;
    setBrowserOverlayOpen('split-layout-picker', true);
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target) || anchorEl?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      setBrowserOverlayOpen('split-layout-picker', false);
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [anchorEl, onClose, open]);

  useLayoutEffect(() => {
    if (!open || !anchorEl) return;
    const updatePosition = () => {
      const rect = anchorEl.getBoundingClientRect();
      const panelWidth = panelRef.current?.offsetWidth || 312;
      const panelHeight = panelRef.current?.offsetHeight || 290;
      const vw = window.innerWidth || 1440;
      const vh = window.innerHeight || 900;
      const left = Math.max(8, Math.min(rect.right - panelWidth, vw - panelWidth - 8));
      const belowTop = rect.bottom + 6;
      const top = belowTop + panelHeight > vh - 8
        ? Math.max(8, rect.top - panelHeight - 6)
        : Math.max(8, belowTop);
      setCoords({ top: Math.round(top), left: Math.round(left) });
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    return () => window.removeEventListener('resize', updatePosition);
  }, [anchorEl, open]);

  if (!open || typeof document === 'undefined') return null;

  const activeMode: SplitLayoutMode | null = isDefaultSingle
    ? 'focus'
    : SPLIT_LAYOUT_MODES.some((item) => item.id === currentPreset)
      ? (currentPreset as SplitLayoutMode)
      : null;

  return createPortal(
    <div
      ref={panelRef}
      className="ugs-split-layout-popover"
      data-testid="split-layout-popover"
      role="dialog"
      aria-label={t('layoutPickerTitle')}
      style={{ top: `${coords.top}px`, left: `${coords.left}px` }}
    >
      <div className="ugs-split-layout-popover-head">
        <strong>{t('layoutPickerTitle')}</strong>
        {leafCount > 1 && (
          <button
            type="button"
            className="ugs-split-layout-equalize"
            onClick={() => {
              onEqualize();
              onClose();
            }}
            title={t('equalizeTip')}
          >
            <Equal size={12} aria-hidden="true" />
            <span>{t('equalize')}</span>
          </button>
        )}
      </div>
      <div className="ugs-split-layout-grid" role="menu" aria-label={t('layoutPickerTitle')}>
        {SPLIT_LAYOUT_MODES.map((spec) => {
          const selected = activeMode === spec.id;
          const label = t(LAYOUT_MODE_LABEL_KEY[spec.id]);
          return (
            <button
              key={spec.id}
              type="button"
              role="menuitemradio"
              aria-checked={selected}
              data-layout-mode={spec.id}
              data-active={selected ? 'true' : undefined}
              className="ugs-split-layout-option"
              title={label}
              onClick={() => {
                onSelect(spec.id);
                onClose();
              }}
            >
              <SplitLayoutGlyph mode={spec.id} width={44} height={28} />
              <span className="ugs-split-layout-option-code">{spec.code}</span>
              <span className="ugs-split-layout-option-name">{label.replace(`${spec.code} `, '')}</span>
            </button>
          );
        })}
      </div>
      <div className="ugs-split-layout-popover-foot">{t('layoutPickerHint')}</div>
    </div>,
    document.body,
  );
}

/**
 * Single compact icon-only button for the existing titlebar right-side action cluster.
 * Keeps zero extra top toolbar row while letting users switch between 1×1, 2×1, 1×2,
 * 3×1, 1+2, 2+1, 1/2, 2/1 and 2×2 in one click.
 */
export function SplitLayoutButton() {
  const locale = useStore((state) => state.locale);
  const t = splitTranslator(locale);
  const { currentPreset, leafCount, isDefaultSingle, selectMode, equalize } = useSplitLayoutBridge();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  if (!selectMode || !equalize) return null;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        data-testid="split-layout-trigger"
        data-split-active={!isDefaultSingle ? 'true' : undefined}
        aria-label={t('layoutPickerTitle')}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={t('layoutPickerTip')}
        data-file-preview-ignore-outside-pointer="true"
        onClick={() => setOpen((current) => !current)}
      >
        <LayoutGrid size={14} aria-hidden="true" />
      </button>
      <SplitLayoutPopover
        open={open}
        anchorEl={buttonRef.current}
        currentPreset={currentPreset}
        leafCount={leafCount}
        isDefaultSingle={isDefaultSingle}
        t={t}
        onSelect={selectMode}
        onEqualize={equalize}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

export interface SnapDropHint {
  mode: SplitLayoutMode;
  slotIndex: number;
}

const SNAP_DOCK_MODES = SPLIT_LAYOUT_MODES.filter((spec) => spec.snapDock);

/**
 * Translucent floating Snap Layout bar that ONLY appears while dragging a sidebar
 * session or pane tab. Drop directly into any mini-slot to form 2×1, 1×2, 3×1,
 * 1+2, 2+1, 1/2, 2/1 or 2×2 in a single gesture.
 */
export function SplitSnapDock({
  activeHint,
  t,
  onSlotDragOver,
  onSlotDrop,
}: {
  activeHint: SnapDropHint | null;
  t: SplitTranslate;
  onSlotDragOver: (event: ReactDragEvent<HTMLDivElement>, mode: SplitLayoutMode, slotIndex: number) => void;
  onSlotDrop: (event: ReactDragEvent<HTMLDivElement>, mode: SplitLayoutMode, slotIndex: number) => void;
}) {
  return (
    <div
      className="ugs-split-snap-dock"
      data-testid="split-snap-dock"
      aria-label={t('snapDockTitle')}
    >
      <div className="ugs-split-snap-dock-label">{t('snapDockTitle')}</div>
      <div className="ugs-split-snap-dock-grid">
        {SNAP_DOCK_MODES.map((spec) => {
          const isModeActive = activeHint?.mode === spec.id;
          return (
            <div
              key={spec.id}
              className="ugs-split-snap-card"
              data-snap-card={spec.id}
              data-active={isModeActive ? 'true' : undefined}
              title={t(LAYOUT_MODE_LABEL_KEY[spec.id])}
            >
              <div className="ugs-split-snap-mini">
                {spec.slots.map((slot, slotIndex) => {
                  const slotActive = isModeActive && activeHint?.slotIndex === slotIndex;
                  return (
                    <div
                      key={slotIndex}
                      className="ugs-split-snap-slot"
                      data-snap-mode={spec.id}
                      data-snap-slot={slotIndex}
                      data-active={slotActive ? 'true' : undefined}
                      style={{
                        left: `${slot.x}%`,
                        top: `${slot.y}%`,
                        width: `${slot.w}%`,
                        height: `${slot.h}%`,
                      }}
                      onDragOver={(event) => onSlotDragOver(event, spec.id, slotIndex)}
                      onDrop={(event) => onSlotDrop(event, spec.id, slotIndex)}
                    >
                      <span className="ugs-split-snap-slot-box" />
                    </div>
                  );
                })}
              </div>
              <span className="ugs-split-snap-code">{spec.code}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
