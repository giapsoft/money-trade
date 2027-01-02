import { checkLocalAi, generateLocalText } from './client.js';
import { saveLesson, saveRawReply } from './memory.js';
import { formatReplayReport } from '../replay/report.js';

const SYSTEM_PROMPT = [
  'Bạn viết ghi chú học tập ngắn sau một tháng giao dịch giấy bằng tiền ảo.',
  'Không đưa khuyến nghị đầu tư, không bảo mua hay bán, không hứa lợi nhuận.',
  'Chỉ mô tả những gì đã xảy ra trên giấy và một điều nên nhớ khi xem lại tháng sau.',
  'Viết tiếng Việt, 4 đến 8 câu, không dùng danh sách dài.',
].join(' ');

/**
 * After a paper month finishes, ask the local model for a short lesson.
 * Replay success does not depend on the model. Unreachable API => skipped.
 */
export async function writeMonthLesson({
  agentId,
  result,
  report,
  memoryBaseDir,
  env,
  fetchImpl,
  status,
} = {}) {
  const health = status || (await checkLocalAi({ env, fetchImpl }));
  if (!health.reachable) {
    return {
      skipped: true,
      written: false,
      reason: 'Bỏ qua bài học vì API AI local không kết nối được trên máy đang chạy ứng dụng.',
      status: health,
      lesson: null,
      path: null,
    };
  }

  const summary = report || formatReplayReport(result);
  const prompt = [
    'Tóm tắt tháng xem lại (tiền ảo, không phải lệnh thật):',
    summary.text,
    `Trường: ${result?.strategy?.name || agentId}`,
    'Hãy viết bài học ngắn từ tổng kết này.',
  ].join('\n');

  const generated = await generateLocalText({
    prompt,
    system: SYSTEM_PROMPT,
    env,
    fetchImpl,
    status: health,
    config: health.baseUrl
      ? { baseUrl: health.baseUrl, model: health.model }
      : undefined,
  });

  saveRawReply({
    agentId,
    month: result.month,
    kind: 'lesson',
    raw: generated.raw,
    parsed: { ok: generated.ok, text: generated.text },
    baseDir: memoryBaseDir,
  });

  if (!generated.ok || !generated.text) {
    return {
      skipped: true,
      written: false,
      reason: generated.reason
        ? `Bỏ qua bài học vì model local không trả nội dung dùng được. ${generated.reason}`
        : 'Bỏ qua bài học vì model local không trả nội dung dùng được.',
      status: health,
      lesson: null,
      path: null,
      raw: generated.raw,
    };
  }

  const saved = saveLesson(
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
        maxDrawdown: result.maxDrawdown,
      },
    },
    { baseDir: memoryBaseDir },
  );

  return {
    skipped: false,
    written: true,
    reason: null,
    status: health,
    lesson: saved.lesson,
    path: saved.path,
    raw: generated.raw,
  };
}

export function lessonSkipUnreachable() {
  return 'Bỏ qua bài học vì API AI local không kết nối được trên máy đang chạy ứng dụng.';
}
