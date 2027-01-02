import { AppError } from '../errors.js';
import { DATA_DIR } from '../replay/store.js';
import {
  agentsPath,
  ensureConsoleDir,
  newId,
  readJsonFile,
  writeJsonFile,
} from './files.js';

export const DEFAULT_AGENT_PROMPT =
  'Xem nến đã lộ và ví giấy. Chỉ trả buy, sell hoặc hold. Đây là giao dịch giấy bằng tiền ảo, không phải khuyến nghị đầu tư.';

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
  const prompt = normalizePrompt(input.prompt);
  const now = new Date().toISOString();
  const agent = {
    id: newId('agent'),
    name,
    prompt,
    createdAt: now,
    updatedAt: now,
    notAdvice: true,
  };
  const store = loadStore(baseDir);
  store.agents.push(agent);
  saveStore(store, baseDir);
  return publicAgent(agent);
}

export function updateAgent(id, input = {}, { baseDir = DATA_DIR } = {}) {
  const store = loadStore(baseDir);
  const agent = store.agents.find((row) => row.id === id);
  if (!agent) {
    throw new AppError('Không thấy agent này.', { status: 404, code: 'AGENT_MISSING' });
  }
  if (input.name != null) {
    const name = String(input.name).trim();
    if (!name) {
      throw new AppError('Cần đặt tên agent.', { status: 400, code: 'INVALID_AGENT' });
    }
    agent.name = name;
  }
  if (input.prompt != null) {
    agent.prompt = normalizePrompt(input.prompt);
  }
  agent.updatedAt = new Date().toISOString();
  saveStore(store, baseDir);
  return publicAgent(agent);
}

export function deleteAgent(id, { baseDir = DATA_DIR } = {}) {
  const store = loadStore(baseDir);
  const index = store.agents.findIndex((row) => row.id === id);
  if (index < 0) {
    throw new AppError('Không thấy agent này.', { status: 404, code: 'AGENT_MISSING' });
  }
  const [removed] = store.agents.splice(index, 1);
  saveStore(store, baseDir);
  return publicAgent(removed);
}

export function publicAgent(agent) {
  return {
    id: agent.id,
    name: agent.name,
    prompt: agent.prompt,
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
    notAdvice: true,
  };
}

function loadStore(baseDir) {
  ensureConsoleDir(baseDir);
  const raw = readJsonFile(agentsPath(baseDir), { agents: [] });
  const source = Array.isArray(raw.agents) ? raw.agents.filter((row) => row?.id) : [];
  let changed = false;
  const agents = source.map((row) => {
    const migrated = migrateAgent(row);
    if (needsRewrite(row, migrated)) changed = true;
    return migrated;
  });
  const store = { agents };
  if (changed) saveStore(store, baseDir);
  return store;
}

function saveStore(store, baseDir) {
  ensureConsoleDir(baseDir);
  writeJsonFile(agentsPath(baseDir), {
    updatedAt: new Date().toISOString(),
    agents: store.agents.map(storedAgent),
  });
}

function storedAgent(agent) {
  return {
    id: agent.id,
    name: agent.name,
    prompt: agent.prompt,
    createdAt: agent.createdAt,
    updatedAt: agent.updatedAt,
    notAdvice: true,
  };
}

function migrateAgent(row) {
  const now = new Date().toISOString();
  const prompt = String(row.prompt || '').trim() || DEFAULT_AGENT_PROMPT;
  return {
    id: String(row.id),
    name: String(row.name || '').trim() || 'Agent',
    prompt,
    createdAt: row.createdAt || now,
    updatedAt: row.updatedAt || now,
    notAdvice: true,
  };
}

function needsRewrite(row, migrated) {
  if (row.strategyType != null || row.walletId != null || row.coin != null || row.month != null) {
    return true;
  }
  if (row.datasetCoin != null || row.decideEvery != null) return true;
  if (String(row.prompt || '').trim() !== migrated.prompt) return true;
  if (String(row.name || '').trim() !== migrated.name) return true;
  return false;
}

function normalizePrompt(value) {
  return String(value || '').trim() || DEFAULT_AGENT_PROMPT;
}
