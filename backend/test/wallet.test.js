import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonStore } from '../src/store.js';
import { createWalletService } from '../src/walletService.js';
import { getExecutor } from '../src/execution/registry.js';
import { AppError } from '../src/errors.js';

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'money-trade-wallet-'));
  return new JsonStore(path.join(dir, 'wallets.json'));
}

function fakeProvider({ id = 'coingecko', currencies = ['usd', 'vnd'], price = 100 } = {}) {
  return {
    id,
    name: id,
    currencies,
    describe() {
      return { id, name: id, currencies };
    },
    async getQuotes(ids, currency) {
      return {
        quotes: ids.map((coinId) => ({ id: coinId, price, currency })),
      };
    },
  };
}

test('live execution is not enabled', () => {
  assert.throws(() => getExecutor('live'), (error) => {
    assert.equal(error instanceof AppError, true);
    assert.equal(error.code, 'LIVE_DISABLED');
    return true;
  });
});

test('create wallet is always paper and deposit rejects non-positive amounts', async () => {
  const service = createWalletService({
    store: tempStore(),
    resolveProvider: () => fakeProvider(),
  });
  const wallet = await service.createWallet({ name: 'Ví 1', currency: 'vnd' });
  assert.equal(wallet.mode, 'paper');
  assert.equal(wallet.cash, 0);

  await assert.rejects(() => service.deposit(wallet.id, 0), /lớn hơn 0/);
  await assert.rejects(() => service.deposit(wallet.id, -5), /lớn hơn 0/);

  const deposited = await service.deposit(wallet.id, 10_000_000);
  assert.equal(deposited.wallet.cash, 10_000_000);
});

test('buy spends quantity times quote and sell requires holdings', async () => {
  const service = createWalletService({
    store: tempStore(),
    resolveProvider: () => fakeProvider({ price: 50_000_000 }),
  });
  const a = await service.createWallet({ name: 'A', currency: 'vnd' });
  const b = await service.createWallet({ name: 'B', currency: 'vnd' });
  await service.deposit(a.id, 10_000_000);

  const bought = await service.placeOrder(a.id, {
    side: 'buy',
    coinId: 'btc',
    quantity: 0.1,
    provider: 'coingecko',
  });
  assert.equal(bought.fill.price, 50_000_000);
  assert.equal(bought.wallet.cash, 5_000_000);

  const detail = await service.getWallet(a.id, 'coingecko');
  assert.equal(detail.holdings[0].quantity, 0.1);
  assert.equal(detail.equity, 10_000_000);

  await assert.rejects(
    () =>
      service.placeOrder(a.id, {
        side: 'sell',
        coinId: 'btc',
        quantity: 1,
        provider: 'coingecko',
      }),
    /Không đủ/,
  );

  const sold = await service.placeOrder(a.id, {
    side: 'sell',
    coinId: 'btc',
    quantity: 0.04,
    provider: 'coingecko',
  });
  assert.equal(sold.wallet.cash, 7_000_000);

  const other = await service.getWallet(b.id, 'coingecko');
  assert.equal(other.cash, 0);
  assert.equal(other.holdings.length, 0);

  const history = await service.listTransactions(a.id);
  assert.deepEqual(
    history.map((tx) => tx.type),
    ['sell', 'buy', 'deposit'],
  );
});

test('VND wallet rejects Binance quotes', async () => {
  const service = createWalletService({
    store: tempStore(),
    resolveProvider: (id) =>
      id === 'binance'
        ? fakeProvider({ id: 'binance', currencies: ['usd'], price: 1 })
        : fakeProvider(),
  });
  const wallet = await service.createWallet({ name: 'VND', currency: 'vnd' });
  await service.deposit(wallet.id, 1000);
  await assert.rejects(
    () =>
      service.placeOrder(wallet.id, {
        side: 'buy',
        coinId: 'btc',
        quantity: 0.01,
        provider: 'binance',
      }),
    /không hỗ trợ VND/,
  );
});

test('failed quote rejects the order', async () => {
  const service = createWalletService({
    store: tempStore(),
    resolveProvider: () => ({
      id: 'coingecko',
      name: 'CoinGecko',
      currencies: ['usd', 'vnd'],
      async getQuotes() {
        throw new AppError('CoinGecko đang giới hạn số lần gọi.', {
          status: 429,
          code: 'RATE_LIMIT',
        });
      },
    }),
  });
  const wallet = await service.createWallet({ name: 'Q', currency: 'usd' });
  await service.deposit(wallet.id, 1000);
  await assert.rejects(
    () =>
      service.placeOrder(wallet.id, {
        side: 'buy',
        coinId: 'eth',
        quantity: 1,
        provider: 'coingecko',
      }),
    /giới hạn/,
  );
  const detail = await service.getWallet(wallet.id, 'coingecko');
  assert.equal(detail.cash, 1000);
});

test('creating a live wallet is rejected', async () => {
  const service = createWalletService({
    store: tempStore(),
    resolveProvider: () => fakeProvider(),
  });
  await assert.rejects(
    () => service.createWallet({ name: 'Live', currency: 'usd', mode: 'live' }),
    /chưa được bật/,
  );
});
