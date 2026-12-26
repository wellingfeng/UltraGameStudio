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
  DEFAULT_REVIEW_FILE_TYPES,
  REVIEW_AUTO_REFRESH_INTERVAL_MS,
  classifyReviewFile,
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

  it('classifies code, shaders, configs, images, binaries, and other files', () => {
    const classify = (path: string, binary = false) => classifyReviewFile({ path, binary });

    expect(DEFAULT_REVIEW_FILE_TYPES).toEqual(['code', 'shader']);
    expect(classify('Source/Actor.cpp')).toBe('code');
    expect(classify('Scripts/Editor.CS')).toBe('code');
    expect(classify('Shaders/Shadow.usf')).toBe('shader');
    expect(classify('Shaders/Material.shadergraph')).toBe('shader');
    expect(classify('Config/DefaultEngine.ini')).toBe('config');
    expect(classify('Client.uproject')).toBe('config');
    expect(classify('Content/Textures/Noise.PNG')).toBe('image');
    expect(classify('Binaries/Game.dll')).toBe('binary');
    expect(classify('Content/Maps/Main.umap')).toBe('binary');
    expect(classify('Docs/Notes.md')).toBe('other');
    expect(classify('LICENSE')).toBe('other');
    expect(classify('Content/Unknown.custom', true)).toBe('binary');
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

  it('filters engine output directories and UE generated source files', () => {
    const ignoredPaths = [
      'Engine/Binaries/DotNET/UnrealBuildTool.exe',
      'Game/Intermediate/Build/Win64/Definitions.h',
      'Game/Plugins/MapCheckExtensions/Intermediate/Build/MapCheckExtensionsSettings.generated.h',
      'Game/DerivedDataCache/Compressed.ddp',
      'Game/Saved/Logs/Moon.log',
      'Game/StagedBuilds/Windows/Game.exe',
      'Game/.vs/Game/v17/.suo',
      'Unity/Library/PackageCache/Package/Editor.cs',
      'Unity/Temp/UnityTempFile',
      'Unity/obj/Debug/Assembly-CSharp.dll',
      'Unity/Logs/AssetImportWorker.log',
      'Unity/UserSettings/EditorUserSettings.asset',
      'Unity/MemoryCaptures/capture.snap',
      'Godot/.godot/imported/texture.ctex',
      'Source/MapCheckExtensionsSettings.generated.h',
      'Source/MapCheckExtensions.gen.cpp',
      'Source/MapCheckExtensions.GENERATED.HPP',
    ];
    const keptPaths = [
      'Source/Main.cpp',
      'Source/Generated/HandWritten.cpp',
      'Source/Build/CustomBuild.cs',
      'Source/TempConverter.cpp',
      'Content/IntermediateNotes.md',
      'Config/DefaultEngine.ini',
      'Unity/Packages/manifest.json',
      'Unity/ProjectSettings/ProjectVersion.txt',
    ];
    for (const path of ignoredPaths) expect(isReviewIgnoredPath(path)).toBe(true);
    for (const path of keptPaths) expect(isReviewIgnoredPath(path)).toBe(false);

    const files = [...ignoredPaths, ...keptPaths].map((path): WorkspaceChangeFile => ({
      path,
      oldPath: null,
      status: 'modified',
      binary: false,
      truncated: false,
      lines: [],
    }));
    expect(filterReviewFiles(files).map((file) => file.path)).toEqual(keptPaths);
  });
});
