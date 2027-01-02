import { createElement, type ReactNode } from 'react';
import {
  FileDiff,
  FileText,
  Globe2,
  MessageSquare,
  MessagesSquare,
  Network,
  Plus,
  Sparkles,
  Terminal,
} from 'lucide-react';
import type { SplitSurfaceKind } from '@/store/splitLayout';

/** Icon for a split pane tab / launcher card (kept out of TSX for fast refresh). */
export function splitSurfaceIcon(kind: SplitSurfaceKind, size = 13): ReactNode {
  switch (kind) {
    case 'primary': return createElement(MessageSquare, { size, 'aria-hidden': true });
    case 'session': return createElement(MessagesSquare, { size, 'aria-hidden': true });
    case 'browser': return createElement(Globe2, { size, 'aria-hidden': true });
    case 'review': return createElement(FileDiff, { size, 'aria-hidden': true });
    case 'swarm': return createElement(Network, { size, 'aria-hidden': true });
    case 'scratch': return createElement(Sparkles, { size, 'aria-hidden': true });
    case 'job-log': return createElement(Terminal, { size, 'aria-hidden': true });
    case 'file': return createElement(FileText, { size, 'aria-hidden': true });
    default: return createElement(Plus, { size, 'aria-hidden': true });
  }
}
