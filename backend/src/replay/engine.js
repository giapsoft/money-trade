import { AppError } from '../errors.js';
import { getStrategy } from '../agents/registry.js';
import { DEMO_FEE_RATE, buyAllQuantity, roundCash, roundQty } from '../execution/PaperExecutor.js';
import { getExecutor } from '../execution/registry.js';
import { VisibleCandles } from './candles.js';

export const STARTING_CASH = 10_000;
const BAND_LOW = 0.05;
const BAND_HIGH = 0.1;

/**
 * Simulated clock: after the agent decides, fill on the next candle open
 * (if any) and advance immediately. No real 5-minute wait. No lookahead.
 */
export async function runMonthReplay({
  historyCandles = [],
  monthCandles,
  month,
  coin = 'btc',
  strategyId = 'ma-cross',
  strategy = null,
  strategyOptions = {},
  executionMode = 'paper',
  startingCash = STARTING_CASH,
  priorLessons = [],
  onProgress,
} = {}) {
  if (!Array.isArray(monthCandles) || monthCandles.length === 0) {
    throw new AppError('Tháng xem lại không có nến.', { status: 400, code: 'EMPTY_MONTH' });
  }

  const executor = getExecutor(executionMode);
  const agent = strategy || getStrategy(strategyId, { month, ...strategyOptions });
  agent.warmup(historyCandles, { priorLessons });
  const visibleLessons = Array.isArray(priorLessons) ? priorLessons : [];

  const wallet = {
    cash: startingCash,
    holdings: {},
    feesPaid: 0,
    mode: executor.mode,
  };

  const visible = new VisibleCandles(historyCandles);
  const fills = [];
  const rejections = [];
  let pending = null;
  let peakEquity = startingCash;
  let maxDrawdown = 0;
  let markedToLastClose = false;

  const snapshot = () => publicWallet(wallet, visible.last()?.close ?? 0, coin);

  for (let i = 0; i < monthCandles.length; i += 1) {
    const candle = monthCandles[i];

    if (pending) {
      const fillResult = tryFill({
        executor,
        wallet,
        pending,
        price: candle.open,
        coin,
        decisionTime: pending.decisionTime,
        fillTime: candle.t,
      });
      if (fillResult.fill) fills.push(fillResult.fill);
      if (fillResult.rejection) rejections.push(fillResult.rejection);
      pending = null;
    }

    visible.reveal(candle);
    if (visible.maxTime() > candle.t) {
      throw new AppError('Đồng hồ mô phỏng lộ nến tương lai.', {
        status: 500,
        code: 'LOOKAHEAD',
      });
    }

    const mark = snapshot();
    peakEquity = Math.max(peakEquity, mark.equity);
    if (peakEquity > 0) {
      maxDrawdown = Math.max(maxDrawdown, (peakEquity - mark.equity) / peakEquity);
    }

    const decision = normalizeDecision(
      await agent.decide({
        now: candle.t,
        candle,
        candles: visible,
        wallet: mark,
        coin,
        priorLessons: visibleLessons,
      }),
    );

    const isLast = i === monthCandles.length - 1;
    if (isLast) {
      if (decision.action === 'buy' || decision.action === 'sell') {
        rejections.push({
          action: decision.action,
          reason: 'Không còn nến kế tiếp để khớp. Không mở vị thế mới ở cuối tháng.',
          time: candle.t,
        });
      }
      markedToLastClose = Number(wallet.holdings[coin] || 0) > 0;
    } else if (decision.action === 'buy' || decision.action === 'sell') {
      pending = { ...decision, decisionTime: candle.t, decisionClose: candle.close };
    }

    if (onProgress && (i === 0 || i === monthCandles.length - 1 || i % 40 === 0)) {
      onProgress({
        index: i + 1,
        total: monthCandles.length,
        time: candle.t,
        cash: wallet.cash,
        holdings: roundQty(wallet.holdings[coin] || 0),
        equity: mark.equity,
        action: decision.action,
      });
    }
  }

  const lastClose = monthCandles.at(-1).close;
  const end = publicWallet(wallet, lastClose, coin);
  const startEquity = startingCash;
  const pnl = roundCash(end.equity - startEquity);
  const pnlPct = startEquity ? pnl / startEquity : 0;

  return {
    month,
    coin,
    candleCount: monthCandles.length,
    startEquity,
    endEquity: end.equity,
    pnl,
    pnlPct,
    feesPaid: roundCash(wallet.feesPaid),
    fillCount: fills.length,
    maxDrawdown,
    inTargetBand: pnlPct >= BAND_LOW && pnlPct <= BAND_HIGH,
    band: { low: BAND_LOW, high: BAND_HIGH },
    cash: wallet.cash,
    holdings: roundQty(wallet.holdings[coin] || 0),
    lastClose,
    markedToLastClose,
    fills,
    rejections,
    strategy: { id: agent.id, name: agent.name },
    executionMode: executor.mode,
    startingCash,
    virtual: true,
    priorLessonMonths: visibleLessons.map((lesson) => lesson.month),
  };
}

