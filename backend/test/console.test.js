import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Strategy } from '../src/agents/Strategy.js';
import { getExecutor } from '../src/execution/registry.js';
import { createConsoleRuntime } from '../src/console/runtime.js';
import {
  createWallet,
  deleteWallet,
  listWallets,
  updateWalletLimits,
} from '../src/console/wallets.js';
import { createAgent, getAgent, listAgents } from '../src/console/agents.js';
import { listRuns, getRun } from '../src/console/runs.js';
import { listMemoryEntries, saveExperienceRewrite } from '../src/ai/memory.js';
import { parseModelAction } from '../src/ai/parseAction.js';
import { startConsoleRun } from '../src/console/service.js';
import { AppError } from '../src/errors.js';
import { writeJsonFile, agentsPath, ensureConsoleDir } from '../src/console/files.js';

function candle(t, open, close) {
  return { t, open, high: Math.max(open, close), low: Math.min(open, close), close, volume: 1 };
}

function series(count, start = 1_000) {
  return Array.from({ length: count }, (_, i) => candle(start + i * 300_000, 100 + i, 101 + i));
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'money-trade-console-'));
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class ScriptSchool extends Strategy {
  constructor(actions = []) {
    super();
    this.actions = actions;
    this.step = 0;
  }

  get id() {
    return 'script';
  }

  get name() {
    return 'script';
  }

  decide() {
    const next = this.actions[this.step] || 'hold';
    this.step += 1;
    if (next && typeof next === 'object') return next;
    return { action: next, reason: `script:${next}` };
  }
}

class HoldSchool extends Strategy {
  get id() {
    return 'hold';
  }

  get name() {
    return 'hold';
  }

  decide() {
    return { action: 'hold', reason: 'hold' };
  }
}

function runtimeFor(dir) {
  return createConsoleRuntime({
    baseDir: dir,
    memoryBaseDir: dir,
    writeLesson: false,
  });
}

test('pause stops the candle index from advancing and resume continues', async () => {
  const dir = tempDir();
  const runtime = runtimeFor(dir);
  runtime.start({
    candles: series(40),
    historyCandles: [],
    strategy: new HoldSchool(),
    wallet: { startingCash: 1000, cash: 1000, maxNotional: null, maxEquityShare: null },
    coin: 'btc',
    month: '2026-01',
    speed: 'watch',
  });

  await runtime.waitUntil((run) => run.index >= 3, { timeoutMs: 3000 });
  runtime.pause();
  await runtime.waitUntil((run) => run.status === 'paused', { timeoutMs: 3000 });
  const frozen = runtime.snapshot().index;
  await delay(250);
  assert.equal(runtime.snapshot().status, 'paused');
  assert.equal(runtime.snapshot().index, frozen);

  runtime.resume();
  await runtime.waitUntil((run) => run.index > frozen, { timeoutMs: 3000 });
  assert.ok(runtime.snapshot().index > frozen);
  runtime.stop();
  await runtime.waitUntil((run) => run.status === 'stopped' || run.status === 'done', { timeoutMs: 3000 });
});

test('stop ends early and keeps fills so far', async () => {
  const dir = tempDir();
  const runtime = runtimeFor(dir);
  runtime.start({
    candles: series(30),
    strategy: new ScriptSchool(['buy', 'hold', 'hold', 'hold', 'hold', 'hold', 'hold', 'hold']),
    wallet: { startingCash: 1000, cash: 1000 },
    coin: 'btc',
    month: '2026-01',
    speed: 'watch',
  });

  await runtime.waitUntil((run) => (run.fills || []).length >= 1, { timeoutMs: 4000 });
  const fillsBefore = runtime.snapshot().fills.length;
  runtime.stop();
  await runtime.waitUntil((run) => run.status === 'stopped', { timeoutMs: 3000 });
  const snap = runtime.snapshot();
  assert.equal(snap.status, 'stopped');
  assert.ok(snap.index < snap.total);
  assert.ok(snap.fills.length >= fillsBefore);
  assert.ok(snap.fills.length >= 1);
  assert.equal(snap.result.stoppedEarly, true);
  assert.equal(snap.result.fillCount, snap.fills.length);
});

