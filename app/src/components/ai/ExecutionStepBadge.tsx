import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronRight, Play, Plus, RefreshCw } from 'lucide-react';
import type { ExecutionStepFxPreset } from '@/lib/appearance';
import { t, type Locale, type TranslationKey } from '@/lib/i18n';
import type { ToolEvent } from './lib/toolEvent';
import type { ExecutionSegment } from './executionSegments';
import { useStreamAsciiConfig } from './lib/asciiStream';
import './ExecutionStepBadge.css';

export type ExecutionStepKind = 'reason' | 'search' | 'edit' | 'cmd' | 'err';
export type ExecutionStepStatus = 'running' | 'error' | 'done';

export interface ExecutionStepDescriptor {
  kind: ExecutionStepKind;
  label: string;
}

export interface ExecutionStepMetrics {
  count: number;
  running: number;
  failed: number;
  status: ExecutionStepStatus;
  steps: ExecutionStepDescriptor[];
  activeLabel: string | null;
}

/** Classify a tool event into one of the 5 telemetry step families. */
export function classifyExecutionToolKind(event: ToolEvent): ExecutionStepKind {
  if (event.status === 'error') return 'err';
  const name = event.name.toLowerCase();
  if (
    /(?:bash|shell|cmd|command|exec|terminal|run_|cargo|npm|build|test|vitest|tsc|compile|powershell|pwsh)/i.test(
      name,
    )
  ) {
    return 'cmd';
  }
  if (
    /(?:edit|write|patch|replace|create|delete|remove|move|rename|save|apply|mkdir)/i.test(
      name,
    )
  ) {
    return 'edit';
  }
  return 'search';
}

function compactToolLabel(event: ToolEvent): string {
  const shortName = event.name.replace(/^functions\./, '').trim();
  const subject = event.subject?.trim();
  if (!subject) return shortName;
  const combined = `${shortName} · ${subject}`;
  return combined.length > 22 ? `${combined.slice(0, 21)}…` : combined;
}

/** Derive compact step descriptors & active action label from ExecutionSegments. */
export function extractExecutionStepMetrics(
  segments: ExecutionSegment[],
  locale: Locale,
): ExecutionStepMetrics {
  const steps: ExecutionStepDescriptor[] = [];
  let running = 0;
  let failed = 0;
  let activeLabel: string | null = null;

  for (const segment of segments) {
    if (segment.type === 'reasoning') {
      const label = locale === 'zh-CN' ? '思考中' : 'Reasoning';
      steps.push({ kind: 'reason', label });
      if (!segment.done) {
        running += 1;
        activeLabel = label;
      }
    } else {
      for (const event of segment.events) {
        const kind = classifyExecutionToolKind(event);
        const label = compactToolLabel(event);
        steps.push({ kind, label });
        if (event.status === 'running') {
          running += 1;
          activeLabel = label;
        } else if (event.status === 'error') {
          failed += 1;
        }
      }
    }
  }

  const count = steps.length;
  const status: ExecutionStepStatus = failed > 0 ? 'error' : running > 0 ? 'running' : 'done';
  return { count, running, failed, status, steps, activeLabel };
}

// ---------------------------------------------------------------------------
// 1. Pixel Assemble Digits + Micro Sparks Canvas (DEFAULT: pixel-digits)
// ---------------------------------------------------------------------------

const PIXEL_FONT_3X5: Record<string, readonly string[]> = {
  '0': ['111', '101', '101', '101', '111'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'],
  '7': ['111', '001', '001', '010', '010'],
  '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'],
};

interface PixelDot {
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  delay: number;
}

interface MicroSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  alt: boolean;
}

function readThemeColor(varName: string, fallback: string): string {
  if (typeof document === 'undefined' || typeof window === 'undefined') return fallback;
  try {
    const val = window.getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
    return val || fallback;
  } catch {
    return fallback;
  }
}

function safeGet2dContext(canvas: HTMLCanvasElement | null): CanvasRenderingContext2D | null {
  if (!canvas) return null;
  try {
    return canvas.getContext('2d');
  } catch {
    return null;
  }
}

