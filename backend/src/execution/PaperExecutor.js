import { AppError } from '../errors.js';
import { OrderExecutor } from './OrderExecutor.js';

/**
 * Immediate paper fill at the quoted price. No order book, no exchange call.
 */
export class PaperExecutor extends OrderExecutor {
  get mode() {
    return 'paper';
  }

  async execute({ wallet, side, coin, quantity, price, providerId, currency }) {
    const qty = roundQty(quantity);
    const fillPrice = Number(price);
    if (!Number.isFinite(fillPrice) || fillPrice <= 0) {
      throw new AppError('Không có giá khớp hợp lệ. Lệnh bị từ chối.', {
        status: 502,
        code: 'NO_FILL_PRICE',
      });
    }

    const notional = roundCash(qty * fillPrice, currency);
    const holdings = { ...(wallet.holdings || {}) };
    const held = roundQty(holdings[coin.id] || 0);

    if (side === 'buy') {
      if (wallet.cash + 1e-9 < notional) {
        throw new AppError(
          `Không đủ tiền mặt. Cần ${notional} ${currency.toUpperCase()}, hiện có ${wallet.cash}.`,
          { status: 400, code: 'INSUFFICIENT_CASH' },
        );
      }
      wallet.cash = roundCash(wallet.cash - notional, currency);
      holdings[coin.id] = roundQty(held + qty);
    } else if (side === 'sell') {
      if (held + 1e-12 < qty) {
        throw new AppError(
          `Không đủ ${coin.symbol}. Đang giữ ${held}, muốn bán ${qty}.`,
          { status: 400, code: 'INSUFFICIENT_HOLDINGS' },
        );
      }
      wallet.cash = roundCash(wallet.cash + notional, currency);
      const left = roundQty(held - qty);
      if (left <= 0) delete holdings[coin.id];
      else holdings[coin.id] = left;
    } else {
      throw new AppError('Chiều lệnh phải là buy hoặc sell.', {
        status: 400,
        code: 'INVALID_SIDE',
      });
    }

    wallet.holdings = holdings;
    return {
      side,
      coinId: coin.id,
      quantity: qty,
      price: fillPrice,
      cashChange: side === 'buy' ? -notional : notional,
      provider: providerId,
    };
  }
}

export function roundQty(value) {
  return Math.round(Number(value) * 1e8) / 1e8;
}

export function roundCash(value, currency) {
  const amount = Number(value);
  if (currency === 'vnd') return Math.round(amount);
  return Math.round(amount * 100) / 100;
}
