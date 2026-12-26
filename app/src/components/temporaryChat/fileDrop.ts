export function nativePointInsideElement(
  element: Element | null,
  position: { x: number; y: number },
): boolean {
  if (!element) return false;
  const scale = window.devicePixelRatio || 1;
  const x = position.x / scale;
  const y = position.y / scale;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

export function clientPointInsideElement(
  element: Element | null,
  point: { clientX: number; clientY: number },
): boolean {
  if (!element) return false;
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 &&
    point.clientX >= rect.left && point.clientX <= rect.right &&
    point.clientY >= rect.top && point.clientY <= rect.bottom;
}

export function postTemporaryChatDropActive(frame: HTMLIFrameElement | null, active: boolean): void {
  frame?.contentWindow?.postMessage({ scope: 'ugs-temporary-chat', type: 'drop-active', active }, '*');
}

export function postTemporaryChatDroppedPaths(frame: HTMLIFrameElement | null, paths: string[]): void {
  const valid = paths.map((path) => path.trim()).filter(Boolean);
  if (!valid.length || !frame || frame.hidden) return;
  frame.contentWindow?.postMessage({ scope: 'ugs-temporary-chat', type: 'insert-paths', paths: valid }, '*');
}

export function temporaryChatFramePointInsideFrame(
  frame: HTMLIFrameElement | null,
  event: { clientX: number; clientY: number },
): boolean {
  return !frame?.hidden && clientPointInsideElement(frame, event);
}