test('wallet max-notional limit rejects an order and records the rejection', async () => {
  const dir = tempDir();
  const runtime = runtimeFor(dir);
  runtime.start({
    candles: series(6),
    strategy: new ScriptSchool(['buy', 'hold', 'hold', 'hold', 'hold', 'hold']),
    wallet: { startingCash: 1000, cash: 1000, maxNotional: 50, maxEquityShare: null },
    coin: 'btc',
    month: '2026-01',
    speed: 'fast',
  });

  await runtime.waitUntil((run) => run.status === 'done' || run.status === 'stopped', { timeoutMs: 4000 });
  const snap = runtime.snapshot();
  assert.equal(snap.fills.length, 0);
  assert.equal(snap.limitBlocked, true);
  assert.ok(snap.events.some((event) => event.type === 'reject' && event.limitBlocked));
  assert.match(snap.lastRejection.reason, /Giới hạn số tiền mỗi lệnh/);
});

test('event log records a buy and a later sell', async () => {
  const dir = tempDir();
  const runtime = runtimeFor(dir);
  runtime.start({
    candles: series(8),
    strategy: new ScriptSchool(['buy', 'hold', 'sell', 'hold', 'hold', 'hold', 'hold', 'hold']),
    wallet: { startingCash: 1000, cash: 1000 },
    coin: 'btc',
    month: '2026-01',
    speed: 'fast',
  });

  await runtime.waitUntil((run) => run.status === 'done', { timeoutMs: 4000 });
  const snap = runtime.snapshot();
  assert.equal(snap.fills.length, 2);
  assert.equal(snap.fills[0].side, 'buy');
  assert.equal(snap.fills[1].side, 'sell');
  assert.ok(snap.events.some((event) => event.type === 'buy'));
  assert.ok(snap.events.some((event) => event.type === 'sell'));
});

test('manual decision while paused is marked manual', async () => {
  const dir = tempDir();
  const runtime = runtimeFor(dir);
  runtime.start({
    candles: series(20),
    strategy: new HoldSchool(),
    wallet: { startingCash: 1000, cash: 1000 },
    coin: 'btc',
    month: '2026-01',
    speed: 'watch',
  });

  await runtime.waitUntil((run) => run.index >= 2, { timeoutMs: 3000 });
  runtime.pause();
  await runtime.waitUntil((run) => run.status === 'paused' && run.awaitingDecision, { timeoutMs: 3000 });
  runtime.manual('hold');
  runtime.resume();
  await runtime.waitUntil(
    (run) => run.decision?.manual === true && run.decision?.decidedBy === 'user',
    { timeoutMs: 3000 },
  );
  const snap = runtime.snapshot();
  assert.equal(snap.hadManual, true);
  assert.equal(snap.decision.manual, true);
  assert.equal(snap.decision.decidedBy, 'user');
  assert.ok(snap.events.some((event) => event.manual === true && event.decidedBy === 'user'));
  runtime.stop();
  await runtime.waitUntil((run) => run.status === 'stopped', { timeoutMs: 3000 });
  assert.equal(runtime.snapshot().result.pureAgentTest, false);
  assert.match(runtime.snapshot().result.report.text, /quyết định tay/);
});

test('live mode stays disabled for the console', () => {
  assert.throws(() => getExecutor('live'), (error) => {
    assert.equal(error instanceof AppError, true);
    assert.equal(error.code, 'LIVE_DISABLED');
    return true;
  });
  const dir = tempDir();
  const runtime = runtimeFor(dir);
  assert.throws(
    () =>
      runtime.start({
        candles: series(2),
        strategy: new HoldSchool(),
        executionMode: 'live',
        wallet: { startingCash: 1000, cash: 1000 },
      }),
    (error) => error.code === 'LIVE_DISABLED',
  );
});

