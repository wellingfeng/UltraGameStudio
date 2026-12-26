import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Gauge, RefreshCw, Wallet } from 'lucide-react';
import type { Locale } from '@/lib/i18n';
import { providerUsage, type ProviderUsageBalance, type ProviderUsageBucket, type ProviderUsageEntry } from '@/lib/providerUsage';
import { GEMINI_GOOGLE_ACCOUNT_MODEL_CACHE_KEY, getCachedModels } from '@/lib/modelLists';
import { GOOGLE_ACCOUNT_SWITCH_EVENT, strongestClaudeBaseModel } from '@/lib/agyModelCatalog';
import { setBrowserOverlayOpen } from '@/lib/browserOverlay';
import './ProviderUsage.css';

const REFRESH_INTERVAL_MS = 5 * 60_000;

function bucketLabel(bucket: ProviderUsageBucket, zh: boolean): string {
  if (bucket.window === '5h') return zh ? '5 小时限额' : '5h limit';
  if (bucket.window === 'weekly') return zh ? '每周限额' : 'Weekly limit';
  if (bucket.window === 'monthly') return zh ? '每月限额' : 'Monthly limit';
  return bucket.name;
}

function resetCountdown(resetTime: string | null, zh: boolean): string | null {
  if (!resetTime) return null;
  const ms = Date.parse(resetTime) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const minutes = Math.ceil(ms / 60_000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  const parts: string[] = [];
  if (days) parts.push(zh ? `${days} 天` : `${days}d`);
  if (hours) parts.push(zh ? `${hours} 小时` : `${hours}h`);
  if (!days && !hours && mins) parts.push(zh ? `${mins} 分钟` : `${mins}m`);
  const span = parts.join(zh ? ' ' : ' ');
  return zh ? `${span}后重置` : `Resets in ${span}`;
}

function ringTone(fraction: number | null): 'low' | 'mid' | 'high' {
  if (fraction === null) return 'high';
  if (fraction <= 0.2) return 'low';
  if (fraction <= 0.5) return 'mid';
  return 'high';
}

function UsageRing({ fraction }: { fraction: number | null }) {
  const clamped = fraction === null ? null : Math.min(1, Math.max(0, fraction));
  const radius = 9;
  const circumference = 2 * Math.PI * radius;
  const offset = clamped === null ? circumference : circumference * (1 - clamped);
  return (
    <svg className="ugs-provider-usage-ring" data-tone={ringTone(fraction)} viewBox="0 0 24 24" aria-hidden="true">
      <circle className="ugs-provider-usage-ring-track" cx="12" cy="12" r={radius} fill="none" />
      <circle
        className="ugs-provider-usage-ring-value"
        cx="12" cy="12" r={radius} fill="none"
        strokeDasharray={circumference}
        strokeDashoffset={offset}
        transform="rotate(-90 12 12)"
      />
    </svg>
  );
}

function BucketRow({ bucket, zh }: { bucket: ProviderUsageBucket; zh: boolean }) {
  const percent = bucket.remainingFraction === null ? null : Math.round(bucket.remainingFraction * 100);
  const countdown = resetCountdown(bucket.resetTime, zh);
  return (
    <div className="ugs-provider-usage-bucket">
      <div className="ugs-provider-usage-bucket-copy">
        <span>{bucketLabel(bucket, zh)}</span>
        {countdown && <small>{countdown}</small>}
      </div>
      <span className="ugs-provider-usage-percent">{percent === null ? '—' : `${percent}% ${zh ? '剩余' : 'left'}`}</span>
      <UsageRing fraction={bucket.remainingFraction} />
    </div>
  );
}

function BalanceBlock({ balance, zh }: { balance: ProviderUsageBalance; zh: boolean }) {
  const symbol = balance.currency === 'CNY' ? '¥' : '$';
  const prepaid = balance.kind === 'prepaid';
  const spentReset = balance.spentResetsAt ? resetCountdown(balance.spentResetsAt, zh) : null;
  const detail = prepaid
    ? [
        zh ? `充值 ${symbol}${balance.toppedUp}` : `Topped up ${symbol}${balance.toppedUp}`,
        balance.spent
          ? (zh ? `本月附加已用 ${symbol}${balance.spent}` : `Additional used ${symbol}${balance.spent}`)
          : null,
        spentReset,
      ].filter(Boolean).join(zh ? ' · ' : ' · ')
    : (zh
      ? `充值 ${symbol}${balance.toppedUp} · 赠送 ${symbol}${balance.granted}`
      : `Topped up ${symbol}${balance.toppedUp} · Granted ${symbol}${balance.granted}`);
  return (
    <div className="ugs-provider-usage-balance">
      <div className="ugs-provider-usage-balance-main">
        <Wallet size={15} aria-hidden="true" />
        <strong>{symbol}{balance.total}</strong>
        <span className="ugs-provider-usage-balance-badge" data-available={balance.available}>
          {balance.available ? (zh ? '余额可用' : 'Available') : (zh ? '余额不足' : 'Insufficient')}
        </span>
      </div>
      <div className="ugs-provider-usage-balance-detail">{detail}</div>
      {prepaid && (
        <div className="ugs-provider-usage-balance-detail">
          {zh
            ? 'Claude Code、Codex 按此预付费额度计费'
            : 'Claude Code and Codex bill against this prepaid credit'}
        </div>
      )}
    </div>
  );
}

/** Google 账号渠道里建议切换的 Claude 基础模型：优先 Opus，取目录缓存。 */
function claudeSwitchTarget(): string | null {
  return strongestClaudeBaseModel(
    getCachedModels(GEMINI_GOOGLE_ACCOUNT_MODEL_CACHE_KEY)?.models ?? [],
  );
}

/**
 * Gemini 额度见底（任一窗口 ≤25%）且 Claude/GPT 组仍充足（≥50%）时，
 * 提供一键切换：向 AIDock 广播事件，仅在当前渠道是 Google 账号时生效。
 */
function googleAccountSwitch(entry: ProviderUsageEntry): { target: string; geminiRemaining: number; claudeRemaining: number } | null {
  if (entry.id !== 'gemini-google-account') return null;
  const geminiGroup = entry.groups.find((group) => /gemini/i.test(group.name));
  const claudeGroup = entry.groups.find((group) => /claude|gpt/i.test(group.name));
  if (!geminiGroup || !claudeGroup) return null;
  const geminiRemaining = Math.min(
    ...geminiGroup.buckets.map((bucket) => bucket.remainingFraction ?? 1),
  );
  const claudeRemaining = Math.max(
    ...claudeGroup.buckets.map((bucket) => bucket.remainingFraction ?? 0),
  );
  if (geminiRemaining > 0.25 || claudeRemaining < 0.5) return null;
  const target = claudeSwitchTarget();
  return target ? { target, geminiRemaining, claudeRemaining } : null;
}

function EntryCard({ entry, zh }: { entry: ProviderUsageEntry; zh: boolean }) {
  const switchHint = googleAccountSwitch(entry);
  return (
    <div className="ugs-provider-usage-card" data-status={entry.status}>
      <div className="ugs-provider-usage-card-heading">
        <strong>{entry.title}</strong>
        <span>{entry.subtitle}</span>
      </div>
      {entry.status === 'error' && <div className="ugs-provider-usage-error" role="status">{entry.error}</div>}
      {entry.balance && <BalanceBlock balance={entry.balance} zh={zh} />}
      {entry.groups.map((group) => (
        <div className="ugs-provider-usage-group" key={`${entry.id}:${group.name}`}>
          <div className="ugs-provider-usage-group-name" title={group.description}>{group.name}</div>
          {group.buckets.map((bucket, index) => <BucketRow key={`${entry.id}:${group.name}:${index}`} bucket={bucket} zh={zh} />)}
        </div>
      ))}
      {switchHint && (
        <div className="ugs-provider-usage-switch">
          <span>{zh
            ? `Gemini 额度见底（${Math.round(switchHint.geminiRemaining * 100)}%），Claude / GPT 额度充足（${Math.round(switchHint.claudeRemaining * 100)}%）`
            : `Gemini quota low (${Math.round(switchHint.geminiRemaining * 100)}%); Claude / GPT quota healthy (${Math.round(switchHint.claudeRemaining * 100)}%)`}</span>
          <button
            type="button"
            onClick={() => window.dispatchEvent(
              new CustomEvent(GOOGLE_ACCOUNT_SWITCH_EVENT, { detail: switchHint.target }),
            )}
          >
            {zh ? `切换到 ${switchHint.target}` : `Switch to ${switchHint.target}`}
          </button>
        </div>
      )}
    </div>
  );
}

export default function ProviderUsage({ locale = 'zh-CN' }: { locale?: Locale }) {
  const zh = locale === 'zh-CN';
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>();
  const wrapper = useRef<HTMLDivElement>(null);
  const suppressFocusOpen = useRef(false);
  const state = useSyncExternalStore(providerUsage.subscribe, providerUsage.getState);

  useEffect(() => {
    setBrowserOverlayOpen('provider-usage', open);
    return () => setBrowserOverlayOpen('provider-usage', false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    void providerUsage.refresh();
    const timer = setInterval(() => void providerUsage.refresh(true), REFRESH_INTERVAL_MS);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        suppressFocusOpen.current = true;
        wrapper.current?.querySelector('button')?.focus();
        suppressFocusOpen.current = false;
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => { clearInterval(timer); document.removeEventListener('keydown', onKeyDown); };
  }, [open]);

  const show = () => { if (closeTimer.current) clearTimeout(closeTimer.current); setOpen(true); };
  const hide = () => { closeTimer.current = setTimeout(() => setOpen(false), 180); };
  const lastUpdated = state.fetchedAt
    ? new Date(state.fetchedAt).toLocaleTimeString(zh ? 'zh-CN' : 'en-US', { hour12: false, hour: '2-digit', minute: '2-digit' })
    : null;

  return (
    <div className="ugs-provider-usage" data-tauri-drag-region="false" ref={wrapper}
      onMouseEnter={show} onMouseLeave={hide}
      onFocus={() => { if (!suppressFocusOpen.current) show(); }}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) hide(); }}>
      <button type="button" className="ugs-provider-usage-trigger" aria-label={zh ? '模型用量与限额' : 'Model usage and limits'}
        aria-expanded={open} aria-controls="ugs-provider-usage-panel" onClick={show}>
        <Gauge size={15} aria-hidden="true" />
      </button>
      {open && <section id="ugs-provider-usage-panel" className="ugs-provider-usage-panel" aria-label={zh ? '模型用量与限额' : 'Model usage and limits'}>
        <div className="ugs-provider-usage-heading">
          <div className="ugs-provider-usage-icon"><Gauge size={18} /></div>
          <div className="ugs-provider-usage-heading-copy">
            <strong>{zh ? '用量与限额' : 'Usage'}</strong>
            <span>{zh ? '仅官方渠道，中转渠道不显示' : 'Official channels only; relays are hidden'}</span>
          </div>
          <button type="button" className="ugs-provider-usage-refresh" aria-disabled={state.loading}
            onClick={() => { if (!state.loading) void providerUsage.refresh(true); }}
            title={zh ? '立即刷新' : 'Refresh now'} aria-label={zh ? '立即刷新用量' : 'Refresh usage'}>
            <RefreshCw size={15} className={state.loading ? 'ugs-provider-usage-spinning' : ''} />
          </button>
        </div>
        <div className="ugs-provider-usage-list">
          {state.entries.map((entry) => <EntryCard key={entry.id} entry={entry} zh={zh} />)}
          {!state.entries.length && !state.loading && (
            <div className="ugs-provider-usage-empty">
              {zh ? '没有可查询的官方渠道账号' : 'No official channel accounts to query'}
              <small>{zh
                ? '支持 Claude Code 订阅、Codex ChatGPT 账号、Gemini Google 账号、Kimi Code、z.ai、Grok 与 DeepSeek 官方 API'
                : 'Supports Claude Code, Codex ChatGPT, Gemini Google account, Kimi Code, z.ai, Grok, and the official DeepSeek API'}</small>
            </div>
          )}
          {!state.entries.length && state.loading && <div className="ugs-provider-usage-empty">{zh ? '正在查询用量…' : 'Fetching usage…'}</div>}
        </div>
        <div className="ugs-provider-usage-footer">
          <span>{state.loading ? (zh ? '更新中' : 'Updating') : lastUpdated ? `${zh ? '更新于' : 'Updated'} ${lastUpdated}` : (zh ? '尚无数据' : 'No data yet')}</span>
          <span>{zh ? '打开面板自动刷新' : 'Refreshes while open'}</span>
        </div>
      </section>}
    </div>
  );
}
