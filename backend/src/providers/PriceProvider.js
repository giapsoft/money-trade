/**
 * Strategy interface for market-data sources.
 *
 * Route handlers talk only to this contract. A new exchange is added by writing
 * another subclass and registering it in registry.js — UI and routes stay the same.
 *
 * Methods:
 *   listCoins(query)                 -> [{ id, symbol, name }]
 *   getQuotes(ids, currency)         -> { quotes, updatedAt, ... }
 *   getHistory(id, currency, range)  -> { points, updatedAt, ... }
 */
export class PriceProvider {
  get id() {
    throw new Error('PriceProvider.id must be implemented');
  }

  get name() {
    throw new Error('PriceProvider.name must be implemented');
  }

  get currencies() {
    return ['usd'];
  }

  describe() {
    return {
      id: this.id,
      name: this.name,
      currencies: this.currencies,
    };
  }

  async listCoins(_query) {
    throw new Error('PriceProvider.listCoins must be implemented');
  }

  async getQuotes(_ids, _currency) {
    throw new Error('PriceProvider.getQuotes must be implemented');
  }

  async getHistory(_id, _currency, _range) {
    throw new Error('PriceProvider.getHistory must be implemented');
  }
}
