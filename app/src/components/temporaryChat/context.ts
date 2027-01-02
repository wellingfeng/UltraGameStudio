import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { PDF_DOCUMENT_OPTIONS } from '@/lib/pdfAssets'; // Moon Add
import { displayFileRefPath, type FileRef } from '@/components/ai/lib/filePath';
import { previewLocalFile, previewOfficeDocument, readImageThumbnail } from '@/lib/tauri';
import { extractSessionFiles } from '@/lib/sessionFiles';
import { useFilePreviewTabs, normalizePreviewPath } from '@/store/filePreviewTabs';

export type ChatContext = { label: string; text: string; image?: { mime: string; base64: string }; note?: string };
// live: reload before every send so the reference tracks content that keeps changing (e.g. a running session).
export type ContextSource = { label: string; key?: string; cwd?: string; live?: boolean; load: () => Promise<ChatContext | undefined> };
export const SOURCE_CHANGED_EVENT = 'ugs:temporary-chat-source-changed';
const visibleSources = new Map<symbol, ContextSource>();
export function registerVisibleSource(source: ContextSource): () => void {
  const id = Symbol();
  visibleSources.set(id, source);
  window.dispatchEvent(new Event(SOURCE_CHANGED_EVENT));
  return () => { visibleSources.delete(id); window.dispatchEvent(new Event(SOURCE_CHANGED_EVENT)); };
}
const LIMIT = 20000;
const SESSION_FILE_CACHE_TTL_MS = 30_000;
const SESSION_FILE_CACHE_MAX = 64;
type CachedSessionFile = { at: number; path: string; text: string; truncated?: boolean };
const sessionFileCache = new Map<string, CachedSessionFile>();

async function readSessionTextFile(path: string, cwd: string): Promise<CachedSessionFile | undefined> {
  const key = `${cwd}\0${path}`;
  const now = Date.now();
  const cached = sessionFileCache.get(key);
  if (cached && now - cached.at < SESSION_FILE_CACHE_TTL_MS) return cached;
  try {
    const file = await previewLocalFile(path, { cwd });
    if (file.kind !== 'text' || file.text == null) return undefined;
    const entry: CachedSessionFile = { at: now, path: file.path, text: file.text, truncated: file.truncated };
    if (sessionFileCache.size >= SESSION_FILE_CACHE_MAX) {
      const oldest = sessionFileCache.keys().next().value;
      if (oldest !== undefined) sessionFileCache.delete(oldest);
    }
    sessionFileCache.set(key, entry);
    return entry;
  } catch {
    return undefined;
  }
}

function limited(text: string): { text: string; note?: string } {
  return text.length > LIMIT ? { text: text.slice(0, LIMIT), note: '内容过长，仅引用前 2 万字' } : { text };
}

export function fileSource(ref: FileRef, cwd?: string): ContextSource {
  const path = normalizePreviewPath(displayFileRefPath(ref, cwd));
  return { label: ref.basename, key: JSON.stringify(['file', path]), cwd, load: async () => {
    const file = await previewLocalFile(ref.path, { cwd });
    const prefix = `文件：${file.path}\n`;
    if (file.kind === 'image') {
      const image = await readImageThumbnail(file.path, { maxEdge: 1600 });
      return { label: ref.basename, text: prefix, image: { mime: image.mime, base64: image.base64 } };
    }
    if (file.kind === 'text') return { label: ref.basename, ...limited(prefix + (file.text ?? '')), note: file.truncated ? '文件预览已截断' : limited(prefix + (file.text ?? '')).note };
    if (file.kind === 'document' && file.mime === 'application/pdf' && file.streamPath) {
      const pdfjs = await import('pdfjs-dist');
      const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      const task = pdfjs.getDocument({ url: convertFileSrc(file.streamPath), ...PDF_DOCUMENT_OPTIONS });
      try {
        const doc = await task.promise;
        let text = prefix;
        let extracted = '';
        for (let i = 1; i <= doc.numPages && text.length <= LIMIT; i++) {
          const page = await doc.getPage(i);
          const content = await page.getTextContent();
          const pageText = content.items.map(item => 'str' in item ? item.str : '').join(' ');
          extracted += pageText;
          text += `\n第 ${i} 页\n` + pageText;
        }
        if (!extracted.trim()) throw new Error('PDF 没有可提取的文字；扫描件暂不支持');
        return { label: ref.basename, ...limited(text) };
      } finally { await task.destroy(); }
    }
    if (file.kind === 'office' && file.streamPath) {
      if (/\.docx$/i.test(file.path)) {
        const response = await fetch(convertFileSrc(file.streamPath));
        if (!response.ok) throw new Error('无法读取 Word 文件');
        const mammoth = await import('mammoth/mammoth.browser');
        const result = await mammoth.extractRawText({ arrayBuffer: await response.arrayBuffer() });
        return { label: ref.basename, ...limited(prefix + result.value) };
      }
      const office = await previewOfficeDocument(file.path, { maxPages: 100, maxRows: 200 });
      const text = office.pages.map(page => extractOfficePageText(page.html, page.title)).join('\n');
      const partial = office.truncated || office.pages.some(page => (page.totalRows ?? 0) > (page.shownRows ?? 0));
      return { label: ref.basename, ...limited(prefix + text), note: partial ? '表格或文档过大，仅引用部分内容' : limited(prefix + text).note };
    }
    throw new Error('此文件类型暂不支持引用内容');
  } };
}

