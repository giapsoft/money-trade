import { AppError } from '../errors.js';
import { getStrategy } from '../agents/registry.js';
import { getExecutor } from '../execution/registry.js';
import { roundQty } from '../execution/PaperExecutor.js';
import { appendFactualRunExperience, listVisibleLessons } from '../ai/memory.js';
import { rewriteAgentExperience } from '../ai/experience.js';
import { formatRateContext, rateContextForCandle } from './rates.js';
import { VisibleCandles } from '../replay/candles.js';
import {
  normalizeDecision,
  publicWallet,
  tryFill,
} from '../replay/engine.js';
import { formatReplayReport } from '../replay/report.js';
import { loadCandleFile } from '../replay/store.js';
import { selectReplayMonth } from '../replay/split.js';
import { DATA_DIR } from '../replay/store.js';
import { getAgent } from './agents.js';
import { getWallet, resetWalletForRun, saveWalletState } from './wallets.js';
import { newRunId, recoverInterruptedRuns, saveRun } from './runs.js';

export const WATCH_STEP_MS = 80;
export const FAST_STEP_MS = 1;

/**
 * Visible paper replay. Yields between candles so pause and stop can land.
 * Paper only. Live execution is rejected by getExecutor.
 */
export function createConsoleRuntime(options = {}) {
  return new ConsoleRuntime(options);
}

class ConsoleRuntime {
  constructor({
    baseDir = DATA_DIR,
    memoryBaseDir,
    loadHistory = defaultLoadHistory,
    checkAi,
    generate,
    fetchImpl,
    env,
    writeLesson = true,
  } = {}) {
    this.baseDir = baseDir;
    this.memoryBaseDir = memoryBaseDir || baseDir;
    this.loadHistory = loadHistory;
    this.checkAi = checkAi;
    this.generate = generate;
    this.fetchImpl = fetchImpl;
    this.env = env;
    this.writeLesson = writeLesson;
    this.run = idleRun();
    this.loopPromise = null;
    recoverInterruptedRuns({ baseDir: this.baseDir });
  }

  snapshot() {
    return publicRun(this.run);
  }