function computePixelTargets(str: string, cw: number, ch: number): Array<{ x: number; y: number }> {
  const px = 2.2;
  const gap = 2.8;
  const charW = 3 * px;
  const totalW = str.length * charW + Math.max(0, str.length - 1) * gap;
  const ox = Math.floor((cw - totalW) / 2);
  const oy = Math.floor((ch - 5 * px) / 2);
  const pts: Array<{ x: number; y: number }> = [];
  for (let ci = 0; ci < str.length; ci += 1) {
    const bmp = PIXEL_FONT_3X5[str[ci]] ?? PIXEL_FONT_3X5['0'];
    for (let r = 0; r < 5; r += 1) {
      for (let c = 0; c < 3; c += 1) {
        if (bmp[r][c] === '1') {
          pts.push({
            x: ox + ci * (charW + gap) + c * px,
            y: oy + r * px,
          });
        }
      }
    }
  }
  return pts;
}

function PixelDigitsCounter({
  count,
  status,
}: {
  count: number;
  status: ExecutionStepStatus;
}) {
  const numStr = String(count);
  const numW = Math.max(12, Math.ceil(numStr.length * 9.4 + 2));
  const numH = 16;
  const sparkW = numW + 44;
  const sparkH = 44;

  const numCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sparkCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rafRef = useRef<number>(0);
  const prevStrRef = useRef<string | null>(null);
  const dotsRef = useRef<PixelDot[]>([]);
  const sparksRef = useRef<MicroSpark[]>([]);
  const startRef = useRef<number>(0);
  const statusRef = useRef<ExecutionStepStatus>(status);
  statusRef.current = status;

  const drawStatic = useCallback(() => {
    const nCan = numCanvasRef.current;
    const sCan = sparkCanvasRef.current;
    const nCtx = safeGet2dContext(nCan);
    const sCtx = safeGet2dContext(sCan);
    if (!nCtx) return;

    nCtx.clearRect(0, 0, numW, numH);
    if (sCtx) sCtx.clearRect(0, 0, sparkW, sparkH);

    const st = statusRef.current;
    const fill =
      st === 'error'
        ? readThemeColor('--ugs-status-error', '#fb7185')
        : st === 'running'
          ? readThemeColor('--ugs-color-accent', '#38bdf8')
          : readThemeColor('--ugs-color-text', '#eef1f7');

    nCtx.fillStyle = fill;
    nCtx.globalAlpha = st === 'done' ? 0.86 : 1;
    for (const d of dotsRef.current) {
      nCtx.fillRect(Math.round(d.tx), Math.round(d.ty), 2, 2);
    }
    nCtx.globalAlpha = 1;
  }, [numW, numH, sparkW, sparkH]);

  useEffect(() => {
    const nCan = numCanvasRef.current;
    const sCan = sparkCanvasRef.current;
    if (!nCan || !sCan) return;

    const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
    nCan.width = Math.round(numW * dpr);
    nCan.height = Math.round(numH * dpr);
    sCan.width = Math.round(sparkW * dpr);
    sCan.height = Math.round(sparkH * dpr);

    const nCtx = safeGet2dContext(nCan);
    const sCtx = safeGet2dContext(sCan);
    if (!nCtx) return;
    nCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (sCtx) sCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const targets = computePixelTargets(numStr, numW, numH);
    const shouldAnimate = prevStrRef.current !== null && prevStrRef.current !== numStr;
    prevStrRef.current = numStr;

    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }

    if (!shouldAnimate) {
      dotsRef.current = targets.map((pt) => ({
        sx: pt.x,
        sy: pt.y,
        tx: pt.x,
        ty: pt.y,
        delay: 0,
      }));
      sparksRef.current = [];
      drawStatic();
      return;
    }

    dotsRef.current = targets.map((pt, i) => {
      const ang = i * 2.39996 + (Math.random() - 0.5) * 0.75;
      const dist = 5 + Math.random() * 7.5;
      return {
        sx: pt.x + Math.cos(ang) * dist,
        sy: pt.y + Math.sin(ang) * dist - 2,
        tx: pt.x,
        ty: pt.y,
        delay: (i % 5) * 0.028,
      };
    });

    const centerX = sparkW / 2;
    const centerY = sparkH / 2;
    const sparkCount = 7;
    for (let i = 0; i < sparkCount; i += 1) {
      sparksRef.current.push({
        x: centerX + (Math.random() - 0.5) * Math.min(18, numW * 0.6),
        y: centerY + (Math.random() - 0.5) * 7,
        vx: (Math.random() - 0.35) * 36,
        vy: -14 - Math.random() * 26,
        life: 0,
        maxLife: 0.26 + Math.random() * 0.16,
        size: Math.random() > 0.42 ? 2 : 3,
        alt: i % 2 === 1,
      });
    }
    if (sparksRef.current.length > 24) {
      sparksRef.current = sparksRef.current.slice(-24);
    }

    startRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now();

    const tick = (now: number) => {
      const elapsed = (now - startRef.current) / 1000;
      const dt = 1 / 60;
      nCtx.clearRect(0, 0, numW, numH);
      if (sCtx) sCtx.clearRect(0, 0, sparkW, sparkH);

      const st = statusRef.current;
      const c1 =
        st === 'error'
          ? readThemeColor('--ugs-status-error', '#fb7185')
          : readThemeColor('--ugs-color-accent', '#38bdf8');
      const c2 = readThemeColor('--ugs-color-accent-2', '#a78bfa');
      const fg = st === 'running' ? c1 : readThemeColor('--ugs-color-text', '#eef1f7');

      let alive = false;
      for (const d of dotsRef.current) {
        const progress = Math.max(0, Math.min(1, (elapsed - d.delay) / 0.22));
        if (progress < 1) alive = true;
        const ease = 1 - Math.pow(1 - progress, 3);
        const x = d.sx + (d.tx - d.sx) * ease;
        const y = d.sy + (d.ty - d.sy) * ease;
        nCtx.fillStyle = progress < 0.7 ? c2 : fg;
        nCtx.globalAlpha = 0.35 + ease * 0.65;
        nCtx.fillRect(Math.round(x), Math.round(y), 2, 2);
      }
      nCtx.globalAlpha = 1;

      if (sCtx) {
        const nextSparks: MicroSpark[] = [];
        for (const s of sparksRef.current) {
          s.life += dt;
          if (s.life < s.maxLife) {
            alive = true;
            s.x += s.vx * dt;
            s.y += s.vy * dt;
            s.vy += 48 * dt;
            const alpha = Math.max(0, 1 - s.life / s.maxLife);
            sCtx.fillStyle = s.alt ? c2 : c1;
            sCtx.globalAlpha = alpha;
            sCtx.fillRect(Math.round(s.x), Math.round(s.y), s.size, s.size);
            nextSparks.push(s);
          }
        }
        sCtx.globalAlpha = 1;
        sparksRef.current = nextSparks;
      }

      if (alive) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        rafRef.current = 0;
        drawStatic();
      }
    };

    rafRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, [numStr, status, numW, numH, sparkW, sparkH, drawStatic]);

  // Repaint static pixel color immediately when the user switches UGS theme presets.
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      if (!rafRef.current) drawStatic();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-ugs-style', 'class'],
    });
    return () => observer.disconnect();
  }, [drawStatic]);

  return (
    <span className="ai-exec-pixel-box" style={{ minWidth: `${numW}px` }}>
      <canvas
        ref={numCanvasRef}
        className="ai-exec-pixel-num"
        style={{ width: `${numW}px`, height: `${numH}px` }}
      />
      <canvas
        ref={sparkCanvasRef}
        className="ai-exec-pixel-sparks"
        style={{ width: `${sparkW}px`, height: `${sparkH}px` }}
      />
    </span>
  );
}

