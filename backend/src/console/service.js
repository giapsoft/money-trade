import { AppError } from '../errors.js';
import { checkLocalAi, formatLocalAiStatusText } from '../ai/client.js';
import { getLocalAiConfig } from '../ai/config.js';
import { listCatalog } from '../catalog.js';
import { getExecutor, listExecutionModes } from '../execution/registry.js';
import { describeHistory, listDatasets, loadCandleFile } from '../replay/store.js';
import { downloadHistory } from '../replay/download.js';
import { listReplayMonths, selectReplayMonth } from '../replay/split.js';
import { monthBoundsUtc } from '../replay/candles.js';
import { listAgents, createAgent, listConsoleStrategies } from './agents.js';
import {
  createWallet,
  depositWallet,
  listWallets,
  publicWallet,
  updateWalletLimits,
  getWallet,
} from './wallets.js';
import { createConsoleRuntime } from './runtime.js';
import { DATA_DIR } from '../replay/store.js';

const downloadState = {
  status: 'idle',
  coin: null,
  pages: 0,
  candleCount: 0,
  from: null,
  to: null,
  error: null,
  result: null,
};

let aiCache = { at: 0, value: null };
const AI_CACHE_MS = 8000;

export const consoleRuntime = createConsoleRuntime();

export async function getConsoleStatus({ coin = 'btc', month = null, baseDir = DATA_DIR } = {}) {
  const datasets = listDatasets();
  const history = describeHistory(coin);
  let months = [];
  if (history.exists) {
    months = listReplayMonths(loadCandleFile(coin).candles);
  }
  const localAi = await cachedLocalAiStatus();
  const preview = history.exists ? previewHistory({ coin, month, baseDir }) : null;
  return {
    catalog: listCatalog(),
    datasets,
    coin,
    history,
    months,
    defaultMonth: months.at(-1)?.month || null,
    preview,
    download: { ...downloadState },
    wallets: listWallets({ baseDir }),
    agents: listAgents({ baseDir }),
    strategies: listConsoleStrategies(),
    execution: listExecutionModes(),
    run: consoleRuntime.snapshot(),
    localAi: {
      ...localAi,
      text: formatLocalAiStatusText(localAi),
    },
    notes: {
      virtual: 'Tiền trong bảng này là tiền ảo.',
      fee: 'Phí 0,10% là giả định demo, không phải báo giá từ một sàn được cấp phép tại Việt Nam.',
      advice: 'Trường mẫu, prompt và bài học local không phải khuyến nghị đầu tư.',
      live: 'Giao dịch thật đang tắt.',
      hourly: 'Agent prompt AI local mặc định hỏi model một lần mỗi giờ mô phỏng, không hỏi mỗi nến 5 phút.',
      machine: 'AI local chỉ dùng được nếu API chạy trên máy đang mở ứng dụng.',
    },
  };
}

export function startConsoleDownload(coin = 'btc') {
  if (downloadState.status === 'running') {
    throw new AppError('Đang tải lịch sử. Đợi xong rồi thử lại.', {
      status: 409,
      code: 'DOWNLOAD_BUSY',
    });
  }
  downloadState.status = 'running';
  downloadState.coin = coin;
  downloadState.pages = 0;
  downloadState.candleCount = 0;
  downloadState.from = null;
  downloadState.to = null;
  downloadState.error = null;
  downloadState.result = null;
  downloadState.startedAt = Date.now();

  downloadHistory({
    coin,
    onProgress: (progress) => {
      downloadState.pages = progress.pages;
      downloadState.candleCount = progress.candleCount;
      downloadState.from = progress.from;
      downloadState.to = progress.to;
    },
  })
    .then((result) => {
      downloadState.status = 'done';
      downloadState.finishedAt = Date.now();
      downloadState.pages = result.pages;
      downloadState.candleCount = result.candleCount;
      downloadState.from = result.candles[0]?.t ?? downloadState.from;
      downloadState.to = result.candles.at(-1)?.t ?? downloadState.to;
      downloadState.result = {
        path: result.path,
        candleCount: result.candleCount,
        downloadedAt: result.downloadedAt,
        from: downloadState.from,
        to: downloadState.to,
      };
    })
    .catch((error) => {
      downloadState.status = 'error';
      downloadState.finishedAt = Date.now();
      downloadState.error = error.message;
    });

  return { ...downloadState };
}

export function previewHistory({ coin = 'btc', month = null, revealedUntil = null } = {}) {
  const file = loadCandleFile(coin);
  const cutoff = previewCutoff({ candles: file.candles, month, revealedUntil });
  const visible = file.candles.filter((candle) => candle.t < cutoff);
  const tail = visible.slice(-48);
  return {
    coin,
    month: month || null,
    cutoff,
    candleCount: visible.length,
    from: visible[0]?.t ?? null,
    to: visible.at(-1)?.t ?? null,
    closes: tail.map((candle) => ({ t: candle.t, close: candle.close })),
    note: month
      ? 'Chỉ hiện nến trước tháng xem lại. Không lộ nến của tháng chưa chạy tới.'
      : 'Xem trước dữ liệu đã tải. Khi chạy tháng, chỉ nến đã lộ mới được dùng.',
  };
}

export function createConsoleWallet(input) {
  return createWallet(input);
}

export function depositConsoleWallet(id, amount) {
  assertIdleWalletMutation();
  return depositWallet(id, amount);
}

export function updateConsoleWallet(id, input) {
  assertIdleWalletMutation();
  return updateWalletLimits(id, input);
}

export function createConsoleAgent(input) {
  return createAgent(input);
}

export function startConsoleRun(input = {}) {
  getExecutor(input.mode || input.executionMode || 'paper');
  return consoleRuntime.start({
    agentId: input.agentId,
    speed: input.speed || 'watch',
    executionMode: input.mode || input.executionMode || 'paper',
  });
}

export function pauseConsoleRun() {
  return consoleRuntime.pause();
}

export function resumeConsoleRun() {
  return consoleRuntime.resume();
}

export function stopConsoleRun() {
  return consoleRuntime.stop();
}

export function manualConsoleDecision(action) {
  return consoleRuntime.manual(action);
}

export function requestLiveFromConsole() {
  return getExecutor('live');
}

export function walletView(id, markPrice, coin) {
  return publicWallet(getWallet(id), markPrice, coin);
}

function previewCutoff({ candles, month, revealedUntil }) {
  if (revealedUntil) return Number(revealedUntil) + 1;
  if (month) {
    const bounds = monthBoundsUtc(month);
    if (bounds) return bounds.start;
    const selected = selectReplayMonth(candles, month);
    return selected.monthCandles[0]?.t ?? candles.at(-1).t + 1;
  }
  const months = listReplayMonths(candles);
  const last = months.at(-1);
  if (last) return last.from;
  return candles.at(-1).t + 1;
}

function assertIdleWalletMutation() {
  const status = consoleRuntime.snapshot().status;
  if (status === 'running' || status === 'paused') {
    throw new AppError('Đang chạy giấy. Tạm dừng không đổi ví; hãy dừng hẳn trước khi nạp hoặc sửa giới hạn.', {
      status: 409,
      code: 'CONSOLE_BUSY',
    });
  }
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
