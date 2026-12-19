import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { CornerDownLeft } from 'lucide-react';
import type { Locale } from '@/lib/i18n';
import type { FollowUpSuggestions as FollowUpSuggestionsData } from '@/store/types';
import './FollowUpSuggestions.css';

export interface FollowUpSuggestionsProps {
  suggestions: FollowUpSuggestionsData;
  locale: Locale;
  disabled?: boolean;
  onSelect: (prompt: string) => void;
}

export default function FollowUpSuggestions({
  suggestions,
  locale,
  disabled = false,
  onSelect,
}: FollowUpSuggestionsProps) {
  const items = suggestions.items.filter((item) => item.trim().length > 0);
  const [pendingItem, setPendingItem] = useState<string | null>(null);

  useEffect(() => {
    if (pendingItem !== null && !items.includes(pendingItem)) {
      setPendingItem(null);
    }
  }, [items, pendingItem]);

  useEffect(() => {
    if (pendingItem === null || disabled) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setPendingItem(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [pendingItem, disabled]);

  useEffect(() => {
    if (disabled) setPendingItem(null);
  }, [disabled]);

  if (items.length === 0) return null;

  const lead =
    suggestions.lead?.trim() ||
    (locale === 'en-US'
      ? "If you'd like to continue, we can:"
      : '如果你想继续深入，我们可以：');

  const confirmOpen = pendingItem !== null && !disabled;

  const handleConfirm = () => {
    if (pendingItem === null || disabled) return;
    const prompt = pendingItem;
    setPendingItem(null);
    onSelect(prompt);
  };

  return (
    <>
      <div
        className="ugs-followup-suggestions"
        role="group"
        aria-label={locale === 'en-US' ? 'Follow-up suggestions' : '下一步建议'}
      >
        <p className="ugs-followup-lead">{lead}</p>
        <div className="ugs-followup-list">
          {items.map((item) => (
            <div key={item} className="ugs-followup-item">
              <span className="ugs-followup-item-text">{item}</span>
              <button
                type="button"
                disabled={disabled}
                onClick={() => setPendingItem(item)}
                className="ugs-followup-item-arrow"
                aria-label={
                  locale === 'en-US'
                    ? `Send suggestion: ${item}`
                    : `发送建议：${item}`
                }
                title={locale === 'en-US' ? 'Send' : '发送'}
              >
                <CornerDownLeft
                  size={15}
                  strokeWidth={1.9}
                  aria-hidden="true"
                  className="ugs-followup-item-icon"
                />
              </button>
            </div>
          ))}
        </div>
      </div>
      {confirmOpen &&
        createPortal(
          <div
            className="ugs-followup-confirm-backdrop"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setPendingItem(null);
            }}
          >
            <section
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="ugs-followup-confirm-title"
              aria-describedby="ugs-followup-confirm-desc"
              className="ugs-followup-confirm"
            >
              <h3 id="ugs-followup-confirm-title" className="ugs-followup-confirm-title">
                {locale === 'en-US' ? 'Run this suggestion?' : '确认执行这条建议？'}
              </h3>
              <p id="ugs-followup-confirm-desc" className="ugs-followup-confirm-desc">
                {locale === 'en-US'
                  ? 'It will be sent directly to the AI and start executing.'
                  : '确认后会直接作为消息发送给 AI 并开始执行。'}
              </p>
              <p className="ugs-followup-confirm-prompt">{pendingItem}</p>
              <div className="ugs-followup-confirm-actions">
                <button
                  type="button"
                  autoFocus
                  className="ugs-followup-confirm-btn"
                  onClick={() => setPendingItem(null)}
                >
                  {locale === 'en-US' ? 'Cancel' : '取消'}
                </button>
                <button
                  type="button"
                  className="ugs-followup-confirm-btn ugs-followup-confirm-btn-primary"
                  onClick={handleConfirm}
                >
                  {locale === 'en-US' ? 'Run' : '确认执行'}
                </button>
              </div>
            </section>
          </div>,
          document.body,
        )}
    </>
  );
}
