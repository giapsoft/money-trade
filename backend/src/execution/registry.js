import { AppError } from '../errors.js';
import { PaperExecutor } from './PaperExecutor.js';

/**
 * Only paper execution is wired. Live trading stays unwired on purpose:
 * a later live executor must be a new class, not a flag on PaperExecutor.
 */
const executors = {
  paper: () => new PaperExecutor(),
};

const instances = new Map();

export function getExecutor(mode = 'paper') {
  const key = String(mode || 'paper').trim().toLowerCase();
  if (key === 'live') {
    throw new AppError(
      'Giao dịch thật chưa được bật. Hiện chỉ hỗ trợ ví giấy (paper).',
      { status: 400, code: 'LIVE_DISABLED' },
    );
  }
  if (!executors[key]) {
    throw new AppError(`Chế độ khớp lệnh không hợp lệ: "${mode}".`, {
      status: 400,
      code: 'UNKNOWN_EXECUTION_MODE',
    });
  }
  if (!instances.has(key)) {
    instances.set(key, executors[key]());
  }
  return instances.get(key);
}
