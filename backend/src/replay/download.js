import { findCoin } from '../catalog.js';
import { AppError, ProviderError } from '../errors.js';
import { INTERVAL_MS, isValidCandle, parseKline } from './candles.js';
import { saveCandleFile } from './store.js';

export const BINANCE_DATA_HOST = 'https://data-api.binance.vision';
const PAGE_LIMIT = 1000;
const PAGE_PAUSE_MS = 80;
const TWO_YEARS_MS = 730 * 24 * 60 * 60 * 1000;

export async function downloadHistory({
  coin = 'btc',
  now = Date.now(),
  fetchPage = defaultFetchPage,
  onProgress,
} = {}) {
  const meta = findCoin(coin);
  if (!meta?.binanceSymbol) {
    throw new AppError('Đồng này chưa có trong danh mục hoặc chưa có cặp USDT để tải nến 5 phút.', {
      status: 400,
      code: 'UNSUPPORTED_COIN',
    });
  }

  const endTime = now;
  const startTime = endTime - TWO_YEARS_MS;
  const candles = [];
  let cursor = startTime;
  let pages = 0;

  while (cursor < endTime) {
    const rows = await fetchPage({
      symbol: meta.binanceSymbol,
      interval: '5m',
      startTime: cursor,
      endTime,
      limit: PAGE_LIMIT,
    });
    pages += 1;
    if (!Array.isArray(rows) || rows.length === 0) break;

    for (const row of rows) {
      const candle = parseKline(row);
      const closeTime = Number(row[6]);
      if (!isValidCandle(candle)) continue;
      if (Number.isFinite(closeTime) && closeTime > now) continue;
      if (candles.length && candle.t <= candles.at(-1).t) continue;
      candles.push(candle);
    }

    const lastOpen = Number(rows.at(-1)[0]);
    const next = lastOpen + INTERVAL_MS;
    if (next <= cursor) break;
    cursor = next;

    onProgress?.({
      pages,
      candleCount: candles.length,
      cursor,
      startTime,
      endTime,
      from: candles[0]?.t ?? null,
      to: candles.at(-1)?.t ?? null,
    });

    if (rows.length < PAGE_LIMIT) break;
    await pause(PAGE_PAUSE_MS);
  }

  if (!candles.length) {
    throw new ProviderError(`Binance không trả nến ${meta.binanceSymbol} 5 phút.`);
  }

  const payload = {
    coin: meta.id,
    symbol: meta.binanceSymbol,
    interval: '5m',
    source: BINANCE_DATA_HOST,
    downloadedAt: new Date().toISOString(),
    startTime,
    endTime,
    candleCount: candles.length,
    candles,
  };
  const file = saveCandleFile(payload, meta.id);
  return { ...payload, path: file, pages };
}

async function defaultFetchPage({ symbol, interval, startTime, endTime, limit }) {
  const url =
    `${BINANCE_DATA_HOST}/api/v3/klines?symbol=${encodeURIComponent(symbol)}` +
    `&interval=${encodeURIComponent(interval)}` +
    `&startTime=${startTime}&endTime=${endTime}&limit=${limit}`;

  let lastError;
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'money-trade-price-watch/1.0 (personal; educational)',
        },
      });
      const text = await response.text();
      let body = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = null;
      }
      if (response.status === 429) {
        await pause(1000 * attempt);
        lastError = new ProviderError('Binance đang giới hạn số lần gọi. Đợi rồi thử lại.', {
          status: 429,
          code: 'RATE_LIMIT',
        });
        continue;
      }
      if (!response.ok) {
        throw new ProviderError(
          `Binance trả lỗi khi tải nến: ${(body && body.msg) || `HTTP ${response.status}`}`,
        );
      }
      if (!Array.isArray(body)) {
        throw new ProviderError('Binance trả lịch sử nến không đọc được.');
      }
      return body;
    } catch (error) {
      lastError = error;
      if (attempt === 4) break;
      await pause(400 * attempt);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError instanceof AppError
    ? lastError
    : new ProviderError('Không tải được nến từ data-api.binance.vision.');
}

function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
