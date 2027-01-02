import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { checkLocalAi, parseOllamaTags, parseOllamaVersion } from '../src/ai/client.js';
import { writeMonthLesson } from '../src/ai/lesson.js';
import { listVisibleLessons, readLessonsBefore, saveLesson } from '../src/ai/memory.js';
import { parseModelAction } from '../src/ai/parseAction.js';
import { LocalHourlySchool } from '../src/agents/LocalHourlySchool.js';
import { Strategy } from '../src/agents/Strategy.js';
import { getExecutor } from '../src/execution/registry.js';
import { runMonthReplay } from '../src/replay/engine.js';
import { AppError } from '../src/errors.js';

function candle(t, open, close) {
  return { t, open, high: Math.max(open, close), low: Math.min(open, close), close, volume: 1 };
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'money-trade-memory-'));
}

async function withFakeLocalAi(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    return await fn(baseUrl);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) {
        resolve(null);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

test('parses Ollama version and tags from a fake local server', async () => {
  await withFakeLocalAi((req, res) => {
    if (req.url === '/api/version') {
      send(res, 200, { version: '0.9.9-fake' });
      return;
    }
    if (req.url === '/api/tags') {
      send(res, 200, {
        models: [{ name: 'qwen2.5:7b' }, { name: 'llama3.2:3b' }],
      });
      return;
    }
    send(res, 404, { error: 'no' });
  }, async (baseUrl) => {
    const status = await checkLocalAi({
      config: { baseUrl, model: 'qwen2.5:7b' },
    });
    assert.equal(status.reachable, true);
    assert.equal(status.api, 'ollama');
    assert.equal(status.version, '0.9.9-fake');
    assert.deepEqual(status.models, ['qwen2.5:7b', 'llama3.2:3b']);
  });

  assert.equal(parseOllamaVersion({ version: '1.2.3' }), '1.2.3');
  assert.deepEqual(parseOllamaTags({ models: [{ name: 'a' }, { model: 'b' }] }), ['a', 'b']);
});

test('reports unreachable local AI in Vietnamese', async () => {
  const status = await checkLocalAi({
    config: { baseUrl: 'http://127.0.0.1:1', model: 'qwen2.5:7b' },
    timeoutMs: 200,
  });
  assert.equal(status.reachable, false);
  assert.match(status.message, /Không kết nối được API AI local/);
  assert.match(status.message, /máy đang chạy/);
});

test('lesson is skipped when the local API is down and replay still finishes', async () => {
  const dir = tempDir();
  const result = await runMonthReplay({
    monthCandles: [candle(1_000, 10, 11), candle(2_000, 11, 12)],
    month: '2026-12',
    strategy: new HoldSchool(),
  });
  const lesson = await writeMonthLesson({
    agentId: 'ma-cross',
    result,
    memoryBaseDir: dir,
    status: {
      reachable: false,
      message: 'Không kết nối được API AI local tại http://127.0.0.1:11434 trên máy đang chạy ứng dụng.',
    },
  });
  assert.equal(result.candleCount, 2);
  assert.equal(lesson.skipped, true);
  assert.equal(lesson.written, false);
  assert.match(lesson.reason, /không kết nối được/i);
  assert.equal(fs.existsSync(path.join(dir, 'memory', 'ma-cross.json')), false);
});

test('lesson file is written when the fake local API replies', async () => {
  const dir = tempDir();
  await withFakeLocalAi(async (req, res) => {
    if (req.url === '/api/version') {
      send(res, 200, { version: '0.1.0' });
      return;
    }
    if (req.url === '/api/tags') {
      send(res, 200, { models: [{ name: 'qwen2.5:7b' }] });
      return;
    }
    if (req.method === 'POST' && req.url === '/api/chat') {
      await readJson(req);
      send(res, 200, {
        message: { role: 'assistant', content: 'Tháng giấy này chỉ để xem phí và sụt giảm. Không phải lệnh thật.' },
      });
      return;
    }
    send(res, 404, { error: 'no' });
  }, async (baseUrl) => {
    const result = await runMonthReplay({
      monthCandles: [candle(1_000, 10, 11), candle(2_000, 11, 12)],
      month: '2026-11',
      strategy: new HoldSchool(),
    });
    const status = await checkLocalAi({ config: { baseUrl, model: 'qwen2.5:7b' } });
    const lesson = await writeMonthLesson({
      agentId: 'ma-cross',
      result,
      memoryBaseDir: dir,
      status,
      fetchImpl: (url, options) => fetch(url, options),
      env: { LOCAL_AI_BASE_URL: baseUrl, LOCAL_AI_MODEL: 'qwen2.5:7b' },
    });
    assert.equal(lesson.written, true);
    assert.match(lesson.lesson.text, /Tháng giấy/);
    const file = path.join(dir, 'memory', 'ma-cross.json');
    assert.equal(fs.existsSync(file), true);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.lessons[0].month, '2026-11');
    assert.equal(saved.lessons[0].notAdvice, true);
  });
});

