import test from 'node:test';
import assert from 'node:assert/strict';
import { getProvider, listProviders, registeredProviderIds } from '../src/providers/registry.js';
import { findCoin, listCatalog } from '../src/catalog.js';
import { AppError } from '../src/errors.js';

test('registry lists CoinGecko and Binance', () => {
  const ids = registeredProviderIds();
  assert.deepEqual(ids.sort(), ['binance', 'coingecko']);
  const listed = listProviders().map((p) => p.id).sort();
  assert.deepEqual(listed, ['binance', 'coingecko']);
});

test('unknown provider returns a clear error', () => {
  assert.throws(() => getProvider('kraken'), (error) => {
    assert.equal(error instanceof AppError, true);
    assert.equal(error.status, 400);
    assert.equal(error.code, 'UNKNOWN_PROVIDER');
    assert.match(error.message, /kraken/);
    return true;
  });
});

test('catalog includes default and searchable coins', () => {
  assert.equal(findCoin('bitcoin').id, 'btc');
  assert.equal(findCoin('BTCUSDT').id, 'btc');
  const hits = listCatalog('sol').map((c) => c.id);
  assert.ok(hits.includes('sol'));
  for (const id of ['btc', 'eth', 'sol', 'bnb', 'xrp']) {
    assert.ok(findCoin(id), id);
  }
});
