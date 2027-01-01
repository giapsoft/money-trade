/**
 * Shared coin catalog. Canonical ids (btc, eth, ...) are used by the API and UI
 * so switching providers does not require rewriting routes or the frontend.
 * Each strategy maps these ids to the provider's own symbols.
 */
export const COINS = [
  { id: 'btc', symbol: 'BTC', name: 'Bitcoin', coingeckoId: 'bitcoin', binanceSymbol: 'BTCUSDT' },
  { id: 'eth', symbol: 'ETH', name: 'Ethereum', coingeckoId: 'ethereum', binanceSymbol: 'ETHUSDT' },
  { id: 'sol', symbol: 'SOL', name: 'Solana', coingeckoId: 'solana', binanceSymbol: 'SOLUSDT' },
  { id: 'bnb', symbol: 'BNB', name: 'BNB', coingeckoId: 'binancecoin', binanceSymbol: 'BNBUSDT' },
  { id: 'xrp', symbol: 'XRP', name: 'XRP', coingeckoId: 'ripple', binanceSymbol: 'XRPUSDT' },
  { id: 'ada', symbol: 'ADA', name: 'Cardano', coingeckoId: 'cardano', binanceSymbol: 'ADAUSDT' },
  { id: 'doge', symbol: 'DOGE', name: 'Dogecoin', coingeckoId: 'dogecoin', binanceSymbol: 'DOGEUSDT' },
  { id: 'avax', symbol: 'AVAX', name: 'Avalanche', coingeckoId: 'avalanche-2', binanceSymbol: 'AVAXUSDT' },
  { id: 'dot', symbol: 'DOT', name: 'Polkadot', coingeckoId: 'polkadot', binanceSymbol: 'DOTUSDT' },
  { id: 'link', symbol: 'LINK', name: 'Chainlink', coingeckoId: 'chainlink', binanceSymbol: 'LINKUSDT' },
  { id: 'ton', symbol: 'TON', name: 'Toncoin', coingeckoId: 'the-open-network', binanceSymbol: 'TONUSDT' },
  { id: 'trx', symbol: 'TRX', name: 'TRON', coingeckoId: 'tron', binanceSymbol: 'TRXUSDT' },
];

export const DEFAULT_WATCHLIST = ['btc', 'eth'];

export const RANGES = {
  '1d': { days: 1, binanceInterval: '5m', binanceLimit: 288 },
  '7d': { days: 7, binanceInterval: '1h', binanceLimit: 168 },
  '30d': { days: 30, binanceInterval: '4h', binanceLimit: 180 },
};

export function findCoin(id) {
  if (!id) return null;
  const key = String(id).trim().toLowerCase();
  return (
    COINS.find(
      (coin) =>
        coin.id === key ||
        coin.symbol.toLowerCase() === key ||
        coin.coingeckoId === key ||
        coin.binanceSymbol.toLowerCase() === key,
    ) || null
  );
}

export function listCatalog(query = '') {
  const q = String(query).trim().toLowerCase();
  const coins = q
    ? COINS.filter(
        (coin) =>
          coin.id.includes(q) ||
          coin.symbol.toLowerCase().includes(q) ||
          coin.name.toLowerCase().includes(q) ||
          coin.coingeckoId.includes(q),
      )
    : COINS;
  return coins.map(publicCoin);
}

export function publicCoin(coin) {
  return {
    id: coin.id,
    symbol: coin.symbol,
    name: coin.name,
  };
}

export function parseIds(raw) {
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}
