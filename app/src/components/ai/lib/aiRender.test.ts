import { describe, expect, it } from 'vitest';
import { segmentMessage, hasReasoning } from './segmenter';
import {
  parseFileRef,
  looksLikePath,
  displayFileRefPath,
  displayFileRefChipPath,
  isDocumentFileRef,
} from './filePath';
import { scanFileRefs } from './fileScan';
import {
  fenceLooseDiffBlocks,
  normalizeFenceLineBreaks,
  repairMarkdown,
  repairFences,
  unwrapMarkdownWrapper,
} from './repairMarkdown';

describe('segmentMessage', () => {
  it('returns a single answer segment for plain text', () => {
    expect(segmentMessage('hello world')).toEqual([
      { type: 'answer', text: 'hello world' },
    ]);
  });

  it('splits a closed think block from the answer', () => {
    const out = segmentMessage('<think>plan it</think>final answer');
    expect(out).toEqual([
      { type: 'reasoning', text: 'plan it', done: true },
      { type: 'answer', text: 'final answer' },
    ]);
  });

  it('supports <thinking> alias and leading prose', () => {
    const out = segmentMessage('intro <thinking>why</thinking> done');
    expect(out).toEqual([
      { type: 'answer', text: 'intro ' },
      { type: 'reasoning', text: 'why', done: true },
      { type: 'answer', text: ' done' },
    ]);
  });

  it('marks an unclosed think as in-progress while streaming', () => {
    const out = segmentMessage('<think>still going', true);
    expect(out).toEqual([{ type: 'reasoning', text: 'still going', done: false }]);
  });

  it('marks an unclosed think as done on final render', () => {
    const out = segmentMessage('<think>done now', false);
    expect(out).toEqual([{ type: 'reasoning', text: 'done now', done: true }]);
  });

  it('holds back a partial closing tag while streaming', () => {
    const out = segmentMessage('<think>abc</thin', true);
    // The partial `</thin` must not leak into reasoning text.
    expect(out).toEqual([{ type: 'reasoning', text: 'abc', done: false }]);
  });

  it('interleaves multiple think/answer turns in order', () => {
    const out = segmentMessage('<think>a</think>A<think>b</think>B');
    expect(out).toEqual([
      { type: 'reasoning', text: 'a', done: true },
      { type: 'answer', text: 'A' },
      { type: 'reasoning', text: 'b', done: true },
      { type: 'answer', text: 'B' },
    ]);
  });

  it('hasReasoning detects tags', () => {
    expect(hasReasoning('no tags')).toBe(false);
    expect(hasReasoning('a <think>x')).toBe(true);
  });

  it('drops an empty closed reasoning block on final render', () => {
    expect(segmentMessage('<think></think>foo')).toEqual([
      { type: 'answer', text: 'foo' },
    ]);
  });

  it('does not leak a stray closing tag into the answer (nested)', () => {
    const out = segmentMessage('<think><think>x</think></think>ans');
    // No literal </think> should appear in any answer segment.
    const answer = out.find((s) => s.type === 'answer');
    expect(answer && 'text' in answer ? answer.text : '').not.toMatch(/<\/think/);
    expect(answer && 'text' in answer ? answer.text : '').toBe('ans');
  });
});

