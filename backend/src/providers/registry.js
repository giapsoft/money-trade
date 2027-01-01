import { unknownProviderError } from '../errors.js';
import { BinanceProvider } from './BinanceProvider.js';
import { CoinGeckoProvider } from './CoinGeckoProvider.js';

/**
 * Factory/registry for price strategies.
 * To add an exchange: implement PriceProvider, then register it here.
 * Routes and the UI keep using provider ids — they do not branch on API details.
 */
const factories = {
  coingecko: () => new CoinGeckoProvider(),
  binance: () => new BinanceProvider(),
};

const instances = new Map();

export function defaultProviderId() {
  const raw = String(process.env.PRICE_PROVIDER || 'coingecko').trim().toLowerCase();
  if (!factories[raw]) {
    throw unknownProviderError(raw);
  }
  return raw;
}

export function listProviders() {
  return Object.keys(factories).map((id) => getProvider(id).describe());
}

export function getProvider(id) {
  const key = String(id || defaultProviderId()).trim().toLowerCase();
  if (!factories[key]) {
    throw unknownProviderError(id || key);
  }
  if (!instances.has(key)) {
    instances.set(key, factories[key]());
  }
  return instances.get(key);
}

export function registeredProviderIds() {
  return Object.keys(factories);
}
