import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceChangeFile } from '@/lib/tauri';

const mockReadCached = vi.fn();
const mockScan = vi.fn();
const mockCancel = vi.fn();
const mockFileDiff = vi.fn();
const mockPreview = vi.fn();

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => undefined),
}));

vi.mock('@/lib/tauri', () => ({
  tauriAvailable: () => true,
  readWorkspaceVcsStatusCached: (...args: unknown[]) => mockReadCached(...args),
  scanWorkspaceVcsStatus: (...args: unknown[]) => mockScan(...args),
  cancelWorkspaceVcsStatusScan: (...args: unknown[]) => mockCancel(...args),
  workspaceFileDiff: (...args: unknown[]) => mockFileDiff(...args),
  previewLocalFile: (...args: unknown[]) => mockPreview(...args),
}));

import {
  REVIEW_AUTO_REFRESH_INTERVAL_MS,
  filterReviewFiles,
  isReviewIgnoredPath,
  nextAutoRefreshDelayMs,
  shouldAutoRefreshProjectReview,
  summarizeProjectReview,
  useWorkspaceReviewStore,
} from './workspaceReview';

describe('workspaceReview 30-minute per-project throttle', () => {
  beforeEach(() => {
    window.localStorage.clear();
    useWorkspaceReviewStore.setState({ byProject: {} });
    mockReadCached.mockReset();
    mockScan.mockReset();
    mockCancel.mockReset();
    mockFileDiff.mockReset();
    mockPreview.mockReset();
  });

  it('enforces a 30-minute cooldown per project', () => {
    const now = 1_700_000_000_000;
    expect(REVIEW_AUTO_REFRESH_INTERVAL_MS).toBe(30 * 60 * 1000);
    expect(shouldAutoRefreshProjectReview(null, now)).toBe(true);
    expect(shouldAutoRefreshProjectReview(now - 29 * 60 * 1000, now)).toBe(false);
    expect(shouldAutoRefreshProjectReview(now - 30 * 60 * 1000, now)).toBe(true);
    expect(nextAutoRefreshDelayMs(now - 10 * 60 * 1000, now)).toBe(20 * 60 * 1000);
  });

  it('skips auto-refresh within 30 minutes but allows manual force refresh', async () => {
    const recentTs = Date.now() - 5 * 60 * 1000;
    mockReadCached.mockResolvedValue({
      rootPath: 'E:\\RepoP4',
      generatedAtMs: recentTs,
      source: 'p4',
      files: [
        {
          path: 'Source/Main.cpp',
          oldPath: null,
          status: 'modified',
          binary: false,
          truncated: true,
          lines: [],
        },
      ],
      truncated: false,
    });
    mockScan.mockResolvedValue(undefined);

    const autoTriggered = await useWorkspaceReviewStore
      .getState()
      .refreshProject('E:\\RepoP4', { force: false });
    expect(autoTriggered).toBe(false);
    expect(mockScan).not.toHaveBeenCalled();

    const manualTriggered = await useWorkspaceReviewStore
      .getState()
      .refreshProject('E:\\RepoP4', { force: true });
    expect(manualTriggered).toBe(true);
    expect(mockScan).toHaveBeenCalledTimes(1);
    expect(mockScan).toHaveBeenCalledWith('E:\\RepoP4', 'review-vcs-v1');
  });

  it('tracks cooldown independently per project', async () => {
    const recentTs = Date.now() - 2 * 60 * 1000;
    mockReadCached.mockImplementation(async (rootPath: string) => {
      if (rootPath === 'E:\\ProjectA') {
        return {
          rootPath,
          generatedAtMs: recentTs,
          source: 'svn',
          files: [],
          truncated: false,
        };
      }
      return null;
    });
    mockScan.mockResolvedValue(undefined);

    expect(
      await useWorkspaceReviewStore.getState().refreshProject('E:\\ProjectA', { force: false }),
    ).toBe(false);
    expect(
      await useWorkspaceReviewStore.getState().refreshProject('E:\\ProjectB', { force: false }),
    ).toBe(true);
    expect(mockScan).toHaveBeenCalledTimes(1);
    expect(mockScan).toHaveBeenCalledWith('E:\\ProjectB', 'review-vcs-v1');
  });

  it('caches single-file diffs and updates line stats without redundant VCS calls', async () => {
    const file = {
      path: 'Source/Game.cpp',
      oldPath: null,
      status: 'modified' as const,
      binary: false,
      truncated: true,
      lines: [],
    };
    useWorkspaceReviewStore.getState().applySnapshot('E:\\RepoP4', {
      rootPath: 'E:\\RepoP4',
      generatedAtMs: Date.now(),
      source: 'p4',
      files: [file],
      truncated: false,
    });

    mockFileDiff.mockResolvedValue({
      ...file,
      lines: [
        { kind: 'added', oldLine: null, newLine: 2, content: 'int x = 1;' },
        { kind: 'deleted', oldLine: 2, newLine: null, content: 'int x = 0;' },
      ],
      addedLines: 1,
      removedLines: 1,
    });
    mockPreview.mockResolvedValue({
      kind: 'text',
      text: 'void main() {\nint x = 1;\n}\n',
      truncated: false,
    });

    await useWorkspaceReviewStore.getState().loadFileDiff('E:\\RepoP4', file);
    await useWorkspaceReviewStore.getState().loadFileDiff('E:\\RepoP4', file);

    expect(mockFileDiff).toHaveBeenCalledTimes(1);
    const project = Object.values(useWorkspaceReviewStore.getState().byProject)[0];
    expect(summarizeProjectReview(project)).toEqual({
      fileCount: 1,
      addedLines: 1,
      removedLines: 1,
      hasLineStats: true,
    });
  });

  it('filters .ultragamestudio temp paths from snapshots and hydrated cache', async () => {
    expect(isReviewIgnoredPath('.ultragamestudio/backup/a.h')).toBe(true);
    expect(isReviewIgnoredPath('Source\\.UltraGameStudio\\temp\\a.h')).toBe(true);
    expect(isReviewIgnoredPath('Source/.svn/tmp/base.h')).toBe(true);
    expect(isReviewIgnoredPath('ultragamestudio/keep.cpp')).toBe(false);
    expect(isReviewIgnoredPath('Source/.ultragamestudio-notes/keep.cpp')).toBe(false);

    const files: WorkspaceChangeFile[] = [
      { path: 'Source/Main.cpp', oldPath: null, status: 'modified', binary: false, truncated: true, lines: [] },
      { path: '.ultragamestudio/backup/a.h', oldPath: null, status: 'added', binary: false, truncated: true, lines: [] },
      { path: 'Source/Moved.cpp', oldPath: '.ultragamestudio/temp/b.cpp', status: 'renamed', binary: false, truncated: true, lines: [] },
    ];
    expect(filterReviewFiles(files).map((file) => file.path)).toEqual(['Source/Main.cpp']);

    useWorkspaceReviewStore.getState().applySnapshot('E:\\RepoP4', {
      rootPath: 'E:\\RepoP4',
      generatedAtMs: Date.now(),
      source: 'p4',
      files,
      truncated: false,
    });
    const applied = Object.values(useWorkspaceReviewStore.getState().byProject)[0];
    expect(applied.files.map((file) => file.path)).toEqual(['Source/Main.cpp']);

    mockReadCached.mockResolvedValue({
      rootPath: 'E:\\RepoCached',
      generatedAtMs: Date.now() - 5 * 60 * 1000,
      source: 'p4',
      files,
      truncated: false,
    });
    const hydrated = await useWorkspaceReviewStore.getState().hydrateCache('E:\\RepoCached');
    expect(hydrated?.files.map((file) => file.path)).toEqual(['Source/Main.cpp']);
  });
});
