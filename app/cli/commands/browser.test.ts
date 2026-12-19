import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runBrowser } from './browser';

interface RecordedRequest {
  method: string;
  url: string;
  auth?: string;
  body: unknown;
}

async function startMockBridge(token: string, handler?: (req: RecordedRequest) => { status?: number; payload: unknown }) {
  const recorded: RecordedRequest[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) : undefined;
      const entry: RecordedRequest = {
        method: req.method || 'GET',
        url: req.url || '/',
        auth: req.headers.authorization,
        body,
      };
      recorded.push(entry);
      if (entry.auth !== `Bearer ${token}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Unauthorized' }));
        return;
      }
      const reply = handler ? handler(entry) : { payload: { ok: true, data: { echoed: entry.url } } };
      res.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply.payload));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('failed to bind mock bridge');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    recorded,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('ugs browser command', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('requires bridge env or flags', async () => {
    const prevUrl = process.env.UGS_BROWSER_BRIDGE_URL;
    const prevTok = process.env.UGS_BROWSER_BRIDGE_TOKEN;
    delete process.env.UGS_BROWSER_BRIDGE_URL;
    delete process.env.UGS_BROWSER_BRIDGE_TOKEN;
    try {
      await expect(runBrowser('state')).rejects.toThrow(/UGS_BROWSER_BRIDGE_URL/);
    } finally {
      if (prevUrl !== undefined) process.env.UGS_BROWSER_BRIDGE_URL = prevUrl;
      if (prevTok !== undefined) process.env.UGS_BROWSER_BRIDGE_TOKEN = prevTok;
    }
  });

  it('forwards open, click, fill, eval, screenshot, console, and cdp with Bearer auth', async () => {
    const mock = await startMockBridge('tok-abc', (req) => ({
      payload: {
        ok: true,
        defaultBrowserId: 'agent-test',
        browsers: [{ browserId: 'agent-test', url: 'http://localhost:5189/' }],
        data: { path: req.url, body: req.body },
      },
    }));
    const stdout: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      stdout.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);

    try {
      const baseOpts = { bridgeUrl: mock.baseUrl, bridgeToken: 'tok-abc' };
      expect(await runBrowser('open', 'http://localhost:5189', undefined, { ...baseOpts, id: 'agent-test' })).toBe(0);
      expect(await runBrowser('click', 'button.run', undefined, baseOpts)).toBe(0);
      expect(await runBrowser('fill', 'input#q', 'hello', baseOpts)).toBe(0);
      expect(await runBrowser('eval', 'document.title', undefined, baseOpts)).toBe(0);
      expect(await runBrowser('screenshot', undefined, undefined, { ...baseOpts, out: 'check.png' })).toBe(0);
      expect(await runBrowser('console', undefined, undefined, { ...baseOpts, clear: true, limit: '25' })).toBe(0);
      expect(await runBrowser('cdp', 'Emulation.setDeviceMetricsOverride', '{"width":1280}', baseOpts)).toBe(0);
      expect(await runBrowser('state', undefined, undefined, baseOpts)).toBe(0);

      expect(mock.recorded.map((r) => `${r.method} ${r.url}`)).toEqual([
        'POST /open',
        'POST /click',
        'POST /fill',
        'POST /eval',
        'POST /screenshot',
        'POST /console',
        'POST /cdp',
        'GET /state',
      ]);
      expect(mock.recorded[0].body).toMatchObject({ url: 'http://localhost:5189', browserId: 'agent-test', expanded: false });
      expect(mock.recorded[2].body).toMatchObject({ selector: 'input#q', value: 'hello', clear: true });
      expect(mock.recorded[5].body).toMatchObject({ clear: true, limit: 25 });
      expect(mock.recorded[6].body).toMatchObject({ method: 'Emulation.setDeviceMetricsOverride', params: { width: 1280 } });
      expect(stdout.length).toBe(8);
    } finally {
      await mock.close();
    }
  });
});
