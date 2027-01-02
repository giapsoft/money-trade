import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ensureDataDir } from '../replay/store.js';

export function consoleDir(baseDir = DATA_DIR) {
  return path.join(baseDir, 'console');
}

export function walletsPath(baseDir = DATA_DIR) {
  return path.join(consoleDir(baseDir), 'wallets.json');
}

export function agentsPath(baseDir = DATA_DIR) {
  return path.join(consoleDir(baseDir), 'agents.json');
}

export function runsPath(baseDir = DATA_DIR) {
  return path.join(consoleDir(baseDir), 'runs.json');
}

export function ensureConsoleDir(baseDir = DATA_DIR) {
  if (baseDir === DATA_DIR) ensureDataDir();
  else fs.mkdirSync(baseDir, { recursive: true });
  fs.mkdirSync(consoleDir(baseDir), { recursive: true });
}

export function readJsonFile(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJsonFile(file, payload) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2));
  fs.renameSync(tmp, file);
}

export function newId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
