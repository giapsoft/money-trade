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
    return { agentId: safeAgentId(agentId), lessons: [], experiences: [] };
  }
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const lessons = Array.isArray(raw.lessons) ? raw.lessons.filter(isLesson) : [];
  lessons.sort((a, b) => String(a.month).localeCompare(String(b.month)));
  const experiences = Array.isArray(raw.experiences) ? raw.experiences.filter(isExperience) : [];
  experiences.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  return { agentId: safeAgentId(agentId), lessons, experiences, path: file };
}

/**
 * Lessons written after a finished month stay hidden from a replay of that same
 * month or an earlier month. Later months stay hidden.
 */
export function readLessonsBefore(agentId, month, { baseDir = DATA_DIR } = {}) {
  const key = normalizeMonth(month);
  if (!key) return [];
  return loadAgentMemory(agentId, { baseDir }).lessons.filter((lesson) => lesson.month < key);
}

/**
 * A new run of month M may read experience from months before M and from
 * earlier completed runs of month M. Months after M stay hidden.
 * The in-progress run is not finished memory, so it is not stored yet.
 */
export function readMemoryBefore(agentId, month, { baseDir = DATA_DIR, excludeRunId = null } = {}) {
  const key = normalizeMonth(month);
  if (!key) return [];
  return listMemoryEntries(agentId, { baseDir }).filter((row) => {
    if (!row.month || row.month > key) return false;
    if (excludeRunId && row.runId === excludeRunId) return false;
    if (row.month < key) return true;
    return row.kind === 'experience' || row.kind === 'rewrite';
  });
}

export function listMemoryEntries(agentId, { baseDir = DATA_DIR } = {}) {
  const memory = loadAgentMemory(agentId, { baseDir });
  const entries = [
    ...memory.experiences.map((row) => ({
      kind: row.rewritten ? 'rewrite' : 'experience',
      month: row.month,
      runId: row.runId || null,
      createdAt: row.createdAt,
      text: row.text,
      rewritten: Boolean(row.rewritten),
      notAdvice: true,
    })),
    ...memory.lessons.map((row) => ({
      kind: 'lesson',
      month: row.month,
      runId: row.runId || null,
      createdAt: row.createdAt,
      model: row.model || null,
      text: row.text,
      notAdvice: true,
    })),
  ];
  entries.sort((a, b) => {
    const time = String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
    if (time) return time;
    return String(a.month || '').localeCompare(String(b.month || ''));
  });
  return entries;
}

export function saveLesson(agentId, lesson, { baseDir = DATA_DIR } = {}) {
  const month = normalizeMonth(lesson?.month);
  if (!month) {
    throw new AppError('Bài học cần tháng dạng YYYY-MM.', { status: 400, code: 'INVALID_MONTH' });
  }
  ensureMemoryDir(baseDir);
  const memory = loadAgentMemory(agentId, { baseDir });
  const stored = {
    month,
    runId: lesson.runId || null,
    createdAt: lesson.createdAt || new Date().toISOString(),
    model: lesson.model || null,
    text: String(lesson.text || '').trim(),
    summary: lesson.summary || null,
    notAdvice: true,
  };
  const next = memory.lessons.concat(stored);
  next.sort((a, b) => a.month.localeCompare(b.month) || String(a.createdAt).localeCompare(String(b.createdAt)));
  writeMemoryFile(agentId, { lessons: next, experiences: memory.experiences }, baseDir);
  return { path: agentMemoryPath(agentId, baseDir), lesson: stored };
}

