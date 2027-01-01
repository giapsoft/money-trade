export class AppError extends Error {
  constructor(message, { status = 500, code = 'INTERNAL', details } = {}) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export class ProviderError extends AppError {
  constructor(message, options = {}) {
    super(message, { status: 502, code: 'PROVIDER_ERROR', ...options });
    this.name = 'ProviderError';
  }
}

export function unknownProviderError(id) {
  return new AppError(
    `Nhà cung cấp không hợp lệ: "${id}". Dùng coingecko hoặc binance.`,
    { status: 400, code: 'UNKNOWN_PROVIDER' },
  );
}