  start({
    agentId,
    walletId,
    speed = 'watch',
    executionMode = 'paper',
    candles,
    historyCandles,
    strategy,
    month,
    coin,
    wallet,
    agent,
  } = {}) {
    getExecutor(executionMode);
    if (this.run.status === 'running' || this.run.status === 'paused') {
      throw new AppError('Đang có lần chạy. Dừng hoặc đợi xong rồi chạy lại.', {
        status: 409,
        code: 'CONSOLE_BUSY',
      });
    }

    const resolvedAgent = agent || (agentId ? getAgent(agentId, { baseDir: this.baseDir }) : null);
    if (!resolvedAgent && !strategy) {
      throw new AppError('Cần chọn agent để chạy.', { status: 400, code: 'AGENT_REQUIRED' });
    }

    const requireRunFields = !candles && !wallet;
    const resolvedWalletId = String(walletId || wallet?.id || '').trim() || null;
    const resolvedCoin = String(coin || '').trim().toLowerCase() || (candles ? 'btc' : '');
    const resolvedMonth = month || null;
    if (requireRunFields) {
      if (!resolvedWalletId) {
        throw new AppError('Cần chọn ví giấy để chạy.', { status: 400, code: 'WALLET_REQUIRED' });
      }
      if (!resolvedCoin) {
        throw new AppError('Cần chọn đồng để chạy.', { status: 400, code: 'COIN_REQUIRED' });
      }
      if (!resolvedMonth) {
        throw new AppError('Cần chọn tháng để chạy.', { status: 400, code: 'MONTH_REQUIRED' });
      }
    }

    const loaded = candles
      ? {
          history: historyCandles || [],
          monthCandles: candles,
          month: resolvedMonth || 'test',
        }
      : this.loadHistory({
          coin: resolvedCoin,
          month: resolvedMonth,
          baseDir: this.baseDir,
        });

    if (!loaded.monthCandles?.length) {
      throw new AppError('Không có nến để chạy.', { status: 400, code: 'EMPTY_MONTH' });
    }

    const storedWallet = wallet
      || (resolvedWalletId ? resetWalletForRun(resolvedWalletId, { baseDir: this.baseDir }) : null);
    const walletName = storedWallet?.name
      || (resolvedWalletId ? getWalletSafe(resolvedWalletId, this.baseDir)?.name : null)
      || null;
    const startingCash = Number(storedWallet?.startingCash ?? storedWallet?.cash ?? 10_000);
    const limits = {
      maxNotional: storedWallet?.maxNotional ?? null,
      maxEquityShare: storedWallet?.maxEquityShare ?? null,
    };

    const priorLessons = resolvedAgent
      ? listVisibleLessons(resolvedAgent.id, loaded.month, { baseDir: this.memoryBaseDir })
      : [];

    const player =
      strategy ||
      getStrategy('local-ai', {
        month: loaded.month,
        prompt: resolvedAgent.prompt,
        agentId: resolvedAgent.id,
        decideEvery: 'candle',
        memoryBaseDir: this.memoryBaseDir,
        generate: this.generate,
        checkAi: this.checkAi,
        fetchImpl: this.fetchImpl,
        env: this.env,
      });
    player.warmup(loaded.history, { priorLessons });

    this.run = {
      id: newRunId(),
      status: 'running',
      pauseRequested: false,
      stopRequested: false,
      startedAt: Date.now(),
      finishedAt: null,
      speed: speed === 'fast' ? 'fast' : 'watch',
      stepDelayMs: speed === 'fast' ? FAST_STEP_MS : WATCH_STEP_MS,
      agent: resolvedAgent
        ? {
            id: resolvedAgent.id,
            name: resolvedAgent.name,
            prompt: resolvedAgent.prompt || '',
            decideEvery: 'candle',
            consoleAgent: true,
          }
        : { id: player.id, name: player.name, decideEvery: 'candle' },
      walletId: storedWallet?.id || resolvedWalletId,
      walletName,
      coin: resolvedCoin,
      month: loaded.month,
      executionMode: 'paper',
      limits,
      historyCandles: loaded.history,
      monthCandles: loaded.monthCandles,
      visible: new VisibleCandles(loaded.history),
      player,
      priorLessons,
      wallet: {
        cash: startingCash,
        holdings: {},
        feesPaid: 0,
        mode: 'paper',
      },
      index: 0,
      total: loaded.monthCandles.length,
      time: null,
      price: null,
      decision: null,
      pending: null,
      lastFill: null,
      lastRejection: null,
      lastHold: null,
      limitBlocked: false,
      fills: [],
      rejections: [],
      events: [],
      holdCount: 0,
      hadManual: false,
      play: [],
      lastShown: null,
      manualDecision: null,
      currentCandle: null,
      awaitingDecision: false,
      error: null,
      result: null,
      peakEquity: startingCash,
      startEquity: startingCash,
      maxDrawdown: 0,
      virtual: true,
    };

    pushEvent(this.run, {
      type: 'start',
      message: `Bắt đầu chạy giấy ${this.run.agent.name} trên ${resolvedCoin.toUpperCase()} tháng ${loaded.month}.`,
    });
    persistRun(this.run, this.baseDir);

    this.loopPromise = this.loop().catch((error) => {
      this.run.status = 'error';
      this.run.finishedAt = Date.now();
      this.run.error = error.message || 'Lần chạy gặp lỗi.';
      persistRun(this.run, this.baseDir);
    });

    return this.snapshot();
  }

  pause() {
    if (this.run.status !== 'running' && this.run.status !== 'paused') {
      throw new AppError('Không có lần chạy để tạm dừng.', { status: 409, code: 'NOT_RUNNING' });
    }
    this.run.pauseRequested = true;
    if (this.run.status === 'running') {
      pushEvent(this.run, { type: 'pause', message: 'Yêu cầu tạm dừng. Máy sẽ dừng trước quyết định kế tiếp.' });
    }
    return this.snapshot();
  }

  resume() {
    if (this.run.status !== 'paused' && !(this.run.status === 'running' && this.run.pauseRequested)) {
      throw new AppError('Lần chạy không đang tạm dừng.', { status: 409, code: 'NOT_PAUSED' });
    }
    this.run.pauseRequested = false;
    this.run.status = 'running';
    pushEvent(this.run, { type: 'resume', message: 'Tiếp tục chạy.' });
    return this.snapshot();
  }

