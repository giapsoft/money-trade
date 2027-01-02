import { Strategy } from './Strategy.js';
import { checkLocalAi, generateLocalText } from '../ai/client.js';
import { parseModelAction } from '../ai/parseAction.js';
import { saveRawReply } from '../ai/memory.js';
import { formatRateContext } from '../console/rates.js';

export const LOCAL_PROMPT_NOTE =
  'Mỗi khi thấy giá mới, agent nhận nến đã lộ, tỷ giá nếu có, lịch sử chơi của lần chạy, và kinh nghiệm tháng trước của chính nó. Agent trả hành động và quy mô. Nếu API local không kết nối được, agent giữ nguyên. Không phải khuyến nghị đầu tư.';

/**
 * Paper school driven by a saved prompt. Console agents decide on each new price.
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
    decideEvery = 'candle',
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
    this.decideEvery = decideEvery === 'hour' ? 'hour' : 'candle';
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
    const hourly = this.decideEvery === 'hour';
    if (hourly && step % 12 !== 0) {
      return {
        action: 'hold',
        reason: 'Giữ nguyên giữa hai lần hỏi model (mỗi giờ mô phỏng một lần).',
        modelDecided: false,
        source: 'cadence',
        shown: ctx.shown || null,
      };
    }

    const shown = ctx.shown || buildShownFallback(ctx);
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
        shown,
      };
      return this.lastAction;
    }

    const generated = await this.generate({
      system: [
        'Bạn đang xem lại giao dịch giấy bằng tiền ảo.',
        'Chỉ trả JSON {"action":"buy"|"sell"|"hold","amount":number|"all","quantity":number,"reason":"..."}.',
        'Mua: amount là số tiền USDT ảo. Bán: quantity là số coin, hoặc amount là số tiền. all nghĩa là hết tiền hoặc hết hàng.',
        'Không phải khuyến nghị đầu tư.',
      ].join(' '),
      prompt: formatDecisionPrompt(this.prompt, this.month, shown),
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
        shown,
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

    const parsed = parseModelAction(generated.text, { requireSize: true });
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
      amount: parsed.amount ?? null,
      quantity: parsed.quantity ?? null,
      amountAll: Boolean(parsed.amountAll),
      modelDecided: true,
      source: 'model',
      modelReply: generated.text,
      shown,
    };
    return this.lastAction;
  }
}

export function formatDecisionPrompt(prompt, month, shown) {
  const history = shown?.priceHistory?.candles || [];
  const older = shown?.priceHistory?.older || [];
  const olderText = older.length
    ? older.map((row) => `${row.from}-${row.to} o${row.open} h${row.high} l${row.low} c${row.close} n${row.count}`).join(', ')
    : '';
  const historyText = history.length
    ? history.map((row) => `${row.t}:${row.close}`).join(', ')
    : 'Chưa có nến đã lộ.';
  const play = shown?.play || {};
  const experience = Array.isArray(shown?.experience) ? shown.experience : [];
  const experienceText = experience.length
    ? experience.map((row) => `${row.month} ${row.kind || 'experience'}: ${row.text}`).join('\n')
    : 'Chưa có kinh nghiệm tháng trước của agent này.';
  return [
    prompt || 'Giữ nguyên nếu không chắc. Đây là giao dịch giấy, không phải lệnh thật.',
    `Tháng ${month || shown?.month || ''}. Thời điểm mô phỏng ${shown?.now || ''}.`,
    `Đồng của lần chạy: ${String(shown?.coin || '').toUpperCase()}.`,
    `Giá đóng cửa đã thấy: ${shown?.price ?? ''}.`,
    `Lịch sử giá đã lộ (${shown?.priceHistory?.count || history.length} nến, bắt đầu ${shown?.priceHistory?.from || '—'} giá ${shown?.priceHistory?.startClose ?? '—'}). ${shown?.priceHistory?.note || 'Không có nến tương lai.'}`,
    olderText ? `Nến cũ đã nén: ${olderText}` : '',
    `Nến gần đây: ${historyText}`,
    formatRateContext(shown?.rate),
    `Lịch sử chơi lần này: tiền mặt ${play.cash}, đang giữ ${play.holdings}, lãi/lỗ tạm tính ${play.pnl}.`,
    `Quyết định trước: ${formatPlayRows(play.decisions)}`,
    `Lệnh đã khớp: ${formatPlayRows(play.fills)}`,
    'Kinh nghiệm đã hoàn tất của chính agent này, gồm tháng trước và các lần chạy trước của tháng này:',
    experienceText,
    'Trả JSON hành động và quy mô cho lần hỏi này.',
  ]
    .filter(Boolean)
    .join('\n');
}

function formatPlayRows(rows) {
  if (!Array.isArray(rows) || !rows.length) return 'chưa có';
  return rows
    .slice(-12)
    .map((row) => JSON.stringify(row))
    .join(' | ');
}

function buildShownFallback(ctx) {
  return {
    now: ctx.now,
    coin: ctx.coin,
    price: ctx.candle?.close ?? null,
    priceHistory: { count: ctx.candles?.length || 0, candles: recentCandles(ctx.candles) },
    rate: ctx.rate || null,
    play: {
      cash: ctx.wallet?.cash,
      holdings: ctx.wallet?.holdings?.[ctx.coin],
      pnl: null,
      decisions: [],
      fills: [],
    },
    experience: ctx.priorLessons || [],
  };
}

function recentCandles(candles, limit = 48) {
  if (!candles || typeof candles.length !== 'number') return [];
  const start = Math.max(0, candles.length - limit);
  const rows = [];
  for (let i = start; i < candles.length; i += 1) {
    const bar = typeof candles.get === 'function' ? candles.get(i) : candles[i];
    if (bar) rows.push({ t: bar.t, open: bar.open, close: bar.close });
  }
  return rows;
}
