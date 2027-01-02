import { AppError } from '../errors.js';
import { findCoin } from '../catalog.js';
import { getStrategy, listStrategies } from '../agents/registry.js';
import { DATA_DIR } from '../replay/store.js';
import { getWallet } from './wallets.js';
import {
  agentsPath,
  ensureConsoleDir,
  newId,
  readJsonFile,
  writeJsonFile,
} from './files.js';

const CONSOLE_STRATEGIES = new Set(['ma-cross', 'local-ai']);

export function listConsoleStrategies() {
  return listStrategies().filter((row) => CONSOLE_STRATEGIES.has(row.id));
}

export function listAgents({ baseDir = DATA_DIR } = {}) {
  return loadStore(baseDir).agents.map(publicAgent);
}

export function getAgent(id, { baseDir = DATA_DIR } = {}) {
  const agent = loadStore(baseDir).agents.find((row) => row.id === id);
  if (!agent) {
    throw new AppError('Không thấy agent này.', { status: 404, code: 'AGENT_MISSING' });
  }
  return agent;
}

export function createAgent(input = {}, { baseDir = DATA_DIR } = {}) {
  const name = String(input.name || '').trim();
  if (!name) {
    throw new AppError('Cần đặt tên agent.', { status: 400, code: 'INVALID_AGENT' });
  }
  const strategyType = String(input.strategyType || input.strategy || 'ma-cross')
    .trim()
    .toLowerCase();
  if (!CONSOLE_STRATEGIES.has(strategyType)) {
    throw new AppError('Loại chiến lược phải là trường mẫu trung bình động hoặc agent prompt AI local.', {
      status: 400,
      code: 'UNKNOWN_STRATEGY',
    });
  }
  getStrategy(strategyType);

  const coinMeta = findCoin(input.coin || input.datasetCoin || 'btc');
  if (!coinMeta) {
    throw new AppError('Đồng này chưa có trong danh mục.', { status: 400, code: 'UNKNOWN_COIN' });
  }
  const datasetCoin = findCoin(input.datasetCoin || coinMeta.id)?.id || coinMeta.id;
  const walletId = String(input.walletId || '').trim();
  if (!walletId) {
    throw new AppError('Cần gán ví giấy cho agent.', { status: 400, code: 'WALLET_REQUIRED' });
  }
  getWallet(walletId, { baseDir });

  const month = normalizeMonth(input.month);
  const prompt = String(input.prompt || '').trim();
  if (strategyType === 'local-ai' && !prompt) {
    throw new AppError('Agent prompt AI local cần nội dung prompt.', {
      status: 400,
      code: 'PROMPT_REQUIRED',
    });
  }

  const decideEvery =
    strategyType === 'ma-cross'
      ? 'candle'
      : String(input.decideEvery || 'hour').trim().toLowerCase() === 'candle'
        ? 'candle'
        : 'hour';

  const now = new Date().toISOString();
  const agent = {
    id: newId('agent'),
    name,
    strategyType,
    prompt,
    coin: coinMeta.id,
    datasetCoin,
    walletId,
    month,
    decideEvery,
    createdAt: now,
    updatedAt: now,
    notAdvice: true,
  };
  const store = loadStore(baseDir);
  store.agents.push(agent);
  saveStore(store, baseDir);
  return publicAgent(agent);
}

export function publicAgent(agent) {
  return {
    ...agent,
    notAdvice: true,
    decideEveryLabel:
      agent.strategyType === 'ma-cross'
        ? 'Mỗi nến 5 phút'
        : agent.decideEvery === 'candle'
          ? 'Mỗi nến 5 phút (không mặc định)'
          : 'Mỗi giờ mô phỏng (mặc định)',
  };
}

function loadStore(baseDir) {
  ensureConsoleDir(baseDir);
  const raw = readJsonFile(agentsPath(baseDir), { agents: [] });
  const agents = Array.isArray(raw.agents) ? raw.agents.filter((row) => row?.id) : [];
  return { agents };
}

function saveStore(store, baseDir) {
  ensureConsoleDir(baseDir);
  writeJsonFile(agentsPath(baseDir), {
    updatedAt: new Date().toISOString(),
    agents: store.agents,
  });
}

function normalizeMonth(month) {
  if (month == null || month === '') return null;
  const match = String(month).match(/^(\d{4})-(\d{2})$/);
  if (!match) {
    throw new AppError('Tháng phải có dạng YYYY-MM.', { status: 400, code: 'INVALID_MONTH' });
  }
  return `${match[1]}-${match[2]}`;
}
