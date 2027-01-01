import { ProviderError } from './errors.js';

const DEFAULT_TIMEOUT_MS = 12_000;

export async function fetchJson(url, { providerName, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response;
  try {
    response = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'money-trade-price-watch/1.0 (personal; educational)',
      },
    });
  } catch (error) {
    const aborted = error?.name === 'AbortError';
    throw new ProviderError(
      aborted
        ? `${providerName} không phản hồi kịp. Thử lại sau.`
        : `Không kết nối được ${providerName}. Kiểm tra mạng rồi thử lại.`,
      { status: 502, code: aborted ? 'PROVIDER_TIMEOUT' : 'PROVIDER_UNREACHABLE' },
    );
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text };
    }
  }

  if (response.status === 429) {
    throw new ProviderError(
      `${providerName} đang giới hạn số lần gọi. Đợi một lát rồi thử lại. Dữ liệu cũ sẽ được dùng nếu còn.`,
      { status: 429, code: 'RATE_LIMIT' },
    );
  }

  if (!response.ok) {
    const detail =
      (body && (body.msg || body.error || body.status?.error_message)) ||
      `HTTP ${response.status}`;
    throw new ProviderError(`${providerName} trả lỗi: ${detail}`, {
      status: response.status >= 500 ? 502 : 502,
      code: 'PROVIDER_HTTP',
      details: { status: response.status },
    });
  }

  return body;
}
