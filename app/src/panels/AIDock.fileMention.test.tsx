import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AIDock from './AIDock';
import { defaultBlueprint } from '@/core/defaultBlueprint';
import { defaultComposer, samplePromptGroups } from '@/store/sampleSessions';
import { useStore } from '@/store/useStore';
import {
  OPEN_PROJECT_RIGHT_PANEL_FILE_PREVIEW_EVENT,
  type OpenProjectRightPanelFilePreviewEventDetail,
} from './projectRightPanelEvents';
import {
  remoteWorkspacePath,
  saveRemoteWorkspace,
} from '@/lib/remoteWorkspace';
import { CLOUD_PROJECTS_ENABLED } from '@/lib/cloudProjects';
import { MainSurfaceProvider } from '@/components/MainSurface';
import FilePreviewLightboxHost from '@/components/ai/FilePreviewLightboxHost';
import { useFilePreviewLightbox } from '@/store/filePreviewLightbox';
import { useFilePreviewTabs } from '@/store/filePreviewTabs';

const tauriMocks = vi.hoisted(() => ({
  listWorkspaceDirectory: vi.fn(),
}));

const dialogMocks = vi.hoisted(() => ({
  open: vi.fn(),
}));

const remoteWorkspaceMocks = vi.hoisted(() => ({
  listRemoteWorkspaceDirectory: vi.fn(),
}));

vi.mock('@/lib/tauri', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/tauri')>();
  return {
    ...actual,
    tauriAvailable: () => true,
    fileExists: vi.fn(async () => true),
    previewLocalFile: vi.fn(async (path: string) => {
      const isImage = /\.(?:png|jpe?g|gif|webp)$/i.test(path);
      return {
        path,
        fileName: path.split(/[\\/]/).pop() ?? path,
        kind: (isImage ? 'image' : 'text') as 'image' | 'text',
        text: isImage ? null : 'export const value = 1;',
        mime: isImage ? 'image/png' : 'text/plain',
        sizeBytes: 24,
        truncated: false,
        base64: null,
        streamPath: path,
      };
    }),
    workspaceFileDiff: vi.fn(async () => null),
    listWorkspaceDirectory: tauriMocks.listWorkspaceDirectory,
    slashCatalog: async () => ({
      scannedAtMs: 1,
      ready: true,
      entries: [],
    }),
    onSlashCatalogUpdated: async () => () => {},
  };
});

vi.mock('@/lib/remoteWorkspace', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/remoteWorkspace')>();
  return {
    ...actual,
    listRemoteWorkspaceDirectory:
      remoteWorkspaceMocks.listRemoteWorkspaceDirectory,
  };
});

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: dialogMocks.open,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

(globalThis as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver =
  ResizeObserverStub as typeof ResizeObserver;

function resetStore(
  options: { workspace?: string; workspaceFolders?: string[] } = {},
): void {
  useStore.setState({
    mode: 'design',
    workflow: defaultBlueprint('File mention'),
    selectedNodeId: null,
    aiStreaming: false,
    aiEditingSessions: [],
    chattingSessions: [],
    locale: 'zh-CN',
    promptGroups: samplePromptGroups,
    composer: {
      ...defaultComposer,
      workspace: options.workspace ?? 'E:\\UltraGameStudio',
      workspaceFolders: options.workspaceFolders ?? [],
    },
    composerDraft: '',
    composerDrafts: {},
    composerFocusVersion: 0,
    messages: [],
    activeWorkspaceId: null,
    activeSessionId: 's_file_mention',
    workspaceHistory: [],
    runningSessionProgress: {},
  });
}

async function renderDock(): Promise<{
  container: HTMLDivElement;
  cleanup: () => Promise<void>;
}> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);

  await act(async () => {
    root.render(
      <MainSurfaceProvider>
        <AIDock />
        <FilePreviewLightboxHost />
      </MainSurfaceProvider>,
    );
  });
  await act(async () => {
    await Promise.resolve();
  });

  return {
    container,
    cleanup: async () => {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function textarea(container: HTMLElement): HTMLTextAreaElement {
  const input = container.querySelector('textarea');
  if (!input) throw new Error('Missing AI input textarea');
  return input;
}

function typeTextarea(input: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    'value',
  )?.set;
  if (setter) setter.call(input, value);
  else input.value = value;
  input.setSelectionRange(value.length, value.length);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function keyDown(input: HTMLTextAreaElement, key: string): void {
  input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
}

function flushAsync(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

async function waitForExpect(assertion: () => void): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      assertion();
      return;
    } catch (err) {
      lastError = err;
      await flushAsync();
    }
  }
  throw lastError;
}

