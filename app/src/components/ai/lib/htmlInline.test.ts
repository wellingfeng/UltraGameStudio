import { describe, it, expect } from 'vitest';
import { convertInlineHtml } from './htmlInline';

describe('convertInlineHtml', () => {
  it('returns input unchanged when there is no tag', () => {
    const md = '核心魔法是 ReSTIR 基于蓄水池';
    expect(convertInlineHtml(md)).toBe(md);
  });

  it('converts <b>/<strong> to bold and <i>/<em> to italic', () => {
    expect(convertInlineHtml('核心是 <b>ReSTIR</b>')).toBe('核心是 **ReSTIR**');
    expect(convertInlineHtml('<strong>X</strong>')).toBe('**X**');
    expect(convertInlineHtml('<i>y</i>')).toBe('*y*');
    expect(convertInlineHtml('<em>z</em>')).toBe('*z*');
  });

  it('handles sloppy close tags with inner whitespace and attributes', () => {
    expect(convertInlineHtml('A <b class="x">hi< / b > B')).toBe('A **hi** B');
  });

  it('strips closing tags so a bare </b> never leaks a /b file chip', () => {
    const out = convertInlineHtml('ReSTIR</b> 光追阴影</b>');
    expect(out).toBe('ReSTIR 光追阴影');
    expect(out).not.toContain('/b');
  });

  it('converts <br> to a newline', () => {
    expect(convertInlineHtml('a<br>b')).toBe('a\nb');
    expect(convertInlineHtml('a<br/>b')).toBe('a\nb');
  });

  it('protects <br> inside GFM table cells instead of splitting the row', () => {
    const md = '| 优先级 | 改动 | 收益 |\n| --- | --- | --- |\n| **P0** | ① 第一<br>② 第二<br/>③ 第三 | 收益高 |';
    const out = convertInlineHtml(md);
    const mark = String.fromCharCode(0xe002);
    expect(out).toBe(`| 优先级 | 改动 | 收益 |\n| --- | --- | --- |\n| **P0** | ① 第一${mark}② 第二${mark}③ 第三 | 收益高 |`);
    expect(out.split('\n')).toHaveLength(3);
  });

  it('keeps non-table prose with a pipe converting <br> to newline', () => {
    expect(convertInlineHtml('foo | bar<br>baz')).toBe('foo | bar\nbaz');
  });

  it('leaves <br> inside inline code of a table cell untouched', () => {
    const md = '| a | b |\n| --- | --- |\n| `<br>`<br>x | y |';
    const mark = String.fromCharCode(0xe002);
    expect(convertInlineHtml(md)).toBe(`| a | b |\n| --- | --- |\n| \`<br>\`${mark}x | y |`);
  });

  it('unwraps drop-only tags like <u> and <span>', () => {
    expect(convertInlineHtml('<u>x</u> <span>y</span>')).toBe('x y');
  });

  it('leaves tags inside inline code untouched', () => {
    const md = 'use `<b>literal</b>` here';
    expect(convertInlineHtml(md)).toBe(md);
  });

  it('leaves tags inside fenced code untouched', () => {
    const md = ['```html', '<b>literal</b>', '```'].join('\n');
    expect(convertInlineHtml(md)).toBe(md);
  });
});
