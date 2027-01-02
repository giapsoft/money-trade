import { formatMonthLabel } from './candles.js';

export function formatReplayReport(result, lesson = null) {
  const pnlSign = result.pnl > 0 ? '+' : '';
  const band = result.inTargetBand
    ? 'Có — kết quả nằm trong dải +5% đến +10% (đây là điểm số, không phải lệnh bắt buộc).'
    : 'Không — kết quả nằm ngoài dải +5% đến +10%. Thua lỗ vẫn được phép.';
  const markNote = result.markedToLastClose
    ? 'Vị thế còn mở được đánh giá theo giá đóng cửa nến cuối tháng, không bán thêm.'
    : 'Cuối tháng ví không còn BTC giấy.';

  const lines = [
    `Tháng: ${formatMonthLabel(result.month)} (${result.month})`,
    `Số nến: ${result.candleCount}`,
    `Vốn đầu: ${money(result.startEquity)} USDT ảo`,
    `Vốn cuối: ${money(result.endEquity)} USDT ảo`,
    `Lãi/lỗ sau phí: ${pnlSign}${money(result.pnl)} USDT (${pnlSign}${(result.pnlPct * 100).toFixed(2)}%)`,
    `Phí đã trả: ${money(result.feesPaid)} USDT`,
    `Số lần khớp: ${result.fillCount}`,
    `Sụt giảm tối đa: ${(result.maxDrawdown * 100).toFixed(2)}%`,
    `Dải +5% đến +10%: ${band}`,
    markNote,
    'Phí 0,10% giá trị lệnh là giả định demo, không phải báo giá từ một sàn được cấp phép tại Việt Nam.',
    'Trường mẫu cắt trung bình động không phải khuyến nghị đầu tư.',
  ];

  if (result.priorLessonMonths?.length) {
    lines.push(
      `Bài học tháng trước được phép xem: ${result.priorLessonMonths.join(', ')}. Không phải khuyến nghị đầu tư.`,
    );
  } else {
    lines.push('Không có bài học tháng trước được phép xem cho lần chạy này.');
  }

  if (lesson?.written && lesson.lesson?.text) {
    lines.push('Bài học local (ghi chú học tập, không phải khuyến nghị đầu tư):');
    lines.push(lesson.lesson.text);
  } else if (lesson?.reason) {
    lines.push(lesson.reason);
  }

  return {
    title: 'Tổng kết tháng xem lại (tiền ảo)',
    lines,
    text: lines.join('\n'),
    lesson: lesson || null,
  };
}

function money(value) {
  return Number(value).toLocaleString('vi-VN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}
