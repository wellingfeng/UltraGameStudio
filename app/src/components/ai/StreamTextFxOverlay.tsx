import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { StreamTextFxPreset } from '@/lib/appearance';
import { t, type Locale, type TranslationKey } from '@/lib/i18n';
import { useStreamAsciiConfig } from './lib/asciiStream';
import {
  collectTrailingTextSamples,
  StreamTextFxEngine,
  type ActiveStreamTextFxPreset,
} from './lib/streamTextFxEngine';

const SETTLE_GRACE_MS = 380;

/**
 * Single transparent Canvas2D overlay mounted inside `.ai-stream-markdown`
 * strictly while streaming (plus a brief 380ms particle decay window).
 * Never mutates markdown DOM nodes and mounts nothing for settled messages.
 */
export function StreamTextFxOverlay({
  containerRef,
  text,
  streaming,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  text: string;
  streaming: boolean;
}) {
  const cfg = useStreamAsciiConfig();
  const enabled = cfg.textFxEnabled && cfg.textFx !== 'off';
  const [draining, setDraining] = useState(false);
  const active = enabled && (streaming || draining);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<StreamTextFxEngine | null>(null);
  const prevLenRef = useRef(text.length);
  const wasStreamingRef = useRef(streaming);

  // Keep canvas alive briefly after streaming flips false so in-flight particles settle smoothly.
  useEffect(() => {
    if (streaming) {
      wasStreamingRef.current = true;
      setDraining(false);
      return;
    }
    if (wasStreamingRef.current && enabled) {
      wasStreamingRef.current = false;
      setDraining(true);
      const timer = window.setTimeout(() => setDraining(false), SETTLE_GRACE_MS);
      return () => window.clearTimeout(timer);
    }
    wasStreamingRef.current = false;
    setDraining(false);
  }, [streaming, enabled]);

  // Create & tear down engine only while active
  useEffect(() => {
    if (!active) {
      engineRef.current?.dispose();
      engineRef.current = null;
      return;
    }
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const engine = new StreamTextFxEngine(canvas, container);
    engineRef.current = engine;

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => engine.resize());
      ro.observe(container);
    }

    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver((entries) => {
        engine.setVisible(entries.some((e) => e.isIntersecting));
      });
      io.observe(container);
    }

    const onVis = () => {
      engine.setVisible(!document.hidden);
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      document.removeEventListener('visibilitychange', onVis);
      io?.disconnect();
      ro?.disconnect();
      engine.dispose();
      if (engineRef.current === engine) {
        engineRef.current = null;
      }
    };
  }, [active, containerRef]);

  // Emit particles when new text arrives during streaming
  useLayoutEffect(() => {
    const prevLen = prevLenRef.current;
    const nextLen = text.length;
    prevLenRef.current = nextLen;

    if (!streaming || !enabled || cfg.textFx === 'off') return;
    const delta = nextLen - prevLen;
    if (delta <= 0) return;

    const container = containerRef.current;
    const canvas = canvasRef.current;
    const engine = engineRef.current;
    if (!container || !canvas || !engine) return;

    engine.resize();
    const samples = collectTrailingTextSamples(container, canvas, delta);
    for (const sample of samples) {
      engine.emit(cfg.textFx, sample.rect, sample.kind, cfg.textFxDensity);
    }
  }, [text, streaming, enabled, cfg.textFx, cfg.textFxDensity, containerRef]);

  if (!active) return null;

  return (
    <canvas
      ref={canvasRef}
      className="ai-stream-text-fx-canvas"
      data-ugs-stream-text-fx={cfg.textFx}
      aria-hidden="true"
    />
  );
}

// ---------------------------------------------------------------------------
// Live Interactive Preview Widget for Settings > Appearance
// ---------------------------------------------------------------------------

export const STREAM_TEXT_FX_DESC_KEYS: Record<StreamTextFxPreset, TranslationKey> = {
  off: 'settings.streamTextFxDescOff',
  'pixel-assemble': 'settings.streamTextFxDescPixelAssemble',
  'phosphor-sparks': 'settings.streamTextFxDescPhosphorSparks',
  'bayer-dither': 'settings.streamTextFxDescBayerDither',
  'glyph-resolve': 'settings.streamTextFxDescGlyphResolve',
  'voxel-drop': 'settings.streamTextFxDescVoxelDrop',
  'scanline-sweep': 'settings.streamTextFxDescScanlineSweep',
  'ember-trail': 'settings.streamTextFxDescEmberTrail',
  'ugs-signature': 'settings.streamTextFxDescUgsSignature',
};

const PREVIEW_PARTS_ZH = [
  { text: '已开启 ', kind: 'text' as const },
  { text: 'ShadowDepthPass', kind: 'code' as const },
  { text: ' 实例化合批，DrawCall 降低 ', kind: 'text' as const },
  { text: '-62%', kind: 'num' as const },
  { text: '，帧率稳定 ', kind: 'text' as const },
  { text: '60 FPS', kind: 'num' as const },
  { text: '。', kind: 'text' as const },
];