afterEach(() => {
  useFilePreviewLightbox.getState().close();
  useFilePreviewTabs.setState({ tabs: [], activeId: null, browserTabs: [], tabOrder: [], chatOpen: false });
  tauriMocks.listWorkspaceDirectory.mockReset();
  dialogMocks.open.mockReset();
  remoteWorkspaceMocks.listRemoteWorkspaceDirectory.mockReset();
  window.localStorage.clear();
  document.body.innerHTML = '';
});

describe('AIDock file mentions', () => {
  it('opens clicked chat file chips in the magnified lightbox and moves to pinned right preview on demand', async () => {
    resetStore();
    useStore.setState({
      messages: [
        {
          id: 'u_file_preview',
          role: 'user',
          createdAt: 1,
          text: 'app/src/App.tsx',
        },
      ],
    });
    const capturedDetails: OpenProjectRightPanelFilePreviewEventDetail[] = [];
    const handlePreviewRequest = (event: Event) => {
      capturedDetails.push(
        (event as CustomEvent<OpenProjectRightPanelFilePreviewEventDetail>).detail,
      );
      event.preventDefault();
    };
    window.addEventListener(
      OPEN_PROJECT_RIGHT_PANEL_FILE_PREVIEW_EVENT,
      handlePreviewRequest,
    );
    const view = await renderDock();

    try {
      const chip = view.container.querySelector<HTMLButtonElement>('.ai-file-chip');
      expect(chip).toBeInstanceOf(HTMLButtonElement);

      await act(async () => {
        chip?.click();
      });
      await act(async () => {
        await flushAsync();
      });

      expect(capturedDetails).toHaveLength(0);
      const lightbox = document.querySelector<HTMLElement>('[data-file-lightbox="true"]');
      expect(lightbox).not.toBeNull();
      expect(lightbox?.classList.contains('backdrop-blur-xl')).toBe(false);
      expect(lightbox?.classList.contains('bg-transparent')).toBe(true);
      const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"][aria-label="放大预览"]');
      expect(dialog).not.toBeNull();
      expect(dialog?.classList.contains('h-[82%]')).toBe(true);
      expect(dialog?.classList.contains('w-[89%]')).toBe(true);
      expect(lightbox?.querySelector('button[aria-label="右侧预览"]')).not.toBeNull();
      expect(lightbox?.querySelector('button[aria-label="在主区域预览"]')).not.toBeNull();

      const sidebarButton = lightbox!.querySelector<HTMLButtonElement>('button[aria-label="右侧预览"]')!;
      await act(async () => {
        sidebarButton.click();
      });

      expect(capturedDetails).toHaveLength(1);
      expect(capturedDetails[0]?.ref.path).toBe('app/src/App.tsx');
      expect(capturedDetails[0]?.cwd).toBe('E:\\UltraGameStudio');
      expect(capturedDetails[0]?.lock).toBe(true);
      expect(document.querySelector('[data-file-lightbox="true"]')).toBeNull();
    } finally {
      window.removeEventListener(
        OPEN_PROJECT_RIGHT_PANEL_FILE_PREVIEW_EVENT,
        handlePreviewRequest,
      );
      await view.cleanup();
    }
  });

  it('opens a clicked chat image in a centered modal instead of the project right panel', async () => {
    resetStore();
    useStore.setState({
      messages: [
        {
          id: 'a_image_preview',
          role: 'assistant',
          createdAt: 1,
          text: '![屏幕截图](E:/UltraGameStudio/.ultragamestudio/temp/screen.png)',
        },
      ],
    });
    const handlePreviewRequest = vi.fn((event: Event) => event.preventDefault());
    window.addEventListener(
      OPEN_PROJECT_RIGHT_PANEL_FILE_PREVIEW_EVENT,
      handlePreviewRequest,
    );
    const tauriWindow = window as unknown as { __TAURI_INTERNALS__?: { convertFileSrc?: (p: string) => string } };
    const originalInternals = tauriWindow.__TAURI_INTERNALS__;
    tauriWindow.__TAURI_INTERNALS__ = {
      ...originalInternals,
      convertFileSrc: (p: string) => `http://asset.localhost/${encodeURIComponent(p)}`,
    };
    const view = await renderDock();

    try {
      const trigger = view.container.querySelector<HTMLButtonElement>('.ai-generated-image-trigger');
      expect(trigger).toBeInstanceOf(HTMLButtonElement);

      await act(async () => {
        trigger?.click();
      });

      expect(handlePreviewRequest).not.toHaveBeenCalled();
      const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="图片查看"]');
      const backdrop = dialog?.parentElement;
      expect(dialog?.getAttribute('aria-modal')).toBe('true');
      expect(backdrop?.classList.contains('items-center')).toBe(true);
      expect(backdrop?.classList.contains('justify-center')).toBe(true);
      expect(backdrop?.classList.contains('backdrop-blur-xl')).toBe(false);
      expect(backdrop?.classList.contains('bg-transparent')).toBe(true);
      expect(backdrop?.classList.contains('bg-black/35')).toBe(false);
      expect(dialog?.classList.contains('h-[82%]')).toBe(true);
      expect(dialog?.classList.contains('w-[89%]')).toBe(true);
      expect(document.querySelector('#ugs-project-file-panel')).toBeNull();

      const streamSurface = document.getElementById('ugs-stream-surface')!;
      expect(streamSurface).not.toBeNull();
      const anchoredBackdrop = document.querySelector<HTMLElement>('[data-image-lightbox="true"]');
      expect(anchoredBackdrop?.parentElement).toBe(document.body);
      expect(streamSurface.contains(anchoredBackdrop)).toBe(false);
      expect(anchoredBackdrop?.dataset.anchor).toBe('viewport');
      expect(anchoredBackdrop?.classList.contains('fixed')).toBe(true);
      expect(anchoredBackdrop?.classList.contains('inset-0')).toBe(true);
      expect(anchoredBackdrop?.classList.contains('absolute')).toBe(false);
      tauriWindow.__TAURI_INTERNALS__ = originalInternals;
    } finally {
      window.removeEventListener(
        OPEN_PROJECT_RIGHT_PANEL_FILE_PREVIEW_EVENT,
        handlePreviewRequest,
      );
      await view.cleanup();
    }
  });

  it('walks workspace directories from @ and inserts the chosen file', async () => {
    resetStore();
    tauriMocks.listWorkspaceDirectory.mockImplementation(
      async (rootPath: string, relativePath = '') => ({
        rootPath,
        relativePath,
        truncated: false,
        totalEntries: 1,
        entries:
          relativePath === ''
            ? [
                {
                  name: 'app',
                  path: 'E:\\UltraGameStudio\\app',
                  relativePath: 'app',
                  kind: 'directory',
                  hidden: false,
                },
              ]
            : relativePath === 'app'
              ? [
                  {
                    name: 'src',
                    path: 'E:\\UltraGameStudio\\app\\src',
                    relativePath: 'app/src',
                    kind: 'directory',
                    hidden: false,
                  },
                ]
              : [
                  {
                    name: 'App.tsx',
                    path: 'E:\\UltraGameStudio\\app\\src\\App.tsx',
                    relativePath: 'app/src/App.tsx',
                    kind: 'file',
                    hidden: false,
                  },
                ],
      }),
    );
    const view = await renderDock();

    try {
      const input = textarea(view.container);

      await act(async () => {
        typeTextarea(input, '@');
        await flushAsync();
      });

      expect(tauriMocks.listWorkspaceDirectory).toHaveBeenCalledWith(
        'E:\\UltraGameStudio',
        '',
      );
      const appOption = Array.from(
        view.container.querySelectorAll('[role="option"]'),
      ).find((option) => option.textContent?.includes('app/'));
      expect(appOption).toBeInstanceOf(HTMLElement);

      await act(async () => {
        appOption?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await flushAsync();
      });

      expect(input.value).toBe('@app/');
      await waitForExpect(() => {
        expect(tauriMocks.listWorkspaceDirectory).toHaveBeenCalledWith(
          'E:\\UltraGameStudio',
          'app',
        );
      });

      const srcOption = Array.from(
        view.container.querySelectorAll('[role="option"]'),
      ).find((option) => option.textContent?.includes('src/'));
      expect(srcOption).toBeInstanceOf(HTMLElement);

      await act(async () => {
        srcOption?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });

      expect(input.value).toBe('@app/src/');
      await waitForExpect(() => {
        expect(tauriMocks.listWorkspaceDirectory).toHaveBeenCalledWith(
          'E:\\UltraGameStudio',
          'app/src',
        );
      });

      await act(async () => {
        keyDown(input, 'Enter');
      });

      expect(input.value).toBe('@app/src/App.tsx ');
    } finally {
      await view.cleanup();
    }
  });

  it('lists additional workspace folders and inserts absolute @ file paths', async () => {
    resetStore({ workspaceFolders: ['E:\\ProjectMoon\\MoonEngine'] });
    tauriMocks.listWorkspaceDirectory.mockImplementation(
      async (rootPath: string, relativePath = '') => ({
        rootPath,
        relativePath,
        truncated: false,
        totalEntries: 1,
        entries:
          rootPath === 'E:\\UltraGameStudio'
            ? [
                {
                  name: 'app',
                  path: 'E:\\UltraGameStudio\\app',
                  relativePath: 'app',
                  kind: 'directory',
                  hidden: false,
                },
              ]
            : relativePath === ''
              ? [
                  {
                    name: 'Engine',
                    path: 'E:\\ProjectMoon\\MoonEngine\\Engine',
                    relativePath: 'Engine',
                    kind: 'directory',
                    hidden: false,
                  },
                ]
              : [
                  {
                    name: 'Runtime.cpp',
                    path: 'E:\\ProjectMoon\\MoonEngine\\Engine\\Runtime.cpp',
                    relativePath: 'Engine/Runtime.cpp',
                    kind: 'file',
                    hidden: false,
                  },
                ],
      }),
    );
    const view = await renderDock();

    try {
      const input = textarea(view.container);

      await act(async () => {
        typeTextarea(input, '@');
        await flushAsync();
      });

      expect(tauriMocks.listWorkspaceDirectory).toHaveBeenCalledWith(
        'E:\\UltraGameStudio',
        '',
      );
      expect(tauriMocks.listWorkspaceDirectory).toHaveBeenCalledWith(
        'E:\\ProjectMoon\\MoonEngine',
        '',
      );

      const engineOption = Array.from(
        view.container.querySelectorAll('[role="option"]'),
      ).find((option) =>
        option.textContent?.includes('E:/ProjectMoon/MoonEngine/Engine'),
      );
      expect(engineOption).toBeInstanceOf(HTMLElement);

      await act(async () => {
        engineOption?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await flushAsync();
      });

      expect(input.value).toBe('@E:/ProjectMoon/MoonEngine/Engine/');
      await waitForExpect(() => {
        expect(tauriMocks.listWorkspaceDirectory).toHaveBeenCalledWith(
          'E:\\ProjectMoon\\MoonEngine',
          'Engine',
        );
      });

      await act(async () => {
        keyDown(input, 'Enter');
      });

      expect(input.value).toBe('@E:/ProjectMoon/MoonEngine/Engine/Runtime.cpp ');
    } finally {
      await view.cleanup();
    }
  });

  it('does not treat Cloudflare model ids as local file mentions', async () => {
    resetStore();
    tauriMocks.listWorkspaceDirectory.mockImplementation(
      async (rootPath: string, relativePath = '') => {
        if (relativePath === 'cf') {
          throw new Error(
            '读取目录失败：系统找不到指定的路径。 (os error 3)',
          );
        }
        return {
          rootPath,
          relativePath,
          truncated: false,
          totalEntries: 1,
          entries: [
            {
              name: 'app',
              path: 'E:\\UltraGameStudio\\app',
              relativePath: 'app',
              kind: 'directory' as const,
              hidden: false,
            },
          ],
        };
      },
    );
    const view = await renderDock();

    try {
      const input = textarea(view.container);

      await act(async () => {
        typeTextarea(input, '@cf/black-forest-labs/flux-1-schnell');
        await flushAsync();
      });

      await waitForExpect(() => {
        expect(tauriMocks.listWorkspaceDirectory).toHaveBeenCalledTimes(1);
      });
      expect(tauriMocks.listWorkspaceDirectory).toHaveBeenCalledWith(
        'E:\\UltraGameStudio',
        '',
      );
      expect(tauriMocks.listWorkspaceDirectory).not.toHaveBeenCalledWith(
        'E:\\UltraGameStudio',
        'cf',
      );
      expect(view.container.textContent).not.toContain('读取目录失败');
    } finally {
      await view.cleanup();
    }
  });

  it.runIf(CLOUD_PROJECTS_ENABLED)('walks remote workspace directories from @ without reading local files', async () => {
    const remotePath = remoteWorkspacePath('rw_file_mention');
    saveRemoteWorkspace({
      id: 'rw_file_mention',
      label: '远程项目',
      serverUrl: 'https://runner.test',
      projectId: 'proj_file_mention',
      repoUrl: 'https://example.test/repo.git',
      adapter: 'codex',
      model: 'gpt-remote',
      useOwnModelKey: false,
    });
    resetStore({ workspace: remotePath });
    remoteWorkspaceMocks.listRemoteWorkspaceDirectory.mockImplementation(
      async (rootPath: string, relativePath = '') => ({
        rootPath,
        relativePath,
        truncated: false,
        totalEntries: 1,
        entries:
          relativePath === ''
            ? [
                {
                  name: 'src',
                  path: `${rootPath}/src`,
                  relativePath: 'src',
                  kind: 'directory',
                  hidden: false,
                },
              ]
            : [
                {
                  name: 'Remote.ts',
                  path: `${rootPath}/src/Remote.ts`,
                  relativePath: 'src/Remote.ts',
                  kind: 'file',
                  hidden: false,
                },
              ],
      }),
    );
    const view = await renderDock();

    try {
      const input = textarea(view.container);

      await act(async () => {
        typeTextarea(input, '@');
        await flushAsync();
      });

      expect(remoteWorkspaceMocks.listRemoteWorkspaceDirectory).toHaveBeenCalledWith(
        remotePath,
        '',
      );
      await act(async () => {
        await flushAsync();
      });
      expect(tauriMocks.listWorkspaceDirectory).not.toHaveBeenCalled();

      let srcOption: Element | undefined;
      await waitForExpect(() => {
        srcOption = Array.from(
          view.container.querySelectorAll('[role="option"]'),
        ).find((option) => option.textContent?.includes('src/'));
        expect(srcOption).toBeInstanceOf(HTMLElement);
      });

      await act(async () => {
        srcOption?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await flushAsync();
      });

      await waitForExpect(() => {
        expect(remoteWorkspaceMocks.listRemoteWorkspaceDirectory).toHaveBeenCalledWith(
          remotePath,
          'src',
        );
      });

      await act(async () => {
        keyDown(input, 'Enter');
      });

      expect(input.value).toBe('@src/Remote.ts ');
    } finally {
      await view.cleanup();
    }
  });

  it.runIf(CLOUD_PROJECTS_ENABLED)('shows remote project session controls instead of local cache/worktree controls', async () => {
    const remotePath = remoteWorkspacePath('rw_toolbar');
    saveRemoteWorkspace({
      id: 'rw_toolbar',
      label: '远程项目',
      serverUrl: 'https://runner.test',
      projectId: 'proj_toolbar',
      repoUrl: 'https://example.test/repo.git',
      adapter: 'codex',
      model: 'gpt-remote',
      useOwnModelKey: false,
    });
    resetStore({ workspace: remotePath });
    const view = await renderDock();

    try {
      const toolbarText =
        view.container.querySelector('.ugs-ai-input-toolbar')?.textContent ?? '';
      expect(toolbarText).toContain('服务端管理');
      expect(toolbarText).toContain('远程处理');
      expect(toolbarText).not.toContain('5 分钟');
      expect(toolbarText).not.toContain('在本地处理');
      expect(toolbarText).not.toContain('新工作树');
    } finally {
      await view.cleanup();
    }
  });

  it.runIf(CLOUD_PROJECTS_ENABLED)('opens remote workspace files from the add-file button', async () => {
    const remotePath = remoteWorkspacePath('rw_add_file');
    saveRemoteWorkspace({
      id: 'rw_add_file',
      label: '远程项目',
      serverUrl: 'https://runner.test',
      projectId: 'proj_add_file',
      repoUrl: 'https://example.test/repo.git',
      adapter: 'codex',
      model: 'gpt-remote',
      useOwnModelKey: false,
    });
    resetStore({ workspace: remotePath });
    dialogMocks.open.mockResolvedValue(null);
    remoteWorkspaceMocks.listRemoteWorkspaceDirectory.mockImplementation(
      async (rootPath: string, relativePath = '') => ({
        rootPath,
        relativePath,
        truncated: false,
        totalEntries: 1,
        entries:
          relativePath === ''
            ? [
                {
                  name: 'src',
                  path: `${rootPath}/src`,
                  relativePath: 'src',
                  kind: 'directory',
                  hidden: false,
                },
              ]
            : [
                {
                  name: 'Remote.ts',
                  path: `${rootPath}/src/Remote.ts`,
                  relativePath: 'src/Remote.ts',
                  kind: 'file',
                  hidden: false,
                },
              ],
      }),
    );
    const view = await renderDock();

    try {
      const input = textarea(view.container);
      const addButton = view.container.querySelector(
        'button[aria-label="添加文件路径"]',
      );
      expect(addButton).toBeInstanceOf(HTMLButtonElement);

      await act(async () => {
        addButton?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        addButton?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await flushAsync();
      });

      expect(dialogMocks.open).not.toHaveBeenCalled();
      expect(remoteWorkspaceMocks.listRemoteWorkspaceDirectory).toHaveBeenCalledWith(
        remotePath,
        '',
      );
      let srcOption: Element | undefined;
      await waitForExpect(() => {
        srcOption = Array.from(
          view.container.querySelectorAll('[role="option"]'),
        ).find((option) => option.textContent?.includes('src/'));
        expect(srcOption).toBeInstanceOf(HTMLElement);
      });

      await act(async () => {
        srcOption?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        await flushAsync();
      });

      await waitForExpect(() => {
        expect(remoteWorkspaceMocks.listRemoteWorkspaceDirectory).toHaveBeenCalledWith(
          remotePath,
          'src',
        );
      });

      let fileOption: Element | undefined;
      await waitForExpect(() => {
        fileOption = Array.from(
          view.container.querySelectorAll('[role="option"]'),
        ).find((option) => option.textContent?.includes('Remote.ts'));
        expect(fileOption).toBeInstanceOf(HTMLElement);
      });

      await act(async () => {
        fileOption?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });

      expect(input.value).toBe('src/Remote.ts ');
    } finally {
      await view.cleanup();
    }
  });
});
