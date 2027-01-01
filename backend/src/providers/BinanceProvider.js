import { AppError, ProviderError } from '../errors.js';
import { cachedFetch } from '../cache.js';
import { findCoin, listCatalog, publicCoin, RANGES } from '../catalog.js';
import { fetchJson } from '../http.js';
import { normalizeCurrency, normalizeRange } from '../validate.js';
import { PriceProvider } from './PriceProvider.js';

const BASE_URL = 'https://data-api.binance.vision';

// Public market data; still cache briefly so the home screen does not hammer the host.
const QUOTE_TTL_MS = 20_000;
const HISTORY_TTL_MS = 60_000;

export class BinanceProvider extends PriceProvider {
  get id() {
    return 'binance';
  }

  get name() {
    return 'Binance';
  }

  get currencies() {
    return ['usd'];
  }

  describe() {
    return {
      ...super.describe(),
      priceNote:
        'Giá sàn Binance (cặp USDT, hiển thị như USD). Đây là giá trên sàn đó, không phải giá trung bình toàn thị trường.',
    };
  }

  async listCoins(query) {
    return listCatalog(query);
  }

  async getQuotes(ids, currency) {
    const vs = normalizeCurrency(currency, this.currencies);
    if (!ids.length) {
      throw new AppError('Cần ít nhất một mã đồng (ids).', { status: 400, code: 'MISSING_IDS' });
    }
    const coins = ids.map(requireCoin);
    const symbols = coins.map((coin) => coin.binanceSymbol);
    const cacheKey = `binance:quotes:${symbols.slice().sort().join(',')}`;

    const result = await cachedFetch(cacheKey, QUOTE_TTL_MS, async () => {
      const encoded = encodeURIComponent(JSON.stringify(symbols));
      const url = `${BASE_URL}/api/v3/ticker/24hr?symbols=${encoded}`;
      const body = await fetchJson(url, { providerName: this.name });
      const rows = Array.isArray(body) ? body : [body];
      if (!rows.length || !rows[0]?.symbol) {
        throw new ProviderError('Binance trả dữ liệu giá không đọc được.');
      }
      return rows;
    });

    const bySymbol = new Map(result.data.map((row) => [row.symbol, row]));
    const quotes = coins.map((coin) => {
      const row = bySymbol.get(coin.binanceSymbol);
      if (!row) {
        return { ...publicCoin(coin), price: null, change24h: null, currency: vs, missing: true };
      }
      return {
        ...publicCoin(coin),
        price: Number(row.lastPrice),
        change24h: row.priceChangePercent == null ? null : Number(row.priceChangePercent),
        currency: vs,
        lastUpdatedAt: row.closeTime ? new Date(row.closeTime).toISOString() : null,
      };
    });

    const stamps = quotes.map((q) => q.lastUpdatedAt).filter(Boolean).sort();
    return {
      provider: this.describe(),
      currency: vs,
      quotes,
      updatedAt: stamps.at(-1) || new Date(result.storedAt).toISOString(),
      cached: result.cached,
      stale: result.stale,
      warning: result.warning || null,
    };
  }

  async getHistory(id, currency, range) {
    const vs = normalizeCurrency(currency, this.currencies);
    const rangeKey = normalizeRange(range);
    const coin = requireCoin(id);
    const { binanceInterval, binanceLimit } = RANGES[rangeKey];
    const cacheKey = `binance:history:${coin.id}:${rangeKey}`;

    const result = await cachedFetch(cacheKey, HISTORY_TTL_MS, async () => {
      const url =
        `${BASE_URL}/api/v3/klines?symbol=${encodeURIComponent(coin.binanceSymbol)}` +
        `&interval=${binanceInterval}&limit=${binanceLimit}`;
      const body = await fetchJson(url, { providerName: this.name });
      if (!Array.isArray(body)) {
        throw new ProviderError('Binance trả lịch sử giá không đọc được.');
      }
      return body.map((row) => ({ t: Number(row[0]), price: Number(row[4]) }));
    });

    return {
      provider: this.describe(),
      id: coin.id,
      symbol: coin.symbol,
      name: coin.name,
      currency: vs,
      range: rangeKey,
      points: result.data,
      updatedAt: new Date(result.storedAt).toISOString(),
      cached: result.cached,
      stale: result.stale,
      warning: result.warning || null,
    };
  }
}

function requireCoin(id) {
  const coin = findCoin(id);
  if (!coin) {
    throw new AppError(`Không có đồng "${id}" trong danh sách theo dõi.`, {
      status: 404,
      code: 'UNKNOWN_COIN',
    });
  }
  return coin;
}