const PREVIEW_PARTS_EN = [
  { text: 'Enabled ', kind: 'text' as const },
  { text: 'ShadowDepthPass', kind: 'code' as const },
  { text: ' instancing: DrawCalls ', kind: 'text' as const },
  { text: '-62%', kind: 'num' as const },
  { text: ', steady ', kind: 'text' as const },
  { text: '60 FPS', kind: 'num' as const },
  { text: '.', kind: 'text' as const },
];

export function StreamTextFxPreview({
  preset,
  locale,
}: {
  preset: StreamTextFxPreset;
  locale: Locale;
}) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<StreamTextFxEngine | null>(null);
  const parts = locale === 'zh-CN' ? PREVIEW_PARTS_ZH : PREVIEW_PARTS_EN;
  const totalLen = parts.reduce((sum, p) => sum + p.text.length, 0);
  const [visibleChars, setVisibleChars] = useState(totalLen);
  const [runKey, setRunKey] = useState(0);

  const replay = useCallback(() => {
    engineRef.current?.clear();
    setVisibleChars(0);
    setRunKey((k) => k + 1);
  }, []);

  // Trigger a fresh animated playback whenever the preset changes
  useEffect(() => {
    if (preset === 'off') {
      engineRef.current?.clear();
      setVisibleChars(totalLen);
      return;
    }
    setVisibleChars(0);
    setRunKey((k) => k + 1);
  }, [preset, totalLen]);

  // Mount canvas engine for preview stage
  useEffect(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas || preset === 'off') {
      engineRef.current?.dispose();
      engineRef.current = null;
      return;
    }
    const engine = new StreamTextFxEngine(canvas, stage, { maxParticles: 96, maxMasks: 32 });
    engineRef.current = engine;
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => engine.resize());
      ro.observe(stage);
    }
    return () => {
      ro?.disconnect();
      engine.dispose();
      if (engineRef.current === engine) engineRef.current = null;
    };
  }, [preset]);

  // Stream characters step-by-step for preview
  useEffect(() => {
    if (preset === 'off') return;
    let cur = 0;
    const timer = window.setInterval(() => {
      cur += 1;
      if (cur > totalLen) {
        window.clearInterval(timer);
        return;
      }
      setVisibleChars(cur);
    }, 34);
    return () => window.clearInterval(timer);
  }, [preset, runKey, totalLen]);

  // Emit particles on each newly revealed character in the preview stage
  useLayoutEffect(() => {
    if (preset === 'off' || visibleChars <= 0) return;
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    const engine = engineRef.current;
    if (!stage || !canvas || !engine) return;
    engine.resize();
    const samples = collectTrailingTextSamples(stage, canvas, 1);
    for (const sample of samples) {
      engine.emit(preset as ActiveStreamTextFxPreset, sample.rect, sample.kind, 1);
    }
  }, [visibleChars, preset]);

  let remaining = visibleChars;
  const rendered = parts.map((part, idx) => {
    if (remaining <= 0) return null;
    const slice = part.text.slice(0, remaining);
    remaining -= slice.length;
    if (!slice) return null;
    if (part.kind === 'code') {
      return (
        <code
          key={idx}
          className="rounded border border-accent/25 bg-accent/12 px-1 py-0.5 font-mono text-[11px] text-accent"
        >
          {slice}
        </code>
      );
    }
    if (part.kind === 'num') {
      return (
        <span key={idx} className="font-mono font-semibold text-accent-2">
          {slice}
        </span>
      );
    }
    return <span key={idx}>{slice}</span>;
  });

  return (
    <div
      className="mt-3 rounded-lg border border-border-soft bg-panel p-3"
      data-ugs-text-fx-preview={preset}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[11px] text-fg-dim">
          {t(locale, STREAM_TEXT_FX_DESC_KEYS[preset])}
        </span>
        {preset !== 'off' && (
          <button
            type="button"
            onClick={replay}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border-soft bg-bg-alt px-2 py-0.5 text-[11px] text-fg-dim transition-colors hover:border-accent/40 hover:text-fg"
          >
            <RefreshCw size={11} />
            {t(locale, 'settings.streamTextFxPreviewReplay')}
          </button>
        )}
      </div>
      <div
        ref={stageRef}
        className="relative min-h-[38px] overflow-hidden rounded-md border border-border-soft/80 bg-bg px-3 py-2 text-[12.5px] leading-relaxed text-fg"
      >
        <div className="relative z-[2] min-h-[20px]">
          {rendered}
          {preset !== 'off' && visibleChars < totalLen && (
            <span
              className="ai-caret ai-ascii-caret ai-ascii-caret--inline"
              data-ugs-ascii-caret="phosphor"
              aria-hidden="true"
            />
          )}
        </div>
        {preset !== 'off' && (
          <canvas
            ref={canvasRef}
            className="ai-stream-text-fx-canvas"
            aria-hidden="true"
          />
        )}
      </div>
    </div>
  );
}
