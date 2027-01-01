import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const EMPTY = { wallets: [], transactions: [] };

/**
 * Server-side JSON store so automation can call the same wallet API later.
 * Browser localStorage is not used for balances.
 */
export class JsonStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.queue = Promise.resolve();
  }

  defaultPath() {
    return this.filePath;
  }

  async read() {
    await this.ensureFile();
    const raw = await fs.promises.readFile(this.filePath, 'utf8');
    try {
      const data = JSON.parse(raw);
      return {
        wallets: Array.isArray(data.wallets) ? data.wallets : [],
        transactions: Array.isArray(data.transactions) ? data.transactions : [],
      };
    } catch {
      return structuredClone(EMPTY);
    }
  }

  async write(data) {
    await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(data, null, 2));
    await fs.promises.rename(tmp, this.filePath);
  }

  /** Serialize read-modify-write so two orders cannot race the same file. */
  update(mutator) {
    const run = this.queue.then(async () => {
      const data = await this.read();
      const result = await mutator(data);
      await this.write(data);
      return result;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  async ensureFile() {
    try {
      await fs.promises.access(this.filePath);
    } catch {
      await this.write(structuredClone(EMPTY));
    }
  }
}

export function defaultStorePath() {
  return process.env.WALLET_DATA_PATH || path.resolve(__dirname, '../data/wallets.json');
}

export const walletStore = new JsonStore(defaultStorePath());