test('wallets persist in a local file and agents can be created', () => {
  const dir = tempDir();
  const wallet = createWallet(
    { name: 'Ví thử', startingCash: 2500, maxNotional: 400, maxEquityShare: 0.5 },
    { baseDir: dir },
  );
  assert.equal(wallet.cash, 2500);
  assert.equal(wallet.maxNotional, 400);
  const listed = listWallets({ baseDir: dir });
  assert.equal(listed.length, 1);
  const file = path.join(dir, 'console', 'wallets.json');
  assert.equal(fs.existsSync(file), true);

  const agent = createAgent(
    {
      name: 'Mẫu BTC',
      prompt: 'Xem nến đã lộ. Đây là giao dịch giấy.',
    },
    { baseDir: dir },
  );
  assert.equal(agent.name, 'Mẫu BTC');
  assert.equal(agent.prompt, 'Xem nến đã lộ. Đây là giao dịch giấy.');
  assert.equal(agent.strategyType, undefined);
  assert.equal(agent.walletId, undefined);
  assert.equal(agent.coin, undefined);
  assert.equal(agent.month, undefined);
  assert.equal(agent.notAdvice, true);
});

test('start requires wallet, coin, and month', () => {
  assert.throws(
    () => startConsoleRun({ agentId: 'agent-x', coin: 'btc', month: '2026-01' }),
    (error) => error.code === 'WALLET_REQUIRED',
  );
  assert.throws(
    () => startConsoleRun({ agentId: 'agent-x', walletId: 'wallet-x', month: '2026-01' }),
    (error) => error.code === 'COIN_REQUIRED',
  );
  assert.throws(
    () => startConsoleRun({ agentId: 'agent-x', walletId: 'wallet-x', coin: 'btc' }),
    (error) => error.code === 'MONTH_REQUIRED',
  );
});

test('finished run is saved and listed newest first', async () => {
  const dir = tempDir();
  const wallet = createWallet({ name: 'Ví chạy', startingCash: 1000 }, { baseDir: dir });
  const agent = createAgent({ name: 'Agent chạy', prompt: 'Giữ nếu không chắc.' }, { baseDir: dir });
  const runtime = createConsoleRuntime({
    baseDir: dir,
    memoryBaseDir: dir,
    checkAi: async () => ({ reachable: false, message: 'API local tắt trong kiểm thử.' }),
  });
  runtime.start({
    agentId: agent.id,
    walletId: wallet.id,
    candles: series(4),
    historyCandles: [],
    coin: 'btc',
    month: '2026-01',
    speed: 'fast',
    strategy: new HoldSchool(),
  });
  await runtime.waitUntil((run) => run.status === 'done', { timeoutMs: 4000 });
  const listed = listRuns({ baseDir: dir });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].agentId, agent.id);
  assert.equal(listed[0].walletId, wallet.id);
  assert.equal(listed[0].coin, 'btc');
  assert.equal(listed[0].month, '2026-01');
  assert.equal(listed[0].status, 'done');
  const saved = getRun(listed[0].id, { baseDir: dir });
  assert.ok(saved.events.length >= 1);
  assert.equal(saved.fillCount, 0);
});

