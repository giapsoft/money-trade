import { AppError } from '../errors.js';
import { OrderExecutor } from './OrderExecutor.js';

/** Demo assumption only — not a quote from a licensed Vietnamese venue. */
export const DEMO_FEE_RATE = 0.001;

/**
 * Paper fills only. No order book, no exchange call.
 * Spot wallet orders use the live quote and the wallet currency.
 * Replay fills use a caller-supplied price and the demo fee.
 */
export class PaperExecutor extends OrderExecutor {
  get mode() {
    return 'paper';
  }

  execute(order) {
    if (order?.coin && order?.currency) return executeSpot(order);
    return executeReplay(order);
  }
}

function executeSpot({ wallet, side, coin, quantity, price, providerId, currency }) {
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

function executeReplay({ wallet, side, quantity, price, coinId = 'btc' }) {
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

export function roundQty(value) {
  return Math.round(Number(value) * 1e8) / 1e8;
}

export function roundCash(value, currency) {
  const amount = Number(value);
  if (currency === 'vnd') return Math.round(amount);
  if (currency === 'usd') return Math.round(amount * 100) / 100;
  return Math.round(amount * 1e8) / 1e8;
}

/** Replay buy cost using the same rounding rules as executeReplay. */
export function replayBuyCost(quantity, price, feeRate = DEMO_FEE_RATE) {
  const qty = roundQty(quantity);
  const fillPrice = Number(price);
  if (!Number.isFinite(fillPrice) || fillPrice <= 0 || !Number.isFinite(qty) || qty <= 0) return 0;
  const notional = roundCash(qty * fillPrice);
  const fee = roundCash(notional * feeRate);
  return roundCash(notional + fee);
}

/**
 * All-in buy size so rounded notional + fee never exceeds virtual cash.
 * Steps quantity down when per-field rounding would overshoot available cash.
 */
export function buyAllQuantity(cash, price, feeRate = DEMO_FEE_RATE) {
  const fillPrice = Number(price);
  const available = Number(cash);
  if (!Number.isFinite(fillPrice) || fillPrice <= 0 || available <= 0) return 0;
  let qty = roundQty(available / (1 + feeRate) / fillPrice);
  const step = 1e-8;
  while (qty > 0 && replayBuyCost(qty, fillPrice, feeRate) > available + 1e-12) {
    qty = roundQty(qty - step);
  }
  return qty > 0 && replayBuyCost(qty, fillPrice, feeRate) <= available + 1e-12 ? qty : 0;
}
