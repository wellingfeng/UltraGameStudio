import {
  useCallback,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
} from "react";
import {
  Check,
  ChevronRight,
  CornerDownLeft,
  HelpCircle,
  X,
} from "lucide-react";
import { summarizeAnswer, type InteractionAnswer } from "@/core/interaction";
import { clipboardMediaFiles } from "@/lib/clipboardMedia";
import { cn } from "@/lib/cn";
import { t, type Locale } from "@/lib/i18n";
import type { Message } from "@/store/types";
import "./InteractionCard.css";

function interactionOptionCountLabel(locale: Locale, count: number): string {
  return t(locale, "interaction.optionCount").replace("{count}", String(count));
}

export function splitInteractionOption(option: string): {
  title: string;
  detail: string;
} {
  const lines = option
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length > 1) {
    return { title: lines[0], detail: lines.slice(1).join(" ") };
  }

  const colon = option.match(/^(.{2,48}?)(?:：\s*|:\s+)(.+)$/);
  if (colon) {
    return { title: colon[1].trim(), detail: colon[2].trim() };
  }

  return { title: option.trim(), detail: "" };
}

export interface InteractionCardProps {
  message: Message;
  locale: Locale;
  active: boolean;
  onAnswer: (answer: InteractionAnswer) => void;
  onDismiss: () => void;
  onDraftChange: (draft: { values?: string[]; text?: string }) => void;
  onPasteImages?: (files: File[]) => Promise<string[]>;
}

/**
 * Renders an AI interaction request (select / input / confirm) inside the
 * AI-return stream with a clean three-part layout (header, prompt+controls,
 * footer).
 */
