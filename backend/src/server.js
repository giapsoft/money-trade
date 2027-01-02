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
import {
  getReplayStatus,
  requestLiveExecution,
  startDownload,
  startReplay,
} from './replay/service.js';
import {
  createConsoleAgent,
  createConsoleWallet,
  deleteConsoleAgent,
  deleteConsoleWallet,
  depositConsoleWallet,
  getConsoleAgent,
  getConsoleRun,
  getConsoleStatus,
  manualConsoleDecision,
  pauseConsoleRun,
  previewHistory,
  requestLiveFromConsole,
  resumeConsoleRun,
  startConsoleDownload,
  startConsoleRun,
  stopConsoleRun,
  updateConsoleAgent,
  updateConsoleWallet,
} from './console/service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(__dirname, '../../frontend');
const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '0.0.0.0';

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

app.get('/api/replay/status', async (req, res, next) => {
  try {
    res.json(await getReplayStatus(req.query.coin || 'btc'));
  } catch (error) {
    next(error);
  }
});

app.post('/api/replay/download', (req, res, next) => {
  try {
    res.json(startDownload(req.body?.coin || req.query.coin || 'btc'));
  } catch (error) {
    next(error);
  }
});

app.post('/api/replay/start', (req, res, next) => {
  try {
    const mode = req.body?.mode || req.body?.executionMode || 'paper';
    res.json(
      startReplay({
        coin: req.body?.coin || 'btc',
        month: req.body?.month,
        strategyId: req.body?.strategy || 'ma-cross',
        executionMode: mode,
      }),
    );
  } catch (error) {
    next(error);
  }
});

app.post('/api/replay/live', (_req, _res, next) => {
  try {
    requestLiveExecution();
  } catch (error) {
    next(error);
  }
});

app.get('/api/console/status', async (req, res, next) => {
  try {
    res.json(
      await getConsoleStatus({
        coin: req.query.coin || 'btc',
        month: req.query.month || null,
      }),
    );
  } catch (error) {
    next(error);
  }
});

app.get('/api/console/preview', (req, res, next) => {
  try {
    res.json(
      previewHistory({
        coin: req.query.coin || 'btc',
        month: req.query.month || null,
        revealedUntil: req.query.revealedUntil || null,
      }),
    );
  } catch (error) {
    next(error);
  }
});

app.post('/api/console/download', (req, res, next) => {
  try {
    res.json(startConsoleDownload(req.body?.coin || req.query.coin || 'btc'));
  } catch (error) {
    next(error);
  }
});

app.post('/api/console/wallets', (req, res, next) => {
  try {
    res.json(createConsoleWallet(req.body || {}));
  } catch (error) {
    next(error);
  }
});

app.post('/api/console/wallets/:id/deposit', (req, res, next) => {
  try {
    res.json(depositConsoleWallet(req.params.id, req.body?.amount));
  } catch (error) {
    next(error);
  }
});

app.post('/api/console/wallets/:id/limits', (req, res, next) => {
  try {
    res.json(updateConsoleWallet(req.params.id, req.body || {}));
  } catch (error) {
    next(error);
  }
});

app.post('/api/console/wallets/:id', (req, res, next) => {
  try {
    res.json(updateConsoleWallet(req.params.id, req.body || {}));
  } catch (error) {
    next(error);
  }
});

app.delete('/api/console/wallets/:id', (req, res, next) => {
  try {
    res.json(deleteConsoleWallet(req.params.id));
  } catch (error) {
    next(error);
  }
});

app.post('/api/console/agents', (req, res, next) => {
  try {
    res.json(createConsoleAgent(req.body || {}));
  } catch (error) {
    next(error);
  }
});

app.get('/api/console/agents/:id', (req, res, next) => {
  try {
    res.json(getConsoleAgent(req.params.id));
  } catch (error) {
    next(error);
  }
});

app.post('/api/console/agents/:id', (req, res, next) => {
  try {
    res.json(updateConsoleAgent(req.params.id, req.body || {}));
  } catch (error) {
    next(error);
  }
});

app.delete('/api/console/agents/:id', (req, res, next) => {
  try {
    res.json(deleteConsoleAgent(req.params.id));
  } catch (error) {
    next(error);
  }
});

app.get('/api/console/runs/:id', (req, res, next) => {
  try {
    res.json(getConsoleRun(req.params.id));
  } catch (error) {
    next(error);
  }
});

app.post('/api/console/run/start', (req, res, next) => {
  try {
    res.json(startConsoleRun(req.body || {}));
  } catch (error) {
    next(error);
  }
});

app.post('/api/console/run/pause', (_req, res, next) => {
  try {
    res.json(pauseConsoleRun());
  } catch (error) {
    next(error);
  }
});

app.post('/api/console/run/resume', (_req, res, next) => {
  try {
    res.json(resumeConsoleRun());
  } catch (error) {
    next(error);
  }
});

app.post('/api/console/run/stop', (_req, res, next) => {
  try {
    res.json(stopConsoleRun());
  } catch (error) {
    next(error);
  }
});

app.post('/api/console/run/manual', (req, res, next) => {
  try {
    res.json(manualConsoleDecision(req.body || {}));
  } catch (error) {
    next(error);
  }
});

app.post('/api/console/live', (_req, _res, next) => {
  try {
    requestLiveFromConsole();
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

app.listen(port, host, () => {
  const displayHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  console.log(`Price watch listening on http://${displayHost}:${port}`);
  console.log(`Default provider: ${defaultProviderId()}`);
});