export function tryFill({ executor, wallet, pending, price, coin, decisionTime, fillTime }) {
  try {
    const sized = hasExplicitSize(pending);
    let quantity = 0;
    if (pending.action === 'buy') {
      if (!sized && Number(wallet.holdings[coin] || 0) > 0) {
        throw new AppError(
          `Ví giấy đang giữ ${String(coin || 'btc').toUpperCase()}. Trường mẫu chỉ mua khi ví trống.`,
          {
            status: 400,
            code: 'ALREADY_LONG',
          },
        );
      }
      quantity = sized ? quantityForBuy(pending, wallet, price) : buyAllQuantity(wallet.cash, price);
    } else {
      quantity = sized
        ? quantityForSell(pending, wallet, price, coin)
        : roundQty(wallet.holdings[coin] || 0);
    }
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new AppError(
        pending.action === 'buy'
          ? 'Số tiền mua không hợp lệ hoặc không đủ để mua. Lệnh bị từ chối.'
          : 'Số lượng bán không hợp lệ hoặc ví không còn coin. Lệnh bị từ chối.',
        { status: 400, code: 'INVALID_SIZE' },
      );
    }
    assertWalletLimits({
      wallet,
      side: pending.action,
      quantity,
      price,
      coin,
      limits: pending.limits,
    });
    const fill = executor.execute({
      wallet,
      side: pending.action,
      quantity,
      price,
      coinId: coin,
    });
    return {
      fill: {
        ...fill,
        decisionTime,
        fillTime,
        decisionClose: pending.decisionClose,
      },
    };
  } catch (error) {
    return {
      rejection: {
        action: pending.action,
        reason: error.message,
        time: fillTime,
        code: error.code || 'FILL_REJECTED',
        limitBlocked: error.code === 'MAX_NOTIONAL' || error.code === 'MAX_EQUITY_SHARE',
      },
    };
  }
}

/**
 * Optional paper limits. Null/undefined means no extra cap.
 * Existing month replay does not pass limits, so buy-all behavior stays.
 */
export function assertWalletLimits({ wallet, side, quantity, price, coin, limits } = {}) {
  if (!limits) return;
  const fillPrice = Number(price);
  const qty = Number(quantity);
  if (!Number.isFinite(fillPrice) || fillPrice <= 0 || !Number.isFinite(qty) || qty <= 0) return;

  const notional = roundCash(qty * fillPrice);
  const maxNotional = limits.maxNotional;
  if (maxNotional != null && Number.isFinite(Number(maxNotional)) && notional - Number(maxNotional) > 1e-8) {
    throw new AppError(
      `Giới hạn số tiền mỗi lệnh: lệnh ${notional} USDT vượt mức ${maxNotional} USDT. Lệnh bị từ chối.`,
      { status: 400, code: 'MAX_NOTIONAL' },
    );
  }

  if (side !== 'buy') return;
  const maxShare = limits.maxEquityShare;
  if (maxShare == null || !Number.isFinite(Number(maxShare))) return;

  const fee = roundCash(notional * DEMO_FEE_RATE);
  const held = roundQty(wallet.holdings?.[coin] || 0);
  const nextQty = roundQty(held + qty);
  const nextCash = roundCash(Number(wallet.cash || 0) - notional - fee);
  const equity = nextCash + nextQty * fillPrice;
  const share = equity > 0 ? (nextQty * fillPrice) / equity : 1;
  if (share - Number(maxShare) > 1e-8) {
    throw new AppError(
      `Giới hạn tỷ trọng đồng: sau lệnh, đồng chiếm ${(share * 100).toFixed(1)}% tài sản, vượt mức ${(Number(maxShare) * 100).toFixed(1)}%. Lệnh bị từ chối.`,
      { status: 400, code: 'MAX_EQUITY_SHARE' },
    );
  }
}

export function publicWallet(wallet, markPrice, coin) {
  const qty = roundQty(wallet.holdings[coin] || 0);
  const equity = roundCash(wallet.cash + qty * Number(markPrice || 0));
  return {
    cash: wallet.cash,
    holdings: { [coin]: qty },
    feesPaid: wallet.feesPaid,
    equity,
    mode: wallet.mode,
  };
}

export function normalizeDecision(decision) {
  const action = String(decision?.action || 'hold').toLowerCase();
  const extra = {
    modelDecided: decision?.modelDecided,
    modelReply: decision?.modelReply || decision?.raw || null,
    unreachable: Boolean(decision?.unreachable),
    source: decision?.source || null,
    amount: finiteOrNull(decision?.amount),
    quantity: finiteOrNull(decision?.quantity),
    amountAll: Boolean(decision?.amountAll),
    shown: decision?.shown || null,
  };
  if (action === 'buy' || action === 'sell' || action === 'hold') {
    return { action, reason: decision?.reason || '', ...extra };
  }
  return { action: 'hold', reason: 'Hành động không hợp lệ, giữ nguyên.', ...extra };
}

function hasExplicitSize(pending) {
  return Boolean(
    pending?.amountAll ||
      pending?.amount != null ||
      pending?.quantity != null ||
      pending?.sized === true,
  );
}

function quantityForBuy(pending, wallet, price) {
  const fillPrice = Number(price);
  if (pending.amountAll) return buyAllQuantity(wallet.cash, fillPrice);
  if (pending.quantity != null) {
    const qty = roundQty(pending.quantity);
    const maxQty = buyAllQuantity(wallet.cash, fillPrice);
    return qty > maxQty ? maxQty : qty;
  }
  const money = Number(pending.amount);
  if (!Number.isFinite(money) || money <= 0 || !Number.isFinite(fillPrice) || fillPrice <= 0) return 0;
  const budget = Math.min(money, Number(wallet.cash) || 0);
  return buyAllQuantity(budget, fillPrice);
}

function quantityForSell(pending, wallet, price, coin) {
  const held = roundQty(wallet.holdings[coin] || 0);
  if (pending.amountAll) return held;
  if (pending.quantity != null) {
    const qty = roundQty(pending.quantity);
    return qty > held ? held : qty;
  }
  const money = Number(pending.amount);
  const fillPrice = Number(price);
  if (!Number.isFinite(money) || money <= 0 || !Number.isFinite(fillPrice) || fillPrice <= 0) return 0;
  const qty = roundQty(money / fillPrice);
  return qty > held ? held : qty;
}

function finiteOrNull(value) {
  if (value == null || value === '') return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}