  stop() {
    if (this.run.status !== 'running' && this.run.status !== 'paused') {
      throw new AppError('Không có lần chạy để dừng.', { status: 409, code: 'NOT_RUNNING' });
    }
    this.run.stopRequested = true;
    this.run.pauseRequested = false;
    pushEvent(this.run, { type: 'stop', message: 'Yêu cầu dừng. Lần chạy sẽ kết thúc với kết quả dở dang.' });
    return this.snapshot();
  }

  manual(action, size = {}) {
    if (this.run.status !== 'paused') {
      throw new AppError('Chỉ chọn tay khi lần chạy đang tạm dừng.', {
        status: 409,
        code: 'NOT_PAUSED',
      });
    }
    if (!this.run.awaitingDecision) {
      throw new AppError('Chưa có nến đang chờ quyết định.', { status: 409, code: 'NO_CANDLE' });
    }
    const normalized = normalizeDecision({
      action,
      reason: 'Người dùng chọn tay khi tạm dừng.',
      amount: size.amount,
      quantity: size.quantity,
      amountAll: size.amountAll || size.amount === 'all' || size.all,
    });
    if (!['buy', 'sell', 'hold'].includes(normalized.action)) {
      throw new AppError('Hành động tay phải là hold, buy hoặc sell.', {
        status: 400,
        code: 'INVALID_ACTION',
      });
    }
    if (
      (normalized.action === 'buy' || normalized.action === 'sell') &&
      !normalized.amountAll &&
      normalized.amount == null &&
      normalized.quantity == null
    ) {
      throw new AppError('Mua hoặc bán tay cần số tiền, số lượng, hoặc all.', {
        status: 400,
        code: 'SIZE_REQUIRED',
      });
    }
    const quantity =
      normalized.action === 'sell' && normalized.quantity == null ? normalized.amount : normalized.quantity;
    const amount = normalized.action === 'sell' && normalized.quantity == null ? null : normalized.amount;
    this.run.manualDecision = {
      action: normalized.action,
      reason: 'Người dùng chọn tay khi tạm dừng.',
      amount,
      quantity,
      amountAll: normalized.amountAll,
    };
    this.run.hadManual = true;
    pushEvent(this.run, {
      type: 'manual',
      action: normalized.action,
      decidedBy: 'user',
      manual: true,
      message: `Người dùng chọn ${labelAction(normalized.action)} cho nến hiện tại.`,
    });
    return this.snapshot();
  }

