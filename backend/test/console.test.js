import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Strategy } from '../src/agents/Strategy.js';
import { getExecutor } from '../src/execution/registry.js';
import { createConsoleRuntime } from '../src/console/runtime.js';
import { createWallet, listWallets } from '../src/console/wallets.js';
import { createAgent } from '../src/console/agents.js';
import { AppError } from '../src/errors.js';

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
    const action = this.actions[this.step] || 'hold';
    this.step += 1;
    return { action, reason: `script:${action}` };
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
      strategyType: 'ma-cross',
      coin: 'btc',
      datasetCoin: 'btc',
      walletId: wallet.id,
      month: '2026-12',
    },
    { baseDir: dir },
  );
  assert.equal(agent.decideEvery, 'candle');
  assert.equal(agent.notAdvice, true);
});
