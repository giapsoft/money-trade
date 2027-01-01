import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { AppError } from './errors.js';
import { parseIds } from './catalog.js';
import {
  defaultProviderId,
  getProvider,
  listProviders,
} from './providers/registry.js';
import { walletService } from './walletService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(__dirname, '../../frontend');
const port = Number(process.env.PORT) || 3000;

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));

try {
  defaultProviderId();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, defaultProvider: defaultProviderId() });
});

app.get('/api/providers', (_req, res) => {
  res.json({
    default: defaultProviderId(),
    providers: listProviders(),
  });
});

app.get('/api/coins', async (req, res, next) => {
  try {
    const provider = getProvider(req.query.provider);
    const coins = await provider.listCoins(req.query.q || '');
    res.json({
      provider: provider.describe(),
      coins,
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/quotes', async (req, res, next) => {
  try {
    const provider = getProvider(req.query.provider);
    const ids = parseIds(req.query.ids);
    const payload = await provider.getQuotes(ids, req.query.vs || 'usd');
    res.json(payload);
  } catch (error) {
    next(error);
  }
});

app.get('/api/history', async (req, res, next) => {
  try {
    const provider = getProvider(req.query.provider);
    const payload = await provider.getHistory(req.query.id, req.query.vs || 'usd', req.query.range || '1d');
    res.json(payload);
  } catch (error) {
    next(error);
  }
});

app.post('/api/wallets', async (req, res, next) => {
  try {
    const wallet = await walletService.createWallet(req.body || {});
    res.status(201).json({ wallet });
  } catch (error) {
    next(error);
  }
});

app.get('/api/wallets', async (_req, res, next) => {
  try {
    const wallets = await walletService.listWallets();
    res.json({ wallets });
  } catch (error) {
    next(error);
  }
});

app.get('/api/wallets/:id', async (req, res, next) => {
  try {
    const wallet = await walletService.getWallet(req.params.id, req.query.provider);
    res.json({ wallet });
  } catch (error) {
    next(error);
  }
});

app.post('/api/wallets/:id/deposits', async (req, res, next) => {
  try {
    const result = await walletService.deposit(req.params.id, req.body?.amount);
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

app.post('/api/wallets/:id/orders', async (req, res, next) => {
  try {
    const result = await walletService.placeOrder(req.params.id, req.body || {});
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

app.get('/api/wallets/:id/transactions', async (req, res, next) => {
  try {
    const transactions = await walletService.listTransactions(req.params.id);
    res.json({ transactions });
  } catch (error) {
    next(error);
  }
});

app.use('/api', (_req, res) => {
  res.status(404).json({
    error: { code: 'NOT_FOUND', message: 'Không có API này.' },
  });
});

app.use(express.static(frontendDir));

app.get('*', (_req, res) => {
  res.sendFile(path.join(frontendDir, 'index.html'));
});

app.use((error, _req, res, _next) => {
  const status = error instanceof AppError ? error.status : error.status || 500;
  const code = error instanceof AppError ? error.code : error.code || 'INTERNAL';
  const message =
    error instanceof AppError || error.status
      ? error.message
      : 'Máy chủ gặp lỗi. Thử lại sau.';
  if (!(error instanceof AppError) && !error.status) {
    console.error(error);
  }
  res.status(status >= 400 && status < 600 ? status : 500).json({ error: { code, message } });
});

app.listen(port, '0.0.0.0', () => {
  console.log(`Price watch listening on http://127.0.0.1:${port}`);
  console.log(`Default provider: ${defaultProviderId()}`);
});
