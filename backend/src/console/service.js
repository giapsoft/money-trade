import { AppError } from '../errors.js';
import { checkLocalAi, formatLocalAiStatusText } from '../ai/client.js';
import { getLocalAiConfig } from '../ai/config.js';
import { listCatalog } from '../catalog.js';
import { getExecutor, listExecutionModes } from '../execution/registry.js';
import { describeHistory, listDatasets, loadCandleFile } from '../replay/store.js';
import { downloadHistory } from '../replay/download.js';
import { listReplayMonths, selectReplayMonth } from '../replay/split.js';
import { monthBoundsUtc } from '../replay/candles.js';
import { listAgents, createAgent, getAgent, updateAgent, deleteAgent, publicAgent } from './agents.js';
import { listMemoryEntries } from '../ai/memory.js';
import {
  createWallet,
  deleteWallet,
  depositWallet,
  listWallets,
  publicWallet,
  updateWalletLimits,
  getWallet,
} from './wallets.js';
import { createConsoleRuntime } from './runtime.js';
import { getRun, listRuns } from './runs.js';
import { DATA_DIR } from '../replay/store.js';
import { findCoin } from '../catalog.js';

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
    runs: listRuns({ baseDir }),
    execution: listExecutionModes(),
    run: consoleRuntime.snapshot(),
    localAi: {
      ...localAi,
      text: formatLocalAiStatusText(localAi),
    },
    notes: {
      virtual: 'Tiền trong bảng này là tiền ảo.',
      fee: 'Phí 0,10% là giả định demo, không phải báo giá từ một sàn được cấp phép tại Việt Nam.',
      advice: 'Prompt, bài học và kinh nghiệm của agent không phải khuyến nghị đầu tư.',
      live: 'Giao dịch thật đang tắt.',
      hourly: 'Mỗi khi thấy giá mới, agent nhận nến đã lộ, tỷ giá nếu có, lịch sử chơi và kinh nghiệm tháng trước, rồi quyết định hành động và quy mô.',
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
  assertWalletIdle(id);
  return depositWallet(id, amount);
}

export function updateConsoleWallet(id, input) {
  assertWalletIdle(id);
  return updateWalletLimits(id, input);
}

export function deleteConsoleWallet(id) {
  assertWalletIdle(id);
  return deleteWallet(id);
}

export function createConsoleAgent(input) {
  return createAgent(input);
}

export function getConsoleAgent(id, { baseDir = DATA_DIR } = {}) {
  const agent = publicAgent(getAgent(id, { baseDir }));
  const runs = listRuns({ baseDir, agentId: id });
  const latest = runs[0] ? getRun(runs[0].id, { baseDir }) : null;
  return {
    ...agent,
    memory: listMemoryEntries(id, { baseDir }),
    runs,
    lastShown: latest?.lastShown || null,
    lastDecisions: latest?.decisions || [],
    lastRunId: latest?.id || null,
  };
}

export function updateConsoleAgent(id, input) {
  return updateAgent(id, input);
}

export function deleteConsoleAgent(id) {
  assertNoActiveRun();
  return deleteAgent(id);
}

export function getConsoleRun(id, { baseDir = DATA_DIR } = {}) {
  return getRun(id, { baseDir });
}

export function startConsoleRun(input = {}) {
  getExecutor(input.mode || input.executionMode || 'paper');
  const agentId = String(input.agentId || '').trim();
  const walletId = String(input.walletId || '').trim();
  const coin = String(input.coin || '').trim();
  const month = String(input.month || '').trim();
  if (!agentId) {
    throw new AppError('Cần chọn agent để chạy.', { status: 400, code: 'AGENT_REQUIRED' });
  }
  if (!walletId) {
    throw new AppError('Cần chọn ví giấy để chạy.', { status: 400, code: 'WALLET_REQUIRED' });
  }
  if (!coin) {
    throw new AppError('Cần chọn đồng để chạy.', { status: 400, code: 'COIN_REQUIRED' });
  }
  if (!findCoin(coin)) {
    throw new AppError('Đồng này chưa có trong danh mục.', { status: 400, code: 'UNKNOWN_COIN' });
  }
  if (!month) {
    throw new AppError('Cần chọn tháng để chạy.', { status: 400, code: 'MONTH_REQUIRED' });
  }
  return consoleRuntime.start({
    agentId,
    walletId,
    coin,
    month,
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

export function manualConsoleDecision(input = {}) {
  const action = typeof input === 'string' ? input : input.action;
  const size = typeof input === 'string' ? {} : input;
  return consoleRuntime.manual(action, size);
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

function activeRun() {
  const snap = consoleRuntime.snapshot();
  if (snap.status === 'running' || snap.status === 'paused') return snap;
  return null;
}

function assertNoActiveRun() {
  if (activeRun()) {
    throw new AppError('Đang có lần chạy. Dừng hẳn trước khi xóa agent.', {
      status: 409,
      code: 'CONSOLE_BUSY',
    });
  }
}

function assertWalletIdle(walletId) {
  const snap = activeRun();
  if (snap && snap.walletId === walletId) {
    throw new AppError('Ví này đang được dùng trong lần chạy. Dừng hẳn trước khi sửa hoặc xóa.', {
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
