import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { aiEditViaCli } from './tauri';

const ipc = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: ipc.invoke }));

const model = 'gemini-4-neon-medium';
const otherModel = 'gemini-4-hydrogen-medium';
const opts = { model, env: { UGS_GEMINI_GOOGLE_ACCOUNT: '1' }, runId: 'gemini-turn' };
const rejection = `CLI "agy.exe" 本轮执行出错：invalid model selection (--model "${model}" --effort ""): model ${model} is not recognized as a known model or custom model in settings\nAvailable models:\n  Gemini 4 Hydrogen (Medium)`;

beforeEach(() => {
  vi.stubGlobal('isTauri', true);
  ipc.invoke.mockReset();
});

afterEach(() => vi.unstubAllGlobals());

it('retries the same Google account model when the refreshed catalog includes it', async () => {
  ipc.invoke.mockRejectedValueOnce(rejection).mockResolvedValueOnce([otherModel, model]).mockResolvedValueOnce('OK');

  await expect(aiEditViaCli('prompt', 'gemini', opts)).resolves.toBe('OK');
  expect(ipc.invoke.mock.calls.map(([name]) => name)).toEqual(['ai_cli', 'list_gemini_account_models', 'ai_cli']);
  expect(ipc.invoke.mock.calls[0]).toEqual(ipc.invoke.mock.calls[2]);
  expect(ipc.invoke).toHaveBeenLastCalledWith('ai_cli', expect.objectContaining({ model, prompt: 'prompt' }));
});

it.each([{ models: [otherModel] }, { models: null }])('keeps the original error when catalog verification fails (%j)', async ({ models }) => {
  ipc.invoke.mockRejectedValueOnce(rejection);
  if (models) ipc.invoke.mockResolvedValueOnce(models);
  else ipc.invoke.mockRejectedValueOnce('catalog request failed');

  await expect(aiEditViaCli('prompt', 'gemini', opts)).rejects.toBe(rejection);
  expect(ipc.invoke.mock.calls.map(([name]) => name)).toEqual(['ai_cli', 'list_gemini_account_models']);
});

it('stops after one retry when the same model is still rejected', async () => {
  ipc.invoke.mockRejectedValueOnce(rejection).mockResolvedValueOnce([model]).mockRejectedValueOnce(rejection);

  await expect(aiEditViaCli('prompt', 'gemini', opts)).rejects.toBe(rejection);
  expect(ipc.invoke).toHaveBeenCalledTimes(3);
});

it.each([
  ['gemini', {}, rejection],
  ['gemini', opts.env, 'rate limit exceeded'],
  ['gemini', opts.env, rejection.replaceAll(model, otherModel)],
] as const)('does not retry an unrelated failure (%s, %j, %s)', async (adapter, env, error) => {
  ipc.invoke.mockRejectedValueOnce(error);

  await expect(aiEditViaCli('prompt', adapter, { ...opts, env })).rejects.toBe(error);
  expect(ipc.invoke).toHaveBeenCalledOnce();
});

it('does not restart a cancelled turn while its model catalog is refreshing', async () => {
  const controller = new AbortController();
  ipc.invoke.mockRejectedValueOnce(rejection).mockImplementationOnce(async () => {
    controller.abort();
    return [model];
  });

  await expect(aiEditViaCli('prompt', 'gemini', { ...opts, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  expect(ipc.invoke.mock.calls.map(([name]) => name)).toEqual(['ai_cli', 'list_gemini_account_models']);
});
