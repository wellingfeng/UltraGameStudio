import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Search } from 'lucide-react';
import { setBrowserOverlayOpen } from '@/lib/browserOverlay';
import type { SplitTranslate } from './SplitSurfaces';

export interface SplitCommand {
  id: string;
  name: string;
  category: string;
  keywords?: string;
  shortcut?: string;
  icon?: ReactNode;
  run: () => void;
}

export default function SplitCommandPalette({ open, onClose, commands, t }: {
  open: boolean;
  onClose: () => void;
  commands: SplitCommand[];
  t: SplitTranslate;
}) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setBrowserOverlayOpen('split-command-palette', true);
    setQuery('');
    setSelected(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => {
      window.clearTimeout(timer);
      setBrowserOverlayOpen('split-command-palette', false);
    };
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter((command) =>
      `${command.name} ${command.category} ${command.id} ${command.keywords ?? ''}`.toLowerCase().includes(q),
    );
  }, [commands, query]);

  useEffect(() => {
    setSelected((current) => Math.max(0, Math.min(current, filtered.length - 1)));
  }, [filtered.length]);

  useEffect(() => {
    if (!open) return;
    const active = listRef.current?.querySelector<HTMLElement>('[data-selected="true"]');
    active?.scrollIntoView?.({ block: 'nearest' });
  }, [open, selected, filtered.length]);

  if (!open || typeof document === 'undefined') return null;

  const run = (command: SplitCommand) => {
    onClose();
    command.run();
  };

  return createPortal(
    <div
      className="ugs-split-palette-backdrop"
      data-testid="split-command-palette"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="ugs-split-palette" role="dialog" aria-modal="true" aria-label={t('paletteTitle')}>
        <div className="ugs-split-palette-search">
          <Search size={15} aria-hidden="true" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('palettePlaceholder')}
            aria-label={t('palettePlaceholder')}
            spellCheck={false}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                if (filtered.length > 0) setSelected((current) => (current + 1) % filtered.length);
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                if (filtered.length > 0) setSelected((current) => (current - 1 + filtered.length) % filtered.length);
              } else if (event.key === 'Enter') {
                event.preventDefault();
                const command = filtered[selected] ?? filtered[0];
                if (command) run(command);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                onClose();
              }
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div ref={listRef} className="ugs-split-palette-list" role="listbox" aria-label={t('paletteTitle')}>
          {filtered.length === 0 ? (
            <div className="ugs-split-palette-empty">{t('paletteNoMatch')}</div>
          ) : filtered.map((command, index) => (
            <button
              key={command.id}
              type="button"
              role="option"
              aria-selected={index === selected}
              data-selected={index === selected ? 'true' : undefined}
              className="ugs-split-palette-row"
              onMouseEnter={() => setSelected(index)}
              onClick={() => run(command)}
            >
              <span className="ugs-split-palette-cat">{command.category}</span>
              <span className="ugs-split-palette-icon">{command.icon}</span>
              <span className="ugs-split-palette-name">{command.name}</span>
              {command.shortcut && <kbd>{command.shortcut}</kbd>}
            </button>
          ))}
        </div>
        <div className="ugs-split-palette-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
          <span><kbd>Enter</kbd> 执行</span>
          <span><kbd>Esc</kbd> 关闭</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
