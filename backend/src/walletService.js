import { randomUUID } from 'node:crypto';
import { findCoin, publicCoin } from './catalog.js';
import { AppError } from './errors.js';
import { getExecutor } from './execution/registry.js';
import { roundCash, roundQty } from './execution/PaperExecutor.js';
import { getProvider } from './providers/registry.js';
import { walletStore } from './store.js';

const CURRENCIES = ['usd', 'vnd'];

export function createWalletService({ store = walletStore, resolveProvider = getProvider } = {}) {
  return {
    async createWallet({ name, currency, mode }) {
      const requestedMode = String(mode || 'paper').trim().toLowerCase();
      getExecutor(requestedMode);

      const walletName = String(name || '').trim();
      if (!walletName) {
        throw new AppError('Cần đặt tên ví.', { status: 400, code: 'MISSING_NAME' });
      }
      const vs = String(currency || '').trim().toLowerCase();
      if (!CURRENCIES.includes(vs)) {
        throw new AppError('Đơn vị ví phải là usd hoặc vnd.', {
          status: 400,
          code: 'UNSUPPORTED_CURRENCY',
        });
      }

      const wallet = {
        id: randomUUID(),
        name: walletName,
        currency: vs,
        mode: 'paper',
        cash: 0,
        holdings: {},
        createdAt: new Date().toISOString(),
      };

      await store.update((data) => {
        data.wallets.push(wallet);
      });
      return publicWallet(wallet);
    },

    async listWallets() {
      const data = await store.read();
      return data.wallets.map(publicWallet);
    },

    async getWallet(id, providerId) {
      const wallet = await requireWallet(store, id);
      return valueWallet(wallet, providerId, resolveProvider);
    },

    async deposit(id, amount) {
      const value = Number(amount);
      if (!Number.isFinite(value) || value <= 0) {
        throw new AppError('Số tiền nạp phải lớn hơn 0.', {
          status: 400,
          code: 'INVALID_AMOUNT',
        });
      }

      return store.update((data) => {
        const wallet = data.wallets.find((item) => item.id === id);
        if (!wallet) throw unknownWallet(id);
        const cashAdd = roundCash(value, wallet.currency);
        if (cashAdd <= 0) {
          throw new AppError('Số tiền nạp phải lớn hơn 0.', {
            status: 400,
            code: 'INVALID_AMOUNT',
          });
        }
        wallet.cash = roundCash(wallet.cash + cashAdd, wallet.currency);
        const tx = {
          id: randomUUID(),
          walletId: wallet.id,
          time: new Date().toISOString(),
          type: 'deposit',
          coinId: null,
          quantity: null,
          price: null,
          cashChange: cashAdd,
          provider: null,
        };
        data.transactions.push(tx);
        return { wallet: publicWallet(wallet), transaction: tx };
      });
    },

    async placeOrder(id, body = {}) {
      const walletSnapshot = await requireWallet(store, id);
      if (body.mode) getExecutor(body.mode);
      getExecutor(walletSnapshot.mode);

      const side = String(body.side || '').trim().toLowerCase();
      if (side !== 'buy' && side !== 'sell') {
        throw new AppError('Chiều lệnh phải là buy hoặc sell.', {
          status: 400,
          code: 'INVALID_SIDE',
        });
      }

      const coin = findCoin(body.coinId);
      if (!coin) {
        throw new AppError(`Không có đồng "${body.coinId || ''}".`, {
          status: 404,
          code: 'UNKNOWN_COIN',
        });
      }

      const quantity = Number(body.quantity);
      if (!Number.isFinite(quantity) || quantity <= 0) {
        throw new AppError('Số lượng coin phải lớn hơn 0.', {
          status: 400,
          code: 'INVALID_QUANTITY',
        });
      }

      const provider = resolveProvider(body.provider);
      if (!provider.currencies.includes(walletSnapshot.currency)) {
        throw new AppError(
          `${provider.name} không hỗ trợ ${walletSnapshot.currency.toUpperCase()}. Ví VND hãy dùng CoinGecko.`,
          { status: 400, code: 'UNSUPPORTED_CURRENCY' },
        );
      }

      let quotesPayload;
      try {
        quotesPayload = await provider.getQuotes([coin.id], walletSnapshot.currency);
      } catch (error) {
        throw new AppError(
          error.message || 'Không lấy được giá để khớp lệnh giấy. Lệnh bị từ chối.',
          { status: error.status || 502, code: error.code || 'QUOTE_FAILED' },
        );
      }

      const quote = quotesPayload?.quotes?.find((row) => row.id === coin.id);
      if (!quote || quote.price == null || !Number.isFinite(Number(quote.price))) {
        throw new AppError('Không lấy được giá hiện tại. Lệnh bị từ chối, không tự bịa giá.', {
          status: 502,
          code: 'QUOTE_FAILED',
        });
      }

      const fillPrice = Number(quote.price);
      const executor = getExecutor(walletSnapshot.mode);

      return store.update(async (data) => {
        const wallet = data.wallets.find((item) => item.id === id);
        if (!wallet) throw unknownWallet(id);
        const fill = await executor.execute({
          wallet,
          side,
          coin,
          quantity: roundQty(quantity),
          price: fillPrice,
          providerId: provider.id,
          currency: wallet.currency,
        });
        const tx = {
          id: randomUUID(),
          walletId: wallet.id,
          time: new Date().toISOString(),
          type: fill.side,
          coinId: fill.coinId,
          quantity: fill.quantity,
          price: fill.price,
          cashChange: fill.cashChange,
          provider: fill.provider,
        };
        data.transactions.push(tx);
        return {
          fill: {
            ...fill,
            symbol: coin.symbol,
            currency: wallet.currency,
            mode: wallet.mode,
          },
          wallet: publicWallet(wallet),
          transaction: tx,
        };
      });
    },

    async listTransactions(id) {
      await requireWallet(store, id);
      const data = await store.read();
      return data.transactions
        .filter((tx) => tx.walletId === id)
        .slice()
        .sort((a, b) => String(b.time).localeCompare(String(a.time)));
    },
  };
}