  async waitUntil(predicate, { timeoutMs = 4000, intervalMs = 10 } = {}) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (predicate(this.run)) return this.snapshot();
      await delay(intervalMs);
    }
    throw new Error('Hết thời gian chờ trạng thái lần chạy.');
  }

  async loop() {
    const run = this.run;
    const executor = getExecutor('paper');

    for (let i = 0; i < run.monthCandles.length; i += 1) {
      if (run.stopRequested) break;

      const candle = run.monthCandles[i];
      let fill = null;
      let rejection = null;

      if (run.pending) {
        const fillResult = tryFill({
          executor,
          wallet: run.wallet,
          pending: { ...run.pending, limits: run.limits },
          price: candle.open,
          coin: run.coin,
          decisionTime: run.pending.decisionTime,
          fillTime: candle.t,
        });
        fill = fillResult.fill || null;
        rejection = fillResult.rejection || null;
        if (fill) {
          run.fills.push(fill);
          run.lastFill = fill;
          pushEvent(run, {
            type: fill.side,
            action: fill.side,
            fillPrice: fill.price,
            fee: fill.fee,
            quantity: fill.quantity,
            decidedBy: run.pending.decidedBy,
            manual: Boolean(run.pending.manual),
            message: `${fill.side === 'buy' ? 'Mua' : 'Bán'} khớp giá mở cửa nến kế tiếp ${fill.price}, phí ${fill.fee}.`,
          });
        }
        if (rejection) {
          run.rejections.push(rejection);
          run.lastRejection = rejection;
          if (rejection.limitBlocked) run.limitBlocked = true;
          pushEvent(run, {
            type: 'reject',
            action: rejection.action,
            reason: rejection.reason,
            limitBlocked: Boolean(rejection.limitBlocked),
            message: rejection.reason,
          });
        }
        run.pending = null;
        persistWallet(run, this.baseDir);
      }

      run.visible.reveal(candle);
      if (run.visible.maxTime() > candle.t) {
        throw new AppError('Đồng hồ mô phỏng lộ nến tương lai.', { status: 500, code: 'LOOKAHEAD' });
      }

      const mark = publicWallet(run.wallet, candle.close, run.coin);
      run.peakEquity = Math.max(run.peakEquity, mark.equity);
      if (run.peakEquity > 0) {
        run.maxDrawdown = Math.max(run.maxDrawdown, (run.peakEquity - mark.equity) / run.peakEquity);
      }

      run.index = i + 1;
      run.time = candle.t;
      run.price = candle.close;
      run.currentCandle = { t: candle.t, open: candle.open, close: candle.close };
      run.awaitingDecision = true;
      run.cash = mark.cash;
      run.holdings = mark.holdings;
      run.equity = mark.equity;

      await this.waitIfPaused();
      if (run.stopRequested) {
        run.awaitingDecision = false;
        break;
      }

      const shown = buildShownContext(run, candle, mark);
      run.lastShown = shown;

      const decidedByUser = Boolean(run.manualDecision);
      let decision;
      if (decidedByUser) {
        decision = normalizeDecision({ ...run.manualDecision, shown });
        run.hadManual = true;
        run.manualDecision = null;
      } else {
        decision = normalizeDecision(
          await run.player.decide({
            now: candle.t,
            candle,
            candles: run.visible,
            wallet: mark,
            coin: run.coin,
            priorLessons: run.priorLessons,
            shown,
            rate: shown.rate,
          }),
        );
      }

      const decidedBy = decidedByUser ? 'user' : 'agent';
      run.decision = {
        action: decision.action,
        reason: decision.reason,
        amount: decision.amount,
        quantity: decision.quantity,
        amountAll: Boolean(decision.amountAll),
        decidedBy,
        manual: decidedByUser,
        modelDecided: decidedByUser ? false : decision.modelDecided,
        modelReply: decision.modelReply || null,
        unreachable: Boolean(decision.unreachable),
        source: decidedByUser ? 'manual' : decision.source,
        shown,
      };
      run.play.push({
        time: candle.t,
        action: decision.action,
        amount: decision.amount,
        quantity: decision.quantity,
        amountAll: Boolean(decision.amountAll),
        reason: decision.reason,
        decidedBy,
      });
      run.awaitingDecision = false;

      if (decision.action === 'hold') {
        run.holdCount += 1;
        run.lastHold = {
          index: run.index,
          time: candle.t,
          reason: decision.reason,
          decidedBy,
          manual: decidedByUser,
          unreachable: Boolean(decision.unreachable),
          modelReply: decision.modelReply || null,
        };
        if (decidedByUser || decision.unreachable) {
          pushEvent(run, {
            type: 'hold',
            action: 'hold',
            decidedBy,
            manual: decidedByUser,
            unreachable: Boolean(decision.unreachable),
            reason: decision.reason,
            message: decision.reason || 'Giữ nguyên.',
          });
        }
      }

      const isLast = i === run.monthCandles.length - 1;
      if (isLast) {
        if (decision.action === 'buy' || decision.action === 'sell') {
          const lastReject = {
            action: decision.action,
            reason: 'Không còn nến kế tiếp để khớp. Không mở vị thế mới ở cuối tháng.',
            time: candle.t,
          };
          run.rejections.push(lastReject);
          run.lastRejection = lastReject;
          pushEvent(run, {
            type: 'reject',
            action: decision.action,
            reason: lastReject.reason,
            decidedBy,
            manual: decidedByUser,
            message: lastReject.reason,
          });
        }
      } else if (decision.action === 'buy' || decision.action === 'sell') {
        run.pending = {
          action: decision.action,
          reason: decision.reason,
          amount: decision.amount,
          quantity: decision.quantity,
          amountAll: Boolean(decision.amountAll),
          sized: Boolean(
            decision.amountAll ||
              decision.amount != null ||
              decision.quantity != null ||
              run.agent?.consoleAgent,
          ),
          decisionTime: candle.t,
          decisionClose: candle.close,
          decidedBy,
          manual: decidedByUser,
        };
        pushEvent(run, {
          type: 'pending',
          action: decision.action,
          decidedBy,
          manual: decidedByUser,
          reason: decision.reason,
          amount: decision.amount,
          quantity: decision.quantity,
          amountAll: Boolean(decision.amountAll),
          message: `${decidedByUser ? 'Người dùng' : 'Agent'} đặt lệnh ${labelAction(decision.action)}${sizeLabel(decision)} chờ khớp nến kế tiếp.`,
        });
      }

      await delay(run.stepDelayMs);
    }

    await this.finish();
  }

  async waitIfPaused() {
    const run = this.run;
    if (!run.pauseRequested || run.stopRequested) return;
    run.status = 'paused';
    pushEvent(run, {
      type: 'pause',
      message: 'Đã tạm dừng trước quyết định của nến hiện tại.',
    });
    while (run.pauseRequested && !run.stopRequested) {
      await delay(15);
    }
    if (!run.stopRequested) run.status = 'running';
  }

  async finish() {
    const run = this.run;
    const stoppedEarly = run.stopRequested && run.index < run.total;
    const lastClose = run.monthCandles[Math.max(0, run.index - 1)]?.close ?? run.price ?? 0;
    const end = publicWallet(run.wallet, lastClose, run.coin);
    const start = Number(run.startEquity);
    const pnl = end.equity - start;
    const result = {
      runId: run.id,
      month: run.month,
      coin: run.coin,
      candleCount: run.index,
      expectedCandles: run.total,
      startEquity: start,
      endEquity: end.equity,
      pnl,
      pnlPct: start ? pnl / start : 0,
      feesPaid: run.wallet.feesPaid,
      fillCount: run.fills.length,
      maxDrawdown: run.maxDrawdown,
      cash: end.cash,
      holdings: roundQty(end.holdings[run.coin] || 0),
      lastClose,
      markedToLastClose: Number(run.wallet.holdings[run.coin] || 0) > 0,
      strategy: { id: run.agent.id, name: run.agent.name },
      executionMode: 'paper',
      startingCash: start,
      virtual: true,
      fills: run.fills,
      rejections: run.rejections,
      hadManual: run.hadManual,
      stoppedEarly,
      pureAgentTest: !run.hadManual && !stoppedEarly,
      priorLessonMonths: (run.priorLessons || []).map((lesson) => lesson.month),
      limitBlocked: run.limitBlocked,
    };

    let lesson = null;
    let experienceRewrite = null;
    if (run.agent?.consoleAgent && run.agent?.id && run.month && run.month !== 'test') {
      experienceRewrite = await rewriteAgentExperience({
        agentId: run.agent.id,
        result,
        memoryBaseDir: this.memoryBaseDir,
        env: this.env,
        fetchImpl: this.fetchImpl,
        generate: this.generate,
        checkAi: this.checkAi,
      });
      lesson = {
        skipped: Boolean(experienceRewrite.skipped),
        written: Boolean(experienceRewrite.written),
        reason: experienceRewrite.reason || null,
        text: experienceRewrite.experience?.text || null,
        notAdvice: true,
      };
    } else if (this.writeLesson) {
      lesson = {
        skipped: true,
        written: false,
        reason: 'Không viết lại kinh nghiệm vì lần chạy không gắn agent hoặc tháng thật.',
      };
    }

    const report = formatReplayReport(result, lesson);
    if (run.hadManual) {
      report.lines.push(
        'Tháng này có quyết định tay. Đây không phải bài kiểm tra thuần của agent.',
      );
      report.text = report.lines.join('\n');
    }
    if (stoppedEarly) {
      report.lines.push('Lần chạy bị dừng trước khi hết tháng. Tổng kết chỉ gồm phần đã chạy.');
      report.text = report.lines.join('\n');
    }

    run.status = stoppedEarly ? 'stopped' : 'done';
    run.finishedAt = Date.now();
    run.cash = end.cash;
    run.holdings = end.holdings;
    run.equity = end.equity;
    run.result = {
      ...result,
      report,
      lesson: lesson
        ? {
            skipped: Boolean(lesson.skipped),
            written: Boolean(lesson.written),
            reason: lesson.reason || null,
            text: lesson.text || lesson.lesson?.text || null,
            notAdvice: true,
          }
        : null,
      experienceRewrite: experienceRewrite
        ? {
            skipped: Boolean(experienceRewrite.skipped),
            written: Boolean(experienceRewrite.written),
            reason: experienceRewrite.reason || null,
            text: experienceRewrite.experience?.text || null,
            notAdvice: true,
          }
        : {
            skipped: true,
            written: false,
            reason: 'Không viết lại kinh nghiệm.',
            notAdvice: true,
          },
    };
    persistWallet(run, this.baseDir);
    pushEvent(run, {
      type: stoppedEarly ? 'stop' : 'done',
      message: stoppedEarly
        ? 'Đã dừng. Tổng kết dở dang ở dưới.'
        : 'Hết dữ liệu tháng. Tổng kết ở dưới.',
    });
    if (experienceRewrite && !experienceRewrite.written) {
      appendFactualRunExperience(run.agent.id, result, {
        baseDir: this.memoryBaseDir,
        rewriteReason: experienceRewrite.reason,
      });
      pushEvent(run, {
        type: 'experience',
        message: experienceRewrite.reason || 'Không viết lại kinh nghiệm.',
      });
    }
    persistRun(run, this.baseDir);
  }
}

