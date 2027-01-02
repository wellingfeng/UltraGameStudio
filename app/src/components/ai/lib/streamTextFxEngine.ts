import type { StreamTextFxPreset } from '@/lib/appearance';
import { readAsciiThemePalette, rgba } from './asciiStream';

export type ActiveStreamTextFxPreset = Exclude<StreamTextFxPreset, 'off'>;

export type TextFxSemanticKind = 'text' | 'code' | 'num' | 'pre';

export interface TextFxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TextFxSample {
  rect: TextFxRect;
  kind: TextFxSemanticKind;
}

export interface TextFxPalette {
  accent: string;
  accent2: string;
  warm: string;
  sparkFlash: string;
  bgColor: string;
  isLight: boolean;
}

interface TextFxParticle {
  mode: 'assemble' | 'spark' | 'trail' | 'bounce' | 'ember';
  x: number;
  y: number;
  px?: number;
  py?: number;
  sx?: number;
  sy?: number;
  tx?: number;
  ty?: number;
  vx?: number;
  vy?: number;
  g?: number;
  drag?: number;
  floorY?: number;
  size: number;
  snap: number;
  color: string;
  hotColor?: string;
  age: number;
  life: number;
}

interface TextFxMask {
  type: 'bayer' | 'pixel' | 'glyph' | 'scan' | 'glow' | 'drop';
  x: number;
  y: number;
  w: number;
  h: number;
  age: number;
  life: number;
  color: string;
  seed: number;
}

const BAYER_4X4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
] as const;

const SCRAMBLE_GLYPHS = '░▒▓█▪▫■□⊞⊡∷⋮⋯';
const MAX_CANVAS_CSS_HEIGHT = 1600;
const NUMBER_TOKEN_RE = /[\d%±+\-.,]+(?:ms|fps|px|mb|kb|db|cm|hz|s)?/i;

let activeTextFxLoops = 0;

/** Test helper guarding zero-idle-rAF invariant once streaming settles or fx is off. */
export function getActiveStreamTextFxCanvasCount(): number {
  return activeTextFxLoops;
}

function isOpaqueCssColor(color: string | null | undefined): boolean {
  if (!color) return false;
  const trimmed = color.trim().toLowerCase();
  if (!trimmed || trimmed === 'transparent' || trimmed === 'none') return false;
  const rgbaMatch = /^rgba\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*,\s*([\d.]+)\s*\)$/.exec(trimmed);
  if (rgbaMatch) {
    return Number(rgbaMatch[1]) > 0.12;
  }
  return true;
}

export function resolveContainerBgColor(container: HTMLElement | null): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return '#111620';
  }
  try {
    let cur: HTMLElement | null = container;
    while (cur) {
      const bg = window.getComputedStyle(cur).backgroundColor;
      if (isOpaqueCssColor(bg)) return bg;
      cur = cur.parentElement;
    }
    const rootStyle = window.getComputedStyle(document.documentElement);
    const panelBg = rootStyle.getPropertyValue('--ugs-color-panel').trim();
    if (panelBg) return panelBg;
    const rootBg = rootStyle.getPropertyValue('--ugs-color-bg').trim();
    if (rootBg) return rootBg;
  } catch {
    // Fallback below
  }
  return '#111620';
}

export function readStreamTextFxPalette(container: HTMLElement | null): TextFxPalette {
  const base = readAsciiThemePalette();
  const bgColor = resolveContainerBgColor(container);
  let warm = base.isLight ? '#d97706' : '#eab308';
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    try {
      const warnVar = window
        .getComputedStyle(document.documentElement)
        .getPropertyValue('--ugs-status-warning')
        .trim();
      if (warnVar) warm = warnVar;
    } catch {
      // Keep default warm amber
    }
  }
  return {
    accent: rgba(base.accent, 1),
    accent2: rgba(base.accent2, 1),
    warm,
    // Pure white disappears on light themes; use high-contrast dark slate on light surfaces.
    sparkFlash: base.isLight ? '#0f172a' : '#ffffff',
    bgColor,
    isLight: base.isLight,
  };
}

/**
 * Pure canvas particle & reveal-mask engine supporting all 8 streaming text effects.
 * Runs rAF strictly on-demand while particles/masks are alive and stops immediately at 0.
 */
