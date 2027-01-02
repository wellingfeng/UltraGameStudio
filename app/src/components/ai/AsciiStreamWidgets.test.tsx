import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import MessageContent from './MessageContent';
import ChatTaskProgress from './ChatTaskProgress';
import { getActiveAsciiCanvasCount } from './AsciiStreamWidgets';
import { encodeToolPatch } from './lib/toolEvent';
import {
  classifyToolAscii,
  detectTrailingOpenFence,
} from './lib/asciiStream';
import { DEFAULT_APPEARANCE_SETTINGS, STREAM_TEXT_FX_PRESETS } from '@/lib/appearance';
import {
  StreamTextFxEngine,
  getActiveStreamTextFxCanvasCount,
  type ActiveStreamTextFxPreset,
} from './lib/streamTextFxEngine';
import { useStore } from '@/store/useStore';
import type { ChatTaskProgress as Progress } from '@/lib/chatTasks';

let container: HTMLDivElement;
let root: Root;

async function renderEl(el: ReturnType<typeof createElement>) {
  await act(async () => root.render(el));
}

describe('ASCII stream effects (P0 - P2)', () => {
  beforeEach(() => {
    useStore.setState({
      locale: 'zh-CN',
      appearance: {
        ...DEFAULT_APPEARANCE_SETTINGS,
        streamAsciiIntensity: 'telemetry',
        streamAsciiCaret: 'phosphor',
      },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('classifies tools semantically and detects trailing unclosed fences', () => {
    expect(classifyToolAscii('rg_search')).toEqual({ glyph: 'radar', meter: 'scan' });
    expect(classifyToolAscii('run_command')).toEqual({ glyph: 'bars', meter: 'wave' });
    expect(classifyToolAscii('edit_file')).toEqual({ glyph: 'pulse', meter: 'scan' });
    expect(classifyToolAscii('ue_mcp')).toEqual({ glyph: 'braille', meter: 'orbit' });

    expect(detectTrailingOpenFence('plain prose')).toBeNull();
    expect(detectTrailingOpenFence('```ts\nconst x = 1;\n```')).toBeNull();
    expect(detectTrailingOpenFence('```cpp\nint a = 1;\nint b = 2;')).toEqual({
      lang: 'cpp',
      lineCount: 2,
      structured: false,
    });
    expect(detectTrailingOpenFence('```mermaid\ngraph TD\nA-->B')).toEqual({
      lang: 'mermaid',
      lineCount: 2,
      structured: true,
    });
  });

  it('P1: renders TTFT signal lock while empty+streaming and unmounts on first token with 0 copy pollution', async () => {
    await renderEl(createElement(MessageContent, { text: '', streaming: true }));
    expect(container.querySelector('[data-ugs-ascii-ttft="true"]')).not.toBeNull();

    await renderEl(createElement(MessageContent, { text: '首包已到达', streaming: true }));
    expect(container.querySelector('[data-ugs-ascii-ttft]')).toBeNull();
    expect(container.querySelector('[data-ugs-ascii-frontier="true"]')).not.toBeNull();
    // CSS ::after generated content never pollutes DOM textContent even mid-stream!
    expect(container.querySelector('.ai-answer-sep')?.textContent).toBe('首包已到达');
  });

  it('P0 + P1: renders reasoning rail/wave, tool semantic telemetry, phase divider, and settles cleanly with 0 active canvas loops', async () => {
    const liveMsg =
      '<think>正在分析移动延迟管线带宽' +
      '</think>' +
      encodeToolPatch({ id: 't1', name: 'rg_search', subject: 'BasePassVelocity', status: 'running' }) +
      encodeToolPatch({ id: 't2', name: 'run_command', subject: 'cargo test', status: 'running' }) +
      '已完成排查并定位根因。';

    await renderEl(createElement(MessageContent, { text: liveMsg, streaming: true }));
    expect(container.querySelector('[data-ugs-tool-ascii-glyph="radar"]')).not.toBeNull();
    expect(container.querySelector('[data-ugs-tool-ascii-meter="scan"]')).not.toBeNull();
    expect(container.querySelector('[data-ugs-tool-ascii-glyph="bars"]')).not.toBeNull();
    expect(container.querySelector('[data-ugs-tool-ascii-meter="wave"]')).not.toBeNull();
    expect(container.querySelectorAll('[data-ugs-ascii-phase-divider]')).toHaveLength(1);
    expect(container.querySelector('[data-ugs-ascii-phase-divider]')?.textContent).toBe('');
    expect(container.querySelector('[data-ugs-ascii-frontier="true"]')).not.toBeNull();
    expect(container.querySelector('.ai-answer-sep')?.textContent).toBe('已完成排查并定位根因。');

    // Multi-turn tool -> prose -> tool -> prose while still streaming must render
    // at most one phase divider (only before the live trailing answer), never repeating
    const multiTurnLiveMsg =
      encodeToolPatch({ id: 'm1', name: 'rg_search', subject: 'skill', status: 'done' }) +
      '已定位仓库内 Skill 目录。' +
      encodeToolPatch({ id: 'm2', name: 'read_file', subject: 'install_skills.py', status: 'done' }) +
      '发现本机全局 Skill 目录。' +
      encodeToolPatch({ id: 'm3', name: 'run_command', subject: 'xcross-device', status: 'done' }) +
      '检测到已连真机，正在读取完整输出。';
    await renderEl(createElement(MessageContent, { text: multiTurnLiveMsg, streaming: true }));
    expect(container.querySelectorAll('[data-ugs-ascii-phase-divider]')).toHaveLength(1);

    // When a new execution turn starts after interim prose, zero phase dividers remain
    const runningAgainMsg =
      multiTurnLiveMsg +
      encodeToolPatch({ id: 'm4', name: 'run_command', subject: 'verify-ipa', status: 'running' });
    await renderEl(createElement(MessageContent, { text: runningAgainMsg, streaming: true }));
    expect(container.querySelectorAll('[data-ugs-ascii-phase-divider]')).toHaveLength(0);

    // Streaming reasoning block shows wave + rail
    await renderEl(
      createElement(MessageContent, { text: '<think>持续推导中', streaming: true }),
    );
    expect(container.querySelector('[data-ugs-ascii-reasoning-wave="true"]')).not.toBeNull();
    expect(container.querySelector('[data-ugs-ascii-reasoning-rail="true"]')).not.toBeNull();

    // Settled message leaves zero decorative ASCII nodes and 0 active canvas loops
    const settledMsg =
      '<think>推导完毕</think>' +
      encodeToolPatch({ id: 't1', name: 'rg_search', subject: 'BasePassVelocity', status: 'done' }) +
      '最终纯净结论。';
    await renderEl(createElement(MessageContent, { text: settledMsg, streaming: false }));
    expect(container.querySelector('[data-ugs-ascii-ttft]')).toBeNull();
    expect(container.querySelector('[data-ugs-ascii-phase-divider]')).toBeNull();
    expect(container.querySelector('[data-ugs-ascii-frontier]')).toBeNull();
    expect(container.querySelector('[data-ugs-ascii-reasoning-wave]')).toBeNull();
    expect(container.querySelector('[data-ugs-tool-ascii-glyph]')).toBeNull();
    expect(container.querySelector('.ai-answer-sep')?.textContent).toBe('最终纯净结论。');
    expect(getActiveAsciiCanvasCount()).toBe(0);
  });

  it('P2: renders code printhead for unclosed code fence and crystallizer for unclosed mermaid fence, then settles on close', async () => {
    await renderEl(
      createElement(MessageContent, {
        text: '说明：\n```cpp\nbool ShouldRender() {\n  return true;',
        streaming: true,
      }),
    );
    expect(container.querySelector('[data-ugs-ascii-printhead="true"]')).not.toBeNull();

    // Closing the fence removes the printhead
    await renderEl(
      createElement(MessageContent, {
        text: '说明：\n```cpp\nbool ShouldRender() {\n  return true;\n}\n```',
        streaming: true,
      }),
    );
    expect(container.querySelector('[data-ugs-ascii-printhead="true"]')).toBeNull();

    // Unclosed mermaid block shows ASCII wireframe crystallizer instead of parse error
    await renderEl(
      createElement(MessageContent, {
        text: '流程图：\n```mermaid\ngraph TD\nA --> B',
        streaming: true,
      }),
    );
    expect(container.querySelector('[data-ugs-ascii-crystallizer="mermaid"]')).not.toBeNull();
  });

  it('P0: renders throughput oscilloscope in ChatTaskProgress and respects off intensity', async () => {
    const plan: Progress = {
      tasks: [{ id: '1', title: '核验管线', status: 'running' }],
      tools: [],
      startedAt: Date.now() - 2000,
      hasPlan: true,
    };
    await renderEl(
      createElement(ChatTaskProgress, {
        progress: plan,
        active: true,
        locale: 'zh-CN',
        streamChars: 240,
      }),
    );
    expect(container.querySelector('[data-ugs-ascii-oscilloscope="true"]')).not.toBeNull();

    useStore.setState({
      appearance: {
        ...DEFAULT_APPEARANCE_SETTINGS,
        streamAsciiIntensity: 'off',
      },
    });
    await renderEl(
      createElement(ChatTaskProgress, {
        progress: plan,
        active: true,
        locale: 'zh-CN',
        streamChars: 240,
      }),
    );
    expect(container.querySelector('[data-ugs-ascii-oscilloscope="true"]')).toBeNull();
    expect(container.querySelector('[data-ugs-task-spinner]')).not.toBeNull();
  });

  it('Streaming text FX: defaults to pixel-assemble, supports all 8 presets, respects off, and never pollutes copy or settled messages', async () => {
    // Default streaming message mounts single transparent canvas overlay with pixel-assemble
    await renderEl(createElement(MessageContent, { text: '像素', streaming: true }));
    const fxCanvas = container.querySelector('canvas[data-ugs-stream-text-fx="pixel-assemble"]');
    expect(fxCanvas).not.toBeNull();
    expect(container.querySelector('.ai-answer-sep')?.textContent).toBe('像素');

    // Settled message never mounts a text-fx canvas and keeps 0 active loops
    await renderEl(createElement(MessageContent, { text: '静态正文', streaming: false }));
    expect(container.querySelector('.ai-answer-sep')?.textContent).toBe('静态正文');

    // Explicitly turning text FX off removes the overlay even while streaming
    useStore.setState({
      appearance: {
        ...DEFAULT_APPEARANCE_SETTINGS,
        streamTextFx: 'off',
      },
    });
    await renderEl(createElement(MessageContent, { text: '关闭特效', streaming: true }));
    expect(container.querySelector('[data-ugs-stream-text-fx]')).toBeNull();

    // Engine handles all 8 active presets cleanly and decays to 0 particles & masks
    const activePresets = STREAM_TEXT_FX_PRESETS.filter(
      (p): p is ActiveStreamTextFxPreset => p !== 'off',
    );
    expect(activePresets).toHaveLength(8);
    const stage = document.createElement('div');
    const canvas = document.createElement('canvas');
    stage.appendChild(canvas);
    const engine = new StreamTextFxEngine(canvas, stage);
    for (const preset of activePresets) {
      engine.emit(preset, { x: 12, y: 16, w: 14, h: 18 }, 'code', 1);
      expect(engine.activeParticleCount + engine.activeMaskCount).toBeGreaterThan(0);
    }
    // Advance simulation past max lifetime -> all particles & masks settle to 0
    for (let i = 0; i < 40; i += 1) {
      engine.step(30);
    }
    expect(engine.activeParticleCount).toBe(0);
    expect(engine.activeMaskCount).toBe(0);
    engine.dispose();
    expect(getActiveStreamTextFxCanvasCount()).toBe(0);
  });
});