function defaultLoadHistory({ coin, month }) {
  const file = loadCandleFile(coin);
  return selectReplayMonth(file.candles, month);
}

function persistWallet(run, baseDir) {
  if (!run.walletId) return;
  saveWalletState(
    run.walletId,
    {
      cash: run.wallet.cash,
      holdings: run.wallet.holdings,
      feesPaid: run.wallet.feesPaid,
    },
    { baseDir },
  );
}

function persistRun(run, baseDir) {
  if (!run?.id) return;
  const publicSnapshot = publicRun(run);
  saveRun(
    {
      id: run.id,
      agentId: run.agent?.id || null,
      agentName: run.agent?.name || null,
      walletId: run.walletId || null,
      walletName: run.walletName || null,
      coin: run.coin || null,
      month: run.month || null,
      speed: run.speed || null,
      status: run.status,
      startedAt: run.startedAt || null,
      finishedAt: run.finishedAt || null,
      fillCount: (run.fills || []).length,
      cash: publicSnapshot.cash,
      equity: publicSnapshot.equity,
      holdCount: run.holdCount || 0,
      hadManual: Boolean(run.hadManual),
      result: run.result || null,
      events: compactEvents(run.events || []),
      lastShown: run.lastShown || null,
      decisions: (run.play || []).slice(-80),
    },
    { baseDir },
  );
}