export class StreamTextFxEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly container: HTMLElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly maxParticles: number;
  private readonly maxMasks: number;
  private particles: TextFxParticle[] = [];
  private masks: TextFxMask[] = [];
  private rafId = 0;
  private lastTime = 0;
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;
  private visible = true;
  private disposed = false;
  private bgColor = '#111620';
  private isLight = false;

  constructor(
    canvas: HTMLCanvasElement,
    container: HTMLElement,
    options?: { maxParticles?: number; maxMasks?: number },
  ) {
    this.canvas = canvas;
    this.container = container;
    this.maxParticles = options?.maxParticles ?? 140;
    this.maxMasks = options?.maxMasks ?? 48;
    let ctx: CanvasRenderingContext2D | null = null;
    if (typeof navigator === 'undefined' || !/jsdom/i.test(navigator.userAgent)) {
      try {
        ctx = canvas.getContext('2d');
      } catch {
        ctx = null;
      }
    }
    this.ctx = ctx;
    this.resize();
  }

  get activeParticleCount(): number {
    return this.particles.length;
  }

  get activeMaskCount(): number {
    return this.masks.length;
  }

  get isRunning(): boolean {
    return this.rafId !== 0;
  }

  setVisible(visible: boolean): void {
    this.visible = visible;
    if (!visible) {
      this.stopLoop();
    } else if (this.particles.length > 0 || this.masks.length > 0) {
      this.ensureLoop();
    }
  }

  resize(): void {
    if (this.disposed) return;
    const rect = this.container.getBoundingClientRect();
    const w = Math.max(1, Math.floor(rect.width));
    const fullH = Math.max(1, Math.floor(rect.height));
    const h = Math.min(fullH, MAX_CANVAS_CSS_HEIGHT);
    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;

    // Anchor canvas to the bottom of very tall containers so live frontier stays covered
    // without exceeding GPU texture limits.
    const topOffset = Math.max(0, fullH - h);
    this.canvas.style.top = `${topOffset}px`;
    this.canvas.style.height = `${h}px`;

    if (this.cssW === w && this.cssH === h && this.dpr === dpr) return;
    this.cssW = w;
    this.cssH = h;
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.floor(w * dpr));
    this.canvas.height = Math.max(1, Math.floor(h * dpr));
    if (this.ctx) {
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  clear(): void {
    this.particles.length = 0;
    this.masks.length = 0;
    this.stopLoop();
    if (this.ctx) {
      this.ctx.clearRect(0, 0, this.cssW, this.cssH);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
  }

  private pushParticle(p: TextFxParticle): void {
    if (this.particles.length >= this.maxParticles) {
      this.particles.shift();
    }
    this.particles.push(p);
  }

  private pushMask(m: TextFxMask): void {
    if (this.masks.length >= this.maxMasks) {
      this.masks.shift();
    }
    this.masks.push(m);
  }

  emit(
    preset: ActiveStreamTextFxPreset,
    rect: TextFxRect,
    kind: TextFxSemanticKind = 'text',
    density = 1,
  ): void {
    if (this.disposed) return;
    const pal = readStreamTextFxPalette(this.container);
    this.bgColor = pal.bgColor;
    this.isLight = pal.isLight;

    const dens = Math.max(0.5, Math.min(1.5, density));
    const isHighlight = kind === 'code' || kind === 'num';
    const primary = kind === 'num' ? pal.accent2 : pal.accent;
    const secondary = isHighlight ? pal.sparkFlash : pal.accent2;
    const cx = rect.x + rect.w * 0.5;
    const cy = rect.y + rect.h * 0.5;

    if (preset === 'pixel-assemble') {
      const shards = Math.max(2, Math.round(4 * dens));
      for (let i = 0; i < shards; i += 1) {
        const tx = rect.x + Math.random() * Math.max(6, rect.w);
        const ty = rect.y + Math.random() * Math.max(10, rect.h);
        const ang = Math.random() * Math.PI * 2;
        const dist = 10 + Math.random() * 14;
        this.pushParticle({
          mode: 'assemble',
          sx: tx + Math.cos(ang) * dist,
          sy: ty + Math.sin(ang) * dist,
          tx,
          ty,
          x: tx,
          y: ty,
          size: i === 0 ? 3 : 2,
          snap: 2,
          color: i % 2 === 0 ? primary : secondary,
          age: 0,
          life: 165 + Math.random() * 65,
        });
      }
      const dust = Math.max(1, Math.round(1.4 * dens));
      for (let i = 0; i < dust; i += 1) {
        this.pushParticle({
          mode: 'spark',
          x: cx,
          y: cy,
          vx: 0.4 + Math.random() * 1.1,
          vy: -0.6 - Math.random() * 0.9,
          g: 0.03,
          drag: 0.94,
          size: 2,
          snap: 2,
          color: secondary,
          age: 0,
          life: 220 + Math.random() * 80,
        });
      }
      this.pushMask({
        type: 'pixel',
        x: rect.x - 1,
        y: rect.y,
        w: Math.max(8, rect.w + 2),
        h: Math.max(14, rect.h),
        age: 0,
        life: 155,
        color: primary,
        seed: Math.random() * 50,
      });
    } else if (preset === 'phosphor-sparks') {
      const count = Math.max(2, Math.round((isHighlight ? 6 : 4) * dens));
      for (let i = 0; i < count; i += 1) {
        const spread = (Math.random() - 0.5) * 1.5;
        const spd = 1.1 + Math.random() * 2.1;
        this.pushParticle({
          mode: 'trail',
          x: rect.x + rect.w * 0.75,
          y: cy + (Math.random() - 0.5) * rect.h * 0.5,
          px: rect.x + rect.w * 0.75,
          py: cy,
          vx: Math.cos(spread) * spd + 0.55,
          vy: Math.sin(spread) * spd - 0.35,
          g: 0.045,
          drag: 0.93,
          size: Math.random() < 0.3 ? 3 : 2,
          snap: 1,
          color: i === 0 ? pal.sparkFlash : i % 2 === 0 ? primary : secondary,
          age: 0,
          life: 200 + Math.random() * 140,
        });
      }
      this.pushMask({
        type: 'glow',
        x: rect.x - 2,
        y: rect.y - 1,
        w: Math.max(8, rect.w + 4),
        h: Math.max(14, rect.h + 2),
        age: 0,
        life: 150,
        color: primary,
        seed: 0,
      });
    } else if (preset === 'bayer-dither') {
      this.pushMask({
        type: 'bayer',
        x: rect.x - 1,
        y: rect.y - 1,
        w: Math.max(10, rect.w + 3),
        h: Math.max(15, rect.h + 2),
        age: 0,
        life: 220,
        color: primary,
        seed: Math.random() * 16,
      });
      if (Math.random() < 0.55 * dens) {
        this.pushParticle({
          mode: 'spark',
          x: cx,
          y: rect.y + 2,
          vx: (Math.random() - 0.5) * 0.4,
          vy: -0.45 - Math.random() * 0.4,
          g: -0.01,
          drag: 0.97,
          size: 2,
          snap: 2,
          color: primary,
          age: 0,
          life: 230,
        });
      }
    } else if (preset === 'glyph-resolve') {
      this.pushMask({
        type: 'glyph',
        x: rect.x - 1,
        y: rect.y - 1,
        w: Math.max(10, rect.w + 2),
        h: Math.max(15, rect.h + 2),
        age: 0,
        life: 170,
        color: primary,
        seed: Math.floor(Math.random() * 100),
      });
      const count = Math.max(1, Math.round(2 * dens));
      for (let i = 0; i < count; i += 1) {
        this.pushParticle({
          mode: 'spark',
          x: rect.x + rect.w,
          y: cy + (Math.random() - 0.5) * 8,
          vx: 0.6 + Math.random() * 0.9,
          vy: (Math.random() - 0.5) * 0.6,
          g: 0,
          drag: 0.94,
          size: 2,
          snap: 2,
          color: i === 0 ? primary : secondary,
          age: 0,
          life: 160,
        });
      }
    } else if (preset === 'voxel-drop') {
      const count = Math.max(2, Math.round(4 * dens));
      for (let i = 0; i < count; i += 1) {
        const dir = i % 2 === 0 ? 1 : -1;
        this.pushParticle({
          mode: 'bounce',
          x: cx + (Math.random() - 0.5) * rect.w * 0.6,
          y: rect.y + rect.h - 2,
          vx: dir * (0.65 + Math.random() * 1.15),
          vy: -(1.4 + Math.random() * 1.3),
          g: 0.14,
          drag: 0.96,
          floorY: rect.y + rect.h + 1,
          size: 2.5,
          snap: 2,
          color: i === 0 ? pal.sparkFlash : i % 2 === 0 ? primary : secondary,
          age: 0,
          life: 270 + Math.random() * 90,
        });
      }
      this.pushMask({
        type: 'drop',
        x: rect.x - 1,
        y: rect.y - 1,
        w: Math.max(10, rect.w + 2),
        h: Math.max(15, rect.h + 2),
        age: 0,
        life: 140,
        color: primary,
        seed: 0,
      });
    } else if (preset === 'scanline-sweep') {
      this.pushMask({
        type: 'scan',
        x: rect.x - 1,
        y: rect.y - 2,
        w: Math.max(10, rect.w + 3),
        h: Math.max(16, rect.h + 4),
        age: 0,
        life: 210,
        color: primary,
        seed: 0,
      });
      const count = Math.max(1, Math.round(2.5 * dens));
      for (let i = 0; i < count; i += 1) {
        this.pushParticle({
          mode: 'spark',
          x: rect.x + Math.random() * Math.max(6, rect.w),
          y: rect.y + Math.random() * rect.h,
          vx: 0.15 + Math.random() * 0.3,
          vy: -(0.35 + Math.random() * 0.65),
          g: -0.015,
          drag: 0.98,
          size: 2,
          snap: 1,
          color: i === 0 ? secondary : primary,
          age: 0,
          life: 300 + Math.random() * 120,
        });
      }
    } else if (preset === 'ember-trail') {
      const count = Math.max(3, Math.round(6 * dens));
      for (let i = 0; i < count; i += 1) {
        this.pushParticle({
          mode: 'ember',
          x: rect.x + rect.w * (0.4 + Math.random() * 0.6),
          y: cy + (Math.random() - 0.5) * rect.h * 0.7,
          vx: (Math.random() - 0.35) * 1.1,
          vy: -(0.75 + Math.random() * 1.6),
          g: -0.045,
          drag: 0.96,
          size: Math.random() < 0.35 ? 3 : 2,
          snap: 2,
          color: primary,
          hotColor: pal.warm,
          age: 0,
          life: 280 + Math.random() * 200,
        });
      }
      this.pushMask({
        type: 'glow',
        x: rect.x - 2,
        y: rect.y - 1,
        w: Math.max(10, rect.w + 4),
        h: Math.max(15, rect.h + 2),
        age: 0,
        life: 160,
        color: pal.warm,
        seed: 0,
      });
    } else if (preset === 'ugs-signature') {
      if (kind === 'pre') {
        this.pushMask({
          type: 'scan',
          x: rect.x - 1,
          y: rect.y - 1,
          w: Math.max(10, rect.w + 2),
          h: Math.max(15, rect.h + 2),
          age: 0,
          life: 170,
          color: pal.accent2,
          seed: 0,
        });
      } else if (isHighlight) {
        const count = Math.max(3, Math.round(5 * dens));
        for (let i = 0; i < count; i += 1) {
          const ang = (Math.random() - 0.5) * 2.2;
          const spd = 1.0 + Math.random() * 1.6;
          this.pushParticle({
            mode: 'spark',
            x: cx,
            y: cy,
            vx: Math.cos(ang) * spd + 0.3,
            vy: Math.sin(ang) * spd - 0.4,
            g: 0.03,
            drag: 0.94,
            size: i === 0 ? 3 : 2,
            snap: 2,
            color:
              kind === 'num'
                ? pal.accent2
                : i % 2 === 0
                  ? pal.accent
                  : pal.sparkFlash,
            age: 0,
            life: 240 + Math.random() * 90,
          });
        }
        this.pushMask({
          type: 'glow',
          x: rect.x - 2,
          y: rect.y - 1,
          w: Math.max(10, rect.w + 4),
          h: Math.max(15, rect.h + 2),
          age: 0,
          life: 190,
          color: kind === 'num' ? pal.accent2 : pal.accent,
          seed: 0,
        });
      } else {
        this.pushMask({
          type: 'bayer',
          x: rect.x - 1,
          y: rect.y - 1,
          w: Math.max(10, rect.w + 2),
          h: Math.max(15, rect.h + 2),
          age: 0,
          life: 160,
          color: pal.accent,
          seed: Math.random() * 16,
        });
        const count = Math.max(1, Math.round(1.6 * dens));
        for (let i = 0; i < count; i += 1) {
          const tx = cx + (Math.random() - 0.5) * rect.w;
          const ty = cy + (Math.random() - 0.5) * rect.h * 0.5;
          this.pushParticle({
            mode: 'assemble',
            sx: tx + (Math.random() - 0.5) * 16,
            sy: ty - 6 - Math.random() * 8,
            tx,
            ty,
            x: tx,
            y: ty,
            size: 2,
            snap: 2,
            color: i === 0 ? pal.accent : pal.accent2,
            age: 0,
            life: 150,
          });
        }
      }
    }

    this.ensureLoop();
  }

  private ensureLoop(): void {
    if (
      this.disposed ||
      !this.ctx ||
      !this.visible ||
      this.rafId !== 0 ||
      typeof window === 'undefined'
    ) {
      return;
    }
    if (typeof document !== 'undefined' && document.hidden) return;
    activeTextFxLoops += 1;
    this.lastTime = performance.now();
    const tick = (now: number) => {
      if (this.disposed || !this.visible || (typeof document !== 'undefined' && document.hidden)) {
        this.stopLoop();
        return;
      }
      const dt = Math.min(40, Math.max(1, now - this.lastTime));
      this.lastTime = now;
      this.step(dt);
      this.draw();
      if (this.particles.length > 0 || this.masks.length > 0) {
        this.rafId = window.requestAnimationFrame(tick);
      } else {
        this.stopLoop();
      }
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private stopLoop(): void {
    if (this.rafId !== 0) {
      if (typeof window !== 'undefined') {
        window.cancelAnimationFrame(this.rafId);
      }
      this.rafId = 0;
      activeTextFxLoops = Math.max(0, activeTextFxLoops - 1);
    }
  }

  /** Public step helper so unit tests can advance simulation deterministically. */
  step(dt: number): void {
    const f = dt / 16.67;
    for (let i = this.masks.length - 1; i >= 0; i -= 1) {
      const m = this.masks[i];
      m.age += dt;
      if (m.age >= m.life) this.masks.splice(i, 1);
    }
    for (let i = this.particles.length - 1; i >= 0; i -= 1) {
      const p = this.particles[i];
      p.age += dt;
      if (p.age >= p.life) {
        this.particles.splice(i, 1);
        continue;
      }
      const t = p.age / p.life;
      if (p.mode === 'assemble' && p.sx != null && p.sy != null && p.tx != null && p.ty != null) {
        const ease = 1 - Math.pow(1 - t, 3);
        p.x = p.sx + (p.tx - p.sx) * ease;
        p.y = p.sy + (p.ty - p.sy) * ease;
      } else {
        p.px = p.x;
        p.py = p.y;
        const drag = Math.pow(p.drag ?? 0.95, f);
        p.vx = (p.vx ?? 0) * drag;
        p.vy = (p.vy ?? 0) * drag + (p.g ?? 0) * f;
        p.x += p.vx * f;
        p.y += p.vy * f;
        if (p.mode === 'bounce' && p.floorY != null && p.y > p.floorY) {
          p.y = p.floorY;
          p.vy = -(p.vy ?? 0) * 0.45;
          p.vx = (p.vx ?? 0) * 0.8;
        }
      }
    }
  }

  draw(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    ctx.clearRect(0, 0, this.cssW, this.cssH);

    const flashColor = this.isLight ? '#0f172a' : '#ffffff';

    for (const m of this.masks) {
      const t = Math.min(1, m.age / m.life);
      if (m.type === 'bayer') {
        const cell = 3;
        const cols = Math.ceil(m.w / cell);
        const rows = Math.ceil(m.h / cell);
        for (let r = 0; r < rows; r += 1) {
          for (let c = 0; c < cols; c += 1) {
            const thresh = (BAYER_4X4[(r & 3) * 4 + (c & 3)] + 0.5) / 16;
            if (t < thresh * 0.92) {
              const edge = thresh * 0.92 - t;
              ctx.fillStyle = edge < 0.16 ? m.color : this.bgColor;
              ctx.globalAlpha = edge < 0.16 ? 0.88 : 0.92;
              ctx.fillRect(
                Math.round(m.x + c * cell),
                Math.round(m.y + r * cell),
                cell,
                cell,
              );
            }
          }
        }
        ctx.globalAlpha = 1;
      } else if (m.type === 'pixel') {
        const inv = 1 - t;
        if (inv > 0.15) {
          ctx.fillStyle = this.bgColor;
          ctx.globalAlpha = inv * 0.72;
          ctx.fillRect(Math.round(m.x), Math.round(m.y), Math.round(m.w), Math.round(m.h));
          ctx.fillStyle = m.color;
          ctx.globalAlpha = inv * (this.isLight ? 0.55 : 0.45);
          const step = 4;
          for (let x = 0; x < m.w; x += step) {
            for (let y = 0; y < m.h; y += step) {
              if ((x + y + Math.floor(m.seed)) % 8 < inv * 7) {
                ctx.fillRect(Math.round(m.x + x), Math.round(m.y + y), 2, 2);
              }
            }
          }
          ctx.globalAlpha = 1;
        }
      } else if (m.type === 'glyph') {
        if (t < 0.65) {
          ctx.fillStyle = this.bgColor;
          ctx.globalAlpha = 0.92;
          ctx.fillRect(Math.round(m.x), Math.round(m.y), Math.round(m.w), Math.round(m.h));
          const idx = (Math.floor(m.seed) + Math.floor(m.age / 42)) % SCRAMBLE_GLYPHS.length;
          ctx.fillStyle = m.color;
          ctx.globalAlpha = 0.95;
          ctx.font = '700 13px var(--ugs-mono-font-family), "JetBrains Mono", Consolas, monospace';
          ctx.textBaseline = 'middle';
          ctx.fillText(SCRAMBLE_GLYPHS[idx], m.x + 1, m.y + m.h * 0.52);
        } else {
          ctx.fillStyle = m.color;
          ctx.globalAlpha = (1 - t) * 0.55;
          ctx.fillRect(Math.round(m.x), Math.round(m.y + 1), Math.round(m.w), Math.round(m.h - 2));
        }
        ctx.globalAlpha = 1;
      } else if (m.type === 'scan') {
        const sx = m.x + m.w * t;
        if (t < 0.85) {
          ctx.fillStyle = this.bgColor;
          ctx.globalAlpha = (1 - t) * 0.68;
          ctx.fillRect(
            Math.round(sx),
            Math.round(m.y),
            Math.max(0, Math.round(m.x + m.w - sx)),
            Math.round(m.h),
          );
        }
        ctx.fillStyle = m.color;
        ctx.globalAlpha = (1 - t) * 0.95;
        ctx.fillRect(Math.round(sx) - 1, Math.round(m.y), 2, Math.round(m.h));
        ctx.globalAlpha = (1 - t) * 0.25;
        ctx.fillRect(Math.round(sx) - 5, Math.round(m.y), 6, Math.round(m.h));
        ctx.globalAlpha = 1;
      } else if (m.type === 'glow') {
        ctx.fillStyle = m.color;
        ctx.globalAlpha = Math.pow(1 - t, 1.8) * (this.isLight ? 0.32 : 0.26);
        ctx.fillRect(Math.round(m.x), Math.round(m.y), Math.round(m.w), Math.round(m.h));
        ctx.globalAlpha = 1;
      } else if (m.type === 'drop') {
        const offset = Math.round(((1 - t) * 6) / 2) * 2;
        ctx.fillStyle = m.color;
        ctx.globalAlpha = (1 - t) * 0.58;
        ctx.fillRect(Math.round(m.x), Math.round(m.y - offset), Math.round(m.w), 2);
        ctx.globalAlpha = (1 - t) * 0.22;
        ctx.fillRect(Math.round(m.x), Math.round(m.y + m.h - 2), Math.round(m.w), 2);
        ctx.globalAlpha = 1;
      }
    }

    for (const p of this.particles) {
      const t = Math.min(1, p.age / p.life);
      const alpha =
        p.mode === 'assemble'
          ? t < 0.75
            ? 0.95
            : Math.max(0, (1 - t) * 3.8)
          : Math.max(0, 1 - Math.pow(t, 1.45));
      const snap = p.snap || 0;
      const dx = snap > 1 ? Math.round(p.x / snap) * snap : Math.round(p.x);
      const dy = snap > 1 ? Math.round(p.y / snap) * snap : Math.round(p.y);
      const sz = Math.max(
        1,
        p.size * (p.mode === 'ember' ? 1 - t * 0.55 : 1 - t * 0.25),
      );

      if (p.mode === 'trail' && p.px != null && p.py != null) {
        ctx.strokeStyle = p.color;
        ctx.globalAlpha = alpha * 0.55;
        ctx.lineWidth = Math.max(1, sz * 0.65);
        ctx.beginPath();
        ctx.moveTo(p.px, p.py);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      }

      if (p.mode === 'ember') {
        ctx.fillStyle = t < 0.32 ? flashColor : t < 0.68 ? (p.hotColor ?? p.color) : p.color;
      } else {
        ctx.fillStyle = p.color;
      }
      ctx.globalAlpha = alpha;
      ctx.fillRect(dx - sz * 0.5, dy - sz * 0.5, sz, sz);
    }
    ctx.globalAlpha = 1;
  }
}

// ---------------------------------------------------------------------------
// DOM tail-character Range measurement (zero extra DOM nodes!)
// ---------------------------------------------------------------------------

function isExcludedDecorativeNode(node: Node): boolean {
  let el: HTMLElement | null =
    node.nodeType === Node.ELEMENT_NODE
      ? (node as HTMLElement)
      : node.parentElement;
  while (el) {
    if (
      el.getAttribute('aria-hidden') === 'true' ||
      el.classList.contains('ai-ascii-frontier-cluster') ||
      el.classList.contains('ai-ascii-printhead') ||
      el.classList.contains('ai-ascii-crystallizer')
    ) {
      return true;
    }
    el = el.parentElement;
  }
  return false;
}

function classifyTextNodeKind(node: Text, slice: string): TextFxSemanticKind {
  const el = node.parentElement;
  if (el) {
    if (el.closest('pre')) return 'pre';
    if (el.closest('code')) return 'code';
  }
  if (/\d/.test(slice) && NUMBER_TOKEN_RE.test(slice)) {
    return 'num';
  }
  return 'text';
}

function findTrailingTextNode(container: HTMLElement): Text | null {
  if (typeof document === 'undefined' || typeof document.createTreeWalker !== 'function') {
    return null;
  }
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let last: Text | null = null;
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    if (
      textNode.data &&
      /\S/.test(textNode.data) &&
      !isExcludedDecorativeNode(textNode)
    ) {
      last = textNode;
    }
    current = walker.nextNode();
  }
  return last;
}

/**
 * Measures up to 3 character/token slots at the live trailing edge of `container`
 * using `Range.getClientRects()` relative to `canvas`, without mutating any DOM.
 */
export function collectTrailingTextSamples(
  container: HTMLElement,
  canvas: HTMLCanvasElement,
  deltaChars: number,
): TextFxSample[] {
  const textNode = findTrailingTextNode(container);
  if (!textNode) return [];

  const raw = textNode.data;
  // Trim trailing whitespace so we measure visible characters
  let end = raw.length;
  while (end > 0 && /\s/.test(raw[end - 1])) end -= 1;
  if (end <= 0) return [];

  const spanLen = Math.max(1, Math.min(deltaChars, 6, end));
  const start = Math.max(0, end - spanLen);
  const canvasRect = canvas.getBoundingClientRect();
  if (canvasRect.width <= 0 || canvasRect.height <= 0) return [];

  // Sample 1 to 3 sub-ranges so burst chunks look crisp without flooding particles
  const sampleCount = spanLen <= 2 ? 1 : spanLen <= 4 ? 2 : 3;
  const step = Math.max(1, Math.floor(spanLen / sampleCount));
  const samples: TextFxSample[] = [];

  for (let i = 0; i < sampleCount; i += 1) {
    const segStart = Math.min(end - 1, start + i * step);
    const segEnd = i === sampleCount - 1 ? end : Math.min(end, segStart + step);
    const slice = raw.slice(segStart, segEnd);
    if (!/\S/.test(slice)) continue;
    try {
      const range = document.createRange();
      range.setStart(textNode, segStart);
      range.setEnd(textNode, segEnd);
      const rects = range.getClientRects();
      const target = rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect();
      if (!target || (target.width <= 0 && target.height <= 0)) continue;
      const x = target.left - canvasRect.left;
      const y = target.top - canvasRect.top;
      if (y + target.height < -24 || y > canvasRect.height + 24) continue;
      samples.push({
        rect: {
          x,
          y,
          w: Math.max(8, Math.min(36, target.width)),
          h: Math.max(14, target.height),
        },
        kind: classifyTextNodeKind(textNode, slice),
      });
    } catch {
      // Ignore range errors during concurrent DOM reconciliation
    }
  }

  return samples;
}
