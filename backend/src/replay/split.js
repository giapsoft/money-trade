import { AppError } from '../errors.js';
import { expectedMonthCandles, monthBoundsUtc } from './candles.js';

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * Older year: history the agent may inspect.
 * Newer year: complete calendar months available for replay.
 */
export function splitHistory(candles) {
  if (!candles?.length) {
    throw new AppError('Không có nến để chia lịch sử.', { status: 400, code: 'NO_CANDLES' });
  }
  const lastT = candles.at(-1).t;
  const newerStart = lastT - YEAR_MS;
  const history = [];
  const newer = [];
  for (const candle of candles) {
    if (candle.t < newerStart) history.push(candle);
    else newer.push(candle);
  }
  return {
    history,
    newer,
    newerStart,
    olderFrom: history[0]?.t ?? null,
    olderTo: history.at(-1)?.t ?? null,
    newerFrom: newer[0]?.t ?? null,
    newerTo: newer.at(-1)?.t ?? null,
  };
}

export function listReplayMonths(candles) {
  const { newer } = splitHistory(candles);
  if (!newer.length) return [];
  const first = newer[0].t;
  const last = newer.at(-1).t;
  const months = [];
  const start = new Date(first);
  let year = start.getUTCFullYear();
  let month = start.getUTCMonth() + 1;

  for (let i = 0; i < 14; i += 1) {
    const key = `${year}-${String(month).padStart(2, '0')}`;
    const bounds = monthBoundsUtc(key);
    const complete =
      bounds &&
      bounds.start >= first &&
      bounds.end - 1 <= last &&
      newer.some((c) => c.t >= bounds.start && c.t < bounds.end);
    if (complete) {
      const slice = newer.filter((c) => c.t >= bounds.start && c.t < bounds.end);
      months.push({
        month: key,
        candleCount: slice.length,
        expectedCandles: expectedMonthCandles(key),
        from: slice[0]?.t ?? bounds.start,
        to: slice.at(-1)?.t ?? bounds.end - 1,
      });
    }
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
    if (Date.UTC(year, month - 1, 1) > last) break;
  }
  return months;
}

export function selectReplayMonth(candles, month) {
  const split = splitHistory(candles);
  const available = listReplayMonths(candles);
  const chosen = month || available.at(-1)?.month;
  if (!chosen) {
    throw new AppError('Không có tháng đủ nến trong năm mới hơn để xem lại.', {
      status: 400,
      code: 'NO_REPLAY_MONTH',
    });
  }
  const bounds = monthBoundsUtc(chosen);
  if (!bounds) {
    throw new AppError('Tháng phải có dạng YYYY-MM.', { status: 400, code: 'INVALID_MONTH' });
  }
  if (!available.some((item) => item.month === bounds.key)) {
    throw new AppError(
      `Tháng ${bounds.key} không nằm trọn trong năm mới hơn của file lịch sử.`,
      { status: 400, code: 'MONTH_NOT_AVAILABLE' },
    );
  }
  const monthCandles = split.newer.filter((c) => c.t >= bounds.start && c.t < bounds.end);
  return {
    ...split,
    month: bounds.key,
    monthCandles,
    expectedCandles: expectedMonthCandles(bounds.key),
    availableMonths: available,
  };
}
