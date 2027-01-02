import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Bot,
  FileDiff,
  FileText,
  FolderOpen,
  Globe2,
  MessageSquare,
  Network,
  Search,
  Sparkles,
  Terminal,
} from 'lucide-react';
import FilePreviewDrawer from '@/components/ai/FilePreviewDrawer';
import TerminalLog from '@/components/ai/TerminalLog';
import BrowserPane from '@/components/floatingTools/BrowserPane';
import TemporaryChatFrame from '@/components/temporaryChat/TemporaryChatFrame';
import WorkspaceReviewPane from '@/panels/WorkspaceReviewPane';
import SwarmPane from '@/swarm/SwarmPane';
import { useSwarmStore } from '@/swarm/useSwarmStore';
import type { GatewaySelection } from '@/core/ir';
import type { Locale } from '@/lib/i18n';
import type { SplitI18nKey } from '@/lib/splitI18n';
import { previewLocalFile } from '@/lib/tauri';
import { useFilePreviewTabs } from '@/store/filePreviewTabs';
import { useStore } from '@/store/useStore';
import type { SplitSurfaceKind, SplitTab } from '@/store/splitLayout';
import SessionChatSurface from './SessionChatSurface';

export type SplitTranslate = (key: SplitI18nKey, vars?: Record<string, string | number>) => string;

export interface SplitSurfaceProps {
  tab: SplitTab;
  paneId: string;
  active: boolean;
  locale: Locale;
  t: SplitTranslate;
  workspacePath: string;
  chatSessionKey: string;
  selection?: GatewaySelection;
  renderPrimary: (active: boolean) => ReactNode;
  onOpenSurface: (paneId: string, kind: SplitSurfaceKind) => void;
  onPickFile: (paneId: string) => void;
  onOpenFile: (paneId: string, path: string, basename: string, cwd?: string) => void;
  onOpenInPrimary: (sessionId: string, workspaceId?: string) => void;
  onCloseTab: () => void;
}

const SPLIT_SURFACE_OPTIONS: Array<{
  kind: SplitSurfaceKind;
  labelKey: SplitI18nKey;
  descKey: SplitI18nKey;
  keywords: string;
  icon: ReactNode;
}> = [
  { kind: 'primary', labelKey: 'surfacePrimary', descKey: 'surfacePrimaryDesc', keywords: 'agent chat 主会话 对话', icon: <MessageSquare size={15} /> },
  { kind: 'browser', labelKey: 'surfaceBrowser', descKey: 'surfaceBrowserDesc', keywords: 'browser preview 浏览器 预览 web', icon: <Globe2 size={15} /> },
  { kind: 'review', labelKey: 'surfaceReview', descKey: 'surfaceReviewDesc', keywords: 'review diff git 审阅 变更', icon: <FileDiff size={15} /> },
  { kind: 'swarm', labelKey: 'surfaceSwarm', descKey: 'surfaceSwarmDesc', keywords: 'swarm board agent 多智能体 看板', icon: <Network size={15} /> },
  { kind: 'scratch', labelKey: 'surfaceScratch', descKey: 'surfaceScratchDesc', keywords: 'scratch chat 随手聊 临时', icon: <Sparkles size={15} /> },
  { kind: 'job-log', labelKey: 'surfaceJobLog', descKey: 'surfaceJobLogDesc', keywords: 'job log terminal 日志 终端 构建', icon: <Terminal size={15} /> },
  { kind: 'file', labelKey: 'surfaceFile', descKey: 'surfaceFileDesc', keywords: 'file preview 文件 预览', icon: <FileText size={15} /> },
];

export default function SplitSurface({
  tab, paneId, active, locale, t, workspacePath, chatSessionKey, selection,
  renderPrimary, onOpenSurface, onPickFile, onOpenFile, onOpenInPrimary, onCloseTab,
}: SplitSurfaceProps) {
  switch (tab.kind) {
    case 'primary':
      return <div className="ugs-split-surface ugs-split-surface-primary">{renderPrimary(active)}</div>;
    case 'session':
      return <SessionChatSurface
        tab={tab}
        active={active}
        t={t}
        onOpenInPrimary={onOpenInPrimary}
        onOpenFileTab={(path, basename, cwd) => onOpenFile(paneId, path, basename, cwd)}
      />;
    case 'browser':
      return <SplitBrowserSurface tab={tab} active={active} onClose={onCloseTab} />;
    case 'review':
      return <SplitReviewSurface locale={locale} workspacePath={workspacePath} t={t}
        onOpenFile={(path, basename, cwd) => onOpenFile(paneId, path, basename, cwd)} />;
    case 'swarm':
      return <SplitSwarmSurface chatSessionKey={chatSessionKey} selection={selection} t={t} />;
    case 'scratch':
      return <div className="ugs-split-surface ugs-split-surface-scratch" data-surface="scratch">
        <TemporaryChatFrame title={t('surfaceScratch')} />
      </div>;
    case 'job-log':
      return <SplitJobLogSurface t={t} />;
    case 'file':
      return <SplitFileSurface tab={tab} active={active} t={t} onClose={onCloseTab} />;
    default:
      return <SplitEmptySurface active={active} t={t} onOpenSurface={(kind) => onOpenSurface(paneId, kind)} onPickFile={() => onPickFile(paneId)} />;
  }
}

