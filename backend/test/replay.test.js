import test from 'node:test';
import assert from 'node:assert/strict';
import { Strategy } from '../src/agents/Strategy.js';
import { getExecutor } from '../src/execution/registry.js';
import {
  DEMO_FEE_RATE,
  PaperExecutor,
  buyAllQuantity,
  roundCash,
  roundQty,
} from '../src/execution/PaperExecutor.js';
import { runMonthReplay } from '../src/replay/engine.js';
import { AppError } from '../src/errors.js';

function candle(t, open, close) {
  return { t, open, high: Math.max(open, close), low: Math.min(open, close), close, volume: 1 };
}

class ProbeSchool extends Strategy {
  constructor(actions = []) {
    super();
    this.actions = actions;
    this.step = 0;
    this.observations = [];
  }

  get id() {
    return 'probe';
  }

  get name() {
    return 'probe';
  }

  decide(ctx) {
    let maxT = -Infinity;
    for (let i = 0; i < ctx.candles.length; i += 1) {
      const bar = ctx.candles.get(i);
      assert.ok(bar.t <= ctx.now, `replay read candle ${bar.t} at decision time ${ctx.now}`);
      maxT = Math.max(maxT, bar.t);
    }
    assert.equal(ctx.candle.t, ctx.now);
    assert.equal(ctx.candles.maxTime(), ctx.now);
    this.observations.push({ now: ctx.now, maxT, visible: ctx.candles.length });
    const action = this.actions[this.step] || 'hold';
    this.step += 1;
    return { action };
  }
}

test('month replay never reads a candle later than the decision time', async () => {
  const history = [candle(1_000, 10, 10), candle(2_000, 10, 11)];
  const monthCandles = [
    candle(3_000, 11, 12),
    candle(4_000, 12, 13),
    candle(5_000, 13, 12),
    candle(6_000, 12, 11),
  ];
  const school = new ProbeSchool(['hold', 'hold', 'hold', 'hold']);
  const result = await runMonthReplay({
    historyCandles: history,
    monthCandles,
    month: '2026-12',
    strategy: school,
  });

  assert.equal(result.candleCount, 4);
  assert.equal(school.observations.length, 4);
  assert.deepEqual(
    school.observations.map((row) => row.now),
    [3_000, 4_000, 5_000, 6_000],
  );
  assert.deepEqual(
    school.observations.map((row) => row.visible),
    [3, 4, 5, 6],
  );
  for (const row of school.observations) {
    assert.ok(row.maxT <= row.now);
  }
});

test('buy-all quantity never exceeds cash after fee rounding', () => {
  const wallet = { cash: 929.16257864, holdings: {}, feesPaid: 0 };
  const executor = new PaperExecutor();
  const buyPrice = 58857.69;
  const qty = buyAllQuantity(wallet.cash, buyPrice);
  assert.ok(qty > 0);
  const before = wallet.cash;
  executor.execute({
    wallet,
    side: 'buy',
    quantity: qty,
    price: buyPrice,
    coinId: 'btc',
  });
  assert.ok(wallet.cash >= 0);
  assert.ok(wallet.cash < before);
  assert.ok(wallet.holdings.btc > 0);
});

test('buy then later sell pays fee on both sides', () => {
  const wallet = { cash: 1000, holdings: {}, feesPaid: 0 };
  const executor = new PaperExecutor();
  const buyPrice = 100;
  const qty = buyAllQuantity(wallet.cash, buyPrice);
  const buy = executor.execute({
    wallet,
    side: 'buy',
    quantity: qty,
    price: buyPrice,
    coinId: 'btc',
  });

  const expectedBuyNotional = roundCash(qty * buyPrice);
  const expectedBuyFee = roundCash(expectedBuyNotional * DEMO_FEE_RATE);
  assert.equal(buy.fee, expectedBuyFee);
  assert.equal(wallet.cash, roundCash(1000 - expectedBuyNotional - expectedBuyFee));
  assert.ok(wallet.cash < 1e-6);

  const cashAfterBuy = wallet.cash;
  const sellPrice = 110;
  const sellQty = roundQty(wallet.holdings.btc);
  const sell = executor.execute({
    wallet,
    side: 'sell',
    quantity: sellQty,
    price: sellPrice,
    coinId: 'btc',
  });
  const expectedSellNotional = roundCash(sellQty * sellPrice);
  const expectedSellFee = roundCash(expectedSellNotional * DEMO_FEE_RATE);
  assert.equal(sell.fee, expectedSellFee);
  assert.equal(wallet.cash, roundCash(cashAfterBuy + expectedSellNotional - expectedSellFee));
  assert.equal(wallet.feesPaid, roundCash(expectedBuyFee + expectedSellFee));
  assert.equal(wallet.holdings.btc, undefined);
});

