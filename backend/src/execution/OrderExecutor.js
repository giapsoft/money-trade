/**
 * Execution seam. Replay and paper fills update a local virtual wallet only.
 * A future live executor must be a separate class and stay unwired.
 */
export class OrderExecutor {
  get mode() {
    throw new Error('OrderExecutor.mode must be implemented');
  }

  execute(_order) {
    throw new Error('OrderExecutor.execute must be implemented');
  }
}