describe('parseFileRef', () => {
  it('parses path:line:col', () => {
    expect(parseFileRef('src/store/useStore.ts:42:7')).toEqual({
      path: 'src/store/useStore.ts',
      basename: 'useStore.ts',
      startLine: 42,
      col: 7,
    });
  });

  it('parses a bare path with extension', () => {
    expect(parseFileRef('config.ts')).toEqual({
      path: 'config.ts',
      basename: 'config.ts',
    });
  });

  it('parses @ file mentions as workspace-relative paths', () => {
    expect(parseFileRef('@src/App.tsx')).toEqual({
      path: 'src/App.tsx',
      basename: 'App.tsx',
    });
    expect(parseFileRef('@E:/ProjectMoon/MoonEngine/Engine/Runtime.cpp')).toEqual({
      path: 'E:/ProjectMoon/MoonEngine/Engine/Runtime.cpp',
      basename: 'Runtime.cpp',
    });
  });

  it('parses a line range', () => {
    const r = parseFileRef('file.ts:10-20');
    expect(r?.startLine).toBe(10);
    expect(r?.endLine).toBe(20);
    expect(r?.col).toBeUndefined();
  });

  it('parses #L anchors', () => {
    const r = parseFileRef('a/b.tsx#L5');
    expect(r?.path).toBe('a/b.tsx');
    expect(r?.startLine).toBe(5);
  });

  it('handles windows drive paths', () => {
    const r = parseFileRef('C:/Users/x/main.rs:12');
    expect(r?.path).toBe('C:/Users/x/main.rs');
    expect(r?.startLine).toBe(12);
  });

  it('parses a backslash windows path with a non-ascii basename', () => {
    // Regression: the drive colon must not be treated as a `:line` delimiter,
    // otherwise the extension is lost and a CJK-named .docx is dropped as null.
    const p = 'C:\\Users\\FW\\Downloads\\报告_技术精编版_v3.docx';
    const r = parseFileRef(p);
    expect(r?.path).toBe(p);
    expect(r?.basename).toBe('报告_技术精编版_v3.docx');
    expect(isDocumentFileRef(r!)).toBe(true);
  });

  it('treats bare spreadsheet names including non-xlsx formats as document refs', () => {
    for (const name of [
      'h.画质分级系统.xlsx',
      'Config/Raw/BaseTables/t.数值.xls',
      'report.xlsm',
      'export.xlsb',
      'sheet.ods',
      'table.csv',
      'table.tsv',
      'table.tab',
      'data.et',
    ]) {
      const ref = parseFileRef(name);
      expect(ref, name).not.toBeNull();
      expect(isDocumentFileRef(ref!), name).toBe(true);
    }
    expect(isDocumentFileRef({ path: 'readme.md' })).toBe(false);
  });

  it('rejects bare words and prose-y tokens', () => {
    expect(parseFileRef('config')).toBeNull();
    expect(parseFileRef('version')).toBeNull();
    expect(parseFileRef('16:9')).toBeNull();
  });

  it('rejects version numbers and dotted identifiers (no known extension)', () => {
    expect(parseFileRef('2.0')).toBeNull();
    expect(parseFileRef('v1.5.0')).toBeNull();
    expect(parseFileRef('version2.0')).toBeNull();
    expect(parseFileRef('react.useState')).toBeNull();
    expect(parseFileRef('2.5.3')).toBeNull();
    expect(looksLikePath('2.0')).toBe(false);
  });

  it('accepts dotted filenames with a known extension', () => {
    expect(parseFileRef('a.b.tsx')?.basename).toBe('a.b.tsx');
    expect(parseFileRef('vite.config.ts')?.basename).toBe('vite.config.ts');
  });

  it('accepts broader text/code/image extensions', () => {
    for (const name of [
      'schema.prisma',
      'main.tf',
      'shader.wgsl',
      'notes.adoc',
      'README.markdown',
      'report.qmd',
      'diagram.mmd',
      'workflow.drawio',
      'data.ndjson',
      'component.vue',
      'icon.avif',
      'favicon.ico',
      'report.pdf',
      'summary.docx',
      'budget.xlsx',
      'slides.pptx',
      // Agent-reported game render/config artifacts come as BARE filenames with
      // no path separator, so they must still parse as a file reference.
      'shader.set',
      'pipeline.set4',
      'config.set8',
    ]) {
      expect(parseFileRef(name)?.basename).toBe(name);
    }
  });

  it('keeps agent-reported bare game artifacts as real refs', () => {
    // `.set` / `.set4` / `.set8` carry no separator, so this is the case that
    // used to fall back to plain prose and never render a clickable chip.
    expect(looksLikePath('ggGtdrlDRefBent-.set')).toBe(true);
    const ref = parseFileRef('ggGtdrlDRefBent-.set')!;
    expect(ref.path).toBe('ggGtdrlDRefBent-.set');
    expect(ref.basename).toBe('ggGtdrlDRefBent-.set');
  });

  it('accepts known extensionless config filenames', () => {
    for (const name of ['Dockerfile', 'Makefile', '.env.local', '.gitignore']) {
      expect(parseFileRef(name)?.basename).toBe(name);
    }
  });

  it('rejects an empty basename like a bare separator', () => {
    expect(parseFileRef('/')).toBeNull();
    expect(parseFileRef('//')).toBeNull();
  });

  it('rejects urls', () => {
    expect(parseFileRef('https://example.com/a.ts')).toBeNull();
    expect(looksLikePath('https://example.com')).toBe(false);
  });

  it('accepts local file urls', () => {
    expect(parseFileRef('file:///C:/Users/x/main.rs#L12')).toEqual({
      path: 'C:/Users/x/main.rs',
      basename: 'main.rs',
      startLine: 12,
    });
  });

  it('accepts explicit refs with spaces when requested', () => {
    expect(parseFileRef('Moon render report.html')).toBeNull();
    expect(
      parseFileRef('Moon render report.html', { allowSpaces: true })?.basename,
    ).toBe('Moon render report.html');
  });

  it('rejects relative path with separator but no filename-like last segment', () => {
    expect(parseFileRef('./src/config')).toBeNull();
  });

  it('accepts relative path with separator and a dot in the last segment', () => {
    expect(parseFileRef('./src/config.json')?.path).toBe('./src/config.json');
  });
});

