import { AppError } from '../errors.js';
import { DATA_DIR } from '../replay/store.js';
import {
  ensureConsoleDir,
  newId,
  readJsonFile,
  runsPath,
  writeJsonFile,
} from './files.js';

export function listRuns({ baseDir = DATA_DIR, agentId = null } = {}) {
  const runs = loadStore(baseDir).runs;
  const filtered = agentId ? runs.filter((row) => row.agentId === agentId) : runs;
  return filtered
    .slice()
    .sort((a, b) => Number(b.startedAt || 0) - Number(a.startedAt || 0))
    .map(publicRunRecord);
}

export function getRun(id, { baseDir = DATA_DIR } = {}) {
  const run = loadStore(baseDir).runs.find((row) => row.id === id);
  if (!run) {
    throw new AppError('Không thấy lần chạy này.', { status: 404, code: 'RUN_MISSING' });
  }
  return publicRunRecord(run, { includeEvents: true });
}

export function saveRun(record, { baseDir = DATA_DIR } = {}) {
  if (!record?.id) {
    throw new AppError('Lần chạy cần mã.', { status: 400, code: 'INVALID_RUN' });
  }
  const store = loadStore(baseDir);
  const index = store.runs.findIndex((row) => row.id === record.id);
  const stored = storedRun(record);
  if (index >= 0) store.runs[index] = stored;
  else store.runs.push(stored);
  saveStore(store, baseDir);
  return publicRunRecord(stored, { includeEvents: true });
}

export function recoverInterruptedRuns({ baseDir = DATA_DIR } = {}) {
  const store = loadStore(baseDir);
  let changed = false;
  const now = Date.now();
  store.runs = store.runs.map((row) => {
    if (row.status !== 'running' && row.status !== 'paused') return row;
    changed = true;
    const events = Array.isArray(row.events) ? row.events.slice() : [];
    events.push({
      at: now,
      type: 'stop',
      message: 'Máy chủ khởi động lại. Lần chạy dở được đánh dấu đã dừng.',
    });
    return {
      ...row,
      status: 'stopped',
      finishedAt: row.finishedAt || now,
      interrupted: true,
      events,
    };
  });
  if (changed) saveStore(store, baseDir);
}

export function newRunId() {
  return newId('run');
}

function loadStore(baseDir) {
  ensureConsoleDir(baseDir);
  const raw = readJsonFile(runsPath(baseDir), { runs: [] });
  const runs = Array.isArray(raw.runs) ? raw.runs.filter((row) => row?.id) : [];
  return { runs };
}

function saveStore(store, baseDir) {
  ensureConsoleDir(baseDir);
  writeJsonFile(runsPath(baseDir), {
    updatedAt: new Date().toISOString(),
    runs: store.runs.map(storedRun),
  });
}

function storedRun(run) {
  return {
    id: run.id,
    agentId: run.agentId || null,
    agentName: run.agentName || null,
    walletId: run.walletId || null,
    walletName: run.walletName || null,
    coin: run.coin || null,
    month: run.month || null,
    speed: run.speed || null,
    status: run.status || 'done',
    startedAt: run.startedAt || null,
    finishedAt: run.finishedAt || null,
    fillCount: Number(run.fillCount || 0),
    cash: run.cash ?? null,
    equity: run.equity ?? null,
    holdCount: Number(run.holdCount || 0),
    hadManual: Boolean(run.hadManual),
    interrupted: Boolean(run.interrupted),
    result: run.result || null,
    events: Array.isArray(run.events) ? run.events : [],
    lastShown: run.lastShown || null,
    decisions: Array.isArray(run.decisions) ? run.decisions : [],
    virtual: true,
    notAdvice: true,
  };
}

function publicRunRecord(run, { includeEvents = false } = {}) {
  const payload = {
    id: run.id,
    agentId: run.agentId || null,
    agentName: run.agentName || null,
    walletId: run.walletId || null,
    walletName: run.walletName || null,
    coin: run.coin || null,
    month: run.month || null,
    speed: run.speed || null,
    status: run.status || null,
    startedAt: run.startedAt || null,
    finishedAt: run.finishedAt || null,
    fillCount: Number(run.fillCount || 0),
    cash: run.cash ?? null,
    equity: run.equity ?? null,
    holdCount: Number(run.holdCount || 0),
    hadManual: Boolean(run.hadManual),
    interrupted: Boolean(run.interrupted),
    result: run.result || null,
    virtual: true,
    notAdvice: true,
  };
  if (includeEvents) {
    payload.events = Array.isArray(run.events) ? run.events : [];
    payload.lastShown = run.lastShown || null;
    payload.decisions = Array.isArray(run.decisions) ? run.decisions : [];
  }
  return payload;
}
