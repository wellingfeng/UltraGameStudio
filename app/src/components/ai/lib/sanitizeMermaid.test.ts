import { describe, it, expect } from 'vitest';
import { sanitizeMermaid } from './sanitizeMermaid';

describe('sanitizeMermaid', () => {
  it('leaves non-flowchart diagrams unchanged', () => {
    const seq = ['sequenceDiagram', 'A->>B: hi'].join('\n');
    expect(sanitizeMermaid(seq)).toBe(seq);
  });

  it('quotes labels containing a colon', () => {
    const out = sanitizeMermaid('flowchart TD\n  A[采样: 权重] --> B[ok]');
    expect(out).toContain('A["采样: 权重"]');
    expect(out).toContain('B["ok"]');
  });

  it('escapes inner double quotes as #quot;', () => {
    const out = sanitizeMermaid('flowchart TD\n  A --> C[按"无遮挡贡献"抽样]');
    expect(out).toContain('C["按#quot;无遮挡贡献#quot;抽样"]');
  });

  it('does not double-wrap already-quoted labels', () => {
    const src = 'flowchart TD\n  A["已引用"] --> B[x]';
    const out = sanitizeMermaid(src);
    expect(out).toContain('A["已引用"]');
    expect(out).not.toContain('""');
  });

  it('handles compound shapes like ([...]) and {{...}}', () => {
    const out = sanitizeMermaid('flowchart LR\n  A([开始: x]) --> B{{判断/选择}}');
    expect(out).toContain('A(["开始: x"])');
    expect(out).toContain('B{{"判断/选择"}}');
  });

  it('leaves empty shape bodies alone', () => {
    const src = 'flowchart TD\n  A[] --> B';
    expect(sanitizeMermaid(src)).toBe(src);
  });

  it('strips inline percent comments that are glued to flowchart source', () => {
    const src = [
      'flowchart LR',
      '  Hang["CPU 0，卡住"]%% 模型生成的行尾注释',
      '  Hang --> Done %% 另一段行尾注释',
      '  %% 整行 Mermaid 注释保留',
      '  Done["100%% 完成"]',
    ].join('\n');

    expect(sanitizeMermaid(src)).toBe(
      [
        'flowchart LR',
        '  Hang["CPU 0，卡住"]',
        '  Hang --> Done',
        '  %% 整行 Mermaid 注释保留',
        '  Done["100%% 完成"]',
      ].join('\n'),
    );
  });

  it('preserves already-quoted labels containing brackets or parens like DirectionalLights[0]', () => {
    const src = [
      'flowchart TD',
      '  F2["过滤规则 ShadowRendering.cpp:2909-2921\\n仅取 DirectionalLights[0] 中\\nbUseHalfViewShadow && bAllocated 的阴影"]',
      '  P2("ShadowProjectionPS (bit 0)")',
      '  B2{"obj{k:v}"}',
      '  S1["arr[0] and arr[1]"]',
    ].join('\n');
    expect(sanitizeMermaid(src)).toBe(src);
  });

  it('quotes unquoted labels containing balanced nested brackets or parens', () => {
    const src = [
      'flowchart TD',
      '  F2[仅取 DirectionalLights[0] 中的阴影]',
      '  P1(ShadowProjectionPS (bit 0) 输出)',
      '  S1[[subroutine arr[0]]]',
    ].join('\n');
    expect(sanitizeMermaid(src)).toBe(
      [
        'flowchart TD',
        '  F2["仅取 DirectionalLights[0] 中的阴影"]',
        '  P1("ShadowProjectionPS (bit 0) 输出")',
        '  S1[["subroutine arr[0]"]]',
      ].join('\n'),
    );
  });

  it('escapes multiple quoted segments inside an unquoted label', () => {
    const out = sanitizeMermaid('flowchart TD\n  A["foo" + "bar"]');
    expect(out).toBe('flowchart TD\n  A["#quot;foo#quot; + #quot;bar#quot;"]');
  });
});
