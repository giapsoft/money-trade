import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError } from '../errors.js';
import { isValidCandle } from './candles.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const DATA_DIR = path.resolve(__dirname, '../../data');

export function candleFilePath(coin = 'btc') {
  const id = String(coin || 'btc').trim().toLowerCase();
  return path.join(DATA_DIR, `${id}usdt-5m.json`);
}

export function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const memory = new Map();

export function historyExists(coin = 'btc') {
  return fs.existsSync(candleFilePath(coin));
}

export function saveCandleFile(payload, coin = 'btc') {
  ensureDataDir();
  const file = candleFilePath(coin);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload));
  fs.renameSync(tmp, file);
  memory.delete(String(coin || 'btc').trim().toLowerCase());
  return file;
}

export function loadCandleFile(coin = 'btc') {
  const id = String(coin || 'btc').trim().toLowerCase();
  const file = candleFilePath(id);
  if (!fs.existsSync(file)) {
    throw new AppError(
      'Chưa có file lịch sử nến trên máy. Tải dữ liệu trước khi xem lại.',
      { status: 404, code: 'HISTORY_MISSING' },
    );
  }
  const stat = fs.statSync(file);
  const cached = memory.get(id);
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached.value;

  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const candles = Array.isArray(raw.candles) ? raw.candles.filter(isValidCandle) : [];
  if (!candles.length) {
    throw new AppError('File lịch sử nến trống hoặc không đọc được.', {
      status: 500,
      code: 'HISTORY_INVALID',
    });
  }
  candles.sort((a, b) => a.t - b.t);
  const value = {
    ...raw,
    candles,
    path: file,
  };
  memory.set(id, { mtimeMs: stat.mtimeMs, value });
  return value;
}

export function listDatasets() {
  ensureDataDir();
  if (!fs.existsSync(DATA_DIR)) return [];
  return fs
    .readdirSync(DATA_DIR)
    .filter((name) => name.endsWith('usdt-5m.json'))
    .map((name) => name.replace(/usdt-5m\.json$/, ''))
    .filter(Boolean)
    .map((coin) => describeHistory(coin))
    .filter((row) => row.exists);
}

export function describeHistory(coin = 'btc') {
  if (!historyExists(coin)) {
    return { exists: false, coin, path: candleFilePath(coin) };
  }
  const file = loadCandleFile(coin);
  const first = file.candles[0];
  const last = file.candles.at(-1);
  return {
    exists: true,
    coin,
    path: file.path,
    symbol: file.symbol,
    interval: file.interval,
    source: file.source,
    downloadedAt: file.downloadedAt,
    candleCount: file.candles.length,
    from: first?.t ?? null,
    to: last?.t ?? null,
  };
}