function SplitBrowserSurface({ tab, active, onClose }: { tab: SplitTab; active: boolean; onClose: () => void }) {
  const ensureEmbeddedBrowser = useFilePreviewTabs((state) => state.ensureEmbeddedBrowser);
  const file = useFilePreviewTabs((state) => state.browserTabs.find((item) => item.id === tab.id)?.file);
  useEffect(() => {
    ensureEmbeddedBrowser(tab.id, tab.url);
  }, [ensureEmbeddedBrowser, tab.id, tab.url]);
  return <div className="ugs-split-surface ugs-split-surface-browser">
    <BrowserPane
      browserId={tab.id}
      expanded
      embedded
      hideExpandToggle
      visible={active}
      file={file}
      initialUrl={tab.url}
      onExpandedChange={() => {}}
      onClose={onClose}
    />
  </div>;
}

function SplitReviewSurface({ locale, workspacePath, t, onOpenFile }: {
  locale: Locale;
  workspacePath: string;
  t: SplitTranslate;
  onOpenFile: (path: string, basename: string, cwd?: string) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(760);
  useEffect(() => {
    const element = hostRef.current;
    if (!element) return;
    const measure = () => {
      const next = Math.round(element.getBoundingClientRect().width);
      if (next > 0) setWidth(next);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return <div ref={hostRef} className="ugs-split-surface ugs-split-surface-review">
    {workspacePath ? (
      <WorkspaceReviewPane
        rootPath={workspacePath}
        locale={locale}
        panelWidth={width}
        onOpenFilePreview={(ref, cwd) => onOpenFile(ref.path, ref.basename, cwd)}
      />
    ) : (
      <SplitSurfaceEmptyState icon={<FolderOpen size={24} />} text={t('reviewNoWorkspace')} />
    )}
  </div>;
}

function SplitSwarmSurface({ chatSessionKey, selection, t }: {
  chatSessionKey: string;
  selection?: GatewaySelection;
  t: SplitTranslate;
}) {
  const hasSession = useSwarmStore((state) => Boolean(state.sessionsByChatKey[chatSessionKey]));
  return <div className="ugs-split-surface ugs-split-surface-swarm">
    {hasSession ? (
      <SwarmPane chatSessionKey={chatSessionKey} selection={selection} embedded />
    ) : (
      <SplitSurfaceEmptyState icon={<Network size={24} />} text={t('swarmEmpty')} />
    )}
  </div>;
}

function SplitJobLogSurface({ t }: { t: SplitTranslate }) {
  const activeWorkspaceId = useStore((state) => state.activeWorkspaceId);
  const activeSessionId = useStore((state) => state.activeSessionId);
  const jobDetails = useStore((state) => state.jobDetails);
  const jobs = useMemo(() => jobDetails.filter((job) =>
    (job.manifest.workspaceId === activeWorkspaceId || !job.manifest.workspaceId) &&
    (!job.manifest.sessionId || job.manifest.sessionId === activeSessionId)
  ), [activeWorkspaceId, activeSessionId, jobDetails]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  useEffect(() => {
    if (jobs.length === 0) return;
    if (selectedId && jobs.some((job) => job.manifest.id === selectedId)) return;
    setSelectedId(jobs.at(-1)!.manifest.id);
  }, [jobs, selectedId]);
  const selected = jobs.find((job) => job.manifest.id === selectedId) ?? jobs.at(-1);
  const statusLabel = (status: string) => {
    if (status === 'running') return t('jobLogRunning');
    if (status === 'success') return t('jobLogSuccess');
    if (status === 'failed') return t('jobLogFailed');
    return t('jobLogStopped');
  };
  return <div className="ugs-split-surface ugs-split-surface-joblog">
    {jobs.length === 0 || !selected ? (
      <SplitSurfaceEmptyState icon={<Terminal size={24} />} text={t('jobLogEmpty')} />
    ) : (
      <>
        {jobs.length > 1 && (
          <div className="ugs-split-joblog-list" role="tablist" aria-label={t('jobLogTitle')}>
            {jobs.map((job) => {
              const state = job.status === 'running' ? 'running' : job.status === 'success' ? 'success' : job.status === 'failed' ? 'failed' : 'stopped';
              return <button key={job.manifest.id} type="button" role="tab"
                aria-selected={job.manifest.id === selected.manifest.id}
                className="ugs-split-joblog-item" data-status={state}
                onClick={() => setSelectedId(job.manifest.id)}>
                <span className="ugs-split-joblog-dot" data-status={state} />
                <span className="ugs-split-joblog-label">{job.manifest.label}</span>
                <span className="ugs-split-joblog-state">{statusLabel(job.status)}{job.percent == null ? '' : ` · ${job.percent}%`}</span>
              </button>;
            })}
          </div>
        )}
        <div className="ugs-split-joblog-head">
          <div className="ugs-split-joblog-title">
            <Terminal size={13} />
            <span title={selected.manifest.label}>{selected.manifest.label}</span>
          </div>
          <span className="ugs-split-joblog-pill" data-status={selected.status}>
            {statusLabel(selected.status)}{selected.percent == null ? '' : ` · ${selected.percent}%`}
          </span>
        </div>
        {selected.percent != null && (
          <div className="ugs-split-joblog-progress" role="progressbar" aria-label={selected.manifest.label}
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={selected.percent}>
            <div style={{ width: `${Math.max(0, Math.min(100, selected.percent))}%` }} />
          </div>
        )}
        <TerminalLog
          className="ugs-split-joblog-terminal"
          aria-label={`${t('jobLogTitle')}：${selected.manifest.label}`}
          text={selected.progressTail || t('jobLogEmptyTail')}
          streaming={selected.status === 'running'}
        />
      </>
    )}
  </div>;
}

function SplitFileSurface({ tab, active, t, onClose }: {
  tab: SplitTab;
  active: boolean;
  t: SplitTranslate;
  onClose: () => void;
}) {
  if (!tab.file) {
    return <SplitEmptySurface active={active} t={t} onOpenSurface={() => {}} onPickFile={() => {}} />;
  }
  return <div className="ugs-split-surface ugs-split-surface-file">
    <FilePreviewDrawer
      refData={{ path: tab.file.path, basename: tab.file.basename }}
      cwd={tab.file.cwd}
      previewFile={previewLocalFile}
      diffEnabled={false}
      canOpenExternally
      variant="embedded"
      active={active}
      onClose={onClose}
    />
  </div>;
}

function SplitSurfaceEmptyState({ icon, text }: { icon: ReactNode; text: string }) {
  return <div className="ugs-split-empty-state">
    <div className="ugs-split-empty-state-icon">{icon}</div>
    <p>{text}</p>
  </div>;
}

function SplitEmptySurface({ active, t, onOpenSurface, onPickFile }: {
  active: boolean;
  t: SplitTranslate;
  onOpenSurface: (kind: SplitSurfaceKind) => void;
  onPickFile: () => void;
}) {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const normalized = query.trim().replace(/^\/+\s*/, '').toLowerCase();
  const options = SPLIT_SURFACE_OPTIONS.filter((option) => {
    if (!normalized) return true;
    const label = t(option.labelKey);
    const desc = t(option.descKey);
    return `${label} ${desc} ${option.keywords} ${option.kind}`.toLowerCase().includes(normalized);
  });
  useEffect(() => {
    if (active) inputRef.current?.focus();
  }, [active]);
  const choose = (kind: SplitSurfaceKind) => {
    if (kind === 'file') onPickFile();
    else onOpenSurface(kind);
  };
  return <div className="ugs-split-surface ugs-split-surface-empty" data-surface="empty"
    onKeyDown={(event) => {
      if (event.key === '/' && event.target !== inputRef.current) {
        event.preventDefault();
        inputRef.current?.focus();
      }
    }}>
    <div className="ugs-split-launcher">
      <div className="ugs-split-launcher-head">
        <span className="ugs-split-launcher-mark"><Bot size={14} /></span>
        <div>
          <div className="ugs-split-launcher-title">{t('emptyTitle')}</div>
          <div className="ugs-split-launcher-sub">{t('emptyHint')}</div>
        </div>
      </div>
      <label className="ugs-split-launcher-search">
        <Search size={13} />
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('emptySearchPlaceholder')}
          aria-label={t('emptySearchPlaceholder')}
          spellCheck={false}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && options[0]) {
              event.preventDefault();
              choose(options[0].kind);
            } else if (event.key === 'Escape') {
              setQuery('');
              inputRef.current?.blur();
            }
          }}
        />
        <kbd>/</kbd>
      </label>
      {options.length === 0 ? (
        <div className="ugs-split-launcher-empty">{t('emptyNoMatch')}</div>
      ) : (
        <div className="ugs-split-launcher-grid">
          {options.map((option) => (
            <button key={option.kind} type="button" className="ugs-split-launcher-card"
              onClick={() => choose(option.kind)} data-kind={option.kind}>
              <span className="ugs-split-launcher-card-icon">{option.icon}</span>
              <span className="ugs-split-launcher-card-text">
                <strong>{t(option.labelKey)}</strong>
                <span>{t(option.descKey)}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  </div>;
}
