import { useEffect, useState } from 'react';
import {
  resolveExecutionStepFx,
  resolveStreamAsciiCaret,
  resolveStreamAsciiIntensity,
  resolveStreamTextFx,
  type ExecutionStepFxPreset,
  type StreamAsciiCaretStyle,
  type StreamAsciiIntensity,
  type StreamTextFxPreset,
} from '@/lib/appearance';
import { useStore } from '@/store/useStore';

export type AsciiToolAnimKind = 'radar' | 'bars' | 'braille' | 'pulse';
export type AsciiMeterAnimKind = 'scan' | 'wave' | 'orbit';

export interface StreamAsciiConfig {
  intensity: StreamAsciiIntensity;
  caret: StreamAsciiCaretStyle;
  textFx: StreamTextFxPreset;
  textFxEnabled: boolean;
  textFxDensity: number;
  executionStepFx: ExecutionStepFxPreset;
  executionStepFxEnabled: boolean;
  reducedMotion: boolean;
  /** True when ASCII glyphs (carets, reasoning wave, tool semantic glyph) are active. */
  enabled: boolean;
  /** True when telemetry-grade widgets (TTFT, frontier, meters, oscilloscope, printhead, crystallizer) are active. */
  richEnabled: boolean;
  /** True in cyber mode (stronger glow + longer 3-char frontier). */
  cyber: boolean;
}

export const CARET_FRAMES: Record<StreamAsciiCaretStyle, readonly string[]> = {
  phosphor: ['█', '█', '▓', '▒', '░', '▒', '▓', '█'],
  braille: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'],
  radar: ['█▓▒', '▓▒░', '▒░·', '░· ', '▒░·', '▓▒░'],
  blocks: ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█', '▆', '▄', '▂'],
};

export const BRAILLE_SPINNER_FRAMES = [
  '⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏',
] as const;

export const REASONING_WAVE_FRAMES = [
  '⡇', '⣇', '⣧', '⣷', '⣿', '⣾', '⣼', '⣸',
] as const;

export const FRONTIER_CHARSETS = {
  telemetry: ['░', '▒', '▓', '▒', '░', '·'],
  cyber: ['░', '▒', '▓', '█', '▓', '▒'],
} as const;

export const TOOL_GLYPH_FRAMES: Record<AsciiToolAnimKind, readonly string[]> = {
  radar: ['◐', '◓', '◑', '◒'],
  bars: ['▁', '▃', '▅', '▇', '▆', '▄', '▂'],
  braille: ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧'],
  pulse: ['░', '▒', '▓', '█', '▓', '▒'],
};

export const TOOL_METER_FRAMES: Record<AsciiMeterAnimKind, readonly string[]> = {
  scan: ['·:░▒▓▒░:·', ':░▒▓█▓▒░:', '░▒▓█▒░:··', '·::░▒▓▒░·', '··:░▒▓█▓▒'],
  wave: ['▁▃▆█▅▂▄', '▂▅█▆▃▁▅', '▄▇▆▃▁▃▆', '▆▅▂▁▄▇▅', '▃▁▃▆█▅▂'],
  orbit: ['◇─◈─◇', '◈──◇─', '─◇─◈─', '─◈──◇'],
};

export function classifyToolAscii(toolName: string): {
  glyph: AsciiToolAnimKind;
  meter: AsciiMeterAnimKind;
} {
  const name = toolName.toLowerCase();
  if (
    /(?:bash|shell|cmd|command|exec|terminal|run_|cargo|npm|build|test|compile|powershell|pwsh)/i.test(
      name,
    )
  ) {
    return { glyph: 'bars', meter: 'wave' };
  }
  if (
    /(?:read|grep|rg|search|find|glob|list|ls|view|inspect|cat|head|tail|outline|tree)/i.test(
      name,
    )
  ) {
    return { glyph: 'radar', meter: 'scan' };
  }
  if (
    /(?:edit|write|patch|replace|create|delete|remove|move|rename|save|apply|mkdir)/i.test(
      name,
    )
  ) {
    return { glyph: 'pulse', meter: 'scan' };
  }
  return { glyph: 'braille', meter: 'orbit' };
}

