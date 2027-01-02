import { AppError } from '../errors.js';
import { OrderExecutor } from './OrderExecutor.js';

/** Demo assumption only — not a quote from a licensed Vietnamese venue. */
export const DEMO_FEE_RATE = 0.001;

/**
 * Paper fill at a caller-supplied price. No order book, no exchange call.
 * Fee is DEMO_FEE_RATE of notional on both buys and sells.
 */
export class PaperExecutor extends OrderExecutor {
  get mode() {
    return 'paper';
  }

  execute({ wallet, side, quantity, price, coinId = 'btc' }) {
    const fillPrice = Number(price);
    if (!Number.isFinite(fillPrice) || fillPrice <= 0) {
      throw new AppError('Không có giá khớp hợp lệ. Lệnh bị từ chối.', {
        status: 502,
        code: 'NO_FILL_PRICE',
      });
    }

    const qty = roundQty(quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new AppError('Số lượng lệnh phải lớn hơn 0.', {
        status: 400,
        code: 'INVALID_QUANTITY',
      });
    }

    const notional = roundCash(qty * fillPrice);
    const fee = roundCash(notional * DEMO_FEE_RATE);
    const holdings = { ...(wallet.holdings || {}) };
    const held = roundQty(holdings[coinId] || 0);

    if (side === 'buy') {
      const cost = roundCash(notional + fee);
      if (wallet.cash + 1e-12 < cost) {
        throw new AppError(
          `Không đủ tiền ảo. Cần ${cost} USDT, hiện có ${wallet.cash}.`,
          { status: 400, code: 'INSUFFICIENT_CASH' },
        );
      }
      wallet.cash = roundCash(wallet.cash - cost);
      holdings[coinId] = roundQty(held + qty);
    } else if (side === 'sell') {
      if (held + 1e-12 < qty) {
        throw new AppError(
          `Không đủ BTC giấy. Đang giữ ${held}, muốn bán ${qty}.`,
          { status: 400, code: 'INSUFFICIENT_HOLDINGS' },
        );
      }
      wallet.cash = roundCash(wallet.cash + notional - fee);
      const left = roundQty(held - qty);
      if (left <= 0) delete holdings[coinId];
      else holdings[coinId] = left;
    } else {
      throw new AppError('Chiều lệnh phải là buy hoặc sell.', {
        status: 400,
        code: 'INVALID_SIDE',
      });
    }

    wallet.holdings = holdings;
    wallet.feesPaid = roundCash((wallet.feesPaid || 0) + fee);

    return {
      side,
      coinId,
      quantity: qty,
      price: fillPrice,
      notional,
      fee,
      cash: wallet.cash,
      holdings: { ...wallet.holdings },
    };
  }
}

export function roundQty(value) {
  return Math.round(Number(value) * 1e8) / 1e8;
}

export function roundCash(value) {
  return Math.round(Number(value) * 1e8) / 1e8;
}

/** All-in buy size so notional + fee fits in virtual cash. */
export function buyAllQuantity(cash, price, feeRate = DEMO_FEE_RATE) {
  const fillPrice = Number(price);
  const available = Number(cash);
  if (!Number.isFinite(fillPrice) || fillPrice <= 0 || available <= 0) return 0;
  const notional = available / (1 + feeRate);
  return roundQty(notional / fillPrice);
}