test('experience rewrite is skipped when the local AI is unreachable, and the run stays saved', async () => {
  const dir = tempDir();
  const wallet = createWallet({ name: 'Ví nhớ', startingCash: 1000 }, { baseDir: dir });
  const agent = createAgent({ name: 'Agent nhớ', prompt: 'Giữ.' }, { baseDir: dir });
  const runtime = createConsoleRuntime({
    baseDir: dir,
    memoryBaseDir: dir,
    checkAi: async () => ({
      reachable: false,
      message: 'Không kết nối được API AI local trên máy đang chạy ứng dụng.',
    }),
  });
  runtime.start({
    agentId: agent.id,
    walletId: wallet.id,
    candles: series(3),
    coin: 'btc',
    month: '2026-02',
    speed: 'fast',
  });
  await runtime.waitUntil((run) => run.status === 'done', { timeoutMs: 4000 });
  const snap = runtime.snapshot();
  assert.equal(snap.result.experienceRewrite.written, false);
  assert.match(snap.result.experienceRewrite.reason, /không kết nối được/i);
  assert.equal(listRuns({ baseDir: dir }).length, 1);
  const memory = listMemoryEntries(agent.id, { baseDir: dir });
  assert.equal(memory.length, 1);
  assert.equal(memory[0].month, '2026-02');
  assert.equal(memory[0].runId, snap.id);
  assert.match(memory[0].text, /Lãi\/lỗ/);
  assert.match(memory[0].text, /Số lần khớp/);
  assert.match(memory[0].text, /không xảy ra/);
});

test('memory is keyed by agent id', async () => {
  const dir = tempDir();
  const wallet = createWallet({ name: 'Ví A', startingCash: 1000 }, { baseDir: dir });
  const first = createAgent({ name: 'Một', prompt: 'A' }, { baseDir: dir });
  const second = createAgent({ name: 'Hai', prompt: 'B' }, { baseDir: dir });
  saveExperienceRewrite(
    first.id,
    { month: '2025-12', runId: 'run-old', text: 'Kinh nghiệm của agent một.' },
    { baseDir: dir },
  );
  assert.equal(listMemoryEntries(first.id, { baseDir: dir }).length, 1);
  assert.equal(listMemoryEntries(second.id, { baseDir: dir }).length, 0);
  assert.equal(wallet.cash, 1000);
});

test('wallet can be edited and deleted', () => {
  const dir = tempDir();
  const wallet = createWallet(
    { name: 'Ví cũ', startingCash: 1500, maxNotional: 200, maxEquityShare: 0.4 },
    { baseDir: dir },
  );
  const updated = updateWalletLimits(
    wallet.id,
    { name: 'Ví mới', maxNotional: 300, maxEquityShare: 0.6 },
    { baseDir: dir },
  );
  assert.equal(updated.name, 'Ví mới');
  assert.equal(updated.maxNotional, 300);
  deleteWallet(wallet.id, { baseDir: dir });
  assert.equal(listWallets({ baseDir: dir }).length, 0);
});

test('old agent records still load with name and prompt', () => {
  const dir = tempDir();
  ensureConsoleDir(dir);
  writeJsonFile(agentsPath(dir), {
    agents: [
      {
        id: 'agent-old',
        name: 'Agent cũ',
        prompt: '',
        strategyType: 'ma-cross',
        walletId: 'wallet-old',
        coin: 'btc',
        month: '2026-12',
      },
    ],
  });
  const listed = listAgents({ baseDir: dir });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, 'agent-old');
  assert.equal(listed[0].name, 'Agent cũ');
  assert.ok(listed[0].prompt);
  assert.equal(listed[0].strategyType, undefined);
  const opened = getAgent('agent-old', { baseDir: dir });
  assert.equal(opened.walletId, undefined);
  assert.equal(opened.coin, undefined);
});