// ---------------------------------------------------------------------------
// Single shared 12fps text clock (0 timers when no active subscriber)
// ---------------------------------------------------------------------------

type TickListener = (frame: number) => void;

const listeners = new Set<TickListener>();
let sharedFrame = 0;
let sharedTimer: number | null = null;
let visibilityBound = false;

function stopSharedClock() {
  if (sharedTimer !== null) {
    window.clearInterval(sharedTimer);
    sharedTimer = null;
  }
}

function startSharedClock() {
  if (typeof window === 'undefined' || sharedTimer !== null || listeners.size === 0) {
    return;
  }
  if (typeof document !== 'undefined' && document.hidden) {
    return;
  }
  sharedTimer = window.setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) {
      stopSharedClock();
      return;
    }
    sharedFrame = (sharedFrame + 1) % 100_000;
    for (const fn of listeners) {
      fn(sharedFrame);
    }
  }, 83); // ~12fps
}

function bindVisibilityOnce() {
  if (visibilityBound || typeof document === 'undefined') return;
  visibilityBound = true;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopSharedClock();
    } else if (listeners.size > 0) {
      startSharedClock();
    }
  });
}

/**
 * Subscribe to the app-wide 12fps ASCII text clock. Settled messages pass
 * `active = false` and never register, keeping idle timer count at 0.
 */
export function useAsciiStreamFrame(active: boolean): number {
  const [frame, setFrame] = useState(() => sharedFrame);

  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    bindVisibilityOnce();
    const onTick: TickListener = (next) => setFrame(next);
    listeners.add(onTick);
    startSharedClock();
    return () => {
      listeners.delete(onTick);
      if (listeners.size === 0) {
        stopSharedClock();
      }
    };
  }, [active]);

  return active ? frame : 0;
}

/** Test-only helper to inspect active subscriber count (guards zero-idle-timer invariant). */
export function getActiveAsciiClockSubscribers(): number {
  return listeners.size;
}

// ---------------------------------------------------------------------------
// Reduced motion & store config
// ---------------------------------------------------------------------------

export function readPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(readPrefersReducedMotion);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(media.matches);
    onChange();
    media.addEventListener?.('change', onChange);
    return () => media.removeEventListener?.('change', onChange);
  }, []);
  return reduced;
}

export function useStreamAsciiConfig(): StreamAsciiConfig {
  const appearance = useStore((s) => s.appearance);
  const reducedMotion = usePrefersReducedMotion();
  const intensity = resolveStreamAsciiIntensity(appearance?.streamAsciiIntensity);
  const caret = resolveStreamAsciiCaret(appearance?.streamAsciiCaret);
  const textFx = resolveStreamTextFx(appearance?.streamTextFx);
  const executionStepFx = resolveExecutionStepFx(appearance?.executionStepFx);
  const enabled = intensity !== 'off' && !reducedMotion;
  const richEnabled = enabled && (intensity === 'telemetry' || intensity === 'cyber');
  const textFxEnabled = textFx !== 'off' && !reducedMotion;
  const executionStepFxEnabled = executionStepFx !== 'off' && !reducedMotion;
  const textFxDensity =
    intensity === 'cyber' ? 1.25 : intensity === 'subtle' ? 0.78 : 1;
  return {
    intensity,
    caret,
    textFx,
    textFxEnabled,
    textFxDensity,
    executionStepFx,
    executionStepFxEnabled,
    reducedMotion,
    enabled,
    richEnabled,
    cyber: enabled && intensity === 'cyber',
  };
}

// ---------------------------------------------------------------------------
// Theme-aware RGB extraction for micro Canvas2D widgets
// ---------------------------------------------------------------------------

