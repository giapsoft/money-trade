/**
 * Execution seam. Paper fills update the local wallet only.
 * A future live executor must be a separate class and is not wired here.
 */
export class OrderExecutor {
  get mode() {
    throw new Error('OrderExecutor.mode must be implemented');
  }

  async execute(_order) {
    throw new Error('OrderExecutor.execute must be implemented');
  }
}