// ---------------------------------------------------------------------------
// 2. Mechanical Odometer Digits (shared by odometer-dna & holo-pill)
// ---------------------------------------------------------------------------

const ODO_RANGE = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

function OdometerDigits({ count }: { count: number }) {
  const digits = String(count).split('');
  return (
    <span className="ai-exec-odo-digits">
      {digits.map((ch, idx) => {
        const digit = Number.parseInt(ch, 10) || 0;
        return (
          <span key={`col-${digits.length - idx}`} className="ai-exec-odo-col">
            <span
              className="ai-exec-odo-strip"
              style={{ transform: `translateY(${-digit * 18}px)` }}
            >
              {ODO_RANGE.map((d) => (
                <span key={d}>{d}</span>
              ))}
            </span>
          </span>
        );
      })}
    </span>
  );
}

// ---------------------------------------------------------------------------
// 3. Matrix Scramble Counter (matrix-flip)
// ---------------------------------------------------------------------------

const SCRAMBLE_CHARS = '0123456789ABCDEF░▒▓';

function MatrixFlipCounter({ count }: { count: number }) {
  const target = String(count);
  const [display, setDisplay] = useState(target);
  const [scrambling, setScrambling] = useState(false);
  const prevRef = useRef<number | null>(null);

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = count;
    if (prev === null || prev === count) {
      setDisplay(target);
      setScrambling(false);
      return;
    }

    let ticks = 0;
    setScrambling(true);
    const timer = window.setInterval(() => {
      ticks += 1;
      if (ticks >= 4) {
        window.clearInterval(timer);
        setDisplay(target);
        setScrambling(false);
      } else {
        let fake = '';
        for (let i = 0; i < target.length; i += 1) {
          fake += SCRAMBLE_CHARS[Math.floor(Math.random() * SCRAMBLE_CHARS.length)];
        }
        setDisplay(fake);
      }
    }, 32);

    return () => window.clearInterval(timer);
  }, [count, target]);

  return (
    <span className={`ai-exec-matrix-num${scrambling ? ' is-scrambling' : ''}`}>
      {display}
    </span>
  );
}

