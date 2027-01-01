import { AppError } from './errors.js';
import { RANGES } from './catalog.js';

export function normalizeCurrency(currency, allowed) {
  const vs = String(currency || 'usd').trim().toLowerCase();
  if (!allowed.includes(vs)) {
    throw new AppError(
      `Đơn vị "${vs}" không được hỗ trợ với nguồn này. Dùng: ${allowed.join(', ')}.`,
      { status: 400, code: 'UNSUPPORTED_CURRENCY' },
    );
  }
  return vs;
}

export function normalizeRange(range) {
  const key = String(range || '1d').trim().toLowerCase();
  if (!RANGES[key]) {
    throw new AppError('Khoảng thời gian phải là 1d, 7d hoặc 30d.', {
      status: 400,
      code: 'UNSUPPORTED_RANGE',
    });
  }
  return key;
}
