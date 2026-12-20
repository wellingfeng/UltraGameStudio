import { useEffect, useRef, useState } from 'react';
import type { MessageGenerationKind } from '@/store/types';
import { useStore } from '@/store/useStore';
import './GenerationWaveCard.css';

export interface GenerationWaveCardProps {
  kind: MessageGenerationKind;
  phase?: string;
  startedAt?: number;
  className?: string;
  /** Hide the bottom-left status pill (useful for pure-visual previews). */
  hideBadge?: boolean;
}

const KIND_LABELS_ZH: Record<MessageGenerationKind, string> = {
  image: '正在生成图片…',
  video: '正在生成视频…',
  threeD: '正在生成 3D 模型…',
  sprite: '正在生成精灵图 / GIF…',
  animation: '正在生成动画…',
  worldModel: '正在生成世界场景…',
  music: '正在生成音乐…',
  speech: '正在生成语音…',
  meshSearch: '正在检索 3D 资产…',
};

const KIND_LABELS_EN: Record<MessageGenerationKind, string> = {
  image: 'Generating image…',
  video: 'Generating video…',
  threeD: 'Generating 3D model…',
  sprite: 'Generating sprite / GIF…',
  animation: 'Generating animation…',
  worldModel: 'Generating world scene…',
  music: 'Generating music…',
  speech: 'Generating speech…',
  meshSearch: 'Searching 3D assets…',
};

/**
 * Chromatic subpixel palette matching Ask Gemini's RGB halftone wave:
 * coral-red, mint-green, blue-violet, and warm crest highlights.
 */
const SUBPIXEL_COLORS: readonly [number, number, number][] = [
  [255, 88, 92],   // coral red
  [72, 232, 138],  // mint green
  [104, 128, 255], // periwinkle blue
];