// ---------------------------------------------------------------------------
// 4. Pulse hook for transient increment animations (tape / spark / dna)
// ---------------------------------------------------------------------------

function useCountPulse(count: number, durationMs: number): number {
  const prevRef = useRef<number | null>(null);
  const [pulseId, setPulseId] = useState(0);

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = count;
    if (prev === null || prev === count) return;
    setPulseId((id) => id + 1);
    const timer = window.setTimeout(() => setPulseId(0), durationMs);
    return () => window.clearTimeout(timer);
  }, [count, durationMs]);

  return pulseId;
}

// ---------------------------------------------------------------------------
// 5. Unified ExecutionProcess Toggle Button
// ---------------------------------------------------------------------------

const SPARK_GLYPHS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'] as const;
const TAPE_TICKS = '──┼──┼──┼──┼──┼──┼──┼──┼──┼──┼──┼──┼──┼──┼──┼';

function sampleDnaSteps(steps: ExecutionStepDescriptor[], maxCells = 18): ExecutionStepDescriptor[] {
  if (steps.length <= maxCells) return steps;
  return Array.from({ length: maxCells }, (_, i) => steps[Math.floor((i * steps.length) / maxCells)]);
}

function buildSparkBars(steps: ExecutionStepDescriptor[], count: number, running: number): string {
  const recent = steps.slice(-7);
  if (recent.length === 0) return '▁▂▃';
  return recent
    .map((s, idx) => {
      const base =
        s.kind === 'err' ? 7 : s.kind === 'cmd' ? 6 : s.kind === 'edit' ? 5 : s.kind === 'reason' ? 4 : 3;
      const jitter = ((count + idx * 3) % 3) - 1;
      const h = Math.max(0, Math.min(7, base + (running > 0 && idx >= recent.length - 2 ? jitter : 0)));
      return SPARK_GLYPHS[h];
    })
    .join('');
}

