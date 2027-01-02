// Moon Begin: host-window landscape expand modal for declarative temporary-chat visuals.
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import './temporaryChat.css';
import {
  renderTemporaryChatVisual,
  TEMPORARY_CHAT_VISUAL_CSS,
  type TemporaryChatVisualTheme,
  type TemporaryChatVisualUiState,
} from './visuals';

const STYLE_ATTR = 'data-ugs-temporary-chat-visual-style';

function ensureVisualStyleTag() {
  if (document.head.querySelector(`style[${STYLE_ATTR}]`)) return;
  const style = document.createElement('style');
  style.setAttribute(STYLE_ATTR, '1');
  style.textContent = TEMPORARY_CHAT_VISUAL_CSS;
  document.head.appendChild(style);
}

export type ExpandedVisualPayload = {
  raw: string;
  uiState?: TemporaryChatVisualUiState;
  theme: TemporaryChatVisualTheme;
};

export default function TemporaryChatVisualModal({
  payload,
  onClose,
  onToggleTheme,
}: {
  payload: ExpandedVisualPayload | null;
  onClose: () => void;
  onToggleTheme: (next: TemporaryChatVisualTheme) => void;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!payload) return;
    ensureVisualStyleTag();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [payload, onClose]);

  useEffect(() => {
    const container = bodyRef.current;
    if (!payload || !container) return;
    container.replaceChildren();
    const node = renderTemporaryChatVisual(document, payload.raw, {
      closed: true,
      theme: payload.theme,
      landscape: true,
      uiState: payload.uiState,
      onToggleTheme: () => onToggleTheme(payload.theme === 'paper' ? 'dark' : 'paper'),
    });
    if (node) container.appendChild(node);
    return () => { container.replaceChildren(); };
  }, [payload, onToggleTheme]);

  if (!payload) return null;

  return createPortal(
    <div
      className="temporary-chat-visual-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="交互式图解横向展开视图"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="temporary-chat-visual-dialog" data-visual-theme={payload.theme}>
        <div className="temporary-chat-visual-dialog-bar">
          <span>随手聊 · 宽屏交互图解视图（Esc 关闭）</span>
          <button type="button" className="temporary-chat-visual-dialog-close" onClick={onClose}>
            <X size={14} />
            关闭
          </button>
        </div>
        <div ref={bodyRef} className="temporary-chat-visual-dialog-body" />
      </div>
    </div>,
    document.body,
  );
}
// Moon End