test('decision context includes price history, play history, and prior experience', async () => {
  const dir = tempDir();
  const wallet = createWallet({ name: 'Ví ngữ cảnh', startingCash: 1000 }, { baseDir: dir });
  const agent = createAgent({ name: 'Agent ngữ cảnh', prompt: 'Xem ngữ cảnh.' }, { baseDir: dir });
  saveExperienceRewrite(
    agent.id,
    { month: '2025-11', runId: 'run-prev', text: 'Kinh nghiệm tháng trước.' },
    { baseDir: dir },
  );
  saveExperienceRewrite(
    agent.id,
    { month: '2026-03', runId: 'run-future', text: 'Không được lộ tháng đang chạy hoặc sau đó.' },
    { baseDir: dir },
  );
  const seen = [];
  class ContextSchool extends HoldSchool {
    decide(ctx) {
      seen.push(ctx.shown);
      return { action: 'hold', reason: 'hold' };
    }
  }
  const runtime = createConsoleRuntime({
    baseDir: dir,
    memoryBaseDir: dir,
    checkAi: async () => ({ reachable: false, message: 'tắt' }),
  });
  runtime.start({
    agentId: agent.id,
    walletId: wallet.id,
    candles: series(3),
    historyCandles: [candle(100, 90, 91)],
    coin: 'btc',
    month: '2026-01',
    speed: 'fast',
    strategy: new ContextSchool(),
  });
  await runtime.waitUntil((run) => run.status === 'done', { timeoutMs: 4000 });
  assert.ok(seen.length >= 1);
  const first = seen[0];
  assert.ok(first.priceHistory.candles.length >= 1);
  assert.equal(first.priceHistory.candles.at(-1).t <= first.now, true);
  assert.equal(first.rate.vnd, null);
  assert.match(first.rate.vndNote, /Không bịa tỷ giá/);
  assert.equal(typeof first.play.cash, 'number');
  assert.ok(Array.isArray(first.play.decisions));
  assert.ok(Array.isArray(first.play.fills));
  assert.deepEqual(
    first.experience.map((row) => row.month),
    ['2025-11'],
  );
});

test('model output can include an amount and the fill uses that amount', async () => {
  const parsed = parseModelAction('{"action":"buy","amount":200,"reason":"thử"}', { requireSize: true });
  assert.equal(parsed.action, 'buy');
  assert.equal(parsed.amount, 200);
  const missing = parseModelAction('{"action":"buy","reason":"thiếu"}', { requireSize: true });
  assert.equal(missing.action, 'hold');

  const dir = tempDir();
  const runtime = runtimeFor(dir);
  runtime.start({
    candles: series(4),
    strategy: new ScriptSchool([
      { action: 'buy', amount: 200, reason: 'mua một phần' },
      'hold',
      'hold',
      'hold',
    ]),
    wallet: { startingCash: 1000, cash: 1000 },
    coin: 'btc',
    month: '2026-01',
    speed: 'fast',
  });
  await runtime.waitUntil((run) => run.status === 'done', { timeoutMs: 4000 });
  const snap = runtime.snapshot();
  assert.equal(snap.fills.length, 1);
  const fill = snap.fills[0];
  const spent = fill.quantity * fill.price;
  assert.ok(spent <= 200 + 1e-6);
  assert.ok(spent > 150);
  assert.ok(snap.cash > 700);
});

test('a second run of the same month can see the first run rewritten experience', async () => {
  const dir = tempDir();
  const wallet = createWallet({ name: 'Ví cùng tháng', startingCash: 1000 }, { baseDir: dir });
  const agent = createAgent({ name: 'Agent cùng tháng', prompt: 'Giữ.' }, { baseDir: dir });
  const runtime = createConsoleRuntime({
    baseDir: dir,
    memoryBaseDir: dir,
    checkAi: async () => ({ reachable: true, model: 'fake', baseUrl: 'http://127.0.0.1:9' }),
    generate: async ({ prompt }) => {
      if (String(prompt).includes('viết lại kinh nghiệm')) {
        return { ok: true, text: 'Kinh nghiệm viết lại của lần chạy đầu tháng này.', raw: 'rewrite' };
      }
      return { ok: true, text: '{"action":"hold","reason":"xem"}', raw: 'hold' };
    },
  });
  runtime.start({
    agentId: agent.id,
    walletId: wallet.id,
    candles: series(3),
    coin: 'btc',
    month: '2026-05',
    speed: 'fast',
  });
  await runtime.waitUntil((run) => run.status === 'done', { timeoutMs: 4000 });
  const firstId = runtime.snapshot().id;

  const seen = [];
  class ContextSchool extends HoldSchool {
    decide(ctx) {
      seen.push(ctx.shown);
      return { action: 'hold', reason: 'hold' };
    }
  }
  const second = createConsoleRuntime({
    baseDir: dir,
    memoryBaseDir: dir,
    checkAi: async () => ({ reachable: false, message: 'tắt' }),
  });
  second.start({
    agentId: agent.id,
    walletId: wallet.id,
    candles: series(3),
    coin: 'btc',
    month: '2026-05',
    speed: 'fast',
    strategy: new ContextSchool(),
  });
  await second.waitUntil((run) => run.status === 'done', { timeoutMs: 4000 });
  assert.ok(seen.length >= 1);
  assert.equal(
    seen[0].experience.some((row) => row.runId === firstId && String(row.text).includes('lần chạy đầu')),
    true,
  );
  assert.equal(
    seen[0].experience.some((row) => row.runId === second.snapshot().id),
    false,
  );
});