export function ExecutionStepToggle({
  metrics,
  summary,
  expanded,
  bodyId,
  locale,
  onToggle,
  presetOverride,
}: {
  metrics: ExecutionStepMetrics;
  summary: string;
  expanded: boolean;
  bodyId?: string;
  locale: Locale;
  onToggle: () => void;
  /** Optional explicit preset for Settings preview / visual verification. */
  presetOverride?: ExecutionStepFxPreset;
}) {
  const cfg = useStreamAsciiConfig();
  const effectivePreset: ExecutionStepFxPreset = presetOverride
    ? cfg.reducedMotion
      ? 'off'
      : presetOverride
    : cfg.executionStepFxEnabled
      ? cfg.executionStepFx
      : 'off';

  const { count, running, failed, status, steps, activeLabel } = metrics;
  const labelText = locale === 'zh-CN' ? '执行过程' : 'Execution process';
  const unitText = locale === 'zh-CN' ? '步' : count === 1 ? 'step' : 'steps';

  const countPulse = useCountPulse(count, 320);
  const [justLocked, setJustLocked] = useState(false);
  const prevStatusRef = useRef<ExecutionStepStatus>(status);

  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = status;
    if (effectivePreset === 'odometer-dna' && prev === 'running' && status === 'done') {
      setJustLocked(true);
      const timer = window.setTimeout(() => setJustLocked(false), 560);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [status, effectivePreset]);

  const sampledDna = useMemo(
    () => (effectivePreset === 'odometer-dna' ? sampleDnaSteps(steps, 18) : []),
    [effectivePreset, steps],
  );

  const sparkText = useMemo(
    () => (effectivePreset === 'spark-bars' ? buildSparkBars(steps, count, running) : ''),
    [effectivePreset, steps, count, running],
  );

  // Off / reduced-motion fallback: exact original lightweight button
  if (effectivePreset === 'off') {
    return (
      <button
        type="button"
        className="ai-execution-process__toggle inline-flex w-fit max-w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs text-fg-dim transition-colors hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        data-ugs-exec-step-fx="off"
        aria-expanded={expanded}
        aria-controls={bodyId}
        onClick={onToggle}
      >
        <ChevronRight size={13} className={expanded ? 'rotate-90' : ''} aria-hidden />
        <span className="ai-execution-process__label">{labelText}</span>
        <span className="ai-execution-process__summary text-fg-faint">{summary}</span>
      </button>
    );
  }

  const tailNode =
    running > 0 || failed > 0 ? (
      <span className="ai-exec-fx__tail">
        {running > 0 && (
          <span className="ai-exec-fx__tail-running">
            {locale === 'zh-CN' ? `· ${running} 进行中` : `· ${running} running`}
          </span>
        )}
        {failed > 0 && (
          <span className="ai-exec-fx__tail-error">
            {locale === 'zh-CN' ? `· ${failed} 失败` : `· ${failed} failed`}
          </span>
        )}
      </span>
    ) : null;

  const holoBadgeText =
    status === 'error'
      ? locale === 'zh-CN'
        ? '✕ 需检查失败步骤'
        : '✕ Check failed'
      : status === 'running'
        ? `▸ ${activeLabel ?? (locale === 'zh-CN' ? '执行中' : 'Running')}`
        : locale === 'zh-CN'
          ? '✓ 已收敛'
          : '✓ Settled';

  return (
    <button
      type="button"
      className={`ai-execution-process__toggle ai-exec-fx ai-exec-fx--${effectivePreset}${justLocked ? ' is-just-locked' : ''} w-fit max-w-full text-left text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent`}
      data-ugs-exec-step-fx={effectivePreset}
      data-status={status}
      data-open={expanded ? 'true' : 'false'}
      aria-expanded={expanded}
      aria-controls={bodyId}
      onClick={onToggle}
    >
      <span className="ai-exec-fx__chev" aria-hidden="true">
        <ChevronRight size={13} />
      </span>

      {effectivePreset === 'pixel-digits' && (
        <span className="ai-exec-pixel-diamond" aria-hidden="true" />
      )}
      {effectivePreset === 'matrix-flip' && (
        <span className="ai-exec-matrix-glyph" aria-hidden="true" />
      )}

      <span className="ai-execution-process__label font-medium whitespace-nowrap">{labelText}</span>

      {/* Exact semantic text preserved for screen readers, copy, and unit tests */}
      <span className="ai-execution-process__summary sr-only">{summary}</span>

      <span className="ai-exec-fx__visual" aria-hidden="true">
        {effectivePreset === 'pixel-digits' && (
          <span className="ai-exec-fx__count-wrap">
            <PixelDigitsCounter count={count} status={status} />
            <span className="ai-exec-fx__unit">{unitText}</span>
          </span>
        )}

        {effectivePreset === 'odometer-dna' && (
          <>
            <span className="ai-exec-fx__count-wrap">
              <OdometerDigits count={count} />
              <span className="ai-exec-fx__unit">{unitText}</span>
            </span>
            {sampledDna.length > 0 && (
              <span className="ai-exec-dna-strip">
                {sampledDna.map((step, idx) => {
                  const isLast = idx === sampledDna.length - 1;
                  const cls = [
                    'ai-exec-dna-cell',
                    isLast && countPulse > 0 ? 'is-new' : '',
                    isLast && running > 0 ? 'is-active' : '',
                  ]
                    .filter(Boolean)
                    .join(' ');
                  return (
                    <i
                      key={`${idx}-${isLast ? countPulse : 0}`}
                      className={cls}
                      data-kind={step.kind}
                    />
                  );
                })}
              </span>
            )}
          </>
        )}

        {effectivePreset === 'matrix-flip' && (
          <span className="ai-exec-fx__count-wrap">
            <MatrixFlipCounter count={count} />
            <span className="ai-exec-fx__unit">{unitText}</span>
          </span>
        )}

        {effectivePreset === 'tape-ruler' && (
          <>
            <span className="ai-exec-fx__count-wrap">
              <span className={`ai-exec-tape-num${countPulse > 0 ? ' is-bump' : ''}`}>
                {count}
              </span>
              <span className="ai-exec-fx__unit">{unitText}</span>
            </span>
            <span className="ai-exec-tape-window">
              <span
                className="ai-exec-tape-track"
                style={{ transform: `translateX(${-((count % 12) * 14)}px)` }}
              >
                {TAPE_TICKS}
              </span>
              <span className="ai-exec-tape-cursor" />
            </span>
          </>
        )}

        {effectivePreset === 'spark-bars' && (
          <>
            <span className="ai-exec-fx__count-wrap">
              <span
                key={`spark-${countPulse}`}
                className={`ai-exec-spark-num${countPulse > 0 ? ' is-pop' : ''}`}
              >
                {count}
              </span>
              <span className="ai-exec-fx__unit">{unitText}</span>
            </span>
            <span className="ai-exec-spark-bars">{sparkText}</span>
          </>
        )}

        {effectivePreset === 'holo-pill' && (
          <>
            <span className="ai-exec-fx__count-wrap">
              <OdometerDigits count={count} />
              <span className="ai-exec-fx__unit">{unitText}</span>
            </span>
            <span className="ai-exec-holo-action">{holoBadgeText}</span>
          </>
        )}

        {tailNode}
      </span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// 6. Live Interactive Preview Widget for Settings > Appearance
// ---------------------------------------------------------------------------

export const EXECUTION_STEP_FX_DESC_KEYS: Record<ExecutionStepFxPreset, TranslationKey> = {
  off: 'settings.executionStepFxDescOff',
  'pixel-digits': 'settings.executionStepFxDescPixelDigits',
  'odometer-dna': 'settings.executionStepFxDescOdometerDna',
  'matrix-flip': 'settings.executionStepFxDescMatrixFlip',
  'tape-ruler': 'settings.executionStepFxDescTapeRuler',
  'spark-bars': 'settings.executionStepFxDescSparkBars',
  'holo-pill': 'settings.executionStepFxDescHoloPill',
};

const DEMO_CATALOG_ZH: readonly ExecutionStepDescriptor[] = [
  { kind: 'reason', label: '思考 · 分析上下文' },
  { kind: 'search', label: 'rg · ExecutionProcess' },
  { kind: 'search', label: 'Read · appearance.ts' },
  { kind: 'edit', label: 'Edit · StepBadge.tsx' },
  { kind: 'cmd', label: 'vitest · 运行单测' },
  { kind: 'edit', label: 'Edit · SettingsModal' },
  { kind: 'cmd', label: 'tsc · 类型检查' },
  { kind: 'reason', label: '思考 · 核验边界条件' },
  { kind: 'search', label: 'Read · global.css' },
  { kind: 'cmd', label: 'vite build · 构建' },
];

const DEMO_CATALOG_EN: readonly ExecutionStepDescriptor[] = [
  { kind: 'reason', label: 'Reasoning · Plan' },
  { kind: 'search', label: 'rg · ExecutionProcess' },
  { kind: 'search', label: 'Read · appearance.ts' },
  { kind: 'edit', label: 'Edit · StepBadge.tsx' },
  { kind: 'cmd', label: 'vitest · Unit tests' },
  { kind: 'edit', label: 'Edit · SettingsModal' },
  { kind: 'cmd', label: 'tsc · Type check' },
  { kind: 'reason', label: 'Reasoning · Verify' },
  { kind: 'search', label: 'Read · global.css' },
  { kind: 'cmd', label: 'vite build · Bundle' },
];

function buildDemoSteps(count: number, failed: number, locale: Locale): ExecutionStepDescriptor[] {
  const catalog = locale === 'zh-CN' ? DEMO_CATALOG_ZH : DEMO_CATALOG_EN;
  const list: ExecutionStepDescriptor[] = [];
  for (let i = 0; i < count; i += 1) {
    if (failed > 0 && i >= count - failed) {
      list.push({ kind: 'err', label: locale === 'zh-CN' ? 'Bash · 非零退出' : 'Bash · Exit 1' });
    } else {
      list.push(catalog[i % catalog.length]);
    }
  }
  return list;
}

export function ExecutionStepFxPreview({
  preset,
  locale,
}: {
  preset: ExecutionStepFxPreset;
  locale: Locale;
}) {
  const [count, setCount] = useState(12);
  const [running, setRunning] = useState(1);
  const [failed, setFailed] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const replayTimerRef = useRef<number | null>(null);

  const stopReplay = useCallback(() => {
    if (replayTimerRef.current !== null) {
      window.clearInterval(replayTimerRef.current);
      replayTimerRef.current = null;
    }
  }, []);

  const startDemoBurst = useCallback(
    (from: number, to: number, intervalMs: number) => {
      stopReplay();
      let cur = from;
      setFailed(0);
      setRunning(1);
      setCount(cur);
      replayTimerRef.current = window.setInterval(() => {
        cur += 1;
        setCount(cur);
        if (cur >= to) {
          stopReplay();
          setRunning(0);
        }
      }, intervalMs);
    },
    [stopReplay],
  );

  // Trigger a short, crisp burst (8 -> 12) whenever the user picks a preset
  useEffect(() => {
    if (preset === 'off') {
      stopReplay();
      setCount(12);
      setRunning(0);
      setFailed(0);
      return;
    }
    startDemoBurst(8, 12, 340);
    return stopReplay;
  }, [preset, startDemoBurst, stopReplay]);

  const steps = useMemo(() => buildDemoSteps(count, failed, locale), [count, failed, locale]);
  const activeStep = steps[steps.length - 1];
  const status: ExecutionStepStatus = failed > 0 ? 'error' : running > 0 ? 'running' : 'done';
  const metrics: ExecutionStepMetrics = {
    count,
    running,
    failed,
    status,
    steps,
    activeLabel: running > 0 && activeStep ? activeStep.label : null,
  };
  const summary =
    locale === 'zh-CN'
      ? [`${count} 步`, running ? `${running} 进行中` : '', failed ? `${failed} 失败` : '']
          .filter(Boolean)
          .join(' · ')
      : [
          `${count} ${count === 1 ? 'step' : 'steps'}`,
          running ? `${running} running` : '',
          failed ? `${failed} failed` : '',
        ]
          .filter(Boolean)
          .join(' · ');

  return (
    <div
      className="mt-3 rounded-lg border border-border-soft bg-panel p-3"
      data-ugs-exec-step-fx-preview={preset}
    >
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] text-fg-dim">
          {t(locale, EXECUTION_STEP_FX_DESC_KEYS[preset])}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              stopReplay();
              setRunning(1);
              setCount((c) => c + 1);
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border-soft bg-bg-alt px-2 py-0.5 text-[11px] text-fg-dim transition-colors hover:border-accent/40 hover:text-fg"
          >
            <Plus size={11} />
            {t(locale, 'settings.executionStepFxPreviewStep')}
          </button>
          <button
            type="button"
            onClick={() => startDemoBurst(1, 12, 240)}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border-soft bg-bg-alt px-2 py-0.5 text-[11px] text-fg-dim transition-colors hover:border-accent/40 hover:text-fg"
          >
            <Play size={10} />
            {t(locale, 'settings.executionStepFxPreviewReplay')}
          </button>
          <button
            type="button"
            onClick={() => {
              stopReplay();
              setCount((c) => c + 1);
              setFailed((f) => f + 1);
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border-soft bg-bg-alt px-2 py-0.5 text-[11px] text-fg-dim transition-colors hover:border-status-error/50 hover:text-status-error"
          >
            <AlertTriangle size={10} />
            {t(locale, 'settings.executionStepFxPreviewError')}
          </button>
          <button
            type="button"
            onClick={() => {
              stopReplay();
              setFailed(0);
              setRunning((r) => (r > 0 ? 0 : 1));
            }}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border-soft bg-bg-alt px-2 py-0.5 text-[11px] text-fg-dim transition-colors hover:border-accent/40 hover:text-fg"
          >
            <RefreshCw size={10} />
            {t(locale, 'settings.executionStepFxPreviewToggleRun')}
          </button>
        </div>
      </div>
      <div className="flex min-h-[44px] items-center rounded-md border border-border-soft/70 bg-bg px-3 py-2">
        <ExecutionStepToggle
          metrics={metrics}
          summary={summary}
          expanded={expanded}
          locale={locale}
          onToggle={() => setExpanded((v) => !v)}
          presetOverride={preset}
        />
      </div>
    </div>
  );
}
