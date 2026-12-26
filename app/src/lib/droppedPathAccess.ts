import { invoke } from '@tauri-apps/api/core';
import { tauriAvailable } from '@/lib/tauri';
import { normalizeWorkspacePath, workspacePathKey } from '@/lib/workspaceHistory';
import { composerWorkspacePaths, useStore } from '@/store/useStore';

function isAbsoluteLocalPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\') || path.startsWith('/');
}

function pathInside(root: string, target: string): boolean {
  const rootKey = workspacePathKey(root);
  const targetKey = workspacePathKey(target);
  if (!rootKey || !targetKey) return false;
  if (targetKey === rootKey) return true;
  const prefix = rootKey.endsWith('/') ? rootKey : `${rootKey}/`;
  return targetKey.startsWith(prefix);
}

function parentDirectory(path: string): string {
  const normalized = normalizeWorkspacePath(path);
  const index = Math.max(normalized.lastIndexOf('\\'), normalized.lastIndexOf('/'));
  if (index < 0) return '';
  if (index === 0) return normalized.startsWith('/') ? '/' : '';
  const parent = normalized.slice(0, index);
  if (/^[A-Za-z]:$/.test(parent)) return `${parent}${normalized[index]}`;
  return parent;
}

/**
 * 把用户新拖入的本地路径纳入当前会话的附加授权目录，让 AI 工具与 CLI 对这些
 * 文件天然拥有读写权限。已在工作区或现有授权目录内的路径直接跳过。
 */
export async function authorizeDroppedPaths(paths: readonly string[]): Promise<void> {
  if (!tauriAvailable()) return;
  const candidates = [...new Set(
    paths
      .map((path) => path.trim())
      .filter((path) => path && path.length <= 4096 && isAbsoluteLocalPath(path)),
  )];
  if (!candidates.length) return;
  const state = useStore.getState();
  if (!state.composer.workspace.trim()) return;
  const authorized = composerWorkspacePaths(state.composer);
  for (const path of candidates) {
    if (authorized.some((root) => pathInside(root, path))) continue;
    let isDirectory = false;
    try {
      isDirectory = await invoke<boolean>('local_path_is_directory', { path });
    } catch {
      continue;
    }
    const directory = isDirectory ? normalizeWorkspacePath(path) : parentDirectory(path);
    if (!directory || authorized.some((root) => pathInside(root, directory))) continue;
    const latest = useStore.getState();
    if (!latest.composer.workspace.trim()) return;
    latest.addWorkspaceFolder(directory);
    authorized.push(directory);
  }
}