describe('scanFileRefs (glued absolute paths)', () => {
  const BS = String.fromCharCode(92);
  const WIN = `E:${BS}UltraGameStudio${BS}.ultragamestudio${BS}clipboard-images${BS}shot.png`;

  // Pasting a clipboard image inserts a bare absolute path; when it lands right
  // after CJK prose with no separating space, the Unicode-aware run regex used
  // to swallow the prose into the path token, so the chip pointed at a bogus
  // `看图片E:\…` path (or vanished). The drive-letter anchor must split them.
  it('splits CJK prose glued onto a Windows absolute path', () => {
    const parts = scanFileRefs(`看这个图片${WIN}`);
    expect(parts[0]).toBe('看这个图片');
    expect(typeof parts[1] === 'object' && parts[1].path).toBe(WIN);
  });

  it('splits ascii prose glued onto a Windows absolute path', () => {
    const parts = scanFileRefs(`image${WIN}`);
    expect(parts[0]).toBe('image');
    expect(typeof parts[1] === 'object' && parts[1].basename).toBe('shot.png');
  });

  it('keeps a trailing :line suffix on a glued path', () => {
    const parts = scanFileRefs(`打开${WIN}:12 看看`);
    const ref = parts.find((p) => typeof p === 'object');
    expect(ref && typeof ref === 'object' && ref.startLine).toBe(12);
  });

  it('splits prose glued onto a UNC path', () => {
    const unc = `${BS}${BS}server${BS}share${BS}a.png`;
    const parts = scanFileRefs(`看${unc}`);
    expect(parts[0]).toBe('看');
    expect(typeof parts[1] === 'object' && parts[1].path).toBe(unc);
  });

  it('does not fragment urls whose scheme resembles a drive prefix', () => {
    expect(scanFileRefs('链接https://example.com/a.png')).toEqual([
      '链接https://example.com/a.png',
    ]);
    expect(scanFileRefs('the C: drive is full')).toEqual(['the C: drive is full']);
  });

  it('leaves a space-separated absolute path untouched', () => {
    const parts = scanFileRefs(`看这个图片 ${WIN}`);
    expect(parts[0]).toBe('看这个图片 ');
    expect(typeof parts[1] === 'object' && parts[1].path).toBe(WIN);
  });

  it('keeps ampersand inside a pasted PDF path intact', () => {
    const pdf =
      'C:\\Users\\FW\\Downloads\\HAMMER_LAZAREK_RIP+&+TEAR++BREAKING+DOWN+THE+RENDERING+OF+DOOM+THE+DARK+AGES.pdf';
    const parts = scanFileRefs(pdf);
    const ref = parts.find((p) => typeof p === 'object');
    expect(ref && typeof ref === 'object' && ref.basename).toBe(
      'HAMMER_LAZAREK_RIP+&+TEAR++BREAKING+DOWN+THE+RENDERING+OF+DOOM+THE+DARK+AGES.pdf',
    );
  });

  it('merges space-separated segments of an ascii absolute path into one chip', () => {
    // AI-generated report names often contain spaces ("UGS Game Analysis
    // Report.md"). PATH_RUN stops at whitespace, which used to split the path
    // into a plain-text prefix and a bare-basename chip that failed the
    // existence check and rendered grey/disabled. The merge pass must
    // reassemble the full path so the chip points at the real file.
    const spaced = `E:${BS}UltraGameStudio${BS}docs${BS}temp${BS}screenshots${BS}UGS Game Analysis Report.md`;
    const parts = scanFileRefs(`报告已生成：${spaced}，请查看`);
    const ref = parts.find((p) => typeof p === 'object');
    expect(ref && typeof ref === 'object' && ref.path).toBe(spaced);
    expect(ref && typeof ref === 'object' && ref.basename).toBe('UGS Game Analysis Report.md');
  });

  it('merges space-separated segments of a CJK absolute path into one chip', () => {
    // The original failure: `E:\…\贴图问题汇总\UGS 游戏开发平台竞品深度分析报告.md`
    // rendered as a grey unclickable chip because only the bare basename was
    // detected and it resolved to a non-existent cwd-relative file.
    const spaced = `E:${BS}UltraGameStudio${BS}docs${BS}temp${BS}贴图问题汇总${BS}UGS 游戏开发平台竞品深度分析报告.md`;
    const parts = scanFileRefs(`报告已生成：${spaced}，请查看`);
    const ref = parts.find((p) => typeof p === 'object');
    expect(ref && typeof ref === 'object' && ref.path).toBe(spaced);
    expect(ref && typeof ref === 'object' && ref.basename).toBe(
      'UGS 游戏开发平台竞品深度分析报告.md',
    );
  });

  it('does not merge a failed prefix into the next token', () => {
    // "the C: drive is full" — `C:` has no separator so the merge branch is
    // never entered, and no chip should be produced.
    expect(scanFileRefs('the C: drive is full')).toEqual(['the C: drive is full']);
  });

  it('leaves unresolvable spaced prefixes as plain text without duplicating', () => {
    // A run containing a separator but never parsing (last segment has no
    // dot, so parseFileRef rejects it as "looks like a directory, not a
    // file") must not duplicate text when the merge loop gives up — the
    // outer loop's flush at `cursor` is the single source of the text.
    const weird = `E:${BS}UltraGameStudio${BS}docs${BS}temp${BS}report Draft Final`;
    const parts = scanFileRefs(`see ${weird} done`);
    expect(parts.every((p) => typeof p === 'string')).toBe(true);
    expect(parts.join('')).toBe(`see ${weird} done`);
  });
});