function extractOfficePageText(html: string, title?: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const grid = doc.querySelector('table.preview-grid');
  if (!grid) return doc.body.textContent ?? '';
  const lines: string[] = [];
  const heading = doc.querySelector('h2')?.textContent?.trim() || title?.trim();
  if (heading) lines.push(heading);
  grid.querySelectorAll('tbody tr').forEach((tr) => {
    const cells = Array.from(tr.querySelectorAll('td')).map((td) => (td.textContent ?? '').replace(/\s+/g, ' ').trim());
    if (cells.some(Boolean)) lines.push(cells.join('\t'));
  });
  doc.querySelectorAll('p.preview-empty').forEach((p) => {
    const note = p.textContent?.trim();
    if (note) lines.push(`（${note}）`);
  });
  return lines.join('\n');
}

export function browserSource(url?: string, browserId?: string): ContextSource {
  return { label: '当前网页', key: url ? JSON.stringify(['browser', browserId, url]) : undefined, load: async () => {
    const page = await invoke<{ url: string; title: string; text: string }>('floating_browser_page_context', browserId ? { browserId } : undefined);
    if (!page.text.trim()) throw new Error('网页没有可读取的正文');
    return { label: page.title || page.url, ...limited(`网页：${page.title}\n地址：${page.url}\n\n${page.text}`) };
  } };
}

export async function currentSource(): Promise<ContextSource | undefined> {
  const visible = Array.from(visibleSources.values()).at(-1);
  if (visible) return visible;
  const { useStore } = await import('@/store/useStore');
  const latestVisible = Array.from(visibleSources.values()).at(-1);
  if (latestVisible) return latestVisible;
  const state = useStore.getState();
  const previews = useFilePreviewTabs.getState();
  const tab = previews.tabs.find(item => item.id === previews.activeId);
  if (tab) return fileSource(tab.ref, tab.cwd);
  if (!state.activeSessionId) return { label: '随手聊', key: JSON.stringify(['unscoped']), load: async () => undefined };
  return sessionSource(state.activeSessionId, state.composer.workspace);
}

// Reads the store at load time so each send sees the latest transcript; long sessions keep the newest part.
export function sessionSource(sessionId: string, workspace: string): ContextSource {
  return { label: '当前会话', live: true, key: JSON.stringify(['session', normalizePreviewPath(workspace), sessionId]), cwd: workspace, load: async () => {
    const { useStore } = await import('@/store/useStore');
    const state = useStore.getState();
    if (state.activeSessionId !== sessionId) throw new Error('会话已切换，请重新打开随手聊');
    const title = state.sessions.find(item => item.id === sessionId)?.title || '当前会话';
    const messages = state.messages.filter(item => (item.role === 'user' || item.role === 'assistant') && item.text.trim());
    if (!messages.length) return undefined;
    const header = `会话：${title}\n\n`;
    let transcript = messages.map(item => `${item.role === 'user' ? '用户' : '助手'}：${item.text}`).join('\n\n');
    const notes: string[] = [];
    if (header.length + transcript.length > LIMIT) {
      const marker = '……（更早的记录已省略）\n\n';
      transcript = marker + transcript.slice(-(LIMIT - header.length - marker.length));
      notes.push('会话过长，仅引用最近 2 万字');
    }
    let text = header + transcript;
    const omitted: string[] = [];
    const entries = extractSessionFiles(messages);
    if (entries.length) {
      if (text.length >= LIMIT) {
        omitted.push(...entries.map(entry => entry.basename));
      } else {
        const files = await Promise.all(entries.map(entry => readSessionTextFile(entry.path, state.composer.workspace)));
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i];
          const file = files[i];
          if (text.length >= LIMIT || !file) { omitted.push(entry.basename); continue; }
          text += `\n\n会话文件：${file.path}\n${file.text}${file.truncated ? '\n（文件已截断）' : ''}`;
        }
      }
    }
    const result = limited(text);
    if (result.note) notes.push('会话文件内容过长，已截断');
    if (omitted.length) notes.push(`${omitted.length} 个会话文件未能作为文本读取`);
    return { label: title, text: result.text, note: notes.join('；') || undefined };
  } };
}

export function observeCurrentSource(changed: (source: ContextSource | undefined) => void): () => void {
  let lastKey: string | undefined;
  let stopped = false;
  let revision = 0;
  let stopStore: (() => void) | undefined;
  const check = () => {
    const current = ++revision;
    void currentSource().then(source => {
      if (stopped || current !== revision || source?.key === lastKey) return;
      lastKey = source?.key;
      changed(source);
    });
  };
  window.addEventListener(SOURCE_CHANGED_EVENT, check);
  const stopPreviews = useFilePreviewTabs.subscribe(check);
  void import('@/store/useStore').then(({ useStore }) => {
    if (stopped) return;
    stopStore = useStore.subscribe(check);
    check();
  });
  return () => { stopped = true; window.removeEventListener(SOURCE_CHANGED_EVENT, check); stopStore?.(); stopPreviews(); };
}
