export const INTERVAL_MS = 5 * 60 * 1000;
export const CANDLES_PER_DAY = 24 * 12;

export function parseKline(row) {
  return {
    t: Number(row[0]),
    open: Number(row[1]),
    high: Number(row[2]),
    low: Number(row[3]),
    close: Number(row[4]),
    volume: Number(row[5]),
  };
}

export function isValidCandle(candle) {
  return (
    candle &&
    Number.isFinite(candle.t) &&
    Number.isFinite(candle.open) &&
    Number.isFinite(candle.high) &&
    Number.isFinite(candle.low) &&
    Number.isFinite(candle.close) &&
    candle.open > 0 &&
    candle.close > 0
  );
}

/**
 * Read-only window of candles the agent may inspect at simulated time `now`.
 * History (older year) is always visible. Replay bars are revealed one by one.
 */
export class VisibleCandles {
  constructor(history = []) {
    this.history = history;
    this.replay = [];
  }

  reveal(candle) {
    this.replay.push(candle);
  }

  get length() {
    return this.history.length + this.replay.length;
  }

  get(index) {
    if (index < 0 || index >= this.length) return undefined;
    if (index < this.history.length) return this.history[index];
    return this.replay[index - this.history.length];
  }

  last() {
    return this.get(this.length - 1);
  }

  maxTime() {
    return this.last()?.t ?? null;
  }

  toArray() {
    return this.history.concat(this.replay);
  }
}

export function monthBoundsUtc(month) {
  const match = String(month || '').match(/^(\d{4})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const mon = Number(match[2]);
  if (mon < 1 || mon > 12) return null;
  const start = Date.UTC(year, mon - 1, 1, 0, 0, 0, 0);
  const end = Date.UTC(year, mon, 1, 0, 0, 0, 0);
  return { year, month: mon, start, end, key: `${match[1]}-${match[2]}` };
}

export function expectedMonthCandles(month) {
  const bounds = monthBoundsUtc(month);
  if (!bounds) return 0;
  return Math.round((bounds.end - bounds.start) / INTERVAL_MS);
}

export function formatMonthLabel(month) {
  const bounds = monthBoundsUtc(month);
  if (!bounds) return month;
  return `${String(bounds.month).padStart(2, '0')}/${bounds.year}`;
}
