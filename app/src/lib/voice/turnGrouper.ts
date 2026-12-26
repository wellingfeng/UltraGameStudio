export interface VoiceTurn {
  userText: string;
  assistantText: string;
}

interface PendingTurn extends VoiceTurn {
  lastUserEndMs: number;
  lastAssistantEndMs: number;
  lastUserWallMs: number;
  lastAssistantWallMs: number;
  lastWallMs: number;
}

/**
 * GPT-Live streams input/output transcript deltas without turn IDs or a
 * turn-complete event. Group consecutive input then output deltas into a
 * turn, splitting on clear speaker handoffs or prolonged silence, and emit
 * each non-empty group exactly once.
 */
export class VoiceTurnGrouper {
  private pending: PendingTurn | null = null;

  constructor(
    private readonly onTurn: (turn: VoiceTurn) => void,
    private readonly onUpdate?: (turn: VoiceTurn) => void,
    private readonly options: { manualFlushOnly?: boolean } = {},
  ) {}

  pushInput(delta: string, startMs: number, endMs: number, wallMs = Date.now()): void {
    if (!delta) return;
    if (!this.options.manualFlushOnly && this.pending) {
      const p = this.pending;
      const assistantAlreadySpeaking =
        Boolean(p.assistantText.trim()) &&
        (startMs >= p.lastAssistantEndMs - 500 || wallMs - p.lastAssistantWallMs > 600);
      const staleUserOnly =
        !p.assistantText.trim() && Boolean(p.userText.trim()) && wallMs - p.lastUserWallMs > 8000;
      if (assistantAlreadySpeaking || staleUserOnly) {
        this.emitPending();
      }
    }
    if (!this.pending) {
      this.pending = {
        userText: '',
        assistantText: '',
        lastUserEndMs: 0,
        lastAssistantEndMs: 0,
        lastUserWallMs: wallMs,
        lastAssistantWallMs: wallMs,
        lastWallMs: wallMs,
      };
    }
    this.pending.userText += delta;
    this.pending.lastUserEndMs = Math.max(this.pending.lastUserEndMs, endMs || startMs);
    this.pending.lastUserWallMs = wallMs;
    this.pending.lastWallMs = wallMs;
    this.notifyUpdate();
  }

  pushOutput(delta: string, _startMs: number, endMs: number, wallMs = Date.now()): void {
    if (!delta) return;
    if (!this.pending) {
      this.pending = {
        userText: '',
        assistantText: '',
        lastUserEndMs: 0,
        lastAssistantEndMs: 0,
        lastUserWallMs: wallMs,
        lastAssistantWallMs: wallMs,
        lastWallMs: wallMs,
      };
    }
    this.pending.assistantText += delta;
    this.pending.lastAssistantEndMs = Math.max(this.pending.lastAssistantEndMs, endMs);
    this.pending.lastAssistantWallMs = wallMs;
    this.pending.lastWallMs = wallMs;
    this.notifyUpdate();
  }

  tick(nowWallMs = Date.now()): void {
    if (this.options.manualFlushOnly || !this.pending) return;
    const silenceMs = nowWallMs - this.pending.lastWallMs;
    if (this.pending.assistantText.trim() && silenceMs >= 3500) {
      this.emitPending();
    } else if (!this.pending.assistantText.trim() && this.pending.userText.trim() && silenceMs >= 10000) {
      this.emitPending();
    }
  }

  current(): VoiceTurn {
    return {
      userText: this.pending?.userText ?? '',
      assistantText: this.pending?.assistantText ?? '',
    };
  }

  flush(): void {
    this.emitPending();
  }

  private notifyUpdate(): void {
    if (this.onUpdate) this.onUpdate(this.current());
  }

  private emitPending(): void {
    const p = this.pending;
    this.pending = null;
    if (!p) return;
    const userText = p.userText.trim();
    const assistantText = p.assistantText.trim();
    if (!userText && !assistantText) return;
    this.onTurn({ userText, assistantText });
  }
}