function getWalletSafe(id, baseDir) {
  if (!id) return null;
  try {
    return getWallet(id, { baseDir });
  } catch {
    return null;
  }
}

function idleRun() {
  return {
    id: null,
    status: 'idle',
    error: null,
    result: null,
    events: [],
    fills: [],
    rejections: [],
  };
}

function publicRun(run) {
  const holdings = run.wallet?.holdings || run.holdings || {};
  const coin = run.coin;
  return {
    id: run.id || null,
    status: run.status,
    error: run.error || null,
    speed: run.speed || null,
    stepDelayMs: run.stepDelayMs || null,
    agent: run.agent || null,
    walletId: run.walletId || null,
    walletName: run.walletName || null,
    coin: coin || null,
    month: run.month || null,
    startedAt: run.startedAt || null,
    finishedAt: run.finishedAt || null,
    executionMode: 'paper',
    liveDisabled: true,
    index: run.index || 0,
    total: run.total || 0,
    time: run.time || null,
    price: run.price ?? null,
    decision: run.decision || null,
    pending: run.pending
      ? {
          action: run.pending.action,
          decidedBy: run.pending.decidedBy,
          manual: Boolean(run.pending.manual),
          decisionTime: run.pending.decisionTime,
        }
      : null,
    lastFill: run.lastFill
      ? {
          side: run.lastFill.side,
          price: run.lastFill.price,
          fee: run.lastFill.fee,
          quantity: run.lastFill.quantity,
          fillTime: run.lastFill.fillTime,
        }
      : null,
    lastRejection: run.lastRejection || null,
    lastHold: run.lastHold || null,
    lastShown: run.lastShown || null,
    decisions: (run.play || []).slice(-80),
    holdCount: run.holdCount || 0,
    limitBlocked: Boolean(run.limitBlocked),
    limits: run.limits || null,
    cash: run.wallet ? run.wallet.cash : run.cash ?? null,
    holdings: coin ? roundQty(holdings[coin] || 0) : 0,
    equity: run.equity ?? null,
    feesPaid: run.wallet?.feesPaid ?? null,
    hadManual: Boolean(run.hadManual),
    awaitingDecision: Boolean(run.awaitingDecision),
    currentCandle: run.currentCandle || null,
    fills: (run.fills || []).map((fill) => ({
      side: fill.side,
      price: fill.price,
      fee: fill.fee,
      quantity: fill.quantity,
      fillTime: fill.fillTime,
      decisionTime: fill.decisionTime,
    })),
    events: compactEvents(run.events || []),
    result: run.result || null,
    virtual: true,
  };
}