test('memory from a later month is not visible to an earlier replay', async () => {
  const dir = tempDir();
  saveLesson(
    'ma-cross',
    { month: '2026-12', text: 'Bài học tháng 12, không được lộ sang tháng 11.', model: 'fake' },
    { baseDir: dir },
  );
  saveLesson(
    'ma-cross',
    { month: '2026-10', text: 'Bài học tháng 10 đã kết thúc.', model: 'fake' },
    { baseDir: dir },
  );

  const visibleForNovember = readLessonsBefore('ma-cross', '2026-11', { baseDir: dir });
  assert.deepEqual(
    visibleForNovember.map((row) => row.month),
    ['2026-10'],
  );
  assert.equal(
    visibleForNovember.some((row) => row.month === '2026-12'),
    false,
  );

  const school = new MemoryProbeSchool();
  await runMonthReplay({
    monthCandles: [candle(1_000, 10, 11), candle(2_000, 11, 10)],
    month: '2026-11',
    strategy: school,
    priorLessons: listVisibleLessons('ma-cross', '2026-11', { baseDir: dir }),
  });
  assert.deepEqual(school.seenMonths, ['2026-10']);
});

test('invalid hourly model output becomes hold and the raw reply is saved', async () => {
  const dir = tempDir();
  const raw = 'không phải JSON và cũng không phải buy/sell/hold';
  const school = new LocalHourlySchool({
    month: '2026-12',
    memoryBaseDir: dir,
    generate: async () => ({ ok: true, text: raw, raw }),
  });
  const candles = [];
  for (let i = 0; i < 13; i += 1) {
    candles.push(candle(1_000 + i * 300_000, 10, 10 + i));
  }
  const result = await runMonthReplay({
    monthCandles: candles,
    month: '2026-12',
    strategy: school,
  });
  assert.equal(result.fillCount, 0);
  assert.equal(parseModelAction(raw).action, 'hold');
  const rawDir = path.join(dir, 'memory', 'raw');
  const files = fs.readdirSync(rawDir);
  assert.ok(files.length >= 1);
  const saved = JSON.parse(fs.readFileSync(path.join(rawDir, files[0]), 'utf8'));
  assert.equal(saved.raw, raw);
  assert.equal(saved.parsed.action, 'hold');
});

test('live mode stays disabled', () => {
  assert.throws(() => getExecutor('live'), (error) => {
    assert.equal(error instanceof AppError, true);
    assert.equal(error.code, 'LIVE_DISABLED');
    return true;
  });
});

class HoldSchool extends Strategy {
  get id() {
    return 'ma-cross';
  }

  get name() {
    return 'hold';
  }

  decide() {
    return { action: 'hold' };
  }
}

class MemoryProbeSchool extends Strategy {
  constructor() {
    super();
    this.seenMonths = [];
  }

  get id() {
    return 'ma-cross';
  }

  get name() {
    return 'memory-probe';
  }

  decide(ctx) {
    this.seenMonths = (ctx.priorLessons || []).map((row) => row.month);
    return { action: 'hold' };
  }
}
