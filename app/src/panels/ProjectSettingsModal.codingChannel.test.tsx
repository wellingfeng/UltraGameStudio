import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ProjectSettingsModal from './ProjectSettingsModal';
import { DEFAULT_GAME_EXPERT_SETTINGS } from '@/lib/gameExperts';
import {
  ACTIVE_GATEWAY_SELECTION_STORAGE,
  GATEWAY_CONFIG_STORAGE,
} from '@/lib/gatewayConfig';
import { historyStore } from '@/store/history/store';
import { useStore } from '@/store/useStore';
import type { WorkspaceSummary } from '@/store/history/types';

const native = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: unknown) => Promise<unknown>>(),
}));

vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke, Channel: class {} }));

vi.mock('@/lib/tauri', async () => {
  const actual = await vi.importActual<typeof import('@/lib/tauri')>('@/lib/tauri');
  return {
    ...actual,
    openLocalPath: vi.fn(),
    openExternal: vi.fn(),
    probeProjectMcpServer: vi.fn(),
    probeProjectLspServer: vi.fn(),
    skillInstallTargets: vi.fn(async () => []),
    installSkillFromText: vi.fn(),
    installSkillFromUrl: vi.fn(),
    uninstallSkill: vi.fn(),
    listWorkspaceDirectory: vi.fn(),
    blueprintModeStatus: vi.fn(),
    blueprintModeInstall: vi.fn(),
    blueprintModeUninstall: vi.fn(),
    tauriAvailable: vi.fn(() => false),
    scanProjectEnvironment: vi.fn(async (rootPath: string) => ({
      rootPath,
      scannedAtMs: 1,
      engine: { engine: 'unknown', label: '未识别', confidence: 0, markers: [] },
      skillRoots: [],
      suggestedMcpServers: [],
    })),
    unityMcpSetupProject: vi.fn(),
    godotMcpSetupProject: vi.fn(),
    cocosMcpSetupProject: vi.fn(),
    ueMcpEnsureBinary: vi.fn(),
    ueMcpSetupProject: vi.fn(),
  };
});

const MYKIMI_ID = 'mykimi-provider';
const GLOBAL_ID = 'global-provider';

const gatewayConfig = {
  version: 1,
  providers: [
    {
      id: MYKIMI_ID,
      kind: 'kimi',
      name: 'MyKimiCode',
      adapter: 'kimi',
      channels: [
        {
          id: 'default',
          name: '默认渠道',
          model: 'kimi-k3',
          route: { transport: 'cli', model: 'kimi-k3' },
        },
      ],
    },
    {
      id: GLOBAL_ID,
      kind: 'codex',
      name: 'KuroCodeX',
      adapter: 'codex',
      channels: [
        {
          id: 'default',
          name: '默认渠道',
          model: 'gpt-6.2-sol',
          route: { transport: 'cli', model: 'gpt-6.2-sol' },
        },
      ],
    },
  ],
};

function seedGateway(): void {
  window.localStorage.setItem(GATEWAY_CONFIG_STORAGE, JSON.stringify(gatewayConfig));
  native.invoke.mockImplementation(async (command) => {
    if (command !== 'temporary_chat_models') return undefined;
    return [
      {
        providerId: GLOBAL_ID,
        model: 'gpt-6.2-sol',
        label: 'KuroCodeX · gpt-6.2-sol',
        configured: true,
        transport: 'openai-compatible',
      },
      {
        providerId: MYKIMI_ID,
        model: 'kimi-k3',
        label: 'MyKimiCode · kimi-k3',
        configured: true,
        transport: 'openai-compatible',
      },
    ];
  });
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  useStore.setState({ locale: 'zh-CN', gameExpertSettings: DEFAULT_GAME_EXPERT_SETTINGS });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container.remove();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

async function render(workspace: WorkspaceSummary) {
  root = createRoot(container);
  await act(async () => root.render(<ProjectSettingsModal workspace={workspace} onClose={() => undefined} />));
  await settle();
}

function trigger(label: string): HTMLButtonElement {
  return container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
}

async function pick(label: string, optionText: string) {
  await act(async () => trigger(label).click());
  const option = Array.from(document.querySelectorAll<HTMLButtonElement>('button[role="option"]')).find(
    (button) => button.textContent?.includes(optionText),
  );
  expect(option).toBeTruthy();
  await act(async () => option!.click());
}

describe('project coding channel persistence', () => {
  it('persists the selected channel and restores it when reopening', async () => {
    seedGateway();
    const record = await historyStore.resolveWorkspaceByPath('E:\\projects\\CodingProject');
    const initial = (await historyStore.getWorkspace(record.id))!;
    useStore.setState({ workspaces: [initial] });

    await render(initial);
    await pick('渠道', 'MyKimiCode');
    await pick('模型版本', 'kimi-k3');
    // 用户未点底部「保存」，直接关闭后重新打开。
    await act(async () => root.unmount());

    const persisted = (await historyStore.getWorkspace(record.id))!;
    expect(persisted.metadata?.projectSettings).toMatchObject({
      codingChannel: { providerId: MYKIMI_ID, model: 'kimi-k3' },
    });

    container.innerHTML = '';
    await render({
      id: persisted.id,
      path: persisted.path,
      name: persisted.name,
      updatedAt: persisted.updatedAt,
      sessionCount: persisted.sessionCount,
      lastActiveSessionId: persisted.lastActiveSessionId,
      metadata: persisted.metadata,
    });
    expect(trigger('渠道').textContent).toContain('MyKimiCode');
    expect(trigger('模型版本').textContent).toContain('kimi-k3');
  });

  it('pins the project coding channel on new sessions ahead of the global selection', () => {
    seedGateway();
    window.localStorage.setItem(
      ACTIVE_GATEWAY_SELECTION_STORAGE,
      JSON.stringify({
        adapter: 'codex',
        modelClass: 'gpt-6.2-sol',
        providerId: GLOBAL_ID,
        channelId: 'default',
      }),
    );
    const target: WorkspaceSummary = {
      id: 'ws_project_channel',
      path: 'E:\\projects\\CodingProject',
      name: 'CodingProject',
      updatedAt: 1,
      sessionCount: 0,
      metadata: {
        projectSettings: {
          codingChannel: { providerId: MYKIMI_ID, model: 'kimi-k3' },
        },
      },
    };
    useStore.setState({
      historyReady: false,
      activeWorkspaceId: target.id,
      workspaces: [target],
      sessions: [],
      sessionTree: { [target.id]: [] },
      locale: 'zh-CN',
    });

    useStore.getState().newSession();

    const state = useStore.getState();
    expect(state.workflow.meta.gateway?.defaults).toMatchObject({
      providerId: MYKIMI_ID,
      modelOverride: 'kimi-k3',
      adapter: 'kimi',
    });
  });

  it('shows the active global channel as the automatic default', async () => {
    seedGateway();
    window.localStorage.setItem(
      ACTIVE_GATEWAY_SELECTION_STORAGE,
      JSON.stringify({
        adapter: 'codex',
        modelClass: 'gpt-6.2-sol',
        providerId: GLOBAL_ID,
        channelId: 'default',
      }),
    );
    const record = await historyStore.resolveWorkspaceByPath('E:\\projects\\AutomaticProject');
    const initial = (await historyStore.getWorkspace(record.id))!;
    useStore.setState({ workspaces: [initial] });

    await render(initial);

    expect(trigger('渠道').textContent).toContain('跟随全局设置');
    expect(trigger('模型版本').textContent).toContain('gpt-6.2-sol');
  });
});