test('a late decision can see prices from the start of the revealed window', async () => {
  const dir = tempDir();
  const seen = [];
  class ContextSchool extends HoldSchool {
    decide(ctx) {
      seen.push(ctx.shown);
      return { action: 'hold', reason: 'hold' };
    }
  }
  const runtime = runtimeFor(dir);
  runtime.start({
    candles: series(60),
    historyCandles: [candle(100, 90, 91)],
    strategy: new ContextSchool(),
    wallet: { startingCash: 1000, cash: 1000 },
    coin: 'btc',
    month: '2026-01',
    speed: 'fast',
  });
  await runtime.waitUntil((run) => run.status === 'done', { timeoutMs: 4000 });
  const late = seen.at(-1);
  assert.ok(late.priceHistory.count > 48);
  assert.equal(late.priceHistory.startClose, 91);
  assert.equal(late.priceHistory.from, 100);
  assert.equal(late.priceHistory.older[0].from, 100);
  assert.equal(late.priceHistory.older[0].open, 90);
  assert.equal(
    late.priceHistory.candles.some((row) => row.t === 100 || row.close === 91),
    false,
  );
  assert.equal(late.priceHistory.compressed, true);
  assert.match(late.priceHistory.note, /nén/);
  const future = [...(late.priceHistory.older || []), ...(late.priceHistory.candles || [])].some(
    (row) => (row.t || row.to) > late.now,
  );
  assert.equal(future, false);
});

test('experience is rewritten after the run when the local model answers', async () => {
  const dir = tempDir();
  const wallet = createWallet({ name: 'Ví viết lại', startingCash: 1000 }, { baseDir: dir });
  const agent = createAgent({ name: 'Agent viết lại', prompt: 'Giữ.' }, { baseDir: dir });
  const runtime = createConsoleRuntime({
    baseDir: dir,
    memoryBaseDir: dir,
    checkAi: async () => ({ reachable: true, model: 'fake', baseUrl: 'http://127.0.0.1:9' }),
    generate: async ({ prompt }) => {
      if (String(prompt).includes('viết lại kinh nghiệm')) {
        return { ok: true, text: 'Agent viết lại kinh nghiệm sau khi biết lãi lỗ.', raw: 'rewrite' };
      }
      return { ok: true, text: '{"action":"hold","reason":"xem"}', raw: 'hold' };
    },
  });
  runtime.start({
    agentId: agent.id,
    walletId: wallet.id,
    candles: series(3),
    coin: 'btc',
    month: '2026-04',
    speed: 'fast',
  });
  await runtime.waitUntil((run) => run.status === 'done', { timeoutMs: 4000 });
  const snap = runtime.snapshot();
  assert.equal(snap.result.experienceRewrite.written, true);
  const memory = listMemoryEntries(agent.id, { baseDir: dir });
  assert.equal(memory.some((row) => row.text.includes('viết lại kinh nghiệm')), true);
  assert.equal(memory[0].runId, snap.id);
});