export const walletService = createWalletService();

async function requireWallet(store, id) {
  const data = await store.read();
  const wallet = data.wallets.find((item) => item.id === id);
  if (!wallet) throw unknownWallet(id);
  return wallet;
}

function unknownWallet(id) {
  return new AppError(`Không tìm thấy ví "${id}".`, { status: 404, code: 'UNKNOWN_WALLET' });
}

function publicWallet(wallet) {
  return {
    id: wallet.id,
    name: wallet.name,
    currency: wallet.currency,
    mode: wallet.mode,
    cash: wallet.cash,
    createdAt: wallet.createdAt,
  };
}

async function valueWallet(wallet, providerId, resolveProvider) {
  const holdingsEntries = Object.entries(wallet.holdings || {}).filter(([, qty]) => qty > 0);
  const base = {
    ...publicWallet(wallet),
    holdings: holdingsEntries.map(([coinId, quantity]) => {
      const coin = findCoin(coinId);
      return {
        ...(coin ? publicCoin(coin) : { id: coinId, symbol: coinId.toUpperCase(), name: coinId }),
        coinId,
        quantity,
        price: null,
        value: null,
      };
    }),
    holdingsValue: null,
    equity: null,
    valuationProvider: null,
    valuationWarning: null,
  };

  if (!holdingsEntries.length) {
    return {
      ...base,
      holdingsValue: 0,
      equity: wallet.cash,
    };
  }

  try {
    const provider = resolveProvider(providerId);
    if (!provider.currencies.includes(wallet.currency)) {
      return {
        ...base,
        valuationWarning: `${provider.name} không hỗ trợ ${wallet.currency.toUpperCase()}. Chọn CoinGecko để định giá ví này.`,
      };
    }
    const payload = await provider.getQuotes(
      holdingsEntries.map(([coinId]) => coinId),
      wallet.currency,
    );
    const byId = new Map((payload.quotes || []).map((row) => [row.id, row]));
    let holdingsValue = 0;
    let complete = true;
    const holdings = base.holdings.map((row) => {
      const price = byId.get(row.coinId)?.price;
      if (price == null) {
        complete = false;
        return row;
      }
      const value = roundCash(row.quantity * Number(price), wallet.currency);
      holdingsValue += value;
      return { ...row, price: Number(price), value };
    });
    holdingsValue = roundCash(holdingsValue, wallet.currency);
    return {
      ...base,
      holdings,
      holdingsValue: complete ? holdingsValue : null,
      equity: complete ? roundCash(wallet.cash + holdingsValue, wallet.currency) : null,
      valuationProvider: provider.describe(),
      valuationWarning: complete ? payload.warning || null : 'Một số coin chưa có giá.',
    };
  } catch (error) {
    return {
      ...base,
      valuationWarning: error.message || 'Chưa định giá được holdings.',
    };
  }
}
