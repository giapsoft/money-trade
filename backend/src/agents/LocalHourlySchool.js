import { Strategy } from './Strategy.js';
import { generateLocalText } from '../ai/client.js';
import { parseModelAction } from '../ai/parseAction.js';
import { saveRawReply } from '../ai/memory.js';

const CANDLES_PER_HOUR = 12;

/**
 * Optional paper school. Asks the local model once per simulated hour
 * (every 12 five-minute candles) and holds on the other bars.
 * Off by default. Slow: a 31-day month is about 744 model calls.
 * Invalid output becomes hold. Not investment advice. Live trading stays off.
 */
export class LocalHourlySchool extends Strategy {
  constructor({
    generate = generateLocalText,
    memoryBaseDir,
    month,
    env,
    fetchImpl,
  } = {}) {
    super();
    this.generate = generate;
    this.memoryBaseDir = memoryBaseDir;
    this.month = month || null;
    this.env = env;
    this.fetchImpl = fetchImpl;
    this.index = 0;
    this.lastAction = { action: 'hold', reason: 'Chưa hỏi model.' };
  }

  get id() {
    return 'local-hourly';
  }

  get name() {
    return 'Thử nghiệm: model local mỗi giờ mô phỏng';
  }

  async decide(ctx) {
    const step = this.index;
    this.index += 1;
    if (step % CANDLES_PER_HOUR !== 0) {
      return {
        action: 'hold',
        reason: 'Giữ nguyên giữa hai lần hỏi model (mỗi giờ mô phỏng một lần).',
      };
    }

    const held = Number(ctx.wallet?.holdings?.[ctx.coin] || 0) > 0;
    const lessons = Array.isArray(ctx.priorLessons) ? ctx.priorLessons : [];
    const lessonText = lessons.length
      ? lessons.map((row) => `${row.month}: ${row.text}`).join('\n')
      : 'Chưa có bài học tháng trước.';

    const generated = await this.generate({
      system: [
        'Bạn đang xem lại giao dịch giấy bằng tiền ảo.',
        'Chỉ trả JSON {"action":"buy"|"sell"|"hold","reason":"..."}.',
        'Không phải khuyến nghị đầu tư.',
      ].join(' '),
      prompt: [
        `Tháng ${this.month || ''}. Thời điểm mô phỏng ${ctx.now}.`,
        `Giá đóng cửa đã thấy: ${ctx.candle?.close}.`,
        `Ví giấy đang ${held ? 'giữ BTC' : 'không giữ BTC'}. Tiền mặt ảo ${ctx.wallet?.cash}.`,
        'Bài học từ các tháng đã kết thúc trước tháng này:',
        lessonText,
        'Trả JSON hành động cho giờ mô phỏng này.',
      ].join('\n'),
      env: this.env,
      fetchImpl: this.fetchImpl,
    });

    const parsed = generated.ok
      ? parseModelAction(generated.text)
      : { action: 'hold', reason: generated.reason || 'Không gọi được model, giữ nguyên.', valid: false };

    saveRawReply({
      agentId: this.id,
      month: this.month,
      kind: `hour-${step}`,
      raw: generated.raw || generated.text || generated.reason || '',
      parsed,
      baseDir: this.memoryBaseDir,
    });

    this.lastAction = parsed;
    return { action: parsed.action, reason: parsed.reason };
  }
}

export const LOCAL_HOURLY_NOTE =
  'Tắt mặc định. Hỏi model local một lần mỗi giờ mô phỏng (khoảng 744 lần trong tháng 31 ngày), chậm hơn nhiều so với trường mẫu. Phản hồi không hợp lệ thì giữ nguyên. Không phải khuyến nghị đầu tư.';
