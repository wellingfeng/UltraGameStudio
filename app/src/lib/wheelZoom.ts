export const MIN_PREVIEW_ZOOM = 0.25;
export const MAX_PREVIEW_ZOOM = 4;
export const PREVIEW_ZOOM_STEP = 1.2;

function createWheelZoom(min: number, max: number) {
  return (scale: number, delta: number, mode = 0, pageHeight = 800): number => {
    const pixels = delta * (mode === 1 ? 16 : mode === 2 ? pageHeight : 1);
    return Math.min(max, Math.max(min, scale * Math.exp(-pixels * 0.002)));
  };
}

export const zoomFromWheel = createWheelZoom(MIN_PREVIEW_ZOOM, MAX_PREVIEW_ZOOM);

// The sandboxed documents run this function in their own JavaScript context.
export const wheelZoomSource = `(${createWheelZoom})(${MIN_PREVIEW_ZOOM}, ${MAX_PREVIEW_ZOOM})`;
