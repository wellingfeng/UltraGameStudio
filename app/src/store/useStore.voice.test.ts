import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { historyStore } from './history/store';
import { useStore } from './useStore';

describe('appendVoiceTranscriptTurn', () => {
  beforeEach(() => {
    vi.spyOn(historyStore, 'getSession').mockResolvedValue({ id: 's-voice', workspaceId: 'ws-voice', messages: [] } as never);
    vi.spyOn(historyStore, 'createSession').mockImplementation(async (input) => ({ id: input.id ?? 'created', workspaceId: input.workspaceId, messages: [] }) as never);
    useStore.setState({
      activeWorkspaceId: 'ws-voice',
      activeSessionId: 's-voice',
      messages: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('persists user and assistant messages without localOnly and never invokes model send', async () => {
    const appendSpy = vi.spyOn(historyStore, 'appendMessage').mockResolvedValue(undefined);
    const sendSpy = vi.spyOn(useStore.getState(), 'sendPrompt').mockResolvedValue(undefined as never);

    await useStore.getState().appendVoiceTranscriptTurn({
      userText: '  用蓝图怎么改光照  ',
      assistantText: ' 打开场景里的 Light 细节面板调整强度。 ',
      routeLabel: 'Voice · gpt-live-1.2',
    });

    const state = useStore.getState();
    expect(state.messages).toHaveLength(2);
    expect(state.messages[0]).toMatchObject({ role: 'user', text: '用蓝图怎么改光照', routeLabel: 'Voice · gpt-live-1.2' });
    expect(state.messages[1]).toMatchObject({ role: 'assistant', text: '打开场景里的 Light 细节面板调整强度。' });
    expect(state.messages[0].localOnly).toBeFalsy();
    expect(state.messages[1].localOnly).toBeFalsy();
    expect(state.messages[0].completedAt).toBeTruthy();
    expect(appendSpy).toHaveBeenCalledTimes(2);
    expect(appendSpy.mock.calls[0][0]).toBe('ws-voice');
    expect(appendSpy.mock.calls[0][1]).toBe('s-voice');
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it('writes to captured session and does not leak into newly active session', async () => {
    const appendSpy = vi.spyOn(historyStore, 'appendMessage').mockResolvedValue(undefined);
    await useStore.getState().appendVoiceTranscriptTurn({
      workspaceId: 'ws-original',
      sessionId: 's-original',
      userText: 'original voice question',
      assistantText: 'original voice reply',
    });
    expect(appendSpy).toHaveBeenCalledTimes(2);
    expect(appendSpy.mock.calls[0][0]).toBe('ws-original');
    expect(useStore.getState().messages).toHaveLength(0);
  });

  it('skips empty sides and ignores completely empty turns', async () => {
    const appendSpy = vi.spyOn(historyStore, 'appendMessage').mockResolvedValue(undefined);
    await useStore.getState().appendVoiceTranscriptTurn({ userText: '只有用户说了话', assistantText: '   ' });
    expect(appendSpy).toHaveBeenCalledTimes(1);
    expect(useStore.getState().messages).toHaveLength(1);

    appendSpy.mockClear();
    await useStore.getState().appendVoiceTranscriptTurn({ userText: '', assistantText: '' });
    expect(appendSpy).not.toHaveBeenCalled();
    expect(useStore.getState().messages).toHaveLength(1);
  });

  it('creates missing session record before appending and keeps concurrent turns in order', async () => {
    vi.mocked(historyStore.getSession).mockResolvedValue(null);
    const order: string[] = [];
    const appendSpy = vi.spyOn(historyStore, 'appendMessage').mockImplementation(async (_ws, _sid, msg) => {
      order.push(msg.text);
    });

    await Promise.all([
      useStore.getState().appendVoiceTranscriptTurn({ userText: 'q1', assistantText: 'a1' }),
      useStore.getState().appendVoiceTranscriptTurn({ userText: 'q2', assistantText: 'a2' }),
    ]);

    expect(historyStore.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'ws-voice', id: 's-voice', isWorkflow: false }),
    );
    expect(appendSpy).toHaveBeenCalledTimes(4);
    expect(order).toEqual(['q1', 'a1', 'q2', 'a2']);
    expect(useStore.getState().messages.map((m) => m.text)).toEqual(['q1', 'a1', 'q2', 'a2']);
  });
});
