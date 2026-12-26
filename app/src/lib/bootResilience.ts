export const BOOT_SPLASH_MARKER = 'data-ugs-boot-splash';

export function renderBootSplash(
  rootEl: HTMLElement,
  locale?: string,
  hintDelayMs = 5000,
): () => void {
  const isZh = (locale ?? navigator.language ?? 'zh').toLowerCase().startsWith('zh');
  const splash = document.createElement('div');
  splash.setAttribute(BOOT_SPLASH_MARKER, 'true');
  splash.style.cssText =
    'position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;font-family:system-ui,sans-serif;padding:24px;text-align:center;';

  const title = document.createElement('div');
  title.style.cssText = 'font-size:16px;font-weight:600;';
  title.textContent = isZh ? '正在启动 UltraGameStudio…' : 'Starting UltraGameStudio…';

  const hint = document.createElement('div');
  hint.style.cssText = 'font-size:12px;opacity:0.75;max-width:520px;line-height:1.6;';
  hint.textContent = isZh
    ? '正在加载安全存储与本地配置，请稍候。'
    : 'Loading secure storage and local configuration…';

  splash.append(title, hint);
  rootEl.replaceChildren(splash);

  const timer = window.setTimeout(() => {
    hint.textContent = isZh
      ? '如系统弹出钥匙串授权框，请处理该弹窗；未处理时应用稍后将以免覆盖密钥的受限模式继续启动。'
      : 'If a keychain prompt is open, please respond to it. Otherwise the app will continue shortly in safe mode without overwriting keys.';
  }, hintDelayMs);

  return () => {
    window.clearTimeout(timer);
  };
}

export function promiseWithTimeout<T>(
  task: Promise<T>,
  timeoutMs: number,
): Promise<{ timedOut: true } | { timedOut: false; value: T }> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      resolve({ timedOut: true });
    }, timeoutMs);
    task.then(
      (value) => {
        window.clearTimeout(timer);
        resolve({ timedOut: false, value });
      },
      (error) => {
        window.clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export async function runInitializersSettled(
  label: string,
  initializers: Array<() => Promise<unknown>>,
): Promise<void> {
  const results = await Promise.allSettled(initializers.map((fn) => fn()));
  for (const result of results) {
    if (result.status === 'rejected') {
      console.warn(`[bootstrap] ${label} initializer failed`, result.reason);
    }
  }
}

export function renderBootError(
  rootEl: HTMLElement,
  error: unknown,
  onRetry: () => void = () => window.location.reload(),
): void {
  const box = document.createElement('div');
  box.style.cssText =
    'position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;font-family:system-ui,sans-serif;padding:24px;text-align:center;';
  const title = document.createElement('div');
  title.style.cssText = 'font-size:16px;font-weight:600;';
  title.textContent = '启动失败 / Startup failed';
  const detail = document.createElement('pre');
  detail.style.cssText =
    'max-width:640px;white-space:pre-wrap;font-size:12px;opacity:0.85;margin:0;';
  detail.textContent = error instanceof Error ? error.message : String(error);
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = '重新加载 / Reload';
  button.style.cssText =
    'padding:6px 14px;border-radius:6px;border:1px solid rgba(128,128,128,0.4);cursor:pointer;background:transparent;color:inherit;';
  button.addEventListener('click', onRetry);
  box.append(title, detail, button);
  rootEl.replaceChildren(box);
}
