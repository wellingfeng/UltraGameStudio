import { downscalePastedImage } from './pastedImage';
import { saveClipboardImage } from './tauri';

// Also runs in the isolated chat document, so this function must be self-contained.
export function clipboardMediaFiles(dataTransfer: DataTransfer, includeVideo = false): File[] {
  const seen = new Set<string>();
  const media: File[] = [];
  const isMediaMime = (mime: string) => {
    const type = mime.toLowerCase();
    return type.startsWith('image/') || (includeVideo && type.startsWith('video/'));
  };
  const add = (file: File | null, mimeHint = '') => {
    if (!file) return;
    const mime = (file.type || mimeHint).toLowerCase();
    if (!isMediaMime(mime)) return;
    const key = [mime, file.name, file.size, file.lastModified].join('\0');
    if (seen.has(key)) return;
    seen.add(key);
    media.push(file);
  };
  for (const item of Array.from(dataTransfer.items ?? [])) {
    if (item.kind === 'file' && isMediaMime(item.type)) add(item.getAsFile(), item.type);
  }
  if (!media.length) {
    for (const file of Array.from(dataTransfer.files ?? [])) add(file);
  }
  return media;
}

export async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

export async function savePastedClipboardMedia(file: File, cwd?: string): Promise<string> {
  const compressed = await downscalePastedImage(file);
  return saveClipboardImage({
    bytesBase64: await fileToBase64(compressed),
    mime: compressed.type || 'image/png',
    fileName: compressed.name || null,
    cwd: cwd || null,
  });
}
