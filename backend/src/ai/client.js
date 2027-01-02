import { getLocalAiConfig } from './config.js';

const STATUS_TIMEOUT_MS = 1500;
const GENERATE_TIMEOUT_MS = 60_000;

/**
 * Talks only to a loopback local-model API.
 * Tries Ollama first (`/api/version`, `/api/tags`, `/api/chat`), then
 * OpenAI-compatible routes (`/v1/models`, `/v1/chat/completions`) so
 * LM Studio on port 1234 can be used later via LOCAL_AI_BASE_URL.
 * Never pulls a model.
 */
export async function checkLocalAi(options = {}) {
  const config = options.config || getLocalAiConfig(options.env);
  const timeoutMs = options.timeoutMs ?? STATUS_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl || fetch;

  const ollama = await probeOllama(config, { timeoutMs, fetchImpl });
  if (ollama.reachable) return ollama;

  const openai = await probeOpenAi(config, { timeoutMs, fetchImpl });
  if (openai.reachable) return openai;

  return unreachableStatus(config, ollama.error || openai.error);
}

export async function generateLocalText({
  prompt,
  system,
  timeoutMs = GENERATE_TIMEOUT_MS,
  config,
  env,
  fetchImpl = fetch,
  status,
} = {}) {
  const resolved = config || getLocalAiConfig(env);
  const health = status || (await checkLocalAi({ config: resolved, fetchImpl, timeoutMs: STATUS_TIMEOUT_MS }));
  if (!health.reachable) {
    return {
      ok: false,
      skipped: true,
      reason: health.message,
      raw: null,
      text: null,
      status: health,
    };
  }

  try {
    if (health.api === 'ollama') {
      const body = await postJson(
        `${resolved.baseUrl}/api/chat`,
        {
          model: resolved.model,
          stream: false,
          messages: chatMessages(system, prompt),
        },
        { timeoutMs, fetchImpl },
      );
      const raw = stringifyRaw(body);
      const text = String(body?.message?.content || body?.response || '').trim();
      return { ok: Boolean(text), skipped: false, raw, text, status: health };
    }

    const body = await postJson(
      `${resolved.baseUrl}/v1/chat/completions`,
      {
        model: resolved.model,
        temperature: 0.2,
        messages: chatMessages(system, prompt),
      },
      { timeoutMs, fetchImpl },
    );
    const raw = stringifyRaw(body);
    const text = String(body?.choices?.[0]?.message?.content || '').trim();
    return { ok: Boolean(text), skipped: false, raw, text, status: health };
  } catch (error) {
    return {
      ok: false,
      skipped: false,
      reason: error.message || 'Không gọi được model local.',
      raw: error.raw || null,
      text: null,
      status: health,
    };
  }
}

export function formatLocalAiStatusText(status) {
  if (!status?.reachable) {
    return status?.message || 'API AI local không kết nối được.';
  }
  const version = status.version ? `phiên bản ${status.version}` : 'không trả phiên bản';
  const models = status.models?.length ? status.models.join(', ') : 'chưa thấy model nào';
  const wanted = status.model;
  const hasWanted = status.models?.includes(wanted);
  const modelNote = hasWanted
    ? `Model đang chọn: ${wanted}.`
    : `Model đang chọn: ${wanted} (chưa có trong danh sách máy này; app không tự tải model).`;
  return `API AI local kết nối được (${status.api}, ${version}). Model đã cài: ${models}. ${modelNote}`;
}

async function probeOllama(config, { timeoutMs, fetchImpl }) {
  const versionRes = await getJson(`${config.baseUrl}/api/version`, { timeoutMs, fetchImpl });
  const tagsRes = await getJson(`${config.baseUrl}/api/tags`, { timeoutMs, fetchImpl });
  if (!versionRes.ok && !tagsRes.ok) {
    return { reachable: false, error: versionRes.error || tagsRes.error };
  }

  const version = versionRes.ok ? parseOllamaVersion(versionRes.body) : null;
  const models = tagsRes.ok ? parseOllamaTags(tagsRes.body) : [];
  return {
    reachable: true,
    api: 'ollama',
    baseUrl: config.baseUrl,
    model: config.model,
    version,
    models,
    message: null,
  };
}

async function probeOpenAi(config, { timeoutMs, fetchImpl }) {
  const modelsRes = await getJson(`${config.baseUrl}/v1/models`, { timeoutMs, fetchImpl });
  if (!modelsRes.ok) {
    return { reachable: false, error: modelsRes.error };
  }
  return {
    reachable: true,
    api: 'openai',
    baseUrl: config.baseUrl,
    model: config.model,
    version: null,
    models: parseOpenAiModels(modelsRes.body),
    message: null,
  };
}

function unreachableStatus(config, error) {
  const detail = error ? ` (${error})` : '';
  return {
    reachable: false,
    api: null,
    baseUrl: config.baseUrl,
    model: config.model,
    version: null,
    models: [],
    message: `Không kết nối được API AI local tại ${config.baseUrl} trên máy đang chạy ứng dụng${detail}. Agent giữ nguyên và không giả là model đã quyết định. Ứng dụng không tự tải model.`,
  };
}

export function parseOllamaVersion(body) {
  if (!body || typeof body !== 'object') return null;
  const version = body.version ?? body.Version;
  return version == null || version === '' ? null : String(version);
}

export function parseOllamaTags(body) {
  const rows = Array.isArray(body?.models) ? body.models : [];
  const names = [];
  for (const row of rows) {
    const name = row?.name || row?.model;
    if (name) names.push(String(name));
  }
  return names;
}

export function parseOpenAiModels(body) {
  const rows = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
  const names = [];
  for (const row of rows) {
    const name = typeof row === 'string' ? row : row?.id || row?.name;
    if (name) names.push(String(name));
  }
  return names;
}

function chatMessages(system, prompt) {
  const messages = [];
  if (system) messages.push({ role: 'system', content: String(system) });
  messages.push({ role: 'user', content: String(prompt || '') });
  return messages;
}

async function getJson(url, { timeoutMs, fetchImpl }) {
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await readBody(response);
    if (!response.ok) {
      return { ok: false, error: `HTTP ${response.status}`, body };
    }
    return { ok: true, body };
  } catch (error) {
    return { ok: false, error: shortError(error) };
  }
}

async function postJson(url, payload, { timeoutMs, fetchImpl }) {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await readBody(response);
  if (!response.ok) {
    const error = new Error(`API AI local trả HTTP ${response.status}.`);
    error.raw = stringifyRaw(body);
    throw error;
  }
  return body;
}

async function readBody(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

function stringifyRaw(body) {
  if (body == null) return '';
  if (typeof body === 'string') return body;
  try {
    return JSON.stringify(body);
  } catch {
    return String(body);
  }
}

function shortError(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'hết thời gian chờ';
  if (error?.cause?.code === 'ECONNREFUSED' || error?.code === 'ECONNREFUSED') return 'từ chối kết nối';
  return error?.message || 'không kết nối được';
}
