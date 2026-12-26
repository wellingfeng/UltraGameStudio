import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveRendererMarkdown } from './lib/rendererMarkdown';
import { TABLE_BR_MARK } from './lib/tableBr';
import { useStore } from '@/store/useStore';
import type { RendererMarkdownReply, RendererMarkdownRequest } from './lib/rendererMarkdownQueue';

class ParserWorker {
  static instances: ParserWorker[] = [];
  onmessage: ((event: MessageEvent<RendererMarkdownReply>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  posted: RendererMarkdownRequest[] = [];
  constructor(readonly url: URL, readonly options: WorkerOptions) { ParserWorker.instances.push(this); }
  postMessage(request: RendererMarkdownRequest) { this.posted.push(request); }
  terminate() {}
  deliver(index: number) {
    const request = this.posted[index];
    const result = deriveRendererMarkdown(request.text, request.streaming);
    this.onmessage?.({ data: { revision: request.revision, result } } as MessageEvent<RendererMarkdownReply>);
  }
}

import MessageContent from './MessageContent';
import Markdown from './Markdown';

// Exact table emitted by gemini-4-neon in session 42c472ff (screenshot report).
const SCREENSHOT_SECTION = [
  '## 四、汇总后的推荐落地路线',
  '',
  '| 阶段 | 落地内容 | 特点与前置门控 |',
  '| :---: | --- | --- |',
  '| **P0（零误判快赢）** | ① 载具内 NPC 门控（补出租车识别 + 热切换/出池刷新 + 白名单）<br>② 移动端画质表补齐 `Dynamic.*` & `HalfView` 档位上限<br>③ `MoonDynamic.ProjectMobile` 延迟读 GBufferA + `DefaultLit` 背面早退 + 硬件 PCF | 改动小、零误判、Android 立即见效（① 同时覆盖 iOS）。 |',
  '| **P1（载具与 C0 静态治本）** | ① 合入 `VehicleGrouping` + 静止车降 `Tier 1` 持久复用 + 刚体 `VehicleMaxAgeMs` + `VehicleMidSimplifyRatio`<br>② 移动端动态深度合并 RenderPass（Mobile BatchDepth）<br>③ 缩小移动端 `NearStatic.AtlasSize`，对 `@2/@3` 做 `NearStatic.Mode=3` 真机 A/B | 解决停靠/行驶载具多 Pass 切换与中/高档 C0 静态刚体每帧重绘大头。 |',
  '| **P2（重构收窄版 GPU 静态阴影剔除）** | 在完成 P0/P1 并测得真机 Profile 基线后，仅当室内/阴暗街区骨骼角色深度仍占大头时再上：<br>• 拆独立 `IsShadowSuppressed`（不碰 `OwnsEnvironment`）<br>• 仅作用于 **Mid/Far 非主角骨骼角色**（优先墙后不可见但射线穿视锥者）与**未入静态缓存的纯动态物体**（砍掉 `bit 4`，不动近景 `HalfView`）<br>• 只查 `StaticNearAtlas` + `StaticAtlas` L0/L1（禁用 `StaticFallback`），8 角点采样 + 世界 cm 偏置<br>• 解耦“静止免重测”与“行走累加 `ConfirmCount`”，Compute 放帧末异步回读 | 把误判和管线成本压到最低，避免过度工程。 |',
  '| **P3（平台与投影补齐）** | ① 评估 Stencil 跳过静态全阴影像素的动态投影（连带省阴影内 VAT 人群投影）<br>② 评估打通 iOS Metal `SupportsMobileDeferred` | 补齐 iOS 覆盖与室内大屏投影填充率。 |',
].join('\n');

describe('GFM 表格内 <br> 渲染', () => {
  beforeEach(() => {
    useStore.setState({ locale: 'zh-CN' });
    ParserWorker.instances = [];
    vi.stubGlobal('Worker', ParserWorker);
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('截图原表保持 1 张 5 行 3 列表格，单元格内 <br> 渲染为真实换行', () => {
    const html = renderToStaticMarkup(createElement(MessageContent, { text: SCREENSHOT_SECTION, streaming: false }));
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const tables = doc.querySelectorAll('table');
    expect(tables.length).toBe(1);
    const rows = tables[0].querySelectorAll('tr');
    expect(rows.length).toBe(5);
    expect(rows[0].querySelectorAll('th').length).toBe(3);
    const expectedBr = [2, 2, 4, 1];
    for (let r = 1; r < rows.length; r++) {
      const cells = rows[r].querySelectorAll('td');
      expect(cells.length).toBe(3);
      expect(cells[1].querySelectorAll('br').length).toBe(expectedBr[r - 1]);
    }
    expect(rows[1].querySelectorAll('td')[1].textContent).toContain('①');
    expect(rows[1].querySelectorAll('td')[1].textContent).toContain('③');
    expect(doc.body.textContent).not.toContain('<br');
    expect(html).not.toContain(TABLE_BR_MARK);
  });

  it('worker derived.tree 路径同样在单元格内渲染 <br>', async () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    const text = `${'前文铺垫段落，用于超过后台解析阈值。\n'.repeat(220)}\n${SCREENSHOT_SECTION}`;
    try {
      await act(async () => { root.render(<Markdown text={text} streaming />); });
      await act(async () => { root.render(<Markdown text={`${text}\n\n追加一行触发后台解析。`} streaming />); });
      const worker = ParserWorker.instances[0];
      expect(worker).toBeTruthy();
      await act(async () => { worker.deliver(worker.posted.length - 1); });
      const tables = container.querySelectorAll('table');
      expect(tables.length).toBe(1);
      expect(tables[0].querySelectorAll('tr').length).toBe(5);
      expect(tables[0].querySelectorAll('td')[1].querySelectorAll('br').length).toBe(2);
      expect(container.textContent).not.toContain('<br');
      expect(container.innerHTML).not.toContain(TABLE_BR_MARK);
    } finally {
      await act(async () => { root.unmount(); });
    }
  });

  it('普通段落中的 <br> 仍按换行渲染，不残留占位符或字面 <br>', () => {
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(
      createElement(MessageContent, { text: '第一行<br>第二行<br/>第三行', streaming: false }),
    );
    expect(container.querySelectorAll('table').length).toBe(0);
    expect(container.querySelectorAll('p br').length).toBe(2);
    expect(container.textContent).toBe('第一行\n第二行\n第三行');
  });

  it('含 | 但不是表格的普通行不会把 <br> 变成占位符', () => {
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(
      createElement(MessageContent, { text: 'foo | bar<br>baz', streaming: false }),
    );
    expect(container.querySelectorAll('table').length).toBe(0);
    expect(container.querySelectorAll('br').length).toBe(1);
    expect(container.innerHTML).not.toContain(TABLE_BR_MARK);
  });

  it('无前导 | 的表格与混用前导 | 的表体行保持为同一张表', () => {
    const md = [
      '阶段 | 内容 | 备注',
      '--- | --- | ---',
      'P0 | ① 甲<br>② 乙 | 无leading pipe',
      '| P1 | ① 丙<br>② 丁 | 有leading pipe |',
      '续行无管道 <br> 仍在单元格内',
    ].join('\n');
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(createElement(MessageContent, { text: md, streaming: false }));
    const tables = container.querySelectorAll('table');
    expect(tables.length).toBe(1);
    expect(tables[0].querySelectorAll('tr').length).toBe(4);
    expect(tables[0].querySelectorAll('td')[1].querySelectorAll('br').length).toBe(1);
  });

  it('表格内 <br> 修复不开启原始 HTML 渲染（XSS 边界不变）', () => {
    const md = '| a | b |\n|---|---|\n<img src=x onerror="window.__xss=1"> | 好<br>坏 |';
    const container = document.createElement('div');
    container.innerHTML = renderToStaticMarkup(createElement(MessageContent, { text: md, streaming: false }));
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelectorAll('br').length).toBe(1);
  });
});
