import { describe, expect, it, vi } from 'vitest';
import { renderTemporaryChatVisual } from './visuals';

const RELAY_SAMPLE = JSON.stringify({
  type: 'relay',
  id: 'candela',
  kicker: 'CANDELAGI / MOBILE DEFERRED',
  title: '共享表面与合并查询',
  defaultState: 'Q1',
  states: [
    {
      id: 'Q0',
      label: 'Q0',
      caption: '纯漫反射 · 极省带宽',
      connectors: [{ label: '1 样本', tone: 'blue' }, { label: '跳过高光', tone: 'orange' }],
      stages: [
        { head: '每线程 4×4', sub: 'Depth + Normal', foot: '中心单点', note: '省 GBuffer B', inspect: '阶段01 Q0 说明 `Depth`', visual: { kind: 'stack', layers: 2, grid: [4, 4], group: 2, dots: [[1.5, 1.5]] } },
        { head: '线程内构建', sub: '单漫反射', foot: '全蓝子块', note: '无高光分支', inspect: '阶段02 Q0 说明', visual: { kind: 'quads', cols: 2, rows: 2, accentCells: [] } },
        { head: '粗粒度累积', sub: '8×8 组', foot: '单 texel', note: 'ALU 降 38%', inspect: '阶段03 Q0 说明', visual: { kind: 'tile', size: 8, focus: [3, 3, 2, 2], accentCells: [] } },
      ],
    },
    {
      id: 'Q1',
      label: 'Q1',
      caption: '漫反射 + 探针高光 · 合并路径',
      connectors: [{ label: '寄存器传递 · 0 RT', tone: 'blue' }, { label: '探针查询合并', tone: 'orange' }],
      stages: [
        { head: '每线程 4×4', sub: 'Depth + GBuffer A/B', foot: '每 2×2 选 1 像素', note: '偶块取近·奇块取远', inspect: '阶段01 Q1 说明 `GBuffer A/B`', visual: { kind: 'stack', layers: 3, grid: [4, 4], group: 2, dots: [[0.5, 0.5], [2.5, 1.5], [1.5, 2.5], [0.5, 3.5]] } },
        { head: '线程内构建', sub: '不写共享表面 RT', foot: '4 子块选 1 查探针', note: '每块 1 样本', inspect: '阶段02 Q1 说明', visual: { kind: 'quads', cols: 2, rows: 2, accentCells: [[1, 0]] } },
        { head: '合并查询与累积', sub: '8×8 线程组', foot: '组内共享探针样本', note: '覆盖 32×32', inspect: '阶段03 Q1 说明', visual: { kind: 'tile', size: 8, focus: [3, 3, 2, 2], accentCells: [[4, 3]], halo: [2, 2, 4, 4] } },
      ],
    },
  ],
});

