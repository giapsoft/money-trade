/**
 * Agent / school interface. Later work can add more schools, per-agent memory,
 * or a local-model agent without changing the replay clock or executor seam.
 *
 * decide() may inspect ctx.candles, which only contains bars with time <= now.
 */
export class Strategy {
  get id() {
    throw new Error('Strategy.id must be implemented');
  }

  get name() {
    throw new Error('Strategy.name must be implemented');
  }

  /** Optional: consume older-year history before the replay month starts. */
  warmup(_candles, _memory) {}

  /**
   * May return a Promise. Replay awaits the decision.
   * ctx.priorLessons contains only lessons from months that already finished.
   * @returns {{ action: 'buy' | 'sell' | 'hold', reason?: string } | Promise<{ action: string, reason?: string }>}
   */
  decide(_ctx) {
    return { action: 'hold' };
  }
}