export interface AsciiRgbPalette {
  accent: [number, number, number];
  accent2: [number, number, number];
  isLight: boolean;
}

function parseCssColorToRgb(raw: string): [number, number, number] | null {
  const value = raw.trim();
  if (!value) return null;
  if (value.startsWith('#')) {
    const hex = value.slice(1);
    if (hex.length === 3) {
      const r = Number.parseInt(hex[0] + hex[0], 16);
      const g = Number.parseInt(hex[1] + hex[1], 16);
      const b = Number.parseInt(hex[2] + hex[2], 16);
      if ([r, g, b].every(Number.isFinite)) return [r, g, b];
    } else if (hex.length >= 6) {
      const r = Number.parseInt(hex.slice(0, 2), 16);
      const g = Number.parseInt(hex.slice(2, 4), 16);
      const b = Number.parseInt(hex.slice(4, 6), 16);
      if ([r, g, b].every(Number.isFinite)) return [r, g, b];
    }
    return null;
  }
  const rgbMatch = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(value);
  if (rgbMatch) {
    return [
      Math.round(Number(rgbMatch[1])),
      Math.round(Number(rgbMatch[2])),
      Math.round(Number(rgbMatch[3])),
    ];
  }
  return null;
}

export function readAsciiThemePalette(): AsciiRgbPalette {
  const fallback: AsciiRgbPalette = {
    accent: [124, 140, 255],
    accent2: [55, 194, 168],
    isLight: false,
  };
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return fallback;
  }
  try {
    const root = document.documentElement;
    const style = window.getComputedStyle(root);
    const accent =
      parseCssColorToRgb(style.getPropertyValue('--ugs-color-accent')) ??
      fallback.accent;
    const accent2 =
      parseCssColorToRgb(style.getPropertyValue('--ugs-color-accent-2')) ??
      fallback.accent2;
    const colorScheme = style.colorScheme?.toLowerCase() ?? '';
    const isLight =
      colorScheme.includes('light') ||
      root.dataset.ugsStyle === 'daylight' ||
      root.dataset.ugsStyle === 'cherry-light';
    return { accent, accent2, isLight };
  } catch {
    return fallback;
  }
}

export function rgba(rgb: readonly [number, number, number], alpha: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

// ---------------------------------------------------------------------------
// Trailing unclosed fence detection (raw markdown before repairMarkdown closes it)
// ---------------------------------------------------------------------------

export interface TrailingOpenFence {
  lang: string | null;
  lineCount: number;
  structured: boolean;
}

const OPEN_FENCE_RE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const STRUCTURED_FENCE_LANGS = new Set([
  'mermaid',
  'mmd',
  'svg',
  'worldmodel',
  'world',
  'comfyui',
  'comfy',
]);

/**
 * Inspects raw markdown text (before `repairMarkdown` auto-closes dangling
 * fences) and returns info about the trailing unclosed fenced block, if any.
 */
export function detectTrailingOpenFence(rawMarkdown: string): TrailingOpenFence | null {
  if (!rawMarkdown) return null;
  const lines = rawMarkdown.split('\n');
  let open: { mark: string; len: number; lang: string | null; startLine: number } | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const m = OPEN_FENCE_RE.exec(line);
    if (!m) continue;
    const seq = m[2];
    const mark = seq[0];
    const len = seq.length;
    const info = m[3].trim();

    if (!open) {
      const langToken = info.split(/\s+/u)[0]?.replace(/^\{?\.?/u, '').replace(/\}?$/u, '').toLowerCase() || null;
      open = { mark, len, lang: langToken, startLine: i };
    } else if (mark === open.mark && len >= open.len && info === '') {
      open = null;
    }
  }

  if (!open) return null;
  const lineCount = Math.max(1, lines.length - open.startLine - 1);
  return {
    lang: open.lang,
    lineCount,
    structured: open.lang != null && STRUCTURED_FENCE_LANGS.has(open.lang),
  };
}
