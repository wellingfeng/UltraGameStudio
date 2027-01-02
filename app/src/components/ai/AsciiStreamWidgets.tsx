import { useEffect, useRef } from 'react';
import type { Locale } from '@/lib/i18n';
import {
  classifyToolAscii,
  readAsciiThemePalette,
  rgba,
  useStreamAsciiConfig,
} from './lib/asciiStream';
import './AsciiStreamWidgets.css';

let activeMicroCanvasLoops = 0;

/** Test helper guarding zero-idle-GPU/rAF invariant once streaming settles. */
export function getActiveAsciiCanvasCount(): number {
  return activeMicroCanvasLoops;
}

/**
 * Hook to run a throttled 24fps Canvas2D render loop only while `active` AND
 * visible in the viewport (via IntersectionObserver). Automatically pauses
 * when offscreen or hidden, ensuring zero idle GPU/CPU cost.
 */
function useMicroCanvas24fps(
  canvasRef: React.RefObject<HTMLCanvasElement | null>,
  active: boolean,
  draw: (ctx: CanvasRenderingContext2D, width: number, height: number, timeSec: number) => void,
) {
  const drawRef = useRef(draw);
  drawRef.current = draw;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!active || !canvas || typeof window === 'undefined') return;
    if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) {
      return;
    }
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      ctx = null;
    }
    if (!ctx) return;

    activeMicroCanvasLoops += 1;
    let visible = true;
    let rafId = 0;
    let lastDraw = 0;

    const renderFrame = (ts: number) => {
      if (!visible || document.hidden) {
        rafId = 0;
        return;
      }
      if (ts - lastDraw >= 41) { // ~24fps
        lastDraw = ts;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const cssW = canvas.clientWidth || canvas.width || 120;
        const cssH = canvas.clientHeight || canvas.height || 24;
        const targetW = Math.max(1, Math.round(cssW * dpr));
        const targetH = Math.max(1, Math.round(cssH * dpr));
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawRef.current(ctx!, cssW, cssH, ts / 1000);
      }
      rafId = window.requestAnimationFrame(renderFrame);
    };

    const start = () => {
      if (!rafId && visible && !document.hidden) {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };
    const stop = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver((entries) => {
        visible = entries.some((e) => e.isIntersecting);
        if (visible) start();
        else stop();
      });
      io.observe(canvas);
    }

    const onVis = () => {
      if (document.hidden) stop();
      else start();
    };
    document.addEventListener('visibilitychange', onVis);

    // Paint an immediate frame so screenshots capture crisp initial state
    const cssW = canvas.clientWidth || canvas.width || 120;
    const cssH = canvas.clientHeight || canvas.height || 24;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawRef.current(ctx, cssW, cssH, performance.now() / 1000);
    start();

    return () => {
      activeMicroCanvasLoops = Math.max(0, activeMicroCanvasLoops - 1);
      stop();
      io?.disconnect();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [active, canvasRef]);
}

// ---------------------------------------------------------------------------
// P0: 4-style ASCII Streaming Caret (pure CSS ::after keyframes -> 0 DOM text)
// ---------------------------------------------------------------------------

export function AsciiCaret({
  inline = false,
  trailing = false,
  className = '',
}: {
  inline?: boolean;
  trailing?: boolean;
  className?: string;
}) {
  const cfg = useStreamAsciiConfig();

  if (!cfg.enabled) {
    return (
      <span
        className={`ai-caret ${trailing ? 'ai-caret--trailing' : ''} ${className}`.trim()}
        aria-hidden="true"
      />
    );
  }

  return (
    <span
      className={
        `ai-caret ai-ascii-caret ${inline ? 'ai-ascii-caret--inline' : ''} ` +
        `${trailing ? 'ai-caret--trailing' : ''} ${cfg.cyber ? 'ai-ascii-caret--cyber' : ''} ${className}`
      }
      data-ugs-ascii-caret={cfg.caret}
      aria-hidden="true"
    />
  );
}

// ---------------------------------------------------------------------------
// P0: Reasoning Braille Wave + Left Breathing Rail (pure CSS ::after)
// ---------------------------------------------------------------------------

export function AsciiReasoningWave({ active }: { active: boolean }) {
  const cfg = useStreamAsciiConfig();
  if (!active || !cfg.enabled) return null;

  return (
    <span
      className={`ai-ascii-reasoning-wave ${cfg.cyber ? 'ai-ascii-cyber' : ''}`}
      data-ugs-ascii-reasoning-wave="true"
      aria-hidden="true"
    />
  );
}