test('fill price is the next candle open, not the decision candle close', async () => {
  const monthCandles = [
    candle(1_000, 90, 100),
    candle(2_000, 110, 111),
    candle(3_000, 120, 121),
    candle(4_000, 130, 131),
  ];
  const school = new ProbeSchool(['buy', 'hold', 'sell', 'hold']);
  const result = await runMonthReplay({
    historyCandles: [],
    monthCandles,
    month: '2026-01',
    startingCash: 1000,
    strategy: school,
  });

  assert.equal(result.fills.length, 2);
  assert.equal(result.fills[0].side, 'buy');
  assert.equal(result.fills[0].price, 110);
  assert.notEqual(result.fills[0].price, 100);
  assert.equal(result.fills[0].decisionClose, 100);
  assert.equal(result.fills[1].side, 'sell');
  assert.equal(result.fills[1].price, 130);
  assert.notEqual(result.fills[1].price, 121);
  assert.equal(result.fills[1].decisionClose, 121);

  const qty = result.fills[0].quantity;
  const buyNotional = roundCash(qty * 110);
  const buyFee = roundCash(buyNotional * DEMO_FEE_RATE);
  const sellNotional = roundCash(qty * 130);
  const sellFee = roundCash(sellNotional * DEMO_FEE_RATE);
  assert.equal(result.fills[0].fee, buyFee);
  assert.equal(result.fills[1].fee, sellFee);
  assert.equal(result.feesPaid, roundCash(buyFee + sellFee));
  assert.equal(result.fillCount, 2);

  const cashAfterBuy = roundCash(1000 - buyNotional - buyFee);
  const expectedEndCash = roundCash(cashAfterBuy + sellNotional - sellFee);
  assert.equal(result.cash, expectedEndCash);
});

test('live execution mode stays disabled', async () => {
  assert.throws(() => getExecutor('live'), (error) => {
    assert.equal(error instanceof AppError, true);
    assert.equal(error.code, 'LIVE_DISABLED');
    assert.match(error.message, /thật|giấy|tắt|chưa/i);
    return true;
  });
  assert.throws(() => getExecutor('real'), (error) => {
    assert.equal(error.code, 'LIVE_DISABLED');
    return true;
  });
  await assert.rejects(
    () =>
      runMonthReplay({
        monthCandles: [candle(1, 1, 1)],
        month: '2026-01',
        executionMode: 'live',
        strategy: new ProbeSchool(['hold']),
      }),
    (error) => error.code === 'LIVE_DISABLED',
  );
  assert.equal(getExecutor('paper').mode, 'paper');
});

test('rejects buys without cash and sells without holdings', () => {
  const executor = new PaperExecutor();
  assert.throws(
    () =>
      executor.execute({
        wallet: { cash: 10, holdings: {}, feesPaid: 0 },
        side: 'buy',
        quantity: 1,
        price: 100,
      }),
    (error) => error.code === 'INSUFFICIENT_CASH',
  );
  assert.throws(
    () =>
      executor.execute({
        wallet: { cash: 10, holdings: {}, feesPaid: 0 },
        side: 'sell',
        quantity: 0.1,
        price: 100,
      }),
    (error) => error.code === 'INSUFFICIENT_HOLDINGS',
  );
});
