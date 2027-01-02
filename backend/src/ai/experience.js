import { checkLocalAi, generateLocalText } from './client.js';
import { listMemoryEntries, saveExperienceRewrite } from './memory.js';
import { formatReplayReport } from '../replay/report.js';

const SYSTEM_PROMPT = [
  'Bạn viết lại kinh nghiệm giấy của chính agent sau một lần chạy bằng tiền ảo.',
  'Không đưa khuyến nghị đầu tư, không bảo mua hay bán, không hứa lợi nhuận.',
  'Chỉ mô tả những gì đã xảy ra và điều agent tự ghi lại cho lần sau.',
  'Viết tiếng Việt, 4 đến 8 câu.',
].join(' ');

/**
 * After PnL is known, ask the same local agent to rewrite its experience.
 * If the local API is unreachable, do not invent a rewrite.
 */
export async function rewriteAgentExperience({
  agentId,
  result,
  report,
  memoryBaseDir,
  env,
  fetchImpl,
  status,
  generate = generateLocalText,
  checkAi = checkLocalAi,
} = {}) {
  const health = status || (await checkAi({ env, fetchImpl }));
  if (!health?.reachable) {
    return {
      skipped: true,
      written: false,
      reason: 'Không viết lại kinh nghiệm vì API AI local không kết nối được trên máy đang chạy ứng dụng.',
      status: health || null,
      experience: null,
    };
  }

  const prior = listMemoryEntries(agentId, { baseDir: memoryBaseDir }).filter(
    (row) => row.month && result?.month && row.month < result.month,
  );
  const priorText = prior.length
    ? prior.map((row) => `${row.month} ${row.kind}: ${row.text}`).join('\n')
    : 'Chưa có kinh nghiệm tháng trước.';
  const summary = report || formatReplayReport(result);
  const generated = await generate({
    prompt: [
      'Tóm tắt lần chạy giấy vừa xong:',
      summary.text,
      `Lãi/lỗ: ${result?.pnl}. Tài sản cuối: ${result?.endEquity}. Số lần khớp: ${result?.fillCount}.`,
      'Kinh nghiệm các tháng trước của chính agent này:',
      priorText,
      'Hãy viết lại kinh nghiệm của agent từ kết quả này.',
    ].join('\n'),
    system: SYSTEM_PROMPT,
    env,
    fetchImpl,
    status: health,
    config: health.baseUrl ? { baseUrl: health.baseUrl, model: health.model } : undefined,
  });

  if (!generated.ok || !generated.text) {
    return {
      skipped: true,
      written: false,
      reason: generated.reason
        ? `Không viết lại kinh nghiệm vì model local không trả nội dung dùng được. ${generated.reason}`
        : 'Không viết lại kinh nghiệm vì model local không trả nội dung dùng được.',
      status: health,
      experience: null,
    };
  }

  const saved = saveExperienceRewrite(
    agentId,
    {
      month: result.month,
      runId: result.runId || null,
      model: health.model,
      text: generated.text,
      summary: {
        pnl: result.pnl,
        pnlPct: result.pnlPct,
        fillCount: result.fillCount,
        endEquity: result.endEquity,
      },
    },
    { baseDir: memoryBaseDir },
  );

  return {
    skipped: false,
    written: true,
    reason: null,
    status: health,
    experience: saved.experience,
    path: saved.path,
  };
}
