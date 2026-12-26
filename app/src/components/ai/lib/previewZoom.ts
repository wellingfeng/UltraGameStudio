import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { MAX_PREVIEW_ZOOM, MIN_PREVIEW_ZOOM, wheelZoomSource, zoomFromWheel } from '@/lib/wheelZoom';

export { MAX_PREVIEW_ZOOM, MIN_PREVIEW_ZOOM, zoomFromWheel } from '@/lib/wheelZoom';

export function usePreviewZoom(identity: string) {
  const [zoom, setZoom] = useState(1);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  useEffect(() => setZoom(1), [identity]);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow || event.data?.type !== 'ugs-preview-zoom') return;
      const value = Number(event.data.value);
      if (Number.isFinite(value)) setZoom(Math.min(MAX_PREVIEW_ZOOM, Math.max(MIN_PREVIEW_ZOOM, value)));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const updateZoom = useCallback((value: number) => {
    const bounded = Math.min(MAX_PREVIEW_ZOOM, Math.max(MIN_PREVIEW_ZOOM, value));
    setZoom(bounded);
    frameRef.current?.contentWindow?.postMessage({ type: 'ugs-preview-set-zoom', value: bounded }, '*');
  }, []);
  const onFrameLoad = useCallback(() => {
    frameRef.current?.contentWindow?.postMessage({ type: 'ugs-preview-set-zoom', value: zoomRef.current }, '*');
  }, []);
  return { zoom, setZoom: updateZoom, frameRef, onFrameLoad };
}

export function useCtrlWheelZoom(ref: RefObject<HTMLElement>, zoom: number, onZoom: (value: number) => void, identity?: string) {
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      onZoom(zoomFromWheel(zoom, event.deltaY, event.deltaMode, element.clientHeight));
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [ref, zoom, onZoom, identity]);
}

const frameExternalLinks = (token: string) => String.raw`(() => {
  const postToParent = parent.postMessage.bind(parent);
  // Keep the token out of reach of scripts in the preview document.
  document.currentScript.remove();
  const onLink = event => {
    if (event.button !== (event.type === 'auxclick' ? 1 : 0)) return;
    const link = event.target instanceof Element ? event.target.closest('a[href],area[href]') : null;
    const href = link?.getAttribute('href')?.trim();
    if (!href) return;
    if (href.startsWith('#')) {
      event.preventDefault();
      // Relative links in srcdoc otherwise resolve against the host page.
      if (event.type === 'click') location.href = 'about:srcdoc' + href;
      return;
    }
    let url;
    try { url = new URL(href, document.baseURI); } catch { return; }
    if (!['http:', 'https:'].includes(url.protocol) || url.hostname === 'asset.localhost') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.isTrusted) postToParent({ type: 'ugs-preview-open-link', token: ${JSON.stringify(token)}, url: url.href }, '*');
  };
  window.addEventListener('click', onLink, true);
  window.addEventListener('auxclick', onLink, true);
})();`;

// The iframe has an opaque origin. Its own script handles wheel and image clicks.
const PREVIEW_SCROLLBAR_CSS = [
  'html{scrollbar-width:thin;scrollbar-color:transparent transparent;transition:scrollbar-color .25s ease;}',
  'html.ugs-preview-scrolling,html.ugs-preview-edge{scrollbar-color:rgba(148,163,184,.48) transparent;}',
  '::-webkit-scrollbar{width:8px;height:8px;}',
  '::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:transparent!important;}',
  '::-webkit-scrollbar-thumb{background-color:transparent!important;border:2px solid transparent!important;background-clip:padding-box!important;border-radius:999px;transition:background-color .25s ease;}',
  'html.ugs-preview-scrolling::-webkit-scrollbar-thumb,html.ugs-preview-edge::-webkit-scrollbar-thumb{background-color:rgba(148,163,184,.48)!important;}',
  'html.ugs-preview-scrolling::-webkit-scrollbar-thumb:hover,html.ugs-preview-edge::-webkit-scrollbar-thumb:hover{background-color:rgba(148,163,184,.72)!important;}',
].join('');