describe('displayFileRefPath', () => {
  it('joins a relative path onto a real local cwd', () => {
    const ref = parseFileRef('src/store/useStore.ts')!;
    expect(displayFileRefPath(ref, '/home/u/proj')).toBe('/home/u/proj/src/store/useStore.ts');
  });

  it('does NOT join onto an opaque remote:// workspace root', () => {
    // A remote workspace cwd is the synthetic `remote://<id>` path. Joining a
    // relative chip path onto it fabricates an un-openable `remote://...` string
    // and corrupts non-path text (e.g. a regex) via separator normalization.
    const ref = parseFileRef('a/app/src-tauri/src/free_proxy.rs')!;
    expect(displayFileRefPath(ref, 'remote://rw_0ab2d791')).toBe(
      'a/app/src-tauri/src/free_proxy.rs',
    );
  });

  it('leaves an absolute path untouched regardless of cwd', () => {
    const ref = parseFileRef('C:/Users/x/main.rs')!;
    expect(displayFileRefPath(ref, '/home/u/proj')).toBe('C:/Users/x/main.rs');
  });
});

describe('displayFileRefChipPath', () => {
  const BS = String.fromCharCode(92);

  it('shows workspace-local absolute paths as relative chip text', () => {
    const ref = parseFileRef(`E:${BS}UltraGameStudio${BS}app${BS}src${BS}App.tsx`)!;
    expect(displayFileRefChipPath(ref, `E:${BS}UltraGameStudio`)).toBe(
      'app/src/App.tsx',
    );
  });

  it('compacts pasted clipboard image paths for chat readability', () => {
    const ref = parseFileRef(
      `E:${BS}UltraGameStudio${BS}.ultragamestudio${BS}clipboard-images${BS}pasted-1783749369180-71b38df9522b2ff5-0.jpg`,
    )!;
    expect(displayFileRefChipPath(ref, `E:${BS}UltraGameStudio`)).toBe(
      'clipboard-images/pasted-1783749369180...-0.jpg',
    );
  });
});

describe('repairMarkdown', () => {
  it('closes a dangling fence', () => {
    expect(repairMarkdown('```ts\nconst a = 1')).toBe('```ts\nconst a = 1\n```');
  });

  it('leaves balanced fences untouched', () => {
    const src = '```ts\nconst a = 1\n```';
    expect(repairMarkdown(src)).toBe(src);
  });

  it('closes a dangling inline tick', () => {
    expect(repairMarkdown('use `foo')).toBe('use `foo`');
  });

  it('ignores ticks inside a closed fence', () => {
    const src = '```\na ` b\n```';
    expect(repairMarkdown(src)).toBe(src);
  });
});