export function AsciiReasoningRail({ active }: { active: boolean }) {
  const cfg = useStreamAsciiConfig();
  if (!active || !cfg.richEnabled) return null;

  return (
    <span
      className="ai-ascii-reasoning-rail"
      data-ugs-ascii-reasoning-rail="true"
      aria-hidden="true"
    />
  );
}

// ---------------------------------------------------------------------------
// P0: Tool Semantic ASCII Glyph & Telemetry Meter (pure CSS ::after)
// ---------------------------------------------------------------------------

export function AsciiToolGlyph({
  toolName,
  active,
}: {
  toolName: string;
  active: boolean;
}) {
  const cfg = useStreamAsciiConfig();
  if (!active || !cfg.enabled) return null;

  const kind = classifyToolAscii(toolName);
  return (
    <span
      className="ai-ascii-tool-glyph"
      data-ugs-tool-ascii-glyph={kind.glyph}
      aria-hidden="true"
    />
  );
}

export function AsciiToolMeter({
  toolName,
  active,
}: {
  toolName: string;
  active: boolean;
}) {
  const cfg = useStreamAsciiConfig();
  if (!active || !cfg.richEnabled) return null;

  const kind = classifyToolAscii(toolName);
  return (
    <span
      className="ai-ascii-tool-meter"
      data-ugs-tool-ascii-meter={kind.meter}
      aria-hidden="true"
    />
  );
}

// ---------------------------------------------------------------------------
// P0: ChatTaskProgress Throughput & Heartbeat Oscilloscope (24fps Canvas2D)
// ---------------------------------------------------------------------------

