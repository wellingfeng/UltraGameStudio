import { beforeEach, describe, expect, it } from 'vitest';
import { useFilePreviewTabs } from './filePreviewTabs';

describe('useFilePreviewTabs.openAgentBrowser', () => {
  beforeEach(() => {
    useFilePreviewTabs.setState({ tabs: [], browserTabs: [], tabOrder: [], activeId: null, chatOpen: false });
  });

  it('opens a side-docked browser tab by default and reuses the same browserId', () => {
    const store = useFilePreviewTabs.getState();
    store.openAgentBrowser('agent-test', 'http://localhost:5189/');
    let state = useFilePreviewTabs.getState();
    expect(state.browserTabs).toHaveLength(1);
    expect(state.browserTabs[0]).toMatchObject({
      id: 'agent-test',
      expanded: false,
      url: 'http://localhost:5189/',
    });

    store.openAgentBrowser('agent-test', 'http://localhost:5189/settings');
    state = useFilePreviewTabs.getState();
    expect(state.browserTabs).toHaveLength(1);
    expect(state.browserTabs[0].url).toBe('http://localhost:5189/settings');
  });

  it('clears an active expanded browser tab when opening side-docked agent browser', () => {
    const store = useFilePreviewTabs.getState();
    store.openBrowser();
    const expandedId = useFilePreviewTabs.getState().activeId;
    expect(expandedId).toBeTruthy();

    store.openAgentBrowser('agent-test', 'http://localhost:5189/', false);
    const state = useFilePreviewTabs.getState();
    expect(state.activeId).toBeNull();
    expect(state.browserTabs.find((tab) => tab.id === 'agent-test')?.expanded).toBe(false);
  });

  it('activates tab when expanded is requested', () => {
    useFilePreviewTabs.getState().openAgentBrowser('agent-test', 'http://localhost:5189/', true);
    const state = useFilePreviewTabs.getState();
    expect(state.activeId).toBe('agent-test');
    expect(state.browserTabs[0]?.expanded).toBe(true);
  });
});