function compactEvents(events) {
  return events.slice(-200);
}

function pushEvent(run, event) {
  run.events = run.events || [];
  run.events.push({
    at: Date.now(),
    index: run.index || 0,
    time: run.time || null,
    ...event,
  });
}

function labelAction(action) {
  if (action === 'buy') return 'mua';
  if (action === 'sell') return 'bán';
  return 'giữ';
}

function sizeLabel(decision) {
  if (decision?.amountAll) return ' hết mức';
  if (decision?.quantity != null) return ` ${decision.quantity}`;
  if (decision?.amount != null) return ` ${decision.amount} USDT`;
  return '';
}

const RECENT_DETAILED_CANDLES = 24;
const COMPRESS_BUCKET = 12;
const COMPRESS_AFTER = 48;

function compactVisibleHistory(visible) {
  const total = visible?.length || 0;
  const rows = [];
  for (let i = 0; i < total; i += 1) {
    const bar = visible.get(i);
    if (bar) rows.push(bar);
  }
  const first = rows[0] || null;
  if (rows.length <= COMPRESS_AFTER) {
    return {
      count: total,
      from: first?.t ?? null,
      startClose: first?.close ?? null,
      compressed: false,
      candles: rows.map(detailCandle),
      older: [],
      note: 'Toàn bộ nến đã lộ của lần chạy, dạng OHLC. Không gửi nến tương lai.',
    };
  }
  const recent = rows.slice(-RECENT_DETAILED_CANDLES).map(detailCandle);
  const olderRows = rows.slice(0, rows.length - RECENT_DETAILED_CANDLES);
  const older = [];
  for (let i = 0; i < olderRows.length; i += COMPRESS_BUCKET) {
    const bucket = olderRows.slice(i, i + COMPRESS_BUCKET);
    older.push({
      from: bucket[0].t,
      to: bucket.at(-1).t,
      open: bucket[0].open,
      high: Math.max(...bucket.map((row) => row.high ?? row.close)),
      low: Math.min(...bucket.map((row) => row.low ?? row.close)),
      close: bucket.at(-1).close,
      count: bucket.length,
      compressed: true,
    });
  }
  return {
    count: total,
    from: first?.t ?? null,
    startClose: first?.close ?? null,
    compressed: true,
    candles: recent,
    older,
    note: 'Nến cũ hơn đã được nén thành OHLC theo nhóm. Nến gần đây giữ chi tiết. Không gửi nến tương lai.',
  };
}

function detailCandle(bar) {
  return { t: bar.t, open: bar.open, high: bar.high, low: bar.low, close: bar.close };
}

function buildShownContext(run, candle, mark) {
  const priceHistory = compactVisibleHistory(run.visible);
  const rate = rateContextForCandle(candle);
  const startEquity = Number(run.startEquity || 0);
  return {
    now: candle.t,
    month: run.month,
    coin: run.coin,
    price: candle.close,
    priceHistory,
    rate,
    rateText: formatRateContext(rate),
    play: {
      cash: mark.cash,
      holdings: mark.holdings?.[run.coin] || 0,
      equity: mark.equity,
      pnl: mark.equity - startEquity,
      decisions: (run.play || []).slice(-20),
      fills: (run.fills || []).slice(-20).map((fill) => ({
        side: fill.side,
        quantity: fill.quantity,
        price: fill.price,
        fee: fill.fee,
        fillTime: fill.fillTime,
      })),
    },
    experience: (run.priorLessons || []).map((row) => ({
      month: row.month,
      kind: row.kind || 'experience',
      runId: row.runId || null,
      text: row.text,
    })),
    notAdvice: true,
  };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}
