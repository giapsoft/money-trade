import { AppError } from '../errors.js';
import { PaperExecutor } from './PaperExecutor.js';

/**
 * Only paper execution is wired. Live / real trading stays disabled:
 * a later live executor must be a new class, not a flag on PaperExecutor.
 */
const executors = {
  paper: () => new PaperExecutor(),
};

export function getExecutor(mode = 'paper') {
  const key = String(mode || 'paper').trim().toLowerCase();
  if (key === 'live' || key === 'real') {
    throw new AppError(
      'Giao dịch thật chưa được bật. Bản demo này chỉ khớp lệnh giấy (tiền ảo).',
      { status: 400, code: 'LIVE_DISABLED' },
    );
  }
  if (!executors[key]) {
    throw new AppError(`Chế độ khớp lệnh không hợp lệ: "${mode}".`, {
      status: 400,
      code: 'UNKNOWN_EXECUTION_MODE',
    });
  }
  return executors[key]();
}

export function listExecutionModes() {
  return [
    { id: 'paper', name: 'Giấy (tiền ảo)', enabled: true },
    { id: 'live', name: 'Thật', enabled: false },
  ];
}
