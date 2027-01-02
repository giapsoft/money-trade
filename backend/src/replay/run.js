#!/usr/bin/env node
import { getExecutor } from '../execution/registry.js';
import { checkLocalAi, formatLocalAiStatusText } from '../ai/client.js';
import { writeMonthLesson } from '../ai/lesson.js';
import { listVisibleLessons } from '../ai/memory.js';
import { downloadHistory } from './download.js';
import { runMonthReplay } from './engine.js';
import { formatReplayReport } from './report.js';
import { historyExists, loadCandleFile } from './store.js';
import { selectReplayMonth } from './split.js';

const args = parseArgs(process.argv.slice(2));

if (args.help) {
  console.log(`Xem lại một tháng giao dịch giấy (tiền ảo).

  node src/replay/run.js --coin btc --month 2026-12
  node src/replay/run.js --download
  node src/replay/run.js --ai-status
  node src/replay/run.js --coin btc --month 2026-12 --strategy local-hourly
      # tắt mặc định; hỏi model local mỗi giờ mô phỏng, chậm
  node src/replay/run.js --coin btc --month 2026-12 --mode live   # bị từ chối

Không nối ví thật, không gửi lệnh lên sàn.
Bài học sau tháng không phải khuyến nghị đầu tư.`);
  process.exit(0);
}

try {
  if (args.aiStatus) {
    const status = await checkLocalAi();
    console.log(formatLocalAiStatusText(status));
    process.exit(0);
  }

  getExecutor(args.mode);

  if (args.downloadOnly) {
    const started = Date.now();
    const result = await downloadHistory({ coin: args.coin });
    console.log(`Đã tải ${result.candleCount} nến vào ${result.path}`);
    console.log(`Số trang: ${result.pages}. Thời gian: ${Date.now() - started} ms`);
    process.exit(0);
  }

  if (!historyExists(args.coin) || args.download) {
    console.log('Đang tải lịch sử BTCUSDT 5 phút từ data-api.binance.vision…');
    const started = Date.now();
    const downloaded = await downloadHistory({ coin: args.coin });
    console.log(
      `Đã tải ${downloaded.candleCount} nến (${downloaded.pages} trang) trong ${Date.now() - started} ms`,
    );
  }

  const file = loadCandleFile(args.coin);
  const selected = selectReplayMonth(file.candles, args.month);
  console.log(
    `Xem lại ${selected.month}: ${selected.monthCandles.length} nến (kỳ vọng ${selected.expectedCandles}).`,
  );
  console.log(`Lịch sử năm cũ mà agent được xem: ${selected.history.length} nến.`);

  const aiStatus = await checkLocalAi();
  console.log(formatLocalAiStatusText(aiStatus));
  if (args.strategy === 'local-hourly') {
    console.log(
      'Chế độ local-hourly đang bật: hỏi model một lần mỗi giờ mô phỏng. Tháng 31 ngày khoảng 744 lần gọi, chậm hơn nhiều so với trường mẫu.',
    );
  }

  const priorLessons = listVisibleLessons(args.strategy, selected.month);
  const started = Date.now();
  const result = await runMonthReplay({
    historyCandles: selected.history,
    monthCandles: selected.monthCandles,
    month: selected.month,
    coin: args.coin,
    strategyId: args.strategy,
    executionMode: args.mode,
    priorLessons,
  });
  const elapsed = Date.now() - started;
  const lesson = await writeMonthLesson({
    agentId: result.strategy.id,
    result,
    status: aiStatus,
  });
  const report = formatReplayReport(result, lesson);
  console.log('');
  console.log(report.title);
  console.log(report.text);
  console.log(`Thời gian xem lại: ${elapsed} ms`);
  if (selected.monthCandles.length !== selected.expectedCandles) {
    console.log(
      `Lưu ý: thiếu nến so với lịch đủ tháng (${selected.monthCandles.length}/${selected.expectedCandles}).`,
    );
  }
} catch (error) {
  console.error(error.message || error);
  process.exit(1);
}

function parseArgs(argv) {
  const out = {
    coin: 'btc',
    month: null,
    mode: 'paper',
    strategy: 'ma-cross',
    download: false,
    downloadOnly: false,
    aiStatus: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') out.help = true;
    else if (token === '--ai-status') out.aiStatus = true;
    else if (token === '--download') out.downloadOnly = argv.length === 1 || !argv.includes('--month');
    else if (token === '--coin') out.coin = argv[++i];
    else if (token === '--month') out.month = argv[++i];
    else if (token === '--mode') out.mode = argv[++i];
    else if (token === '--strategy') out.strategy = argv[++i];
  }
  if (argv.includes('--download') && argv.includes('--month')) {
    out.download = true;
    out.downloadOnly = false;
  }
  return out;
}
