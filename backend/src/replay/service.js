import { AppError } from '../errors.js';
import { checkLocalAi, formatLocalAiStatusText } from '../ai/client.js';
import { getLocalAiConfig } from '../ai/config.js';
import { writeMonthLesson } from '../ai/lesson.js';
import { listVisibleLessons } from '../ai/memory.js';
import { describeHistory, loadCandleFile } from './store.js';
import { downloadHistory } from './download.js';
import { listReplayMonths, selectReplayMonth } from './split.js';
import { runMonthReplay } from './engine.js';
import { formatReplayReport } from './report.js';
import { getExecutor, listExecutionModes } from '../execution/registry.js';
import { listStrategies } from '../agents/registry.js';

const state = {
  download: idleJob(),
  replay: idleJob(),
};

let aiCache = { at: 0, value: null };
const AI_CACHE_MS = 8000;

export async function getReplayStatus(coin = 'btc') {
  const history = describeHistory(coin);
  let months = [];
  let split = null;
  if (history.exists) {
    const file = loadCandleFile(coin);
    months = listReplayMonths(file.candles);
    const last = months.at(-1);
    split = {
      defaultMonth: last?.month || null,
    };
  }
  const localAi = await cachedLocalAiStatus();
  return {
    coin,
    history,
    months,
    defaultMonth: split?.defaultMonth || null,
    download: publicJob(state.download),
    replay: publicJob(state.replay),
    strategies: listStrategies(),
    execution: listExecutionModes(),
    localAi: {
      ...localAi,
      text: formatLocalAiStatusText(localAi),
    },
    notes: {
      virtual: 'Tiền trong bản xem lại là tiền ảo.',
      fee: 'Phí 0,10% là giả định demo, không phải báo giá từ một sàn được cấp phép tại Việt Nam.',
      advice: 'Trường mẫu và bài học local không phải khuyến nghị đầu tư.',
      live: 'Giao dịch thật đang tắt.',
      hourly:
        'Chế độ model local mỗi giờ mô phỏng tắt mặc định. Tháng 31 ngày khoảng 744 lần gọi model, chậm hơn nhiều so với trường mẫu.',
    },
  };
}

export function startDownload(coin = 'btc') {
  if (state.download.status === 'running') {
    throw new AppError('Đang tải lịch sử. Đợi xong rồi thử lại.', {
      status: 409,
      code: 'DOWNLOAD_BUSY',
    });
  }
  state.download = {
    status: 'running',
    startedAt: Date.now(),
    pages: 0,
    candleCount: 0,
    error: null,
    result: null,
  };

  downloadHistory({
    coin,
    onProgress: (progress) => {
      state.download.pages = progress.pages;
      state.download.candleCount = progress.candleCount;
    },
  })
    .then((result) => {
      state.download.status = 'done';
      state.download.finishedAt = Date.now();
      state.download.pages = result.pages;
      state.download.candleCount = result.candleCount;
      state.download.result = {
        path: result.path,
        candleCount: result.candleCount,
        downloadedAt: result.downloadedAt,
        elapsedMs: state.download.finishedAt - state.download.startedAt,
      };
    })
    .catch((error) => {
      state.download.status = 'error';
      state.download.finishedAt = Date.now();
      state.download.error = error.message;
    });

  return publicJob(state.download);
}

export function startReplay({
  coin = 'btc',
  month,
  strategyId = 'ma-cross',
  executionMode = 'paper',
} = {}) {
  getExecutor(executionMode);
  if (state.replay.status === 'running') {
    throw new AppError('Đang xem lại một tháng. Đợi xong rồi chạy lại.', {
      status: 409,
      code: 'REPLAY_BUSY',
    });
  }

  const file = loadCandleFile(coin);
  const selected = selectReplayMonth(file.candles, month);

  state.replay = {
    status: 'running',
    startedAt: Date.now(),
    month: selected.month,
    candleCount: selected.monthCandles.length,
    progress: {
      index: 0,
      total: selected.monthCandles.length,
      time: null,
      cash: 10_000,
      holdings: 0,
      equity: 10_000,
    },
    error: null,
    result: null,
  };

  setImmediate(() => {
    finishReplay({ coin, selected, strategyId, executionMode }).catch((error) => {
      state.replay.status = 'error';
      state.replay.finishedAt = Date.now();
      state.replay.error = error.message;
    });
  });

  return publicJob(state.replay);
}

export function requestLiveExecution() {
  return getExecutor('live');
}

async function finishReplay({ coin, selected, strategyId, executionMode }) {
  const priorLessons = listVisibleLessons(strategyId, selected.month);
  const result = await runMonthReplay({
    historyCandles: selected.history,
    monthCandles: selected.monthCandles,
    month: selected.month,
    coin,
    strategyId,
    executionMode,
    priorLessons,
    onProgress: (progress) => {
      state.replay.progress = progress;
    },
  });
  const lesson = await writeMonthLesson({
    agentId: result.strategy.id,
    result,
  });
  const report = formatReplayReport(result, lesson);
  state.replay.status = 'done';
  state.replay.finishedAt = Date.now();
  state.replay.progress = {
    index: result.candleCount,
    total: result.candleCount,
    time: selected.monthCandles.at(-1).t,
    cash: result.cash,
    holdings: result.holdings,
    equity: result.endEquity,
  };
  state.replay.result = {
    ...publicResult(result),
    report,
    lesson: publicLesson(lesson),
    elapsedMs: state.replay.finishedAt - state.replay.startedAt,
    expectedCandles: selected.expectedCandles,
    missingCandles: selected.expectedCandles - result.candleCount,
  };
}

async function cachedLocalAiStatus() {
  if (aiCache.value && Date.now() - aiCache.at < AI_CACHE_MS) return aiCache.value;
  try {
    const value = await checkLocalAi();
    aiCache = { at: Date.now(), value };
    return value;
  } catch (error) {
    const config = safeConfig();
    const value = {
      reachable: false,
      api: null,
      baseUrl: config.baseUrl,
      model: config.model,
      version: null,
      models: [],
      message: error.message || 'Không kiểm tra được API AI local trên máy đang chạy ứng dụng.',
    };
    aiCache = { at: Date.now(), value };
    return value;
  }
}

function safeConfig() {
  try {
    return getLocalAiConfig();
  } catch {
    return { baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:7b' };
  }
}

function publicResult(result) {
  return {
    month: result.month,
    coin: result.coin,
    candleCount: result.candleCount,
    startEquity: result.startEquity,
    endEquity: result.endEquity,
    pnl: result.pnl,
    pnlPct: result.pnlPct,
    feesPaid: result.feesPaid,
    fillCount: result.fillCount,
    maxDrawdown: result.maxDrawdown,
    inTargetBand: result.inTargetBand,
    markedToLastClose: result.markedToLastClose,
    strategy: result.strategy,
    executionMode: result.executionMode,
    priorLessonMonths: result.priorLessonMonths || [],
    virtual: true,
  };
}

function publicLesson(lesson) {
  if (!lesson) return null;
  return {
    skipped: Boolean(lesson.skipped),
    written: Boolean(lesson.written),
    reason: lesson.reason || null,
    text: lesson.lesson?.text || null,
    month: lesson.lesson?.month || null,
    path: lesson.path || null,
    notAdvice: true,
  };
}

function idleJob() {
  return { status: 'idle', error: null, result: null };
}

function publicJob(job) {
  return { ...job };
}