const FRAME_INTERACTIONS = String.raw`(() => {
  const zoomFromWheel = ${wheelZoomSource};
  let zoom = 1;
  let lightbox = null;
  const rootEl = document.documentElement;
  let scrollTimer = 0;
  window.addEventListener('scroll', () => {
    rootEl.classList.add('ugs-preview-scrolling');
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => rootEl.classList.remove('ugs-preview-scrolling'), 750);
  }, { capture: true, passive: true });
  document.addEventListener('pointermove', event => {
    const nearEdge = innerWidth - event.clientX <= 20 || innerHeight - event.clientY <= 20;
    rootEl.classList.toggle('ugs-preview-edge', nearEdge);
  }, { passive: true });
  document.addEventListener('pointerleave', () => rootEl.classList.remove('ugs-preview-edge'), { passive: true });
  const applyZoom = (value, notify) => {
    zoom = Math.min(${MAX_PREVIEW_ZOOM}, Math.max(${MIN_PREVIEW_ZOOM}, value));
    document.documentElement.style.zoom = String(zoom);
    if (lightbox) lightbox.style.zoom = String(1 / zoom);
    if (notify) parent.postMessage({ type: 'ugs-preview-zoom', value: zoom }, '*');
  };
  window.addEventListener('message', event => {
    if (event.source !== parent || event.data?.type !== 'ugs-preview-set-zoom') return;
    const value = Number(event.data.value);
    if (Number.isFinite(value)) applyZoom(value, false);
  });
  document.addEventListener('wheel', event => {
    if (!event.ctrlKey || lightbox) return;
    event.preventDefault();
    applyZoom(zoomFromWheel(zoom, event.deltaY, event.deltaMode, innerHeight), true);
  }, { capture: true, passive: false });
  document.addEventListener('click', event => {
    const image = event.target instanceof Element ? event.target.closest('img') : null;
    if (!image || !image.currentSrc || image.closest('button,input,select,textarea,[role="button"]') || lightbox) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const host = document.createElement('div');
    host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;display:block!important;zoom:' + (1 / zoom) + '!important';
    const shadow = host.attachShadow({ mode: 'closed' });
    shadow.innerHTML = '<style>:host{font:12px system-ui,sans-serif}.backdrop{position:fixed;inset:0;background:rgba(0,0,0,.42);backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);color:rgba(255,255,255,.92)}.view{position:absolute;inset:0;overflow:hidden;display:flex;align-items:center;justify-content:center;cursor:grab;touch-action:none}.view.dragging{cursor:grabbing}img{display:block;max-width:calc(100% - 32px);max-height:calc(100% - 72px);object-fit:contain;user-select:none;box-shadow:0 20px 50px rgba(0,0,0,.35)}.pill{position:fixed;left:50%;bottom:12px;transform:translateX(-50%);display:flex;align-items:center;gap:2px;padding:3px 8px;border-radius:999px;background:rgba(15,15,20,.58);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);box-shadow:0 8px 24px rgba(0,0,0,.3);z-index:2}.pill button,.close{appearance:none;border:0;background:transparent;color:inherit;cursor:pointer;border-radius:999px;display:inline-flex;align-items:center;justify-content:center}.pill button{width:24px;height:24px;font-size:14px}.pill button:hover,.close:hover{background:rgba(255,255,255,.16)}.pill output{min-width:42px;text-align:center;font-variant-numeric:tabular-nums;font-size:11px}.pill .reset{width:auto;padding:0 7px;font-size:11px}.close{position:fixed;top:12px;right:12px;width:28px;height:28px;background:rgba(15,15,20,.55);font-size:16px;z-index:2}</style><div class="backdrop"><div class="view"><img alt="放大查看"></div><div class="pill" title="滚轮缩放 · 拖动查看 · 点空白关闭"><button type="button" class="zoom-out" aria-label="缩小">−</button><output>100%</output><button type="button" class="zoom-in" aria-label="放大">+</button><button type="button" class="reset">复位</button></div><button type="button" class="close" aria-label="关闭图片查看" title="关闭 (Esc)">×</button></div>';
    const view = shadow.querySelector('.view');
    const enlarged = shadow.querySelector('img');
    const scaleLabel = shadow.querySelector('output');
    enlarged.src = image.currentSrc;
    enlarged.alt = image.alt || '放大查看';
    let scale = 1, x = 0, y = 0, drag = null;
    const paint = () => {
      enlarged.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')';
      if (scaleLabel) scaleLabel.textContent = Math.round(scale * 100) + '%';
    };
    const setScale = (next, px, py) => {
      const bounded = Math.max(.1, Math.min(16, next));
      const ratio = bounded / scale;
      x = px - (px - x) * ratio; y = py - (py - y) * ratio; scale = bounded; paint();
    };
    const close = () => { host.remove(); lightbox = null; document.removeEventListener('keydown', onKey, true); };
    const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); } };
    shadow.querySelector('.close').addEventListener('click', close);
    const pill = shadow.querySelector('.pill');
    pill.addEventListener('click', e => e.stopPropagation());
    pill.addEventListener('pointerdown', e => e.stopPropagation());
    shadow.querySelector('.zoom-out').addEventListener('click', () => setScale(scale / 1.25, 0, 0));
    shadow.querySelector('.zoom-in').addEventListener('click', () => setScale(scale * 1.25, 0, 0));
    shadow.querySelector('.reset').addEventListener('click', () => { scale = 1; x = 0; y = 0; paint(); });
    view.addEventListener('wheel', e => {
      e.preventDefault(); e.stopPropagation();
      const bounds = view.getBoundingClientRect();
      const px = e.clientX - bounds.left - bounds.width / 2, py = e.clientY - bounds.top - bounds.height / 2;
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? bounds.height : 1);
      setScale(scale * Math.exp(-delta * .002), px, py);
    }, { passive: false });
    view.addEventListener('pointerdown', e => { if (e.button !== 0) return; e.preventDefault(); view.setPointerCapture(e.pointerId); drag = { id: e.pointerId, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, outside: e.target === view, moved: false }; view.classList.add('dragging'); });
    view.addEventListener('pointermove', e => { if (!drag || drag.id !== e.pointerId) return; x += e.clientX - drag.x; y += e.clientY - drag.y; drag.moved ||= Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4; drag.x = e.clientX; drag.y = e.clientY; paint(); });
    const endDrag = () => { drag = null; view.classList.remove('dragging'); };
    view.addEventListener('pointerup', e => { if (!drag || drag.id !== e.pointerId) return; const dismiss = drag.outside && !drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) <= 4; endDrag(); if (dismiss) close(); });
    view.addEventListener('pointercancel', endDrag); view.addEventListener('lostpointercapture', endDrag);
    document.addEventListener('keydown', onKey, true);
    lightbox = host;
    document.documentElement.append(host);
    shadow.querySelector('.close').focus();
  }, true);
})();`;

export function withPreviewInteractions(
  html: string,
  { scriptNonce, externalLinkToken }: { scriptNonce?: string; externalLinkToken?: string } = {},
): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const scrollbarStyle = doc.createElement('style');
  scrollbarStyle.setAttribute('data-ugs-preview-scrollbar', 'true');
  scrollbarStyle.textContent = PREVIEW_SCROLLBAR_CSS;
  doc.head.append(scrollbarStyle);
  const script = doc.createElement('script');
  script.textContent = (externalLinkToken ? frameExternalLinks(externalLinkToken) : '') + FRAME_INTERACTIONS;
  // Install before author scripts so preview interactions take precedence.
  doc.head.prepend(script);
  if (scriptNonce) {
    script.setAttribute('nonce', scriptNonce);
    const policy = doc.createElement('meta');
    policy.httpEquiv = 'Content-Security-Policy';
    policy.content = `script-src 'nonce-${scriptNonce}'`;
    doc.head.prepend(policy);
  }
  return `<!doctype html>${doc.documentElement.outerHTML}`;
}