describe('renderTemporaryChatVisual', () => {
  it('is completely self-contained when serialized via toString()', () => {
    const revived = new Function(`return (${renderTemporaryChatVisual.toString()});`)() as typeof renderTemporaryChatVisual;
    const node = revived(document, RELAY_SAMPLE, { closed: true, theme: 'paper' });
    expect(node).not.toBeNull();
    expect(node?.querySelector('.vc-title')?.textContent).toBe('共享表面与合并查询');
    expect(node?.querySelectorAll('.relay-stage')).toHaveLength(3);
  });

  it('renders relay archetype with pill state switch, single-step toggle, stage inspect and external apply', () => {
    const onStateChange = vi.fn();
    const node = renderTemporaryChatVisual(document, RELAY_SAMPLE, { closed: true, theme: 'paper', onStateChange })!;
    expect(node.getAttribute('data-visual-type')).toBe('relay');
    expect(node.querySelector('.vc-caption')?.textContent).toContain('漫反射 + 探针高光');
    expect(node.querySelector('.vc-inspector code')?.textContent).toBe('GBuffer A/B');

    // Switch to Q0
    const q0Btn = Array.from(node.querySelectorAll<HTMLButtonElement>('.vc-pill')).find((b) => b.textContent === 'Q0')!;
    q0Btn.click();
    expect(node.querySelector('.vc-caption')?.textContent).toContain('纯漫反射');
    expect(onStateChange).toHaveBeenCalledWith(expect.objectContaining({ stateId: 'Q0' }));

    // Toggle single-step mode
    const modeBtn = Array.from(node.querySelectorAll<HTMLButtonElement>('.vc-icon-btn')).find((b) => b.textContent === '单步')!;
    modeBtn.click();
    expect(node.querySelector('.relay-canvas')?.getAttribute('data-mode')).toBe('step');
    expect(modeBtn.textContent).toBe('流式');

    // Programmatic link apply (stage=2, state=Q1)
    expect(node.__ugsVisualApply?.({ state: 'Q1', stage: '2' })).toBe(true);
    expect(node.querySelector('.vc-inspector')?.textContent).toContain('阶段03 Q1 说明');
  });

  it('renders probe archetype for area-scale threshold and quadratic curve', () => {
    const probeJson = JSON.stringify({
      type: 'probe',
      kicker: 'MOBILE DEFERRED / VELOCITY GATE',
      title: '内部像素阈值与自动开关',
      presets: [
        { id: '720', label: '720p', baseW: 1280, baseH: 720 },
        { id: '1080', label: '1080p', baseW: 1920, baseH: 1080 },
      ],
      slider: { label: '输入比例', min: 50, max: 100, step: 5, default: 65, unit: '%' },
      formula: { kind: 'area-scale', divisor: 10000, decimals: 1, metricLabel: '内部渲染像素', unitLabel: '万 px' },
      threshold: { value: 90, compare: '<=', label: '90万阈值', maxScale: 180, passText: 'Auto=1 · 开启', failText: 'Auto=0 · 关闭' },
    });
    const node = renderTemporaryChatVisual(document, probeJson, { closed: true, uiState: { presetId: '1080', sliderVal: 65 } })!;
    expect(node.querySelector('.probe-banner')?.textContent).toContain('Auto=1 · 开启');
    expect(node.querySelector('.probe-banner')?.classList.contains('is-orange')).toBe(false);

    const range = node.querySelector<HTMLInputElement>('input[type="range"]')!;
    range.value = '80';
    range.dispatchEvent(new Event('input', { bubbles: true }));
    expect(node.querySelector('.probe-banner')?.textContent).toContain('Auto=0 · 关闭');
    expect(node.querySelector('.probe-banner')?.classList.contains('is-orange')).toBe(true);

    // Quadratic curve variant
    const curve = renderTemporaryChatVisual(document, JSON.stringify({
      type: 'probe',
      title: '显存开销曲线',
      slider: { label: '倍频', min: 1, max: 4, step: 0.5, default: 2, unit: 'x' },
      formula: { kind: 'quadratic', coeff: 10, offset: 5, metricLabel: '开销', unitLabel: 'MB' },
      threshold: { value: 50, compare: '<=', passText: '安全', failText: '超预算' },
    }), { closed: true })!;
    expect(curve.querySelector('.probe-svg-wrap svg path')).not.toBeNull();
    expect(curve.querySelector('.probe-banner')?.textContent).toContain('安全');
  });

  it('renders spine archetype with reactive toggle overrides and expandable mini flow', () => {
    const spineJson = JSON.stringify({
      type: 'spine',
      title: '超分与插帧接管链路',
      toggles: [{ id: 'fi', default: 'on', options: [{ id: 'on', label: 'MoonFI 开' }, { id: 'off', label: 'MoonFI 关' }] }],
      defaultOpen: 1,
      nodes: [
        { name: '01 · MoonSR', badge: '联动', detail: '执行超分', flow: [{ label: '65%' }, { label: 'MoonSR' }, { label: '100%', tone: 'mint' }] },
        {
          name: '02 · 原生 TSR',
          badge: '已被接管跳过',
          bypassed: true,
          detail: '由 MoonSR 接管',
          when: { 'fi=off': { bypassed: false, badge: '原生生效', detail: '回落原生 TSR' } },
        },
      ],
    });
    const node = renderTemporaryChatVisual(document, spineJson, { closed: true })!;
    expect(node.querySelectorAll('.spine-item')[1].classList.contains('is-bypassed')).toBe(true);
    expect(node.querySelectorAll('.spine-item')[1].classList.contains('is-open')).toBe(true);

    const offBtn = Array.from(node.querySelectorAll<HTMLButtonElement>('.vc-pill')).find((b) => b.textContent === 'MoonFI 关')!;
    offBtn.click();
    expect(node.querySelectorAll('.spine-item')[1].classList.contains('is-bypassed')).toBe(false);
    expect(node.querySelectorAll('.spine-item')[1].textContent).toContain('原生生效');
    expect(node.querySelectorAll('.spine-item')[1].textContent).toContain('回落原生 TSR');
  });

  it('renders lens and memory archetypes with interactive selection and theme switch', () => {
    const lens = renderTemporaryChatVisual(document, JSON.stringify({
      type: 'lens',
      title: '自动 VRS 对比',
      options: [
        { id: 'low', label: '低档', caption: 'VRS 开', note: '保留 `Shadow=1`', grid: { size: 4, pattern: 'outer' }, metrics: [{ label: '负载', value: '62%', pct: 62 }] },
        { id: 'high', label: '高档', caption: 'VRS 关', note: '全屏 `1×1`', grid: { size: 4, pattern: 'none' }, metrics: [{ label: '负载', value: '95%', pct: 95, tone: 'orange' }] },
      ],
    }), { closed: true, theme: 'paper' })!;
    expect(lens.querySelector('.lens-svg-box svg')).not.toBeNull();
    expect(lens.querySelector('.vc-caption')?.textContent).toBe('VRS 开');
    lens.__ugsVisualApply?.({ option: 'high' });
    expect(lens.querySelector('.vc-caption')?.textContent).toBe('VRS 关');
    lens.__ugsVisualSetTheme?.('dark');
    expect(lens.getAttribute('data-visual-theme')).toBe('dark');

    const mem = renderTemporaryChatVisual(document, JSON.stringify({
      type: 'memory',
      title: 'GBuffer 布局',
      defaultFocus: 'depth',
      rows: [
        {
          name: 'Depth + Stencil',
          meta: '32 bit',
          columns: 4,
          fields: [
            { id: 'depth', label: 'Depth 24b', sub: '位置重建', span: 3, tone: 'blue', detail: '片上 Tile 读取' },
            { id: 'rough', label: 'Rough 8b', sub: '高光', span: 1, tone: 'orange', detail: '决定 `Mip` 层级' },
          ],
        },
      ],
    }), { closed: true })!;
    expect(mem.querySelector('.vc-inspector')?.textContent).toContain('片上 Tile 读取');
    mem.querySelectorAll<HTMLButtonElement>('.mem-cell')[1].click();
    expect(mem.querySelector('.vc-inspector')?.classList.contains('is-orange')).toBe(true);
    expect(mem.querySelector('.vc-inspector code')?.textContent).toBe('Mip');
  });

  it('shows streaming skeleton when unclosed, tolerates trailing commas, falls back on broken JSON, and blocks XSS', () => {
    const skel = renderTemporaryChatVisual(document, '{"type":"relay","kicker":"DEMO","title":"流式图解', { closed: false, streaming: true })!;
    expect(skel.getAttribute('data-visual-skeleton')).toBe('true');
    expect(skel.querySelector('.vc-title')?.textContent).toBe('流式图解');

    const relaxed = renderTemporaryChatVisual(document, `{
      // comment
      "type": "relay",
      "title": "<img src=x onerror=alert(1)>",
      "stages": [{"head": "<script>alert(1)</script>", "inspect": "safe \`code\`",},],
    }`, { closed: true })!;
    expect(relaxed).not.toBeNull();
    expect(relaxed.querySelector('img, script')).toBeNull();
    expect(relaxed.querySelector('.vc-title')?.textContent).toBe('<img src=x onerror=alert(1)>');

    expect(renderTemporaryChatVisual(document, '{not valid json', { closed: true })).toBeNull();
    expect(renderTemporaryChatVisual(document, '{"type":"unknown"}', { closed: true })).toBeNull();
  });
});