describe('normalizeFenceLineBreaks', () => {
  it('splits language fences glued to prose before markdown parsing', () => {
    const src = [
      'GPU 硬件执行```mermaid',
      'flowchart LR',
      'A-->B',
      '```',
      '后续说明',
    ].join('\n');

    expect(normalizeFenceLineBreaks(src)).toBe(
      [
        'GPU 硬件执行',
        '```mermaid',
        'flowchart LR',
        'A-->B',
        '```',
        '后续说明',
      ].join('\n'),
    );
  });

  it('leaves ordinary inline triple-backtick mentions untouched', () => {
    const src = '这里说的是 ``` 这个符号，不是代码块。';
    expect(normalizeFenceLineBreaks(src)).toBe(src);
  });

  it('splits mermaid closing fences that have a glued comment trailer', () => {
    const src = [
      '```mermaid',
      'flowchart LR',
      'A-->B',
      '```%% 模型把 Mermaid 注释粘到了关闭围栏',
      '后续说明',
    ].join('\n');

    expect(normalizeFenceLineBreaks(src)).toBe(
      [
        '```mermaid',
        'flowchart LR',
        'A-->B',
        '```',
        '后续说明',
      ].join('\n'),
    );
  });

  it('splits dirty non-mermaid closing fences with prose trailers', () => {
    const src = [
      '```powershell',
      'powershell -ExecutionPolicy Bypass -File <解压目录>\\apply-from-repo-root.ps1',
      '```46 · 耗时 `git apply --reverse` 48s',
      '',
      '✅ 重新打包完成：',
      '',
      '```powershell',
      'powershell -ExecutionPolicy Bypass -File <解压目录>\\apply-from-repo-root.ps1',
      '```',
      '',
      '然后 `git status` 检查再提交。',
    ].join('\n');

    expect(normalizeFenceLineBreaks(src)).toBe(
      [
        '```powershell',
        'powershell -ExecutionPolicy Bypass -File <解压目录>\\apply-from-repo-root.ps1',
        '```',
        '46 · 耗时 `git apply --reverse` 48s',
        '',
        '✅ 重新打包完成：',
        '',
        '```powershell',
        'powershell -ExecutionPolicy Bypass -File <解压目录>\\apply-from-repo-root.ps1',
        '```',
        '',
        '然后 `git status` 检查再提交。',
      ].join('\n'),
    );
  });

  it('does not split prose that names a fence language inline', () => {
    const src = 'Markdown 里可用```ts 语法标记 TypeScript。';
    expect(normalizeFenceLineBreaks(src)).toBe(src);
  });
});

describe('unwrapMarkdownWrapper', () => {
  it('removes a whole-message markdown wrapper when it contains inner fences', () => {
    const src = [
      '```markdown',
      '说明',
      '',
      '```ts',
      'const a = 1;',
      '```',
      '```',
    ].join('\n');

    expect(unwrapMarkdownWrapper(src)).toBe(
      ['说明', '', '```ts', 'const a = 1;', '```'].join('\n'),
    );
  });

  it('keeps ordinary markdown fences as code', () => {
    const src = ['```markdown', '# Title', '```'].join('\n');
    expect(unwrapMarkdownWrapper(src)).toBe(src);
  });
});

describe('fenceLooseDiffBlocks', () => {
  it('wraps loose code-like diff lines so markdown does not parse them as lists', () => {
    const src = [
      '-        });',
      '-        controller.close();',
      '-      },',
      '+        await waitFor(',
      '+          () => expect(done).toBe(true),',
    ].join('\n');

    expect(fenceLooseDiffBlocks(src)).toBe(
      ['```diff', src, '```'].join('\n'),
    );
  });

  it('does not wrap normal prose lists', () => {
    const src = ['- item one', '- item two'].join('\n');
    expect(fenceLooseDiffBlocks(src)).toBe(src);
  });
});

describe('repairFences', () => {
  it('closes a dangling fence so it cannot swallow trailing prose', () => {
    expect(repairFences('```ts\nconst a = 1')).toBe('```ts\nconst a = 1\n```');
  });

  it('leaves balanced fences and inline ticks untouched', () => {
    const src = '```ts\nconst a = 1\n```\nuse `foo` here';
    expect(repairFences(src)).toBe(src);
  });

  it('does not append a stray inline backtick on final render', () => {
    // A finalized line that legitimately ends in a backtick must stay as-is.
    expect(repairFences('count is `n')).toBe('count is `n');
  });

  it('repairs whole-message markdown wrappers with nested fences', () => {
    const src = [
      '⚙ 路由：本地',
      '```markdown',
      '```ts',
      'const code = `value`;',
      '```',
      '```',
    ].join('\n');

    expect(repairFences(src)).toBe(
      ['⚙ 路由：本地', '```ts', 'const code = `value`;', '```'].join('\n'),
    );
  });
});
