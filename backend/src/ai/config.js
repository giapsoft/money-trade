import { AppError } from '../errors.js';

export const DEFAULT_LOCAL_AI_BASE_URL = 'http://127.0.0.1:11434';
export const DEFAULT_LOCAL_AI_MODEL = 'qwen2.5:7b';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function getLocalAiConfig(env = process.env) {
  const baseUrl = normalizeBaseUrl(env.LOCAL_AI_BASE_URL || DEFAULT_LOCAL_AI_BASE_URL);
  const model = String(env.LOCAL_AI_MODEL || DEFAULT_LOCAL_AI_MODEL).trim() || DEFAULT_LOCAL_AI_MODEL;
  assertLoopback(baseUrl);
  return {
    baseUrl,
    model,
    defaultModel: DEFAULT_LOCAL_AI_MODEL,
  };
}

export function normalizeBaseUrl(value) {
  const raw = String(value || DEFAULT_LOCAL_AI_BASE_URL).trim().replace(/\/+$/, '');
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new AppError('LOCAL_AI_BASE_URL không phải URL hợp lệ.', {
      status: 400,
      code: 'LOCAL_AI_BAD_URL',
    });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AppError('API AI local chỉ dùng http hoặc https trên máy đang chạy app.', {
      status: 400,
      code: 'LOCAL_AI_BAD_URL',
    });
  }
  return `${parsed.protocol}//${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`.replace(
    /\/+$/,
    '',
  );
}

function assertLoopback(baseUrl) {
  const host = new URL(baseUrl).hostname;
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new AppError(
      'API AI local chỉ được gọi trên máy đang chạy ứng dụng (localhost). Không gửi dữ liệu ra máy chủ bên ngoài.',
      { status: 400, code: 'LOCAL_AI_NOT_LOCAL' },
    );
  }
}
