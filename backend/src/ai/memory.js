import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ensureDataDir } from '../replay/store.js';
import { AppError } from '../errors.js';

export const MEMORY_DIRNAME = 'memory';

export function memoryDir(baseDir = DATA_DIR) {
  return path.join(baseDir, MEMORY_DIRNAME);
}

export function agentMemoryPath(agentId, baseDir = DATA_DIR) {
  return path.join(memoryDir(baseDir), `${safeAgentId(agentId)}.json`);
}

export function rawReplyDir(baseDir = DATA_DIR) {
  return path.join(memoryDir(baseDir), 'raw');
}

export function loadAgentMemory(agentId, { baseDir = DATA_DIR } = {}) {
  const file = agentMemoryPath(agentId, baseDir);
  if (!fs.existsSync(file)) {
    return { agentId: safeAgentId(agentId), lessons: [] };
  }
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const lessons = Array.isArray(raw.lessons) ? raw.lessons.filter(isLesson) : [];
  lessons.sort((a, b) => String(a.month).localeCompare(String(b.month)));
  return { agentId: safeAgentId(agentId), lessons, path: file };
}

/**
 * A replay of month M may read only lessons from months strictly before M.
 * A later month, or the month currently being replayed, stays hidden.
 */
export function readLessonsBefore(agentId, month, { baseDir = DATA_DIR } = {}) {
  const key = normalizeMonth(month);
  if (!key) return [];
  return loadAgentMemory(agentId, { baseDir }).lessons.filter((lesson) => lesson.month < key);
}

export function saveLesson(agentId, lesson, { baseDir = DATA_DIR } = {}) {
  const month = normalizeMonth(lesson?.month);
  if (!month) {
    throw new AppError('Bài học cần tháng dạng YYYY-MM.', { status: 400, code: 'INVALID_MONTH' });
  }
  ensureMemoryDir(baseDir);
  const memory = loadAgentMemory(agentId, { baseDir });
  const next = memory.lessons.filter((row) => row.month !== month);
  const stored = {
    month,
    createdAt: lesson.createdAt || new Date().toISOString(),
    model: lesson.model || null,
    text: String(lesson.text || '').trim(),
    summary: lesson.summary || null,
    notAdvice: true,
  };
  next.push(stored);
  next.sort((a, b) => a.month.localeCompare(b.month));
  const payload = {
    agentId: safeAgentId(agentId),
    updatedAt: new Date().toISOString(),
    lessons: next,
  };
  const file = agentMemoryPath(agentId, baseDir);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2));
  fs.renameSync(tmp, file);
  return { path: file, lesson: stored };
}

export function saveRawReply({
  agentId,
  month,
  kind,
  raw,
  parsed,
  at,
  baseDir = DATA_DIR,
} = {}) {
  ensureMemoryDir(baseDir);
  const dir = rawReplyDir(baseDir);
  fs.mkdirSync(dir, { recursive: true });
  const stamp = (at || new Date().toISOString()).replace(/[:.]/g, '-');
  const file = path.join(dir, `${safeAgentId(agentId)}-${normalizeMonth(month) || 'unknown'}-${kind || 'reply'}-${stamp}.json`);
  const payload = {
    agentId: safeAgentId(agentId),
    month: normalizeMonth(month),
    kind: kind || 'reply',
    savedAt: at || new Date().toISOString(),
    raw: raw == null ? null : String(raw),
    parsed: parsed || null,
    notAdvice: true,
  };
  fs.writeFileSync(file, JSON.stringify(payload, null, 2));
  return file;
}

export function listVisibleLessons(agentId, month, options) {
  return readLessonsBefore(agentId, month, options).map((lesson) => ({
    month: lesson.month,
    text: lesson.text,
    createdAt: lesson.createdAt,
    model: lesson.model,
  }));
}

function ensureMemoryDir(baseDir) {
  if (baseDir === DATA_DIR) ensureDataDir();
  else fs.mkdirSync(baseDir, { recursive: true });
  fs.mkdirSync(memoryDir(baseDir), { recursive: true });
}

function isLesson(row) {
  return row && normalizeMonth(row.month) && typeof row.text === 'string';
}

function normalizeMonth(month) {
  const match = String(month || '').match(/^(\d{4})-(\d{2})$/);
  return match ? `${match[1]}-${match[2]}` : null;
}

function safeAgentId(agentId) {
  const id = String(agentId || 'ma-cross')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-');
  return id || 'ma-cross';
}
