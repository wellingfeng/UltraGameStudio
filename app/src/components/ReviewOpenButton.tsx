import { useEffect, useMemo } from 'react';
import { FileDiff } from 'lucide-react';
import { t, type Locale } from '@/lib/i18n';
import { workspacePathKey } from '@/lib/workspaceHistory';
import {
  summarizeProjectReview,
  useWorkspaceReviewStore,
} from '@/lib/workspaceReview';
import { requestProjectRightPanelReview } from '@/panels/projectRightPanelEvents';

export interface ReviewOpenButtonProps {
  workspace: string;
  locale: Locale;
  active?: boolean;
}

/**
 * Top-bar Review entry button (`Review +N -M`), matching the compact diff badge.
 * Only hydrates persisted disk cache on mount — NEVER triggers a live VCS scan.
 */
export default function ReviewOpenButton({
  workspace,
  locale,
  active = false,
}: ReviewOpenButtonProps) {
  const key = workspacePathKey(workspace);
  const projectState = useWorkspaceReviewStore((s) => (key ? s.byProject[key] : undefined));
  const hydrateCache = useWorkspaceReviewStore((s) => s.hydrateCache);

  useEffect(() => {
    if (!workspace) return;
    void hydrateCache(workspace);
  }, [hydrateCache, workspace]);

  const summary = useMemo(() => summarizeProjectReview(projectState), [projectState]);

  if (!workspace) return null;

  return (
    <button
      type="button"
      onClick={requestProjectRightPanelReview}
      aria-controls="ugs-project-file-panel"
      aria-label={t(locale, 'review.tab')}
      aria-pressed={active}
      title={t(locale, 'review.openTooltip')}
      data-ugs-review-open-button="true"
      className={
        'ugs-control inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ' +
        (active
          ? 'border-accent/60 bg-accent/15 text-fg'
          : 'border-border/70 bg-panel-2/70 text-fg-dim hover:border-border hover:bg-panel-2 hover:text-fg')
      }
    >
      <FileDiff size={13} strokeWidth={1.6} className="shrink-0 text-fg-dim" />
      <span>{t(locale, 'review.tab')}</span>
      {summary.hasLineStats ? (
        <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold">
          <span className="text-[#4ade80]">+{summary.addedLines}</span>
          <span className="text-[#f87171]">-{summary.removedLines}</span>
        </span>
      ) : (
        summary.fileCount > 0 && (
          <span className="rounded bg-accent/15 px-1 font-mono text-[10px] text-accent">
            {summary.fileCount}
          </span>
        )
      )}
    </button>
  );
}
