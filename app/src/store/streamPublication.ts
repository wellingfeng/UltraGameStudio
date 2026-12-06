const STREAM_PUBLICATION_DELAY_MS = 40;
const STREAM_PUBLICATION_MAX_STALL_MS = 200;

// Only replaceable UI publications are coalesced. Producers retain every raw
// delta/tool event before scheduling; terminal paths flush before teardown.
export class StreamPublicationQueue {
  private pending = new Map<object, () => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private scheduledAt = 0;

  schedule(owner: object, publish: () => void): void {
    this.pending.set(owner, publish);
    if (this.timer !== undefined) {
      if (Date.now() - this.scheduledAt >= STREAM_PUBLICATION_MAX_STALL_MS) {
        this.drain();
      }
      return;
    }
    this.scheduledAt = Date.now();
    this.timer = setTimeout(() => this.drain(), STREAM_PUBLICATION_DELAY_MS);
  }

  flush(owner: object): void {
    const publish = this.pending.get(owner);
    this.pending.delete(owner);
    publish?.();
    if (!this.pending.size && this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
      this.scheduledAt = 0;
    }
  }

  private drain(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.scheduledAt = 0;
    const started = performance.now();
    try {
      for (const owner of [...this.pending.keys()]) {
        this.flush(owner);
        if (performance.now() - started >= 4) break;
      }
    } finally {
      // Timers are intentional: background WebViews may suspend rAF entirely.
      if (this.pending.size && this.timer === undefined) {
        this.scheduledAt = Date.now();
        this.timer = setTimeout(() => this.drain(), STREAM_PUBLICATION_DELAY_MS);
      }
    }
  }
}

export const streamPublications = new StreamPublicationQueue();
