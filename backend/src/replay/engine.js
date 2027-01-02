import { AppError } from '../errors.js';
import { getStrategy } from '../agents/registry.js';
import { buyAllQuantity, roundCash, roundQty } from '../execution/PaperExecutor.js';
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

function tryFill({ executor, wallet, pending, price, coin, decisionTime, fillTime }) {
  try {
    let quantity = 0;
    if (pending.action === 'buy') {
      if (Number(wallet.holdings[coin] || 0) > 0) {
        throw new AppError('Ví giấy đang giữ BTC. Trường mẫu chỉ mua khi ví trống.', {
          status: 400,
          code: 'ALREADY_LONG',
        });
      }
      quantity = buyAllQuantity(wallet.cash, price);
    } else {
      quantity = roundQty(wallet.holdings[coin] || 0);
    }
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
      },
    };
  }
}

function publicWallet(wallet, markPrice, coin) {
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

function normalizeDecision(decision) {
  const action = String(decision?.action || 'hold').toLowerCase();
  if (action === 'buy' || action === 'sell' || action === 'hold') {
    return { action, reason: decision?.reason || '' };
  }
  return { action: 'hold', reason: 'Hành động không hợp lệ, giữ nguyên.' };
}
