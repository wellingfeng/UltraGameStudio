import { Maximize2, PanelRight, Scan } from 'lucide-react';
import { t } from '@/lib/i18n';
import { openFilePreviewMode } from '@/store/filePreviewLightbox';
import type { FileActionItem } from '../FileActionsMenu';
import type { FileRef } from './filePath';

export function previewModeMenuItems(
  ref: FileRef,
  cwd: string | undefined,
  locale: Parameters<typeof t>[0],
): FileActionItem[] {
  const iconClass = 'shrink-0 text-fg-faint';
  return [
    {
      key: 'preview-mode-lightbox',
      label: t(locale, 'chat.previewModeLightbox'),
      icon: <Scan size={13} className={iconClass} />,
      onSelect: () => openFilePreviewMode('lightbox', { ref, cwd }),
    },
    {
      key: 'preview-mode-sidebar',
      label: t(locale, 'chat.previewModeSidebar'),
      icon: <PanelRight size={13} className={iconClass} />,
      onSelect: () => openFilePreviewMode('sidebar', { ref, cwd }),
    },
    {
      key: 'preview-mode-main',
      label: t(locale, 'chat.previewModeMain'),
      icon: <Maximize2 size={13} className={iconClass} />,
      onSelect: () => openFilePreviewMode('main', { ref, cwd }),
    },
  ];
}
