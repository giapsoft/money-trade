import { Strategy } from './Strategy.js';

const SHORT_PERIOD = 20;
const LONG_PERIOD = 50;

/**
 * Sample school only — not investment advice.
 * Short vs long moving average of closes already seen.
 * Buy when short crosses above long and the virtual wallet is flat.
 * Sell when short crosses below long and the wallet holds BTC.
 */
export class MovingAverageSchool extends Strategy {
  constructor({ shortPeriod = SHORT_PERIOD, longPeriod = LONG_PERIOD } = {}) {
    super();
    if (shortPeriod >= longPeriod) {
      throw new Error('shortPeriod must be smaller than longPeriod');
    }
    this.shortPeriod = shortPeriod;
    this.longPeriod = longPeriod;
    this.closes = [];
    this.prevShort = null;
    this.prevLong = null;
  }

  get id() {
    return 'ma-cross';
  }

  get name() {
    return 'Trường mẫu: cắt trung bình động';
  }

  warmup(candles) {
    const list = Array.isArray(candles) ? candles : candlesToArray(candles);
    for (const candle of list) {
      this.#pushClose(candle.close);
    }
    this.prevShort = this.#shortMa();
    this.prevLong = this.#longMa();
  }

  decide(ctx) {
    const close = Number(ctx.candle?.close);
    const shortMa = this.#pushClose(close);
    const longMa = this.#longMa();
    const prevShort = this.prevShort;
    const prevLong = this.prevLong;
    this.prevShort = shortMa;
    this.prevLong = longMa;

    if (shortMa == null || longMa == null || prevShort == null || prevLong == null) {
      return { action: 'hold', reason: 'Chưa đủ nến để tính trung bình động.' };
    }

    const coin = ctx.coin || 'btc';
    const held = Number(ctx.wallet?.holdings?.[coin] || 0) > 0;
    const crossedUp = prevShort <= prevLong && shortMa > longMa;
    const crossedDown = prevShort >= prevLong && shortMa < longMa;

    if (crossedUp && !held) {
      return { action: 'buy', reason: 'MA ngắn cắt lên MA dài (trường mẫu).' };
    }
    if (crossedDown && held) {
      return { action: 'sell', reason: 'MA ngắn cắt xuống MA dài (trường mẫu).' };
    }
    return { action: 'hold', reason: 'Không có tín hiệu cắt.' };
  }

  #pushClose(close) {
    this.closes.push(Number(close));
    return this.#shortMa();
  }

  #shortMa() {
    if (this.closes.length < this.shortPeriod) return null;
    return averageTail(this.closes, this.shortPeriod);
  }

  #longMa() {
    if (this.closes.length < this.longPeriod) return null;
    return averageTail(this.closes, this.longPeriod);
  }
}

function averageTail(values, period) {
  let sum = 0;
  for (let i = values.length - period; i < values.length; i += 1) {
    sum += values[i];
  }
  return sum / period;
}

function candlesToArray(candles) {
  if (!candles || typeof candles.length !== 'number') return [];
  const out = [];
  for (let i = 0; i < candles.length; i += 1) {
    out.push(typeof candles.get === 'function' ? candles.get(i) : candles[i]);
  }
  return out;
}