export function saveExperienceRewrite(agentId, experience, { baseDir = DATA_DIR } = {}) {
  const month = normalizeMonth(experience?.month);
  if (!month) {
    throw new AppError('Kinh nghiệm cần tháng dạng YYYY-MM.', { status: 400, code: 'INVALID_MONTH' });
  }
  const text = String(experience?.text || '').trim();
  if (!text) {
    throw new AppError('Kinh nghiệm cần nội dung.', { status: 400, code: 'INVALID_EXPERIENCE' });
  }
  ensureMemoryDir(baseDir);
  const memory = loadAgentMemory(agentId, { baseDir });
  const stored = {
    month,
    runId: experience.runId || null,
    createdAt: experience.createdAt || new Date().toISOString(),
    model: experience.model || null,
    status: experience.status || 'rewritten',
    text,
    summary: experience.summary || null,
    rewritten: true,
    notAdvice: true,
  };
  const experiences = memory.experiences
    .filter((row) => !(experience.runId && row.runId === experience.runId && row.rewritten))
    .concat(stored);
  writeMemoryFile(agentId, { lessons: memory.lessons, experiences }, baseDir);
  return { path: agentMemoryPath(agentId, baseDir), experience: stored };
}

export function appendExperience(agentId, experience, { baseDir = DATA_DIR } = {}) {
  const month = normalizeMonth(experience?.month);
  if (!month) {
    throw new AppError('Kinh nghiệm cần tháng dạng YYYY-MM.', { status: 400, code: 'INVALID_MONTH' });
  }
  const text = String(experience?.text || '').trim();
  if (!text) {
    throw new AppError('Kinh nghiệm cần nội dung.', { status: 400, code: 'INVALID_EXPERIENCE' });
  }
  ensureMemoryDir(baseDir);
  const memory = loadAgentMemory(agentId, { baseDir });
  const stored = {
    month,
    runId: experience.runId || null,
    createdAt: experience.createdAt || new Date().toISOString(),
    status: experience.status || null,
    text,
    notAdvice: true,
  };
  const experiences = memory.experiences.concat(stored);
  writeMemoryFile(agentId, { lessons: memory.lessons, experiences }, baseDir);
  return { path: agentMemoryPath(agentId, baseDir), experience: stored };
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
  return readMemoryBefore(agentId, month, options).map((row) => ({
    month: row.month,
    text: row.text,
    createdAt: row.createdAt,
    model: row.model || null,
    kind: row.kind,
    runId: row.runId || null,
  }));
}

export function appendFactualRunExperience(agentId, result, { baseDir = DATA_DIR, rewriteReason = null } = {}) {
  const pnl = result?.pnl;
  const fillCount = result?.fillCount ?? 0;
  const text = [
    `Kinh nghiệm thực tế lần chạy ${result?.runId || 'không rõ'} tháng ${result?.month}.`,
    `Lãi/lỗ: ${pnl}. Số lần khớp: ${fillCount}.`,
    'Viết lại kinh nghiệm bằng model local không xảy ra.',
    rewriteReason || '',
    'Đây là ghi chú nội bộ, không phải khuyến nghị đầu tư.',
  ]
    .filter(Boolean)
    .join(' ');
  return appendExperience(
    agentId,
    {
      month: result.month,
      runId: result.runId || null,
      status: 'rewrite-skipped',
      text,
    },
    { baseDir },
  );
}

function writeMemoryFile(agentId, { lessons, experiences }, baseDir) {
  const payload = {
    agentId: safeAgentId(agentId),
    updatedAt: new Date().toISOString(),
    lessons,
    experiences,
  };
  const file = agentMemoryPath(agentId, baseDir);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2));
  fs.renameSync(tmp, file);
}

function ensureMemoryDir(baseDir) {
  if (baseDir === DATA_DIR) ensureDataDir();
  else fs.mkdirSync(baseDir, { recursive: true });
  fs.mkdirSync(memoryDir(baseDir), { recursive: true });
}

function isLesson(row) {
  return row && normalizeMonth(row.month) && typeof row.text === 'string';
}

function isExperience(row) {
  return row && normalizeMonth(row.month) && typeof row.text === 'string';
}

function normalizeMonth(month) {
  const match = String(month || '').match(/^(\d{4})-(\d{2})$/);
  return match ? `${match[1]}-${match[2]}` : null;
}

function safeAgentId(agentId) {
  const id = String(agentId || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-');
  return id || 'unknown';
}
