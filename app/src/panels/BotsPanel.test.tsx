import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BOT_TEMPLATES } from '@/lib/bots/templates';
import { resetBotsForTests } from '@/lib/bots/store';
import { useStore } from '@/store/useStore';
import { defaultComposer } from '@/store/sampleSessions';
import BotsPanel from './BotsPanel';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  window.localStorage.clear();
  resetBotsForTests();
  useStore.setState({
    locale: 'zh-CN',
    workspaces: [],
    activeWorkspaceId: null,
    historyReady: false,
    composer: { ...defaultComposer, workspace: '' },
  });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.localStorage.clear();
  resetBotsForTests();
});

async function clickButton(label: string) {
  const button = [...host.querySelectorAll<HTMLButtonElement>('button')].find((item) =>
    item.textContent?.includes(label),
  );
  expect(button, label).not.toBeUndefined();
  await act(async () => button!.click());
}

describe('BotsPanel', () => {
  it('空状态展示入口，浏览模板可看到全部 24 个模板并创建 Bot', async () => {
    await act(async () => root.render(<BotsPanel onClose={() => {}} />));
    expect(host.querySelector('[data-ugs-bots]')).not.toBeNull();
    expect(host.textContent).toContain(`浏览 ${BOT_TEMPLATES.length} 个模板`);

    await clickButton('浏览模板');
    expect(host.querySelectorAll('[data-ugs-bot-template]')).toHaveLength(BOT_TEMPLATES.length);

    await clickButton('用此模板创建');
    expect(host.textContent).toContain('创建 Bot');
    await clickButton('创建 Bot');

    const rows = host.querySelectorAll('[data-ugs-bot-row]');
    expect(rows).toHaveLength(1);
    expect(host.textContent).toContain('PR 审查');
    expect(host.textContent).toContain('编程与审查');
  });
});
