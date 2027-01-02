import { Strategy } from './Strategy.js';
import { checkLocalAi, generateLocalText } from '../ai/client.js';
import { parseModelAction } from '../ai/parseAction.js';
import { saveRawReply } from '../ai/memory.js';

const CANDLES_PER_HOUR = 12;

export const LOCAL_PROMPT_NOTE =
  'Hỏi model local một lần mỗi giờ mô phỏng (mặc định). Chỉ gửi nến đã lộ, trạng thái ví và bài học trước đó của chính agent. Nếu API local không kết nối được, agent giữ nguyên và giao diện nói rõ model không quyết định. Không phải khuyến nghị đầu tư.';

/**
 * Paper school driven by a saved prompt. Default cadence is once per simulated hour.
 * Unreachable local AI is reported; the school does not invent a model decision.
 */
export class LocalPromptSchool extends Strategy {
  constructor({
    generate = generateLocalText,
    checkAi = checkLocalAi,
    memoryBaseDir,
    month,
    env,
    fetchImpl,
    prompt = '',
    agentId = 'local-ai',
    decideEvery = 'hour',
  } = {}) {
    super();
    this.generate = generate;
    this.checkAi = checkAi;
    this.memoryBaseDir = memoryBaseDir;
    this.month = month || null;
    this.env = env;
    this.fetchImpl = fetchImpl;
    this.prompt = String(prompt || '').trim();
    this.agentId = agentId;
    this.decideEvery = decideEvery === 'candle' ? 'candle' : 'hour';
    this.index = 0;
    this.lastAction = {
      action: 'hold',
      reason: 'Chưa hỏi model.',
      modelDecided: false,
    };
  }

  get id() {
    return this.agentId || 'local-ai';
  }

  get name() {
    return 'Agent prompt AI local';
  }

  async decide(ctx) {
    const step = this.index;
    this.index += 1;
    const hourly = this.decideEvery !== 'candle';
    if (hourly && step % CANDLES_PER_HOUR !== 0) {
      return {
        action: 'hold',
        reason: 'Giữ nguyên giữa hai lần hỏi model (mỗi giờ mô phỏng một lần).',
        modelDecided: false,
        source: 'cadence',
      };
    }

    const health = await this.checkAi({ env: this.env, fetchImpl: this.fetchImpl });
    if (!health?.reachable) {
      const reason =
        health?.message ||
        'Không kết nối được API AI local trên máy đang chạy ứng dụng. Model không quyết định.';
      this.lastAction = {
        action: 'hold',
        reason,
        modelDecided: false,
        unreachable: true,
        source: 'unreachable',
      };
      return this.lastAction;
    }

    const heldQty = Number(ctx.wallet?.holdings?.[ctx.coin] || 0);
    const lessons = Array.isArray(ctx.priorLessons) ? ctx.priorLessons : [];
    const lessonText = lessons.length
      ? lessons.map((row) => `${row.month}: ${row.text}`).join('\n')
      : 'Chưa có bài học tháng trước của agent này.';

    const generated = await this.generate({
      system: [
        'Bạn đang xem lại giao dịch giấy bằng tiền ảo.',
        'Chỉ trả JSON {"action":"buy"|"sell"|"hold","reason":"..."}.',
        'Không phải khuyến nghị đầu tư.',
      ].join(' '),
      prompt: [
        this.prompt || 'Giữ nguyên nếu không chắc. Đây là giao dịch giấy, không phải lệnh thật.',
        `Tháng ${this.month || ''}. Thời điểm mô phỏng ${ctx.now}.`,
        `Giá đóng cửa đã thấy: ${ctx.candle?.close}.`,
        `Nến đã lộ gần đây: ${recentCloses(ctx.candles)}.`,
        `Ví giấy: tiền mặt ảo ${ctx.wallet?.cash}, đang giữ ${heldQty} ${ctx.coin}.`,
        'Bài học từ các tháng đã kết thúc trước tháng này, chỉ của agent này:',
        lessonText,
        'Trả JSON hành động cho lần hỏi này.',
      ].join('\n'),
      env: this.env,
      fetchImpl: this.fetchImpl,
      status: health,
    });

    if (!generated.ok) {
      const reason = generated.skipped
        ? generated.reason ||
          'Không kết nối được API AI local trên máy đang chạy ứng dụng. Model không quyết định.'
        : generated.reason || 'Model local không trả nội dung dùng được. Giữ nguyên.';
      const parsed = {
        action: 'hold',
        reason,
        valid: false,
        modelDecided: false,
        unreachable: Boolean(generated.skipped),
        source: generated.skipped ? 'unreachable' : 'model-error',
        modelReply: generated.raw || generated.text || null,
      };
      saveRawReply({
        agentId: this.id,
        month: this.month,
        kind: `prompt-${step}`,
        raw: generated.raw || generated.text || generated.reason || '',
        parsed,
        baseDir: this.memoryBaseDir,
      });
      this.lastAction = parsed;
      return parsed;
    }

    const parsed = parseModelAction(generated.text);
    saveRawReply({
      agentId: this.id,
      month: this.month,
      kind: `prompt-${step}`,
      raw: generated.raw || generated.text || '',
      parsed,
      baseDir: this.memoryBaseDir,
    });

    this.lastAction = {
      action: parsed.action,
      reason: parsed.reason,
      modelDecided: true,
      source: 'model',
      modelReply: generated.text,
    };
    return this.lastAction;
  }
}

function recentCloses(candles, limit = 12) {
  if (!candles || typeof candles.length !== 'number') return '';
  const start = Math.max(0, candles.length - limit);
  const closes = [];
  for (let i = start; i < candles.length; i += 1) {
    const bar = typeof candles.get === 'function' ? candles.get(i) : candles[i];
    if (bar?.close != null) closes.push(bar.close);
  }
  return closes.join(', ');
}