function formatElapsedCompact(startedAt: number, now: number): string {
  const sec = Math.max(0, Math.floor((now - startedAt) / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `${s}s`;
}

/**
 * Render one frame of the undulating RGB halftone dot-matrix wave onto `ctx`.
 * Exposed as a pure helper so visual previews / tests can drive specific phases.
 */
export function drawGenerationWaveFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  timeSec: number,
): void {
  if (width <= 0 || height <= 0) return;

  // Deep matte charcoal base.
  ctx.fillStyle = '#111216';
  ctx.fillRect(0, 0, width, height);

  const minDim = Math.min(width, height);
  // Dense subpixel grid matching Ask Gemini's velvety halftone texture.
  const spacing = Math.max(4.6, Math.min(6.4, minDim / 56));
  const cols = Math.ceil(width / spacing) + 10;
  const rows = Math.ceil(height / spacing) + 10;
  const offsetX = -5 * spacing;
  const offsetY = -5 * spacing;

  // Slow diagonal light sweep oscillating back and forth across the tile.
  const sweepPhase = timeSec * 0.52;
  const sweepPos = Math.sin(sweepPhase) * 0.54;
  const dirAngle = -0.68 + Math.sin(timeSec * 0.22) * 0.24;
  const cosA = Math.cos(dirAngle);
  const sinA = Math.sin(dirAngle);

  // Velvety ambient haze beneath the lit wave band.
  const cx = width * (0.5 + cosA * sweepPos * 0.58);
  const cy = height * (0.5 + sinA * sweepPos * 0.58);
  const glow = ctx.createRadialGradient(
    cx,
    cy,
    minDim * 0.06,
    cx,
    cy,
    Math.max(width, height) * 0.85,
  );
  glow.addColorStop(0, 'rgba(138, 144, 178, 0.28)');
  glow.addColorStop(0.5, 'rgba(84, 92, 120, 0.12)');
  glow.addColorStop(1, 'rgba(17, 18, 22, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  const baseRadius = spacing * 0.27;
  const warpAmp = spacing * 2.4;

  for (let r = 0; r < rows; r += 1) {
    const baseY = offsetY + r * spacing;
    const ny = (baseY - height * 0.5) / minDim;

    for (let c = 0; c < cols; c += 1) {
      const baseX = offsetX + c * spacing;
      const nx = (baseX - width * 0.5) / minDim;

      // Smooth 3D cloth/ripple wave displacement creating curved dot ridges.
      const w1 = Math.sin(nx * 4.6 + ny * 2.9 + timeSec * 1.05);
      const w2 = Math.cos(nx * 3.1 - ny * 4.4 + timeSec * 0.8);
      const w3 = Math.sin((nx * nx + ny * ny) * 4.2 - timeSec * 0.85);

      const dx = (w1 * 0.55 + w2 * 0.45) * warpAmp;
      const dy = (w2 * 0.52 + w3 * 0.48) * warpAmp;

      const x = baseX + dx;
      const y = baseY + dy;

      if (x < -spacing || x > width + spacing || y < -spacing || y > height + spacing) {
        continue;
      }

      // Soft edge fade so the dot matrix dissolves cleanly into the rounded border.
      const ex = Math.min(x, width - x) / (minDim * 0.16);
      const ey = Math.min(y, height - y) / (minDim * 0.16);
      const edgeFade = Math.max(0, Math.min(1, ex)) * Math.max(0, Math.min(1, ey));
      if (edgeFade <= 0.02) continue;

      // Broad soft diagonal light band sweeping across the warped surface.
      const diag = nx * cosA + ny * sinA;
      const distToBand = diag - sweepPos + (w1 * 0.14 + w2 * 0.09);
      const band = Math.exp(-(distToBand * distToBand) / 0.28);

      // Wave ridge specular sheen gives the silky iridescent crest.
      const crest = Math.max(0, 0.5 + 0.5 * (w1 * 0.45 + w3 * 0.55));
      const crestBoost = Math.pow(crest, 2.0) * 0.34;

      const intensity = Math.min(1, band * (0.76 + crestBoost) + 0.02);
      const alpha = intensity * edgeFade * 0.94;
      if (alpha < 0.03) continue;

      // Subpixel RGB triad pattern with gentle diagonal chromatic drift.
      const triadIdx = (c + r * 2) % 3;
      const [baseR, baseG, baseB] = SUBPIXEL_COLORS[triadIdx];

      // Subtle warm-pearlescent tint on wave crests instead of harsh clipping.
      const highlight = Math.max(0, band * crestBoost * 1.15);
      const rr = Math.min(255, Math.round(baseR + (242 - baseR) * highlight));
      const gg = Math.min(255, Math.round(baseG + (236 - baseG) * highlight));
      const bb = Math.min(255, Math.round(baseB + (214 - baseB) * highlight));

      const radius = baseRadius * (0.74 + band * 0.36 + crestBoost * 0.18);

      ctx.fillStyle = `rgba(${rr}, ${gg}, ${bb}, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

export default function GenerationWaveCard({
  kind,
  phase,
  startedAt,
  className = '',
  hideBadge = false,
}: GenerationWaveCardProps) {
  const locale = useStore((s) => s.locale);
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [canvasSupported, setCanvasSupported] = useState(true);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!startedAt || hideBadge) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt, hideBadge]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d', { alpha: false });
    } catch {
      ctx = null;
    }
    if (!ctx) {
      setCanvasSupported(false);
      return;
    }
    setCanvasSupported(true);

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let logicalW = 0;
    let logicalH = 0;

    const resize = () => {
      const rect = container.getBoundingClientRect();
      logicalW = Math.max(1, Math.round(rect.width || 300));
      logicalH = Math.max(1, Math.round(rect.height || 300));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(logicalW * dpr);
      canvas.height = Math.round(logicalH * dpr);
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(resize);
      ro.observe(container);
    }

    const startPerf = performance.now();
    // Start at a flattering angle similar to the first reference frame.
    const baseTimeOffset = 0.65;
    let rafId = 0;
    let active = true;

    const renderFrame = (perfNow: number) => {
      if (!active || !ctx) return;
      const t = baseTimeOffset + (perfNow - startPerf) / 1000;
      drawGenerationWaveFrame(ctx, logicalW, logicalH, t);
      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    renderFrame(startPerf);

    return () => {
      active = false;
      if (rafId) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
    };
  }, []);

  const labels = locale.startsWith('zh') ? KIND_LABELS_ZH : KIND_LABELS_EN;
  const displayLabel = phase?.trim() || labels[kind] || labels.image;

  return (
    <div
      ref={containerRef}
      className={`ugs-gen-wave ugs-gen-wave--${kind} ${className}`.trim()}
      role="status"
      aria-live="polite"
      aria-label={displayLabel}
      data-generation-kind={kind}
    >
      {canvasSupported ? (
        <canvas ref={canvasRef} className="ugs-gen-wave__canvas" aria-hidden />
      ) : (
        <div className="ugs-gen-wave__fallback" aria-hidden />
      )}
      <div className="ugs-gen-wave__vignette" aria-hidden />
      {!hideBadge && (
        <div className="ugs-gen-wave__badge">
          <span className="ugs-gen-wave__dot" aria-hidden />
          <span className="ugs-gen-wave__label">{displayLabel}</span>
          {startedAt ? (
            <span className="ugs-gen-wave__elapsed">
              {formatElapsedCompact(startedAt, now)}
            </span>
          ) : null}
        </div>
      )}
    </div>
  );
}