export default function InteractionCard({
  message,
  locale,
  active,
  onAnswer,
  onDismiss,
  onDraftChange,
  onPasteImages,
}: InteractionCardProps) {
  const req = message.interaction;
  const status = message.interactionStatus ?? "pending";
  const [selected, setSelectedState] = useState<string[]>(
    () => message.interactionDraft?.values ?? [],
  );
  const [text, setTextState] = useState(
    () => message.interactionDraft?.text ?? "",
  );

  // Keep the draft on the message so a session switch (which unmounts this
  // widget) doesn't lose what the user already typed/selected.
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const textRef = useRef(text);
  textRef.current = text;

  const setSelected = useCallback(
    (updater: (cur: string[]) => string[]) => {
      setSelectedState((cur) => {
        const next = updater(cur);
        selectedRef.current = next;
        onDraftChange({ values: next, text: textRef.current });
        return next;
      });
    },
    [onDraftChange],
  );

  const setText = useCallback(
    (updater: string | ((cur: string) => string)) => {
      setTextState((cur) => {
        const next = typeof updater === "function" ? updater(cur) : updater;
        textRef.current = next;
        onDraftChange({ values: selectedRef.current, text: next });
        return next;
      });
    },
    [onDraftChange],
  );

  if (!req) return null;

  if (status === "answered" && message.interactionAnswer) {
    return (
      <div className="ugs-interaction-answered">
        {req.prompt && (
          <div className="line-clamp-2 text-xs leading-relaxed text-fg-faint">
            {req.prompt}
          </div>
        )}
        <div className="flex items-start gap-2">
          <span className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-full bg-accent-2/15 px-2 py-0.5 text-[11px] font-medium text-accent-2">
            <Check size={11} strokeWidth={2.6} />
            {t(locale, "interaction.youAnswered")}
          </span>
          <span className="min-w-0 flex-1 break-words text-[13px] font-medium leading-snug text-fg">
            {summarizeAnswer(req, message.interactionAnswer)}
          </span>
        </div>
      </div>
    );
  }

  if (status === "cancelled") {
    return (
      <div className="ugs-interaction-cancelled">
        <X size={13} strokeWidth={2.2} className="shrink-0 opacity-70" />
        <span>{t(locale, "interaction.cancelled")}</span>
      </div>
    );
  }

  // A pending widget stays fully interactive even when nothing is live for it
  // (`active` false — the run/chat that asked already finished, the app was
  // reloaded mid-wait, etc.). Answering it routes through store.answerInteraction.
  const disabled = false;
  const trimmedText = text.trim();
  const canSubmitSelect = selected.length > 0;

  const submitSelect = () => {
    if (selected.length > 0) onAnswer({ kind: "select", values: selected });
  };

  const toggle = (opt: string) => {
    if (req.type !== "select") return;
    if (!req.multi) {
      onAnswer({ kind: "select", values: [opt] });
      return;
    }
    setSelected((cur) =>
      cur.includes(opt) ? cur.filter((o) => o !== opt) : [...cur, opt],
    );
  };

  const submitInput = () => {
    if (trimmedText) onAnswer({ kind: "input", text: trimmedText });
  };

  const submitCustomSelect = () => {
    if (trimmedText) onAnswer({ kind: "select", values: [trimmedText] });
  };

  const addCustomOption = () => {
    const v = trimmedText;
    if (!v) return;
    setSelected((cur) => (cur.includes(v) ? cur : [...cur, v]));
    setText("");
  };

  const handleImagePaste = (
    event: ReactClipboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    if (disabled || !onPasteImages) return;
    const images = clipboardMediaFiles(event.clipboardData, true);
    if (images.length === 0) return;
    event.preventDefault();
    const target = event.currentTarget;
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? target.value.length;
    void onPasteImages(images).then((paths) => {
      if (paths.length === 0) return;
      const insertion = paths.join(" ");
      setText((cur) => cur.slice(0, start) + insertion + cur.slice(end));
    });
  };

  const footerHint = !active
    ? t(locale, "interaction.ended")
    : req.type === "confirm"
      ? t(locale, "interaction.confirmHint")
      : t(locale, "interaction.waitingHint");

  return (
    <div
      className="ugs-interaction-card"
      data-active={active ? "true" : "false"}
      data-type={req.type}
    >
      <div className="ugs-interaction-header">
        <div className="ugs-interaction-header-left">
          <span aria-hidden="true" className="ugs-interaction-badge-icon">
            <HelpCircle size={13} strokeWidth={2.2} />
          </span>
          <span className="ugs-interaction-title">
            {t(locale, "interaction.title")}
          </span>
          {req.type === "select" && (req.options?.length ?? 0) > 0 && (
            <span className="ugs-interaction-meta-pill">
              {interactionOptionCountLabel(locale, req.options?.length ?? 0)}
            </span>
          )}
          {req.type === "select" && req.multi && (
            <span className="ugs-interaction-meta-pill">
              {t(locale, "interaction.multiHint")}
            </span>
          )}
        </div>
        {active && (
          <span
            aria-hidden="true"
            className="ugs-interaction-pulse-dot"
            title={t(locale, "interaction.waitingHint")}
          />
        )}
      </div>

      <div className="ugs-interaction-body">
        <p className="ugs-interaction-prompt">{req.prompt}</p>

        {req.type === "select" && (
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-col gap-1.5">
              {req.options?.map((opt, idx) => {
                const on = selected.includes(opt);
                const { title, detail } = splitInteractionOption(opt);
                return (
                  <button
                    key={opt}
                    type="button"
                    disabled={disabled}
                    aria-pressed={on}
                    data-selected={on ? "true" : "false"}
                    onClick={() => toggle(opt)}
                    className="ugs-interaction-option group disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {req.multi ? (
                      <span
                        aria-hidden="true"
                        className={cn(
                          "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors",
                          on
                            ? "border-accent bg-accent text-bg"
                            : "border-fg-faint/60 bg-bg/70 text-transparent group-hover:border-accent/70",
                        )}
                      >
                        <Check size={11} strokeWidth={3} />
                      </span>
                    ) : (
                      <span
                        aria-hidden="true"
                        className="ugs-interaction-option-index"
                      >
                        {idx + 1}
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block break-words text-[13.5px] font-medium leading-snug text-fg">
                        {title}
                      </span>
                      {detail && (
                        <span className="mt-0.5 block break-words text-xs leading-relaxed text-fg-dim">
                          {detail}
                        </span>
                      )}
                    </span>
                    {!req.multi && (
                      <ChevronRight
                        size={15}
                        strokeWidth={2}
                        aria-hidden="true"
                        className="ugs-interaction-option-arrow"
                      />
                    )}
                  </button>
                );
              })}
            </div>

            {req.allowInput && (
              <div className="flex flex-col gap-2 border-t border-border/50 pt-3">
                <span className="text-[11.5px] font-medium text-fg-faint">
                  {t(locale, "interaction.customInputHint")}
                </span>
                <div className="ugs-interaction-input-shell px-3 py-1.5">
                  <input
                    value={text}
                    disabled={disabled}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter" || e.shiftKey) return;
                      e.preventDefault();
                      if (req.multi) addCustomOption();
                      else submitCustomSelect();
                    }}
                    onPaste={handleImagePaste}
                    placeholder={t(locale, "interaction.customInputPlaceholder")}
                    className="ugs-interaction-input min-h-[28px]"
                  />
                  {req.multi ? (
                    <button
                      type="button"
                      disabled={disabled || !trimmedText}
                      onClick={addCustomOption}
                      className="ugs-interaction-btn-secondary shrink-0"
                    >
                      {t(locale, "interaction.add")}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={disabled || !trimmedText}
                      onClick={submitCustomSelect}
                      className="ugs-interaction-btn-primary shrink-0"
                    >
                      {t(locale, "interaction.submit")}
                    </button>
                  )}
                </div>

                {req.multi &&
                  selected.some((s) => !req.options?.includes(s)) && (
                    <div className="flex flex-wrap gap-1.5">
                      {selected
                        .filter((s) => !req.options?.includes(s))
                        .map((s) => (
                          <span
                            key={s}
                            className="inline-flex items-center gap-1.5 rounded-full border border-accent/35 bg-accent/10 px-2.5 py-0.5 text-xs text-fg"
                          >
                            {s}
                            <button
                              type="button"
                              disabled={disabled}
                              onClick={() =>
                                setSelected((cur) => cur.filter((o) => o !== s))
                              }
                              className="text-fg-faint transition-colors hover:text-fg"
                              aria-label={t(locale, "common.cancel")}
                            >
                              <X size={11} strokeWidth={2.4} />
                            </button>
                          </span>
                        ))}
                    </div>
                  )}
              </div>
            )}
          </div>
        )}

        {req.type === "input" && (
          <div className="ugs-interaction-input-shell px-3 py-2">
            {req.multiline ? (
              <textarea
                value={text}
                disabled={disabled}
                onChange={(e) => setText(e.target.value)}
                onPaste={handleImagePaste}
                placeholder={
                  req.placeholder ?? t(locale, "interaction.inputPlaceholder")
                }
                rows={3}
                className="ugs-interaction-input min-h-[84px] resize-y"
              />
            ) : (
              <input
                value={text}
                disabled={disabled}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && text.trim()) {
                    e.preventDefault();
                    submitInput();
                  }
                }}
                onPaste={handleImagePaste}
                placeholder={
                  req.placeholder ?? t(locale, "interaction.inputPlaceholder")
                }
                className="ugs-interaction-input min-h-[26px]"
              />
            )}
          </div>
        )}
      </div>

      <div className="ugs-interaction-footer">
        <span className="ugs-interaction-footer-hint">{footerHint}</span>
        <div className="ugs-interaction-footer-actions">
          {!disabled && (
            <button
              type="button"
              onClick={onDismiss}
              className="ugs-interaction-btn-ghost"
              title={t(locale, "interaction.skipTitle")}
            >
              {t(locale, "interaction.skip")}
            </button>
          )}

          {req.type === "select" && req.multi && (
            <button
              type="button"
              disabled={disabled || !canSubmitSelect}
              onClick={submitSelect}
              className="ugs-interaction-btn-primary"
            >
              {t(locale, "interaction.submit")}
            </button>
          )}

          {req.type === "input" && (
            <button
              type="button"
              disabled={disabled || !trimmedText}
              onClick={submitInput}
              className="ugs-interaction-btn-primary"
            >
              <span>{t(locale, "interaction.submit")}</span>
              {!req.multiline && (
                <CornerDownLeft size={12} strokeWidth={2.2} aria-hidden="true" />
              )}
            </button>
          )}

          {req.type === "confirm" && (
            <>
              <button
                type="button"
                disabled={disabled}
                onClick={() => onAnswer({ kind: "confirm", confirmed: false })}
                className="ugs-interaction-btn-secondary"
              >
                {req.cancelLabel ?? t(locale, "common.cancel")}
              </button>
              <button
                type="button"
                disabled={disabled}
                onClick={() => onAnswer({ kind: "confirm", confirmed: true })}
                className="ugs-interaction-btn-primary"
              >
                {req.confirmLabel ?? t(locale, "interaction.confirm")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
