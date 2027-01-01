import { AppError, ProviderError } from '../errors.js';
import { cachedFetch } from '../cache.js';
import { findCoin, listCatalog, publicCoin, RANGES } from '../catalog.js';
import { fetchJson } from '../http.js';
import { normalizeCurrency, normalizeRange } from '../validate.js';
import { PriceProvider } from './PriceProvider.js';

const BASE_URL = 'https://api.coingecko.com/api/v3';

// Keyless CoinGecko is ~5 calls/min and shared by IP. Refresh slowly and reuse.
const QUOTE_TTL_MS = 90_000;
const HISTORY_TTL_MS = 5 * 60_000;

export class CoinGeckoProvider extends PriceProvider {
  get id() {
    return 'coingecko';
  }

  get name() {
    return 'CoinGecko';
  }

  get currencies() {
    return ['usd', 'vnd'];
  }

  describe() {
    return {
      ...super.describe(),
      attribution: 'Dữ liệu giá do CoinGecko cung cấp',
      attributionUrl: 'https://www.coingecko.com',
      priceNote: 'Giá trung bình thị trường từ CoinGecko, dùng cho theo dõi cá nhân.',
    };
  }

  async listCoins(query) {
    return listCatalog(query);
  }

  async getQuotes(ids, currency) {
    const vs = normalizeCurrency(currency, this.currencies);
    const coins = resolveCoins(ids);
    const geckoIds = coins.map((coin) => coin.coingeckoId).join(',');
    const cacheKey = `coingecko:quotes:${coins.map((c) => c.id).sort().join(',')}`;

    const result = await cachedFetch(cacheKey, QUOTE_TTL_MS, async () => {
      const url =
        `${BASE_URL}/simple/price?ids=${encodeURIComponent(geckoIds)}` +
        `&vs_currencies=usd,vnd&include_24hr_change=true&include_last_updated_at=true`;
      const body = await fetchJson(url, { providerName: this.name });
      if (!body || typeof body !== 'object') {
        throw new ProviderError('CoinGecko trả dữ liệu giá không đọc được.');
      }
      return body;
    });

    const quotes = coins.map((coin) => {
      const row = result.data[coin.coingeckoId];
      if (!row || row[vs] == null) {
        return {
          ...publicCoin(coin),
          price: null,
          change24h: null,
          currency: vs,
          missing: true,
        };
      }
      return {
        ...publicCoin(coin),
        price: Number(row[vs]),
        change24h: row[`${vs}_24h_change`] == null ? null : Number(row[`${vs}_24h_change`]),
        currency: vs,
        lastUpdatedAt: row.last_updated_at ? new Date(row.last_updated_at * 1000).toISOString() : null,
      };
    });

    const stamps = quotes.map((q) => q.lastUpdatedAt).filter(Boolean).sort();
    return wrapResult(this, {
      currency: vs,
      quotes,
      updatedAt: stamps.at(-1) || new Date(result.storedAt).toISOString(),
      cached: result.cached,
      stale: result.stale,
      warning: result.warning || null,
    });
  }

  async getHistory(id, currency, range) {
    const vs = normalizeCurrency(currency, this.currencies);
    const rangeKey = normalizeRange(range);
    const coin = requireCoin(id);
    const cacheKey = `coingecko:history:${coin.id}:${vs}:${rangeKey}`;

    const result = await cachedFetch(cacheKey, HISTORY_TTL_MS, async () => {
      const url =
        `${BASE_URL}/coins/${encodeURIComponent(coin.coingeckoId)}/market_chart` +
        `?vs_currency=${encodeURIComponent(vs)}&days=${RANGES[rangeKey].days}`;
      const body = await fetchJson(url, { providerName: this.name });
      if (!Array.isArray(body?.prices)) {
        throw new ProviderError('CoinGecko trả lịch sử giá không đọc được.');
      }
      return body.prices.map(([t, price]) => ({ t: Number(t), price: Number(price) }));
    });

    return wrapResult(this, {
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
    });
  }
}

function wrapResult(provider, payload) {
  return {
    provider: provider.describe(),
    ...payload,
  };
}

function resolveCoins(ids) {
  if (!ids.length) {
    throw new AppError('Cần ít nhất một mã đồng (ids).', { status: 400, code: 'MISSING_IDS' });
  }
  return ids.map(requireCoin);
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
