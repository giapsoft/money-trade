import { AppError } from '../errors.js';
import { roundCash, roundQty } from '../execution/PaperExecutor.js';
import { DATA_DIR } from '../replay/store.js';
import {
  ensureConsoleDir,
  newId,
  readJsonFile,
  walletsPath,
  writeJsonFile,
} from './files.js';

const DEFAULT_STARTING_CASH = 10_000;

export function listWallets({ baseDir = DATA_DIR } = {}) {
  return loadStore(baseDir).wallets.map(publicWallet);
}

export function getWallet(id, { baseDir = DATA_DIR } = {}) {
  const wallet = loadStore(baseDir).wallets.find((row) => row.id === id);
  if (!wallet) {
    throw new AppError('Không thấy ví giấy này.', { status: 404, code: 'WALLET_MISSING' });
  }
  return wallet;
}

export function createWallet(input = {}, { baseDir = DATA_DIR } = {}) {
  const name = String(input.name || '').trim() || 'Ví giấy';
  const startingCash = parsePositive(input.startingCash, DEFAULT_STARTING_CASH, 'Vốn đầu');
  const maxNotional = parseOptionalPositive(input.maxNotional, 'Giới hạn số tiền mỗi lệnh');
  const maxEquityShare = parseShare(input.maxEquityShare);
  const now = new Date().toISOString();
  const wallet = {
    id: newId('wallet'),
    name,
    startingCash,
    cash: startingCash,
    holdings: {},
    feesPaid: 0,
    maxNotional,
    maxEquityShare,
    createdAt: now,
    updatedAt: now,
    virtual: true,
  };
  const store = loadStore(baseDir);
  store.wallets.push(wallet);
  saveStore(store, baseDir);
  return publicWallet(wallet);
}

export function depositWallet(id, amount, { baseDir = DATA_DIR } = {}) {
  const value = parsePositive(amount, null, 'Số tiền nạp');
  if (value == null) {
    throw new AppError('Số tiền nạp phải lớn hơn 0.', { status: 400, code: 'INVALID_DEPOSIT' });
  }
  const store = loadStore(baseDir);
  const wallet = store.wallets.find((row) => row.id === id);
  if (!wallet) {
    throw new AppError('Không thấy ví giấy này.', { status: 404, code: 'WALLET_MISSING' });
  }
  wallet.cash = roundCash(Number(wallet.cash || 0) + value);
  wallet.updatedAt = new Date().toISOString();
  saveStore(store, baseDir);
  return publicWallet(wallet);
}

export function deleteWallet(id, { baseDir = DATA_DIR } = {}) {
  const store = loadStore(baseDir);
  const index = store.wallets.findIndex((row) => row.id === id);
  if (index < 0) {
    throw new AppError('Không thấy ví giấy này.', { status: 404, code: 'WALLET_MISSING' });
  }
  const [removed] = store.wallets.splice(index, 1);
  saveStore(store, baseDir);
  return publicWallet(removed);
}

export function updateWalletLimits(id, input = {}, { baseDir = DATA_DIR } = {}) {
  const store = loadStore(baseDir);
  const wallet = store.wallets.find((row) => row.id === id);
  if (!wallet) {
    throw new AppError('Không thấy ví giấy này.', { status: 404, code: 'WALLET_MISSING' });
  }
  if (input.name != null) wallet.name = String(input.name).trim() || wallet.name;
  if (input.startingCash != null) {
    wallet.startingCash = parsePositive(input.startingCash, wallet.startingCash, 'Vốn đầu');
  }
  if (Object.prototype.hasOwnProperty.call(input, 'maxNotional')) {
    wallet.maxNotional = parseOptionalPositive(input.maxNotional, 'Giới hạn số tiền mỗi lệnh');
  }
  if (Object.prototype.hasOwnProperty.call(input, 'maxEquityShare')) {
    wallet.maxEquityShare = parseShare(input.maxEquityShare);
  }
  wallet.updatedAt = new Date().toISOString();
  saveStore(store, baseDir);
  return publicWallet(wallet);
}

export function saveWalletState(id, patch, { baseDir = DATA_DIR } = {}) {
  const store = loadStore(baseDir);
  const wallet = store.wallets.find((row) => row.id === id);
  if (!wallet) return null;
  if (patch.cash != null) wallet.cash = roundCash(patch.cash);
  if (patch.holdings) wallet.holdings = normalizeHoldings(patch.holdings);
  if (patch.feesPaid != null) wallet.feesPaid = roundCash(patch.feesPaid);
  wallet.updatedAt = new Date().toISOString();
  saveStore(store, baseDir);
  return publicWallet(wallet);
}

export function resetWalletForRun(id, { baseDir = DATA_DIR } = {}) {
  const store = loadStore(baseDir);
  const wallet = store.wallets.find((row) => row.id === id);
  if (!wallet) {
    throw new AppError('Không thấy ví giấy này.', { status: 404, code: 'WALLET_MISSING' });
  }
  wallet.cash = roundCash(wallet.startingCash);
  wallet.holdings = {};
  wallet.feesPaid = 0;
  wallet.updatedAt = new Date().toISOString();
  saveStore(store, baseDir);
  return wallet;
}

export function publicWallet(wallet, markPrice = 0, coin = null) {
  const holdings = normalizeHoldings(wallet.holdings);
  const holdCoin = coin || Object.keys(holdings)[0] || null;
  const qty = holdCoin ? roundQty(holdings[holdCoin] || 0) : 0;
  const equity = roundCash(Number(wallet.cash || 0) + qty * Number(markPrice || 0));
  return {
    id: wallet.id,
    name: wallet.name,
    startingCash: wallet.startingCash,
    cash: wallet.cash,
    holdings,
    feesPaid: wallet.feesPaid || 0,
    maxNotional: wallet.maxNotional ?? null,
    maxEquityShare: wallet.maxEquityShare ?? null,
    equity,
    virtual: true,
    createdAt: wallet.createdAt,
    updatedAt: wallet.updatedAt,
  };
}

function loadStore(baseDir) {
  ensureConsoleDir(baseDir);
  const raw = readJsonFile(walletsPath(baseDir), { wallets: [] });
  const wallets = Array.isArray(raw.wallets) ? raw.wallets.filter((row) => row?.id) : [];
  return { wallets };
}

function saveStore(store, baseDir) {
  ensureConsoleDir(baseDir);
  writeJsonFile(walletsPath(baseDir), {
    updatedAt: new Date().toISOString(),
    wallets: store.wallets,
  });
}

function parsePositive(value, fallback, label) {
  if (value == null || value === '') return fallback;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppError(`${label} phải là số lớn hơn 0.`, { status: 400, code: 'INVALID_AMOUNT' });
  }
  return roundCash(amount);
}

function parseOptionalPositive(value, label) {
  if (value == null || value === '') return null;
  return parsePositive(value, null, label);
}

function parseShare(value) {
  if (value == null || value === '') return null;
  const share = Number(value);
  if (!Number.isFinite(share) || share <= 0 || share > 1) {
    throw new AppError('Tỷ trọng tối đa của đồng phải trong khoảng (0, 1]. Ví dụ 0.5 là 50%.', {
      status: 400,
      code: 'INVALID_SHARE',
    });
  }
  return share;
}

function normalizeHoldings(holdings) {
  const out = {};
  for (const [coin, qty] of Object.entries(holdings || {})) {
    const amount = roundQty(qty);
    if (amount > 0) out[coin] = amount;
  }
  return out;
}