export function AsciiOscilloscope({
  active,
  streamChars = 0,
}: {
  active: boolean;
  /** Optional cumulative streamed char count so wave amplitude tracks real token velocity. */
  streamChars?: number;
}) {
  const cfg = useStreamAsciiConfig();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rateRef = useRef(26);
  const lastCharsRef = useRef(streamChars);
  const lastTickRef = useRef(Date.now());

  useEffect(() => {
    const now = Date.now();
    const deltaChars = Math.max(0, streamChars - lastCharsRef.current);
    const dtSec = Math.max(0.08, (now - lastTickRef.current) / 1000);
    if (deltaChars > 0) {
      const instantTokPerSec = (deltaChars / 2.6) / dtSec;
      rateRef.current = Math.min(120, rateRef.current * 0.45 + instantTokPerSec * 0.55);
      lastCharsRef.current = streamChars;
      lastTickRef.current = now;
    }
  }, [streamChars]);

  useMicroCanvas24fps(canvasRef, active && cfg.richEnabled, (ctx, w, h, t) => {
    ctx.clearRect(0, 0, w, h);
    if (Date.now() - lastTickRef.current > 950) {
      rateRef.current = Math.max(10, rateRef.current * 0.96);
    }
    const pal = readAsciiThemePalette();
    const bars = 14;
    const bw = w / bars;
    const norm = Math.max(0.14, Math.min(1, rateRef.current / 95));
    const blocks = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];
    const fontSize = Math.max(10, Math.round(h * 0.72));
    ctx.font = `700 ${fontSize}px var(--ugs-mono-font-family), "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';

    for (let i = 0; i < bars; i += 1) {
      const wave1 = Math.sin(i * 0.52 - t * (2.8 + norm * 7.5));
      const wave2 = Math.cos(i * 0.9 + t * (1.8 + norm * 3.6));
      const env = 0.28 + 0.72 * Math.sin((i / (bars - 1)) * Math.PI);
      const heartbeat = norm < 0.22 ? 0.16 * Math.sin(t * 2.4 + i * 0.3) + 0.18 : 0;
      const amp = Math.max(
        0.1,
        Math.min(1, (wave1 * 0.5 + wave2 * 0.35 + 0.62) * norm * env + heartbeat),
      );
      const bIdx = Math.min(blocks.length - 1, Math.floor(amp * blocks.length));
      const alpha = pal.isLight ? 0.55 + amp * 0.4 : 0.48 + amp * 0.52;
      ctx.fillStyle = rgba(amp > 0.65 ? pal.accent2 : pal.accent, alpha);
      ctx.fillText(blocks[bIdx], (i + 0.5) * bw, h - 1);
    }
  });

  if (!active || !cfg.enabled) return null;

  return (
    <span
      className="ai-ascii-oscilloscope"
      data-ugs-ascii-oscilloscope="true"
      aria-hidden="true"
    >
      {cfg.richEnabled && (
        <canvas
          ref={canvasRef}
          className="ai-ascii-oscilloscope__canvas"
          width={84}
          height={18}
        />
      )}
      <span className="ai-ascii-oscilloscope__glyph" />
    </span>
  );
}

// ---------------------------------------------------------------------------
// P1: TTFT Signal Lock Banner (shown while streaming && segments.length === 0)
// ---------------------------------------------------------------------------

export function AsciiTtftSignalLock({ locale }: { locale: Locale }) {
  const cfg = useStreamAsciiConfig();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const zh = locale === 'zh-CN';

  useMicroCanvas24fps(canvasRef, cfg.richEnabled, (ctx, w, h, t) => {
    ctx.clearRect(0, 0, w, h);
    const pal = readAsciiThemePalette();
    const cols = 20;
    const rows = 3;
    const cw = w / cols;
    const ch = h / rows;
    const glyphs = ' ·:░▒▓█';
    ctx.font = '700 9px var(--ugs-mono-font-family), "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const center = Math.sin(c * 0.44 - t * 4.2) * 0.9 + 1.0;
        const v = Math.max(0, 1 - Math.abs(r - center) * 0.72) * (cfg.cyber ? 1.08 : 0.92);
        const idx = Math.min(glyphs.length - 1, Math.floor(v * glyphs.length));
        if (idx <= 0) continue;
        ctx.fillStyle = rgba(
          c > cols * 0.55 ? pal.accent2 : pal.accent,
          (pal.isLight ? 0.35 : 0.25) + Math.min(1, v) * 0.72,
        );
        ctx.fillText(glyphs[idx], (c + 0.5) * cw, (r + 0.5) * ch);
      }
    }
  });

  if (!cfg.enabled) {
    return <span className="ai-caret" aria-hidden="true" />;
  }

  if (!cfg.richEnabled) {
    return (
      <span className="ai-ascii-ttft-inline" data-ugs-ascii-ttft="subtle" aria-hidden="true">
        <span className="ai-ascii-ttft__glyph" />
        <AsciiCaret inline />
      </span>
    );
  }

  return (
    <div
      className={`ai-ascii-ttft ${cfg.cyber ? 'ai-ascii-ttft--cyber' : ''}`}
      data-ugs-ascii-ttft="true"
      aria-hidden="true"
    >
      <canvas ref={canvasRef} className="ai-ascii-ttft__canvas" width={116} height={24} />
      <span className="ai-ascii-ttft__glyph" />
      <span className="ai-ascii-ttft__label">
        {zh ? 'SIGNAL LOCK · 正在连接上下文，等待首包…' : 'SIGNAL LOCK · Waiting for first token…'}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// P1: Execution -> Answer Phase Scan-Lock Hairline (pure CSS, zero text label)
// ---------------------------------------------------------------------------

export function AsciiPhaseDivider({ active }: { active: boolean }) {
  const cfg = useStreamAsciiConfig();
  if (!active || !cfg.richEnabled) return null;

  return (
    <div
      className={`ai-ascii-phase-divider ${cfg.cyber ? 'ai-ascii-phase-divider--cyber' : ''}`}
      data-ugs-ascii-phase-divider="active"
      aria-hidden="true"
    >
      <span className="ai-ascii-phase-divider__dot" />
      <span className="ai-ascii-phase-divider__track">
        <span className="ai-ascii-phase-divider__beam" />
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// P1: Token Liquid Frontier Tail + Inline ASCII Caret (zero DOM text nodes)
// ---------------------------------------------------------------------------

export function AsciiFrontierCluster({ active }: { active: boolean }) {
  const cfg = useStreamAsciiConfig();
  if (!active) return null;

  return (
    <span
      className="ai-ascii-frontier-cluster"
      data-ugs-ascii-frontier="true"
      aria-hidden="true"
    >
      {cfg.richEnabled && (
        <span
          className={`ai-ascii-frontier-tail ${cfg.cyber ? 'ai-ascii-frontier-tail--cyber' : ''}`}
        />
      )}
      <AsciiCaret inline />
    </span>
  );
}

// ---------------------------------------------------------------------------
// P2: Code Block Streaming Printhead Strip (pure CSS ::after scan wave)
// ---------------------------------------------------------------------------

export function AsciiCodePrinthead({
  language,
  lineCount,
  active,
}: {
  language?: string | null;
  lineCount: number;
  active: boolean;
}) {
  const cfg = useStreamAsciiConfig();
  if (!active || !cfg.richEnabled) return null;

  const ln = String(Math.max(1, lineCount)).padStart(2, '0');

  return (
    <div
      className={`ai-ascii-printhead ${cfg.cyber ? 'ai-ascii-cyber' : ''}`}
      data-ugs-ascii-printhead="true"
      aria-hidden="true"
    >
      <span className="ai-ascii-printhead__left">
        PRINTHEAD ▸ <span className="ai-ascii-printhead__wave" />
      </span>
      <span className="ai-ascii-printhead__right">
        {(language || 'code').toLowerCase()} · LN {ln}
      </span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// P2: Complex Block (Mermaid / SVG / WorldModel / Comfy) ASCII Wireframe Placeholder
// ---------------------------------------------------------------------------

export function AsciiBlockCrystallizer({
  kind,
  code,
  locale,
  compact = false,
}: {
  kind: string;
  code: string;
  locale: Locale;
  compact?: boolean;
}) {
  const cfg = useStreamAsciiConfig();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const zh = locale === 'zh-CN';
  const lines = code ? code.split('\n').length : 1;
  const bytes = code.length;
  const progress = Math.min(0.94, 0.18 + Math.log2(bytes + 8) / 14);
  const progressRef = useRef(progress);
  progressRef.current = progress;

  useMicroCanvas24fps(canvasRef, cfg.enabled, (ctx, w, h, t) => {
    ctx.clearRect(0, 0, w, h);
    const pal = readAsciiThemePalette();
    const cols = Math.max(18, Math.min(36, Math.floor(w / 13)));
    const rows = compact ? 6 : 10;
    const cw = w / cols;
    const ch = h / rows;
    const glyphs = ' .·:░▒▓█';
    ctx.font = '700 12px var(--ugs-mono-font-family), "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const cx = cols * 0.5;
    const cy = rows * 0.5;
    const p = progressRef.current;

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const dx = (c - cx) / (cols * 0.34);
        const dy = (r - cy) / (rows * 0.42);
        const ang = Math.atan2(dy, dx) + t * 0.9;
        const rad = Math.hypot(dx, dy);
        const ring = Math.exp(
          -Math.pow((rad - 0.78 + Math.sin(ang * 3 + t * 1.4) * 0.14) * 4.5, 2),
        );
        const inner = Math.exp(-Math.pow((rad - 0.34) * 5.2, 2)) * 0.85;
        const sweep =
          Math.exp(-Math.pow(c / cols - ((t * 0.35) % 1.2 - 0.1) * 1.0, 2) * 32) * 0.42;
        const val = Math.min(1, (ring + inner + sweep) * (0.45 + p * 0.55));
        const idx = Math.min(glyphs.length - 1, Math.floor(val * glyphs.length));
        if (idx <= 0) continue;
        ctx.fillStyle = rgba(
          ring > inner ? pal.accent : pal.accent2,
          (pal.isLight ? 0.32 : 0.24) + val * 0.72,
        );
        ctx.fillText(glyphs[idx], (c + 0.5) * cw, (r + 0.5) * ch);
      }
    }
  });

  const label = kind.toUpperCase();

  return (
    <div
      className={`ai-ascii-crystallizer ${compact ? 'is-compact' : ''} my-2 overflow-hidden rounded-lg border border-[var(--code-border)] bg-[var(--code-bg)]`}
      data-ugs-ascii-crystallizer={kind.toLowerCase()}
    >
      <div className="ai-ascii-crystallizer__head flex items-center justify-between gap-2 border-b border-[var(--code-border)] bg-[var(--code-header-bg)] px-3 py-1.5 font-mono text-[11px]">
        <span className="truncate text-fg-dim">
          {label} · {zh ? '结构显影中…' : 'Crystallizing block…'}
        </span>
        <span className="shrink-0 tabular-nums text-accent" aria-hidden="true">
          LN {String(lines).padStart(2, '0')} · {bytes}B
        </span>
      </div>
      <div className="ai-ascii-crystallizer__body" aria-hidden="true">
        {cfg.enabled ? (
          <canvas
            ref={canvasRef}
            className="ai-ascii-crystallizer__canvas"
            width={480}
            height={compact ? 92 : 136}
          />
        ) : (
          <div className="ai-ascii-crystallizer__static">
            {zh ? '正在接收结构定义…' : 'Receiving block definition…'}
          </div>
        )}
        <span className="ai-ascii-crystallizer__badge">
          ASCII WIREFRAME ▸ {label}
        </span>
      </div>
    </div>
  );
}
