const WATCHLIST_KEY = 'money-trade.watchlist';
const PREFS_KEY = 'money-trade.prefs';
const DEFAULT_WATCHLIST = ['btc', 'eth'];
const REFRESH_MS = { coingecko: 90_000, binance: 20_000 };

const state = {
  providers: [],
  defaultProvider: 'coingecko',
  provider: 'coingecko',
  currency: 'usd',
  range: '1d',
  watchlist: loadWatchlist(),
  coins: [],
  lastOrderMessage: '',
  lastWalletId: null,
  quotes: null,
  history: null,
  wallets: null,
  walletDetail: null,
  walletTx: null,
  walletCoins: null,
  screen: null,
  searchQuery: '',
  refreshing: false,
  replayStatus: null,
  replayPoll: null,
  consoleCoin: 'btc',
  consoleMonth: '',
  selectedAgentId: '',
  selectedWalletId: '',
  selectedRunId: '',
  agentDetail: null,
  savedRun: null,
  agentDetailLoading: false,
  consolePanel: 'data',
  consolePanelUserPicked: false,
};

const viewEl = document.getElementById('view');
const bannerEl = document.getElementById('banner');
const providerSelect = document.getElementById('provider-select');
const providerNote = document.getElementById('provider-note');
const attributionEl = document.getElementById('attribution');

let priceTimer = null;

init().catch((error) => showError(error.message));

async function init() {
  const prefs = loadPrefs();
  const payload = await api('/api/providers');
  state.providers = payload.providers || [];
  state.defaultProvider = payload.default || 'coingecko';
  state.provider = prefs.provider || state.defaultProvider;
  state.currency = prefs.currency || 'usd';
  if (!state.providers.some((p) => p.id === state.provider)) {
    state.provider = state.defaultProvider;
  }
  fillProviderSelect();
  bindChrome();
  window.addEventListener('hashchange', () => renderRoute());
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && isPriceRoute()) {
      refreshCurrentPrices({ quiet: true });
    }
    schedulePriceRefresh();
  });
  await renderRoute();
}

function bindChrome() {
  providerSelect.addEventListener('change', async () => {
    state.provider = providerSelect.value;
    ensureCurrencySupported();
    savePrefs();
    await renderRoute({ control: providerSelect });
  });

  document.querySelectorAll('[data-currency]').forEach((button) => {
    button.addEventListener('click', async () => {
      if (button.disabled) return;
      state.currency = button.dataset.currency;
      savePrefs();
      syncCurrencyButtons();
      await renderRoute({ control: button });
    });
  });

  document.querySelectorAll('[data-tab]').forEach((tab) => {
    tab.addEventListener('click', () => setBusy(tab, true, tab.textContent));
  });
}

function fillProviderSelect() {
  providerSelect.innerHTML = state.providers
    .map((provider) => `<option value="${provider.id}">${escapeHtml(provider.name)}</option>`)
    .join('');
  providerSelect.value = state.provider;
}

function currentProvider() {
  return state.providers.find((p) => p.id === state.provider) || state.providers[0];
}

function ensureCurrencySupported() {
  const provider = currentProvider();
  const allowed = provider?.currencies || ['usd'];
  if (!allowed.includes(state.currency)) {
    state.currency = allowed[0];
  }
  syncCurrencyButtons();
}

function syncCurrencyButtons() {
  const allowed = currentProvider()?.currencies || ['usd'];
  document.querySelectorAll('[data-currency]').forEach((button) => {
    const code = button.dataset.currency;
    button.disabled = !allowed.includes(code);
    button.setAttribute('aria-pressed', String(state.currency === code));
    button.title = button.disabled ? 'Nguồn này không hỗ trợ VND' : '';
  });
}

function updateFooter() {
  const provider = currentProvider();
  providerNote.textContent = provider?.priceNote || '';
  attributionEl.hidden = provider?.id !== 'coingecko';
}

function parseRoute() {
  const hash = location.hash.replace(/^#/, '') || '/';
  if (hash === '/replay') return { name: 'replay' };
  const coinMatch = hash.match(/^\/coin\/([a-z0-9-]+)$/i);
  if (coinMatch) return { name: 'coin', id: coinMatch[1].toLowerCase() };
  if (hash === '/wallets') return { name: 'wallets' };
  const walletMatch = hash.match(/^\/wallets\/([a-z0-9-]+)$/i);
  if (walletMatch) return { name: 'wallet', id: walletMatch[1] };
  return { name: 'home' };
}

function routeKey(route = parseRoute()) {
  return route.id ? `${route.name}:${route.id}` : route.name;
}

function isPriceRoute(route = parseRoute()) {
  return route.name === 'home' || route.name === 'coin';
}

function syncTabs(routeName) {
  const wallets = routeName === 'wallets' || routeName === 'wallet';
  const replay = routeName === 'replay';
  document.querySelectorAll('[data-tab]').forEach((tab) => {
    let active = false;
    if (replay) active = tab.dataset.tab === 'replay';
    else if (wallets) active = tab.dataset.tab === 'wallets';
    else active = tab.dataset.tab === 'prices';
    tab.setAttribute('aria-current', active ? 'page' : 'false');
    setBusy(tab, false);
  });
}

function orderProviderFor(currency) {
  if (currency === 'vnd') return 'coingecko';
  return state.provider;
}

function screenDrawn(key) {
  return state.screen === key && Boolean(viewEl.querySelector('[data-screen]'));
}

function showFirstLoad(message) {
  viewEl.innerHTML = `<section class="card" data-loading="1"><p class="muted">${escapeHtml(message)}</p></section>`;
}

async function renderRoute({ control } = {}) {
  ensureCurrencySupported();
  providerSelect.value = state.provider;
  updateFooter();
  const route = parseRoute();
  syncTabs(route.name);
  if (control) setBusy(control, true);

  try {
    if (route.name === 'coin') {
      stopReplayPoll();
      await renderDetail(route.id);
    } else if (route.name === 'wallets') {
      stopReplayPoll();
      await renderWallets();
    } else if (route.name === 'wallet') {
      stopReplayPoll();
      await renderWallet(route.id);
    } else if (route.name === 'replay') {
      await renderReplay();
    } else {
      stopReplayPoll();
      await renderHome();
    }
  } finally {
    if (control) setBusy(control, false);
    document.querySelectorAll('[data-tab]').forEach((tab) => setBusy(tab, false));
    schedulePriceRefresh();
  }
}

async function renderHome({ quiet = false, control } = {}) {
  const key = 'home';
  const already = screenDrawn(key) || (state.quotes && state.screen === key);
  if (!already && !state.quotes) showFirstLoad('Đang tải giá…');
  else if (state.quotes && !screenDrawn(key)) paintHome();

  if (control) setBusy(control, true, 'Đang làm mới…');
  try {
    const coinsPayload = await api(`/api/coins?provider=${encodeURIComponent(state.provider)}`);
    state.coins = coinsPayload.coins || [];
    if (!state.watchlist.length) {
      state.quotes = {
        provider: coinsPayload.provider,
        quotes: [],
        updatedAt: new Date().toISOString(),
        cached: false,
      };
    } else {
      state.quotes = await api(
        `/api/quotes?provider=${encodeURIComponent(state.provider)}` +
          `&ids=${encodeURIComponent(state.watchlist.join(','))}` +
          `&vs=${encodeURIComponent(state.currency)}`,
      );
    }
    if (parseRoute().name === 'home') {
      paintHome();
      if (!quiet) showWarning(state.quotes);
      else showWarning(state.quotes);
    }
  } catch (error) {
    if (!already) {
      showError(error.message);
      viewEl.innerHTML = `
        <section class="card">
          <h1>Không tải được giá</h1>
          <p>${escapeHtml(error.message)}</p>
          <button type="button" class="primary" id="retry-home">Thử lại</button>
        </section>`;
      document.getElementById('retry-home')?.addEventListener('click', () => renderHome());
    } else {
      showError(error.message);
    }
  } finally {
    if (control) setBusy(control, false);
  }
}

function paintHome() {
  const quotes = state.quotes?.quotes || [];
  const byId = new Map(quotes.map((q) => [q.id, q]));
  const rows = state.watchlist
    .map((id) => byId.get(id) || state.coins.find((c) => c.id === id))
    .filter(Boolean)
    .map((coin) => quoteRow(coin))
    .join('');

  viewEl.innerHTML = `
    <section class="card" data-screen="home">
      <div class="meta-row">
        <div>
          <h1>Danh sách theo dõi</h1>
          <p class="muted">Nguồn: ${escapeHtml(state.quotes?.provider?.name || currentProvider()?.name || '')}</p>
        </div>
        <button type="button" class="ghost" id="refresh-home">Làm mới</button>
      </div>
      <p class="muted" id="home-updated">Cập nhật: ${formatTime(state.quotes?.updatedAt)}${state.quotes?.cached ? ' · bộ nhớ đệm' : ''}</p>
      ${
        rows
          ? `<ul class="coin-list">${rows}</ul>`
          : `<p class="empty">Chưa có đồng nào. Tìm và thêm bên dưới.</p>`
      }
    </section>
    <section class="card search">
      <h2>Thêm đồng</h2>
      <label class="field">
        <span>Tìm theo tên hoặc mã</span>
        <input id="coin-search" type="search" placeholder="Ví dụ: SOL, BNB, XRP" autocomplete="off" value="${escapeHtml(state.searchQuery)}" />
      </label>
      <div id="search-results" class="search-results"></div>
    </section>
  `;
  state.screen = 'home';

  document.getElementById('refresh-home')?.addEventListener('click', (event) => {
    renderHome({ control: event.currentTarget });
  });
  const search = document.getElementById('coin-search');
  const paintSearch = () => {
    state.searchQuery = search.value;
    paintSearchResults(search.value);
  };
  search.addEventListener('input', paintSearch);
  paintSearch();
}

function quoteRow(coin) {
  const change = formatChange(coin.change24h);
  return `
    <li>
      <a class="coin-row" href="#/coin/${encodeURIComponent(coin.id)}">
        <span class="coin-id">
          <strong>${escapeHtml(coin.symbol || coin.id.toUpperCase())}</strong>
          <span class="muted">${escapeHtml(coin.name || '')}</span>
        </span>
        <span class="coin-price">
          <div class="price">${coin.price == null ? '—' : formatPrice(coin.price, state.currency)}</div>
          <div class="change ${change.cls}">${change.text}</div>
        </span>
      </a>
    </li>`;
}

function paintSearchResults(query) {
  const box = document.getElementById('search-results');
  if (!box) return;
  const q = query.trim().toLowerCase();
  const matches = state.coins.filter((coin) => {
    if (!q) return ['sol', 'bnb', 'xrp', 'ada', 'doge'].includes(coin.id);
    return (
      coin.id.includes(q) ||
      coin.symbol.toLowerCase().includes(q) ||
      coin.name.toLowerCase().includes(q)
    );
  });

  if (!matches.length) {
    box.innerHTML = `<p class="empty">Không thấy đồng phù hợp.</p>`;
    return;
  }

  box.innerHTML = matches
    .map((coin) => {
      const watched = state.watchlist.includes(coin.id);
      return `
        <div class="search-item">
          <span><strong>${escapeHtml(coin.symbol)}</strong> · ${escapeHtml(coin.name)}</span>
          <button type="button" class="${watched ? 'danger' : 'primary'}" data-coin="${coin.id}">
            ${watched ? 'Bỏ' : 'Thêm'}
          </button>
        </div>`;
    })
    .join('');

  box.querySelectorAll('button[data-coin]').forEach((button) => {
    button.addEventListener('click', async () => {
      setBusy(button, true, button.textContent === 'Bỏ' ? 'Đang bỏ…' : 'Đang thêm…');
      toggleWatch(button.dataset.coin);
      await renderHome({ quiet: true });
    });
  });
}

async function renderDetail(id, { control } = {}) {
  const key = `coin:${id}`;
  const already = screenDrawn(key);
  if (!already && !(state.screen === key && state.quotes)) {
    if (state.quotes?.quotes?.[0]?.id === id && state.history) paintDetail(id);
    else showFirstLoad('Đang tải chi tiết…');
  }

  if (control) setBusy(control, true);
  try {
    const [quotesPayload, historyPayload] = await Promise.all([
      api(
        `/api/quotes?provider=${encodeURIComponent(state.provider)}` +
          `&ids=${encodeURIComponent(id)}&vs=${encodeURIComponent(state.currency)}`,
      ),
      api(
        `/api/history?provider=${encodeURIComponent(state.provider)}` +
          `&id=${encodeURIComponent(id)}&vs=${encodeURIComponent(state.currency)}` +
          `&range=${encodeURIComponent(state.range)}`,
      ),
    ]);
    state.quotes = quotesPayload;
    state.history = historyPayload;
    if (parseRoute().name === 'coin' && parseRoute().id === id) {
      paintDetail(id);
      showWarning(historyPayload.warning ? historyPayload : quotesPayload);
    }
  } catch (error) {
    if (!already) {
      showError(error.message);
      viewEl.innerHTML = `
        <section class="card">
          <a href="#/" class="muted">← Danh sách</a>
          <h1>Không tải được đồng này</h1>
          <p>${escapeHtml(error.message)}</p>
          <button type="button" class="primary" id="retry-detail">Thử lại</button>
        </section>`;
      document.getElementById('retry-detail')?.addEventListener('click', () => renderDetail(id));
    } else {
      showError(error.message);
    }
  } finally {
    if (control) setBusy(control, false);
  }
}

function paintDetail(id) {
  const quote = state.quotes?.quotes?.[0];
  const change = formatChange(quote?.change24h);
  const watched = state.watchlist.includes(id);
  viewEl.innerHTML = `
    <section class="card" data-screen="coin:${escapeHtml(id)}">
      <div class="toolbar">
        <a href="#/">← Danh sách</a>
        <button type="button" class="${watched ? 'danger' : 'primary'}" id="toggle-watch">
          ${watched ? 'Bỏ theo dõi' : 'Thêm theo dõi'}
        </button>
      </div>
      <p class="muted">${escapeHtml(quote?.name || id)} · ${escapeHtml(state.quotes?.provider?.name || '')}</p>
      <h1>${escapeHtml(quote?.symbol || id.toUpperCase())}</h1>
      <div class="hero-price">${quote?.price == null ? '—' : formatPrice(quote.price, state.currency)}</div>
      <p class="change ${change.cls}">24 giờ: ${change.text}</p>
      <p class="muted">Cập nhật: ${formatTime(state.quotes?.updatedAt)}${state.quotes?.cached ? ' · bộ nhớ đệm' : ''}</p>
    </section>
    <section class="card">
      <div class="range-row">
        <h2>Lịch sử giá</h2>
        <div class="seg" role="group" aria-label="Khoảng biểu đồ">
          ${['1d', '7d', '30d']
            .map(
              (range) =>
                `<button type="button" class="seg-btn" data-range="${range}" aria-pressed="${state.range === range}">${rangeLabel(range)}</button>`,
            )
            .join('')}
        </div>
      </div>
      <div class="chart-wrap" id="chart"></div>
      <p class="muted">Cập nhật biểu đồ: ${formatTime(state.history?.updatedAt)}</p>
    </section>
  `;
  state.screen = `coin:${id}`;

  document.getElementById('toggle-watch')?.addEventListener('click', async (event) => {
    setBusy(event.currentTarget, true, 'Đang lưu…');
    toggleWatch(id);
    paintDetail(id);
  });
  viewEl.querySelectorAll('[data-range]').forEach((button) => {
    button.addEventListener('click', async () => {
      state.range = button.dataset.range;
      await renderDetail(id, { control: button });
    });
  });
  drawChart(document.getElementById('chart'), state.history?.points || []);
}

function drawChart(container, points) {
  if (!container) return;
  if (!points.length) {
    container.innerHTML = `<p class="empty">Chưa có dữ liệu biểu đồ.</p>`;
    return;
  }

  const width = 640;
  const height = 260;
  const pad = { l: 12, r: 12, t: 16, b: 28 };
  const prices = points.map((p) => p.price);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const span = max - min || 1;
  const innerW = width - pad.l - pad.r;
  const innerH = height - pad.t - pad.b;

  const coords = points.map((point, index) => {
    const x = pad.l + (points.length === 1 ? innerW / 2 : (index / (points.length - 1)) * innerW);
    const y = pad.t + (1 - (point.price - min) / span) * innerH;
    return [x, y];
  });

  const line = coords.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${line} L${coords.at(-1)[0].toFixed(1)},${(height - pad.b).toFixed(1)} L${coords[0][0].toFixed(1)},${(height - pad.b).toFixed(1)} Z`;
  const up = prices.at(-1) >= prices[0];
  const color = up ? '#3dd68c' : '#ff6b7a';
  const start = formatChartTime(points[0].t);
  const end = formatChartTime(points.at(-1).t);

  container.innerHTML = `
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Biểu đồ giá">
      <path d="${area}" fill="${color}" opacity="0.16"></path>
      <path d="${line}" fill="none" stroke="${color}" stroke-width="2.5"></path>
      <text x="${pad.l}" y="${height - 8}" fill="#9aabbd" font-size="12">${escapeHtml(start)}</text>
      <text x="${width - pad.r}" y="${height - 8}" fill="#9aabbd" font-size="12" text-anchor="end">${escapeHtml(end)}</text>
    </svg>
    <p class="muted">Thấp ${formatPrice(min, state.currency)} · Cao ${formatPrice(max, state.currency)}</p>
  `;
}

async function renderWallets() {
  const key = 'wallets';
  if (!screenDrawn(key)) {
    if (state.wallets) paintWallets(state.wallets);
    else showFirstLoad('Đang tải ví giấy…');
  }
  try {
    const payload = await api('/api/wallets');
    state.wallets = payload.wallets || [];
    if (parseRoute().name === 'wallets') {
      paintWallets(state.wallets);
      bannerEl.hidden = true;
    }
  } catch (error) {
    if (!screenDrawn(key) && !state.wallets) {
      showError(error.message);
      viewEl.innerHTML = `
        <section class="card">
          <h1>Không tải được ví</h1>
          <p>${escapeHtml(error.message)}</p>
          <button type="button" class="primary" id="retry-wallets">Thử lại</button>
        </section>`;
      document.getElementById('retry-wallets')?.addEventListener('click', renderWallets);
    } else {
      showError(error.message);
    }
  }
}

function paintWallets(wallets) {
  const rows = wallets
    .map(
      (wallet) => `
      <li>
        <a class="coin-row" href="#/wallets/${encodeURIComponent(wallet.id)}">
          <span class="coin-id">
            <strong>${escapeHtml(wallet.name)}</strong>
            <span class="muted">Giấy · ${escapeHtml(wallet.currency.toUpperCase())}</span>
          </span>
          <span class="coin-price">
            <div class="price">${formatPrice(wallet.cash, wallet.currency)}</div>
            <div class="muted">tiền mặt ảo</div>
          </span>
        </a>
      </li>`,
    )
    .join('');

  const draftName = document.querySelector('#create-wallet input[name="name"]')?.value || '';
  const draftCurrency = document.querySelector('#create-wallet select[name="currency"]')?.value || 'vnd';

  viewEl.innerHTML = `
    <section class="card" data-screen="wallets">
      <h1>Ví giấy</h1>
      <p class="muted">Tiền ảo trên máy chủ. Không nối ví thật, không gửi lệnh lên sàn.</p>
      ${rows ? `<ul class="coin-list">${rows}</ul>` : `<p class="empty">Chưa có ví. Tạo ví bên dưới.</p>`}
    </section>
    <section class="card">
      <h2>Tạo ví giấy</h2>
      <form id="create-wallet" class="stack">
        <label class="field">
          <span>Tên ví</span>
          <input name="name" type="text" maxlength="40" placeholder="Ví 1" required value="${escapeHtml(draftName)}" />
        </label>
        <label class="field">
          <span>Đơn vị</span>
          <select name="currency">
            <option value="vnd"${draftCurrency === 'vnd' ? ' selected' : ''}>VND</option>
            <option value="usd"${draftCurrency === 'usd' ? ' selected' : ''}>USD</option>
          </select>
        </label>
        <button type="submit" class="primary">Tạo ví</button>
      </form>
    </section>
  `;
  state.screen = 'wallets';

  document.getElementById('create-wallet')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    setBusy(button, true, 'Đang tạo…');
    try {
      const payload = await api('/api/wallets', {
        method: 'POST',
        body: JSON.stringify({
          name: form.name.value,
          currency: form.currency.value,
        }),
      });
      state.wallets = [...(state.wallets || []), payload.wallet];
      location.hash = `#/wallets/${payload.wallet.id}`;
    } catch (error) {
      showError(error.message);
      setBusy(button, false);
    }
  });
}

async function renderWallet(id, { control } = {}) {
  if (state.lastWalletId !== id) {
    state.lastOrderMessage = '';
    state.lastWalletId = id;
  }
  const key = `wallet:${id}`;
  if (!screenDrawn(key)) {
    if (state.walletDetail?.id === id) {
      paintWallet(state.walletDetail, state.walletTx || [], state.walletCoins || [], orderProviderFor(state.walletDetail.currency));
    } else {
      showFirstLoad('Đang tải ví…');
    }
  }
  if (control) setBusy(control, true);

  try {
    const list = await api('/api/wallets');
    state.wallets = list.wallets || [];
    const summary = state.wallets.find((wallet) => wallet.id === id);
    if (!summary) throw new Error('Không tìm thấy ví.');
    const provider = orderProviderFor(summary.currency);
    const [detailPayload, txPayload, coinsPayload] = await Promise.all([
      api(`/api/wallets/${encodeURIComponent(id)}?provider=${encodeURIComponent(provider)}`),
      api(`/api/wallets/${encodeURIComponent(id)}/transactions`),
      api(`/api/coins?provider=${encodeURIComponent(provider)}`),
    ]);
    state.walletDetail = detailPayload.wallet;
    state.walletTx = txPayload.transactions || [];
    state.walletCoins = coinsPayload.coins || [];
    if (parseRoute().name === 'wallet' && parseRoute().id === id) {
      paintWallet(state.walletDetail, state.walletTx, state.walletCoins, provider);
      if (detailPayload.wallet.valuationWarning) {
        bannerEl.hidden = false;
        bannerEl.className = 'banner';
        bannerEl.textContent = detailPayload.wallet.valuationWarning;
      } else if (!bannerEl.classList.contains('error')) {
        bannerEl.hidden = true;
      }
    }
  } catch (error) {
    if (!screenDrawn(key) && state.walletDetail?.id !== id) {
      showError(error.message);
      viewEl.innerHTML = `
        <section class="card">
          <a href="#/wallets">← Ví giấy</a>
          <h1>Không mở được ví</h1>
          <p>${escapeHtml(error.message)}</p>
          <button type="button" class="primary" id="retry-wallet">Thử lại</button>
        </section>`;
      document.getElementById('retry-wallet')?.addEventListener('click', () => renderWallet(id));
    } else {
      showError(error.message);
    }
  } finally {
    if (control) setBusy(control, false);
  }
}

function paintWallet(wallet, transactions, coins, provider) {
  const holdings = (wallet.holdings || [])
    .map(
      (row) => `
      <li class="search-item">
        <span>
          <strong>${escapeHtml(row.symbol)}</strong>
          · ${escapeHtml(String(row.quantity))}
        </span>
        <span class="price">${row.value == null ? '—' : formatPrice(row.value, wallet.currency)}</span>
      </li>`,
    )
    .join('');

  const history = transactions
    .map((tx) => {
      const label = { deposit: 'Nạp', buy: 'Mua', sell: 'Bán' }[tx.type] || tx.type;
      const coin = tx.coinId ? tx.coinId.toUpperCase() : '';
      return `
        <li class="tx-row">
          <div>
            <strong>${label}${coin ? ` ${escapeHtml(coin)}` : ''}</strong>
            <div class="muted">${formatTime(tx.time)}${tx.provider ? ` · ${escapeHtml(tx.provider)}` : ''}</div>
          </div>
          <div class="coin-price">
            <div>${tx.quantity == null ? '' : escapeHtml(String(tx.quantity))}${tx.price == null ? '' : ` @ ${formatPrice(tx.price, wallet.currency)}`}</div>
            <div class="${tx.cashChange >= 0 ? 'up' : 'down'}">${tx.cashChange >= 0 ? '+' : ''}${formatPrice(tx.cashChange, wallet.currency)}</div>
          </div>
        </li>`;
    })
    .join('');

  const coinOptions = coins
    .map((coin) => `<option value="${coin.id}">${escapeHtml(coin.symbol)} · ${escapeHtml(coin.name)}</option>`)
    .join('');

  const depositAmount = document.querySelector('#deposit-form input[name="amount"]')?.value || '';
  const orderCoin = document.querySelector('#order-form select[name="coinId"]')?.value || '';
  const orderQty = document.querySelector('#order-form input[name="quantity"]')?.value || '';

  viewEl.innerHTML = `
    <section class="card" data-screen="wallet:${escapeHtml(wallet.id)}">
      <div class="toolbar">
        <a href="#/wallets">← Ví giấy</a>
        <span class="muted">Chế độ giấy</span>
      </div>
      <h1>${escapeHtml(wallet.name)}</h1>
      <p class="muted">Tiền ảo · ${escapeHtml(wallet.currency.toUpperCase())} · giá từ ${escapeHtml(provider)}</p>
      <div class="stat-grid">
        <div><span class="muted">Tiền mặt</span><strong id="wallet-cash">${formatPrice(wallet.cash, wallet.currency)}</strong></div>
        <div><span class="muted">Holdings</span><strong>${wallet.holdingsValue == null ? '—' : formatPrice(wallet.holdingsValue, wallet.currency)}</strong></div>
        <div><span class="muted">Tổng</span><strong>${wallet.equity == null ? '—' : formatPrice(wallet.equity, wallet.currency)}</strong></div>
      </div>
    </section>
    <section class="card">
      <h2>Nạp tiền ảo</h2>
      <form id="deposit-form" class="stack">
        <label class="field">
          <span>Số tiền</span>
          <input name="amount" type="number" min="1" step="any" required value="${escapeHtml(depositAmount)}" />
        </label>
        <button type="submit" class="primary">Nạp</button>
      </form>
    </section>
    <section class="card">
      <h2>Mua / bán giấy</h2>
      <p class="muted">Khớp ngay theo giá hiện tại của nguồn đã chọn. Lệnh theo số lượng coin.</p>
      <form id="order-form" class="stack">
        <label class="field">
          <span>Coin</span>
          <select name="coinId">${coinOptions}</select>
        </label>
        <label class="field">
          <span>Số lượng</span>
          <input name="quantity" type="number" min="0" step="any" placeholder="0.01" required value="${escapeHtml(orderQty)}" />
        </label>
        <div class="toolbar">
          <button type="submit" class="primary" data-side="buy">Mua</button>
          <button type="submit" class="danger" data-side="sell">Bán</button>
        </div>
      </form>
      <p id="order-result" class="muted">${escapeHtml(state.lastOrderMessage || '')}</p>
    </section>
    <section class="card">
      <h2>Holdings</h2>
      ${holdings ? `<ul class="search-results">${holdings}</ul>` : `<p class="empty">Chưa giữ coin nào.</p>`}
    </section>
    <section class="card">
      <h2>Lịch sử</h2>
      ${history ? `<ul class="tx-list">${history}</ul>` : `<p class="empty">Chưa có giao dịch.</p>`}
    </section>
  `;
  state.screen = `wallet:${wallet.id}`;
  if (orderCoin) {
    const select = document.querySelector('#order-form select[name="coinId"]');
    if (select) select.value = orderCoin;
  }

  document.getElementById('deposit-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = event.currentTarget.querySelector('button[type="submit"]');
    setBusy(button, true, 'Đang nạp…');
    try {
      await api(`/api/wallets/${encodeURIComponent(wallet.id)}/deposits`, {
        method: 'POST',
        body: JSON.stringify({ amount: Number(event.currentTarget.amount.value) }),
      });
      await renderWallet(wallet.id);
    } catch (error) {
      showError(error.message);
      setBusy(button, false);
    }
  });

  const orderForm = document.getElementById('order-form');
  orderForm?.querySelectorAll('button[data-side]').forEach((button) => {
    button.addEventListener('click', () => {
      orderForm.dataset.side = button.dataset.side;
    });
  });
  orderForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const side = orderForm.dataset.side || 'buy';
    const button = orderForm.querySelector(`button[data-side="${side}"]`);
    const resultEl = document.getElementById('order-result');
    setBusy(button, true, side === 'buy' ? 'Đang mua…' : 'Đang bán…');
    try {
      const payload = await api(`/api/wallets/${encodeURIComponent(wallet.id)}/orders`, {
        method: 'POST',
        body: JSON.stringify({
          side,
          coinId: orderForm.coinId.value,
          quantity: Number(orderForm.quantity.value),
          provider,
        }),
      });
      state.lastOrderMessage = `${side === 'buy' ? 'Đã mua' : 'Đã bán'} ${payload.fill.quantity} ${payload.fill.symbol} @ ${formatPrice(payload.fill.price, wallet.currency)}`;
      bannerEl.hidden = true;
      await renderWallet(wallet.id);
    } catch (error) {
      showError(error.message);
      if (resultEl) resultEl.textContent = error.message;
      setBusy(button, false);
    }
  });
}

function refreshMs() {
  return REFRESH_MS[state.provider] || REFRESH_MS.coingecko;
}

function schedulePriceRefresh() {
  if (priceTimer) {
    clearTimeout(priceTimer);
    priceTimer = null;
  }
  if (!isPriceRoute()) return;
  const delay = document.hidden ? refreshMs() * 3 : refreshMs();
  priceTimer = setTimeout(async () => {
    if (!document.hidden) await refreshCurrentPrices({ quiet: true });
    schedulePriceRefresh();
  }, delay);
}

async function refreshCurrentPrices({ quiet = true } = {}) {
  if (state.refreshing || document.hidden) return;
  const route = parseRoute();
  if (!isPriceRoute(route)) return;
  state.refreshing = true;
  try {
    if (route.name === 'coin') await renderDetail(route.id);
    else await renderHome({ quiet });
  } finally {
    state.refreshing = false;
  }
}

function toggleWatch(id) {
  if (state.watchlist.includes(id)) {
    state.watchlist = state.watchlist.filter((item) => item !== id);
  } else {
    state.watchlist = [...state.watchlist, id];
  }
  localStorage.setItem(WATCHLIST_KEY, JSON.stringify(state.watchlist));
}

function loadWatchlist() {
  try {
    const parsed = JSON.parse(localStorage.getItem(WATCHLIST_KEY) || 'null');
    if (Array.isArray(parsed) && parsed.length) return parsed;
  } catch {
    /* ignore */
  }
  return [...DEFAULT_WATCHLIST];
}

function loadPrefs() {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

function savePrefs() {
  localStorage.setItem(PREFS_KEY, JSON.stringify({ provider: state.provider, currency: state.currency }));
}

async function renderReplay() {
  if (!document.getElementById('console-root')) {
    state.consolePanel = 'data';
    state.consolePanelUserPicked = false;
    viewEl.innerHTML = `
      <section class="card" id="console-root">
        <h1>Bảng giao dịch giấy</h1>
        <p class="muted">Xem từng bước trên máy đang chạy ứng dụng. Tiền ảo. Giao dịch thật đang tắt. Không nối ví hay sàn.</p>
        <p class="muted">Phí 0,10% giá trị lệnh là giả định demo, không phải báo giá từ một sàn được cấp phép tại Việt Nam.</p>
        <p class="muted">Prompt và chữ của model local không phải khuyến nghị đầu tư.</p>
        <p id="console-ai-status" class="muted">Đang kiểm tra API AI local trên máy đang chạy ứng dụng…</p>
      </section>

      <nav class="console-menu" id="console-menu" aria-label="Mục bảng giấy">
        <button type="button" class="console-menu-btn" data-console-menu="data" aria-controls="console-panel-data" aria-selected="true">Dữ liệu</button>
        <button type="button" class="console-menu-btn" data-console-menu="wallets" aria-controls="console-panel-wallets" aria-selected="false">Ví giấy</button>
        <button type="button" class="console-menu-btn" data-console-menu="agent" aria-controls="console-panel-agent" aria-selected="false">Agent</button>
        <button type="button" class="console-menu-btn" data-console-menu="run" aria-controls="console-panel-run" aria-selected="false">Chạy</button>
        <button type="button" class="console-menu-btn" id="console-menu-summary" data-console-menu="summary" aria-controls="console-panel-summary" aria-selected="false" hidden>Tổng kết</button>
      </nav>

      <section class="card console-panel" id="console-panel-data" data-console-panel="data">
        <h2>Dữ liệu</h2>
        <p class="muted">Danh mục đồng đã có trong ứng dụng. Tải nến 5 phút về file trên máy này.</p>
        <div id="console-catalog" class="coin-catalog" aria-label="Danh mục đồng"></div>
        <label class="field">
          <span>Đồng để tải hoặc xem</span>
          <select id="console-coin" aria-label="Chọn đồng"></select>
        </label>
        <div class="console-actions">
          <button type="button" class="ghost" id="console-download">Tải lịch sử 5 phút</button>
        </div>
        <p id="console-download-status" class="muted"></p>
        <p id="console-history" class="muted"></p>
        <label class="field">
          <span>Bộ dữ liệu đã tải</span>
          <select id="console-dataset" aria-label="Chọn bộ dữ liệu"></select>
        </label>
        <label class="field">
          <span>Tháng xem lại</span>
          <select id="console-month" aria-label="Chọn tháng"></select>
        </label>
        <p id="console-preview-note" class="muted"></p>
        <div class="chart-wrap" id="console-preview-chart"></div>
        <p id="console-preview-closes" class="preview-closes"></p>
      </section>

      <section class="card console-panel" id="console-panel-wallets" data-console-panel="wallets" hidden>
        <h2>Ví giấy</h2>
        <p class="muted">Danh sách ví giấy trên máy này. Ví tách khỏi agent. Chọn một ví để nạp, sửa hoặc xóa.</p>
        <div class="console-panel-toolbar">
          <button type="button" class="primary" id="wallet-create-open">Tạo ví mới</button>
        </div>
        <ul id="wallet-list" class="wallet-list"></ul>
        <p id="wallet-selected-label" class="muted"></p>
        <div class="console-actions" id="wallet-actions" hidden>
          <button type="button" class="ghost" id="wallet-edit-open">Sửa ví đang chọn</button>
          <button type="button" class="danger" id="wallet-delete-btn">Xóa ví đang chọn</button>
        </div>
        <div id="wallet-deposit-box" class="console-grid two" hidden>
          <label class="field"><span>Nạp thêm tiền ảo</span><input id="wallet-deposit" type="number" min="1" step="1" value="1000" /></label>
          <button type="button" class="ghost" id="wallet-deposit-btn">Nạp vào ví đang chọn</button>
        </div>
        <p id="wallet-limit-flag" class="muted"></p>
      </section>

      <section class="card console-panel" id="console-panel-agent" data-console-panel="agent" hidden>
        <h2>Agent</h2>
        <p class="muted">Mỗi agent là một danh tính độc lập: tên và prompt khởi đầu. Bộ nhớ thuộc về agent đó. Đồng, ví và tháng chọn lúc chạy, không lưu trên agent.</p>
        <div class="console-panel-toolbar">
          <button type="button" class="primary" id="agent-create-open">Tạo agent mới</button>
        </div>
        <ul id="agent-list" class="agent-list"></ul>
        <div id="agent-detail" class="agent-detail" hidden>
          <h3 id="agent-detail-title">Chi tiết agent</h3>
          <form id="agent-edit-form" class="console-form">
            <label class="field"><span>Tên agent</span><input id="agent-edit-name" type="text" /></label>
            <label class="field"><span>Prompt khởi đầu</span><textarea id="agent-edit-prompt"></textarea></label>
            <div class="console-actions">
              <button type="submit" class="primary">Lưu tên và prompt</button>
              <button type="button" class="danger" id="agent-delete-btn">Xóa agent</button>
            </div>
          </form>
          <h3>Bộ nhớ đã lưu</h3>
          <p class="muted">Bài học và kinh nghiệm theo thứ tự. Ghi chú nội bộ, không phải khuyến nghị đầu tư.</p>
          <ol id="agent-memory-list" class="memory-list"></ol>
          <h3>Những gì agent được thấy và đã quyết định</h3>
          <pre id="agent-shown" class="shown-context">Chưa có lần chạy để xem ngữ cảnh.</pre>
          <h3>Các lần chạy của agent này</h3>
          <ul id="agent-run-list" class="run-history"></ul>
        </div>
      </section>

      <section class="card console-panel" id="console-panel-run" data-console-panel="run" hidden>
        <h2>Chạy</h2>
        <label class="field">
          <span>Agent để chạy</span>
          <select id="run-agent" aria-label="Chọn agent"></select>
        </label>
        <p id="run-agent-hint" class="muted"></p>
        <label class="field">
          <span>Ví giấy cho lần chạy</span>
          <select id="run-wallet" aria-label="Chọn ví giấy"></select>
        </label>
        <label class="field">
          <span>Đồng</span>
          <select id="run-coin" aria-label="Chọn đồng"></select>
        </label>
        <label class="field">
          <span>Tháng</span>
          <select id="run-month" aria-label="Chọn tháng"></select>
        </label>
        <p>Trạng thái: <span class="status-pill" id="run-status">chưa chạy</span></p>
        <label class="field">
          <span>Tốc độ</span>
          <select id="run-speed">
            <option value="watch" selected>Chậm để xem (khoảng 80 ms mỗi nến)</option>
            <option value="fast">Nhanh nhất có thể, vẫn tạm dừng được</option>
          </select>
        </label>
        <div class="console-actions">
          <button type="button" class="primary" id="run-start">Bắt đầu</button>
          <button type="button" class="ghost" id="run-pause">Tạm dừng</button>
          <button type="button" class="ghost" id="run-resume">Tiếp tục</button>
          <button type="button" class="danger" id="run-stop">Dừng</button>
        </div>
        <div class="manual-actions" id="manual-box" hidden>
          <p class="muted">Đang tạm dừng. Chọn tay cho nến hiện tại, rồi bấm Tiếp tục. Quyết định tay được ghi trong nhật ký.</p>
          <label class="field"><span>Số tiền mua hoặc số lượng bán (all = hết mức)</span><input id="manual-size" type="text" placeholder="Ví dụ 200 hoặc all" /></label>
          <button type="button" class="ghost" data-manual="hold">Giữ</button>
          <button type="button" class="ghost" data-manual="buy">Mua</button>
          <button type="button" class="ghost" data-manual="sell">Bán</button>
        </div>
        <dl class="progress-grid">
          <div><dt>Giờ mô phỏng</dt><dd id="run-time">—</dd></div>
          <div><dt>Nến</dt><dd id="run-index">—</dd></div>
          <div><dt>Giá</dt><dd id="run-price">—</dd></div>
          <div><dt>Quyết định</dt><dd id="run-decision">—</dd></div>
          <div><dt>Lý do / model</dt><dd id="run-reason">—</dd></div>
          <div><dt>Ai quyết định</dt><dd id="run-who">—</dd></div>
          <div><dt>Lệnh chờ</dt><dd id="run-pending">—</dd></div>
          <div><dt>Giá khớp</dt><dd id="run-fill">—</dd></div>
          <div><dt>Phí</dt><dd id="run-fee">—</dd></div>
          <div><dt>Tiền mặt ảo</dt><dd id="run-cash">—</dd></div>
          <div><dt>Đang giữ</dt><dd id="run-holdings">—</dd></div>
          <div><dt>Tài sản ảo</dt><dd id="run-equity">—</dd></div>
          <div><dt>Giới hạn chặn lệnh</dt><dd id="run-limit">—</dd></div>
        </dl>
        <p id="run-hold-summary" class="muted"></p>
        <button type="button" class="ghost" id="run-hold-inspect" hidden>Xem lần giữ gần nhất</button>
        <p id="run-hold-detail" class="muted" hidden></p>
        <h3>Những gì agent được thấy và đã quyết định</h3>
        <pre id="run-shown" class="shown-context">Chưa có ngữ cảnh quyết định.</pre>
        <h3>Nhật ký</h3>
        <ul id="event-log" class="event-log"></ul>
        <h3>Lịch sử lần chạy</h3>
        <p class="muted">Các lần chạy đã lưu trên máy. Mới nhất trước. Mở một lần để xem tổng kết và nhật ký.</p>
        <ul id="run-history-list" class="run-history"></ul>
        <div id="saved-run-detail" class="saved-run-detail" hidden>
          <h3 id="saved-run-title">Lần chạy đã lưu</h3>
          <dl class="summary-list" id="saved-run-summary"></dl>
          <ul id="saved-run-events" class="event-log"></ul>
          <h3>Ngữ cảnh và quyết định đã lưu</h3>
          <pre id="saved-run-shown" class="shown-context"></pre>
        </div>
      </section>

      <section class="card console-panel" id="console-panel-summary" data-console-panel="summary" hidden>
        <div id="replay-summary-card">
          <h2>Tổng kết</h2>
          <dl class="summary-list" id="replay-summary"></dl>
          <p class="muted" id="replay-summary-note"></p>
          <h3>Bài học sau tháng</h3>
          <p id="replay-lesson" class="lesson-text"></p>
        </div>
      </section>

      <dialog id="wallet-edit-dialog" class="console-dialog" aria-labelledby="wallet-edit-title">
        <form id="wallet-edit-form" class="console-form">
          <h3 id="wallet-edit-title">Sửa ví giấy</h3>
          <label class="field"><span>Tên ví</span><input id="wallet-edit-name" type="text" /></label>
          <label class="field"><span>Vốn đầu (USDT ảo)</span><input id="wallet-edit-start" type="number" min="1" step="1" /></label>
          <label class="field"><span>Giới hạn số tiền mỗi lệnh</span><input id="wallet-edit-notional" type="number" min="1" step="1" placeholder="Để trống nếu không giới hạn" /></label>
          <label class="field"><span>Tỷ trọng tối đa của đồng (0–1)</span><input id="wallet-edit-share" type="number" min="0.01" max="1" step="0.01" placeholder="Ví dụ 0.5 = 50%" /></label>
          <div class="dialog-actions">
            <button type="button" class="ghost" id="wallet-edit-cancel">Hủy</button>
            <button type="submit" class="primary">Lưu ví</button>
          </div>
        </form>
      </dialog>

      <dialog id="wallet-create-dialog" class="console-dialog" aria-labelledby="wallet-create-title">
        <form id="wallet-form" class="console-form">
          <h3 id="wallet-create-title">Tạo ví giấy mới</h3>
          <label class="field"><span>Tên ví</span><input id="wallet-name" type="text" value="Ví giấy" /></label>
          <label class="field"><span>Vốn đầu (USDT ảo)</span><input id="wallet-start" type="number" min="1" step="1" value="10000" /></label>
          <label class="field"><span>Giới hạn số tiền mỗi lệnh</span><input id="wallet-notional" type="number" min="1" step="1" placeholder="Để trống nếu không giới hạn" /></label>
          <label class="field"><span>Tỷ trọng tối đa của đồng (0–1)</span><input id="wallet-share" type="number" min="0.01" max="1" step="0.01" placeholder="Ví dụ 0.5 = 50%" /></label>
          <div class="dialog-actions">
            <button type="button" class="ghost" id="wallet-create-cancel">Hủy</button>
            <button type="submit" class="primary">Tạo ví</button>
          </div>
        </form>
      </dialog>

      <dialog id="agent-create-dialog" class="console-dialog" aria-labelledby="agent-create-title">
        <form id="agent-form" class="console-form">
          <h3 id="agent-create-title">Tạo agent mới</h3>
          <label class="field"><span>Tên agent</span><input id="agent-name" type="text" value="Agent mẫu" /></label>
          <label class="field"><span>Prompt khởi đầu</span><textarea id="agent-prompt">Xem nến đã lộ và ví giấy. Chỉ trả buy, sell hoặc hold. Đây là giao dịch giấy, không phải khuyến nghị đầu tư.</textarea></label>
          <p class="muted">Agent chạy bằng prompt AI local. Mặc định hỏi model một lần mỗi giờ mô phỏng. Nếu API local không kết nối được, bảng nói rõ và không giả là model đã quyết định.</p>
          <div class="dialog-actions">
            <button type="button" class="ghost" id="agent-create-cancel">Hủy</button>
            <button type="submit" class="primary">Tạo agent</button>
          </div>
        </form>
      </dialog>
    `;
    bindConsoleUi();
    showConsolePanel('data');
  }
  await refreshReplayStatus();
  startReplayPoll();
}

function bindConsoleUi() {
  document.querySelectorAll('[data-console-menu]').forEach((button) => {
    button.addEventListener('click', () => {
      state.consolePanelUserPicked = true;
      showConsolePanel(button.dataset.consoleMenu);
    });
  });
  document.getElementById('console-download')?.addEventListener('click', onConsoleDownload);
  document.getElementById('console-coin')?.addEventListener('change', async (event) => {
    state.consoleCoin = event.target.value;
    await refreshReplayStatus();
  });
  document.getElementById('console-dataset')?.addEventListener('change', async (event) => {
    state.consoleCoin = event.target.value;
    const coinSelect = document.getElementById('console-coin');
    if (coinSelect) coinSelect.value = state.consoleCoin;
    await refreshReplayStatus();
  });
  document.getElementById('console-month')?.addEventListener('change', async (event) => {
    state.consoleMonth = event.target.value;
    await refreshReplayStatus();
  });
  document.getElementById('wallet-create-open')?.addEventListener('click', () => {
    document.getElementById('wallet-create-dialog')?.showModal();
  });
  document.getElementById('wallet-create-cancel')?.addEventListener('click', () => {
    document.getElementById('wallet-create-dialog')?.close();
  });
  document.getElementById('wallet-form')?.addEventListener('submit', onCreateWallet);
  document.getElementById('wallet-deposit-btn')?.addEventListener('click', onDepositWallet);
  document.getElementById('wallet-edit-open')?.addEventListener('click', openWalletEdit);
  document.getElementById('wallet-edit-cancel')?.addEventListener('click', () => {
    document.getElementById('wallet-edit-dialog')?.close();
  });
  document.getElementById('wallet-edit-form')?.addEventListener('submit', onEditWallet);
  document.getElementById('wallet-delete-btn')?.addEventListener('click', onDeleteWallet);
  document.getElementById('agent-create-open')?.addEventListener('click', () => {
    document.getElementById('agent-create-dialog')?.showModal();
  });
  document.getElementById('agent-create-cancel')?.addEventListener('click', () => {
    document.getElementById('agent-create-dialog')?.close();
  });
  document.getElementById('agent-form')?.addEventListener('submit', onCreateAgent);
  document.getElementById('agent-edit-form')?.addEventListener('submit', onEditAgent);
  document.getElementById('agent-delete-btn')?.addEventListener('click', onDeleteAgent);
  document.getElementById('run-agent')?.addEventListener('change', (event) => {
    state.selectedAgentId = event.target.value || '';
    paintAgents(state.replayStatus?.agents || []);
  });
  document.getElementById('run-wallet')?.addEventListener('change', (event) => {
    state.selectedWalletId = event.target.value || '';
  });
  document.getElementById('run-coin')?.addEventListener('change', async (event) => {
    state.consoleCoin = event.target.value;
    await refreshReplayStatus();
  });
  document.getElementById('run-month')?.addEventListener('change', async (event) => {
    state.consoleMonth = event.target.value;
    await refreshReplayStatus();
  });
  document.getElementById('run-start')?.addEventListener('click', onConsoleStart);
  document.getElementById('run-pause')?.addEventListener('click', () => runControl('/api/console/run/pause'));
  document.getElementById('run-resume')?.addEventListener('click', () => runControl('/api/console/run/resume'));
  document.getElementById('run-stop')?.addEventListener('click', () => runControl('/api/console/run/stop'));
  document.getElementById('run-hold-inspect')?.addEventListener('click', () => {
    const detail = document.getElementById('run-hold-detail');
    if (detail) detail.hidden = !detail.hidden;
  });
  document.querySelectorAll('[data-manual]').forEach((button) => {
    button.addEventListener('click', async () => {
      try {
        const size = String(document.getElementById('manual-size')?.value || '').trim();
        const action = button.dataset.manual;
        await apiPost('/api/console/run/manual', {
          action,
          amount: action === 'buy' ? size : undefined,
          quantity: action === 'sell' ? size : undefined,
          amountAll: size.toLowerCase() === 'all',
        });
        await refreshReplayStatus();
      } catch (error) {
        showError(error.message);
      }
    });
  });
}

async function refreshReplayStatus() {
  try {
    const coin = state.consoleCoin || 'btc';
    const month = state.consoleMonth || '';
    const payload = await api(
      `/api/console/status?coin=${encodeURIComponent(coin)}&month=${encodeURIComponent(month)}`,
    );
    state.replayStatus = payload;
    paintConsoleStatus(payload);
    bannerEl.hidden = true;
  } catch (error) {
    showError(error.message);
  }
}

function paintConsoleStatus(payload) {
  if (!document.getElementById('console-root')) return;
  paintAi(payload.localAi);
  paintCatalog(payload.catalog || []);
  paintCoinSelects(payload);
  paintDownload(payload);
  paintPreview(payload.preview);
  paintConsoleWallets(payload.wallets || [], payload.run);
  paintAgents(payload.agents || []);
  paintRunAgentSelect(payload.agents || [], payload.wallets || []);
  paintRunSelects(payload);
  paintRunHistory(payload.runs || []);
  paintRun(payload.run || {});
  syncConsoleMenu(payload.run || {});
  if (state.selectedAgentId) refreshAgentDetail({ quiet: true });
}

function runIsActive(run) {
  return run?.status === 'running' || run?.status === 'paused';
}

function runHasSummary(run) {
  return (run?.status === 'done' || run?.status === 'stopped') && Boolean(run?.result);
}

function defaultConsolePanel(run) {
  return runIsActive(run) ? 'run' : 'data';
}

function showConsolePanel(name) {
  const allowed = ['data', 'wallets', 'agent', 'run', 'summary'];
  const panel = allowed.includes(name) ? name : 'data';
  state.consolePanel = panel;
  document.querySelectorAll('[data-console-panel]').forEach((section) => {
    section.hidden = section.dataset.consolePanel !== panel;
  });
  document.querySelectorAll('[data-console-menu]').forEach((button) => {
    const selected = button.dataset.consoleMenu === panel;
    button.setAttribute('aria-selected', String(selected));
    button.classList.toggle('is-active', selected);
  });
}

function syncConsoleMenu(run) {
  const summaryBtn = document.getElementById('console-menu-summary');
  const hasSummary = runHasSummary(run);
  if (summaryBtn) summaryBtn.hidden = !hasSummary;
  if (!state.consolePanelUserPicked) {
    showConsolePanel(defaultConsolePanel(run));
    return;
  }
  if (state.consolePanel === 'summary' && !hasSummary) {
    showConsolePanel(defaultConsolePanel(run));
    return;
  }
  showConsolePanel(state.consolePanel);
}

function paintAi(ai = {}) {
  const aiEl = document.getElementById('console-ai-status');
  if (!aiEl) return;
  if (ai.reachable) {
    const version = ai.version ? `phiên bản ${ai.version}` : 'API không trả phiên bản';
    const models = ai.models?.length ? ai.models.join(', ') : 'chưa thấy model nào';
    aiEl.textContent = `AI local: kết nối được trên máy đang chạy ứng dụng. ${version}. Model cấu hình: ${ai.model || '—'}. Model đã cài: ${models}.`;
  } else {
    aiEl.textContent =
      ai.text ||
      'AI local: không kết nối được trên máy đang chạy ứng dụng. Agent prompt sẽ không giả là model đã quyết định.';
  }
}

function paintCatalog(catalog) {
  const box = document.getElementById('console-catalog');
  if (!box) return;
  box.innerHTML = catalog
    .map(
      (coin) =>
        `<div class="coin-chip"><strong>${escapeHtml(coin.symbol)}</strong> · ${escapeHtml(coin.name)}</div>`,
    )
    .join('');
}

function paintCoinSelects(payload) {
  const catalog = payload.catalog || [];
  const coinSelect = document.getElementById('console-coin');
  const runCoin = document.getElementById('run-coin');
  const options = catalog
    .map((coin) => `<option value="${coin.id}">${escapeHtml(coin.symbol)} · ${escapeHtml(coin.name)}</option>`)
    .join('');
  if (coinSelect && coinSelect.dataset.ready !== '1') {
    coinSelect.innerHTML = options;
    coinSelect.dataset.ready = '1';
  }
  if (runCoin && runCoin.dataset.ready !== '1') {
    runCoin.innerHTML = options;
    runCoin.dataset.ready = '1';
  }
  if (coinSelect) coinSelect.value = state.consoleCoin || 'btc';
  if (runCoin) runCoin.value = state.consoleCoin || 'btc';

  const dataset = document.getElementById('console-dataset');
  if (dataset) {
    const rows = payload.datasets || [];
    dataset.innerHTML = rows.length
      ? rows
          .map(
            (row) =>
              `<option value="${row.coin}">${escapeHtml(String(row.coin).toUpperCase())} · ${row.candleCount} nến</option>`,
          )
          .join('')
      : '<option value="">Chưa có file đã tải</option>';
    if (rows.some((row) => row.coin === state.consoleCoin)) dataset.value = state.consoleCoin;
  }

  const months = payload.months || [];
  const monthSelect = document.getElementById('console-month');
  const runMonth = document.getElementById('run-month');
  const monthHtml = months
    .map((item) => `<option value="${item.month}">${item.month} · ${item.candleCount} nến</option>`)
    .join('');
  const current = state.consoleMonth || monthSelect?.value || payload.defaultMonth || '';
  for (const select of [monthSelect, runMonth]) {
    if (!select) continue;
    select.innerHTML = monthHtml;
    if (months.some((item) => item.month === current)) select.value = current;
    else if (payload.defaultMonth) select.value = payload.defaultMonth;
  }
  if (monthSelect) state.consoleMonth = monthSelect.value;
  else if (runMonth) state.consoleMonth = runMonth.value;
}

function paintDownload(payload) {
  const historyEl = document.getElementById('console-history');
  const downloadEl = document.getElementById('console-download-status');
  if (payload.history?.exists) {
    historyEl.textContent =
      `File trên máy: ${payload.history.candleCount} nến ${String(payload.history.symbol || payload.coin).toUpperCase()} 5 phút` +
      ` (${formatMs(payload.history.from)} → ${formatMs(payload.history.to)}). Đường dẫn: ${payload.history.path}`;
  } else {
    historyEl.textContent = 'Chưa có file lịch sử cho đồng này. Bấm tải trước khi chạy.';
  }
  const job = payload.download || {};
  if (job.status === 'running') {
    downloadEl.textContent =
      `Đang tải ${String(job.coin || '').toUpperCase()}… ${job.pages || 0} trang, ${job.candleCount || 0} nến` +
      `${job.from ? `, ${formatMs(job.from)} → ${formatMs(job.to)}` : ''}.`;
  } else if (job.status === 'done') {
    downloadEl.textContent =
      `Tải xong ${job.candleCount} nến` +
      `${job.from ? ` (${formatMs(job.from)} → ${formatMs(job.to)})` : ''}.`;
  } else if (job.status === 'error') {
    downloadEl.textContent = job.error;
  }
}

function paintPreview(preview) {
  const note = document.getElementById('console-preview-note');
  const closesEl = document.getElementById('console-preview-closes');
  const chart = document.getElementById('console-preview-chart');
  if (!note || !closesEl) return;
  if (!preview?.closes?.length) {
    note.textContent = 'Chưa có dữ liệu xem trước.';
    closesEl.textContent = '';
    if (chart) chart.innerHTML = '';
    return;
  }
  note.textContent = preview.note || '';
  const last = preview.closes.slice(-8);
  closesEl.textContent = `Đóng cửa gần đây: ${last.map((row) => Number(row.close).toFixed(2)).join(' · ')}`;
  drawChart(
    chart,
    preview.closes.map((row) => ({ t: row.t, price: row.close })),
  );
}

function agentWalletSignature(wallets) {
  return wallets.map((wallet) => `${wallet.id}\0${wallet.name}`).join('\n');
}

function paintAgentWalletSelect(wallets) {
  const agentWallet = document.getElementById('agent-wallet');
  if (!agentWallet) return;
  const signature = agentWalletSignature(wallets);
  const current = agentWallet.value;
  const optionsUnchanged = agentWallet.dataset.walletSignature === signature;
  if (!optionsUnchanged) {
    agentWallet.innerHTML = wallets
      .map((wallet) => `<option value="${escapeHtml(wallet.id)}">${escapeHtml(wallet.name)}</option>`)
      .join('');
    agentWallet.dataset.walletSignature = signature;
  }
  const currentStillThere = Boolean(current) && wallets.some((wallet) => wallet.id === current);
  if (currentStillThere) {
    if (agentWallet.value !== current) agentWallet.value = current;
    return;
  }
  if (state.selectedWalletId && wallets.some((wallet) => wallet.id === state.selectedWalletId)) {
    agentWallet.value = state.selectedWalletId;
    return;
  }
  if (wallets[0]) agentWallet.value = wallets[0].id;
}

function paintConsoleWallets(wallets, run) {
  const list = document.getElementById('wallet-list');
  if (!list) return;
  if (!state.selectedWalletId && wallets[0]) state.selectedWalletId = wallets[0].id;
  if (state.selectedWalletId && !wallets.some((wallet) => wallet.id === state.selectedWalletId)) {
    state.selectedWalletId = wallets[0]?.id || '';
  }
  const busyWalletId = runIsActive(run) ? run.walletId : '';
  list.innerHTML = wallets.length
    ? wallets
        .map((wallet) => {
          const selected = wallet.id === state.selectedWalletId;
          const holdings = Object.entries(wallet.holdings || {})
            .map(([coin, qty]) => `${coin.toUpperCase()} ${qty}`)
            .join(', ') || 'không giữ đồng';
          const busy = wallet.id === busyWalletId ? ' · đang dùng trong lần chạy' : '';
          return `
            <li>
              <button type="button" class="wallet-card" data-wallet="${wallet.id}" aria-selected="${selected}">
                <strong>${escapeHtml(wallet.name)}</strong>
                · tiền mặt ${formatUsdt(wallet.cash)}
                · giữ ${escapeHtml(holdings)}
                · tài sản ${formatUsdt(wallet.equity)}
                · vốn đầu ${formatUsdt(wallet.startingCash)}
                · lệnh tối đa ${wallet.maxNotional == null ? 'không giới hạn' : formatUsdt(wallet.maxNotional)}
                · tỷ trọng tối đa ${wallet.maxEquityShare == null ? 'không giới hạn' : `${Math.round(wallet.maxEquityShare * 100)}%`}
                ${busy}
              </button>
            </li>`;
        })
        .join('')
    : '<li class="muted">Chưa có ví. Bấm <strong>Tạo ví mới</strong> ở trên.</li>';
  list.querySelectorAll('[data-wallet]').forEach((button) => {
    button.addEventListener('click', () => {
      state.selectedWalletId = button.dataset.wallet;
      const runWallet = document.getElementById('run-wallet');
      if (runWallet && [...runWallet.options].some((option) => option.value === state.selectedWalletId)) {
        runWallet.value = state.selectedWalletId;
      }
      paintConsoleWallets(wallets, run);
    });
  });
  const selected = wallets.find((wallet) => wallet.id === state.selectedWalletId);
  const selectedLabel = document.getElementById('wallet-selected-label');
  const depositBox = document.getElementById('wallet-deposit-box');
  const walletActions = document.getElementById('wallet-actions');
  const walletBusy = Boolean(selected && selected.id === busyWalletId);
  if (selectedLabel) {
    selectedLabel.textContent = selected
      ? `Ví đang chọn: ${selected.name} · tiền mặt ${formatUsdt(selected.cash)}${walletBusy ? ' · đang dùng trong lần chạy, chưa sửa hoặc xóa được' : ''}`
      : wallets.length
        ? 'Chọn một ví trong danh sách để nạp, sửa hoặc xóa.'
        : '';
  }
  if (depositBox) depositBox.hidden = !selected || walletBusy;
  if (walletActions) walletActions.hidden = !selected;
  const editBtn = document.getElementById('wallet-edit-open');
  const deleteBtn = document.getElementById('wallet-delete-btn');
  if (editBtn) editBtn.disabled = walletBusy;
  if (deleteBtn) deleteBtn.disabled = walletBusy;
  const flag = document.getElementById('wallet-limit-flag');
  if (flag) {
    flag.textContent = run?.limitBlocked
      ? 'Có lệnh bị giới hạn ví chặn. Xem nhật ký.'
      : 'Chưa thấy lệnh bị giới hạn chặn trong lần chạy này.';
  }
}

function paintAgents(agents) {
  const list = document.getElementById('agent-list');
  if (!list) return;
  if (state.selectedAgentId && !agents.some((agent) => agent.id === state.selectedAgentId)) {
    state.selectedAgentId = '';
    state.agentDetail = null;
  }
  list.innerHTML = agents.length
    ? agents
        .map((agent) => {
          const selected = agent.id === state.selectedAgentId;
          return `
            <li>
              <button type="button" class="agent-card" data-agent="${agent.id}" aria-selected="${selected}">
                <strong>${escapeHtml(agent.name)}</strong>
              </button>
            </li>`;
        })
        .join('')
    : '<li class="muted">Chưa có agent. Bấm <strong>Tạo agent mới</strong> ở trên.</li>';
  list.querySelectorAll('[data-agent]').forEach((button) => {
    button.addEventListener('click', () => {
      state.selectedAgentId = button.dataset.agent;
      const runAgent = document.getElementById('run-agent');
      if (runAgent) runAgent.value = state.selectedAgentId;
      paintAgents(agents);
      paintRunAgentSelect(agents, state.replayStatus?.wallets || []);
      refreshAgentDetail();
    });
  });
  paintAgentDetail();
}

function paintRunAgentSelect(agents, wallets) {
  const runAgent = document.getElementById('run-agent');
  if (!runAgent) return;
  const signature = agents.map((agent) => agent.id).join('\n');
  if (runAgent.dataset.agentSignature !== signature) {
    runAgent.innerHTML = agents.length
      ? agents
          .map((agent) => `<option value="${escapeHtml(agent.id)}">${escapeHtml(agent.name)}</option>`)
          .join('')
      : '<option value="">— Chưa có agent —</option>';
    runAgent.dataset.agentSignature = signature;
  }
  const currentOk =
    state.selectedAgentId && agents.some((agent) => agent.id === state.selectedAgentId);
  if (currentOk) {
    if (runAgent.value !== state.selectedAgentId) runAgent.value = state.selectedAgentId;
  } else if (agents[0]) {
    state.selectedAgentId = agents[0].id;
    runAgent.value = agents[0].id;
  } else {
    state.selectedAgentId = '';
    runAgent.value = '';
  }
  const hint = document.getElementById('run-agent-hint');
  const active = agents.find((agent) => agent.id === runAgent.value);
  if (!hint) return;
  if (!active) {
    hint.textContent =
      'Tạo agent ở mục Agent, rồi chọn agent ở đây trước khi bấm Bắt đầu.';
    return;
  }
  hint.textContent = `${active.name} · prompt AI local · mỗi giá mới agent thấy nến đã lộ, tỷ giá nếu có, lịch sử chơi và kinh nghiệm tháng trước. Ví, đồng và tháng chọn bên dưới.`;
}

function paintRunSelects(payload) {
  const wallets = payload.wallets || [];
  const runWallet = document.getElementById('run-wallet');
  if (runWallet) {
    const signature = wallets.map((wallet) => `${wallet.id}\0${wallet.name}`).join('\n');
    const current = runWallet.value || state.selectedWalletId;
    if (runWallet.dataset.walletSignature !== signature) {
      runWallet.innerHTML = wallets.length
        ? wallets
            .map((wallet) => `<option value="${escapeHtml(wallet.id)}">${escapeHtml(wallet.name)}</option>`)
            .join('')
        : '<option value="">— Chưa có ví —</option>';
      runWallet.dataset.walletSignature = signature;
    }
    if (current && wallets.some((wallet) => wallet.id === current)) runWallet.value = current;
    else if (wallets[0]) {
      runWallet.value = wallets[0].id;
      state.selectedWalletId = wallets[0].id;
    }
  }
}

function paintRunHistory(runs) {
  const list = document.getElementById('run-history-list');
  if (!list) return;
  list.innerHTML = runs.length
    ? runs
        .map((run) => {
          const selected = run.id === state.selectedRunId;
          return `
            <li>
              <button type="button" class="run-card" data-run="${escapeHtml(run.id)}" aria-selected="${selected}">
                <strong>${escapeHtml(run.agentName || 'Agent')}</strong>
                · ${escapeHtml(String(run.coin || '').toUpperCase())}
                · ${escapeHtml(run.month || '—')}
                · ${escapeHtml(statusLabel(run.status))}
                · ví ${escapeHtml(run.walletName || run.walletId || '—')}
                · khớp ${run.fillCount || 0}
              </button>
            </li>`;
        })
        .join('')
    : '<li class="muted">Chưa có lần chạy đã lưu.</li>';
  list.querySelectorAll('[data-run]').forEach((button) => {
    button.addEventListener('click', () => openSavedRun(button.dataset.run));
  });
  paintSavedRun();
}

function paintSavedRun() {
  const box = document.getElementById('saved-run-detail');
  const summary = document.getElementById('saved-run-summary');
  const eventsEl = document.getElementById('saved-run-events');
  const title = document.getElementById('saved-run-title');
  if (!box || !summary || !eventsEl) return;
  const run = state.savedRun;
  if (!run) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  if (title) {
    title.textContent = `${run.agentName || 'Agent'} · ${String(run.coin || '').toUpperCase()} · ${run.month || '—'} · ${statusLabel(run.status)}`;
  }
  const result = run.result || {};
  const rows = [
    ['Mã lần chạy', run.id],
    ['Agent', run.agentName || run.agentId || '—'],
    ['Ví', run.walletName || run.walletId || '—'],
    ['Đồng', String(run.coin || '').toUpperCase()],
    ['Tháng', run.month || '—'],
    ['Trạng thái', statusLabel(run.status)],
    ['Bắt đầu', run.startedAt ? formatMs(run.startedAt) : '—'],
    ['Kết thúc', run.finishedAt ? formatMs(run.finishedAt) : '—'],
    ['Số lần khớp', String(run.fillCount || 0)],
    ['Tiền mặt cuối', run.cash == null ? '—' : formatUsdt(run.cash)],
    ['Tài sản cuối', run.equity == null ? '—' : formatUsdt(run.equity)],
  ];
  if (result.endEquity != null) {
    rows.push(['Lãi/lỗ sau phí', `${formatUsdt(result.pnl)} (${((result.pnlPct || 0) * 100).toFixed(2)}%)`]);
  }
  summary.innerHTML = rows
    .map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(String(value))}</dd></div>`)
    .join('');
  const events = (run.events || []).filter((event) => event.type !== 'hold' || event.manual || event.unreachable);
  eventsEl.innerHTML = events.length
    ? events
        .slice()
        .reverse()
        .map((event) => `<li class="event-row">${escapeHtml(event.message || event.type)}</li>`)
        .join('')
    : '<li class="muted">Không có nhật ký đã lưu cho lần chạy này.</li>';
  const shown = document.getElementById('saved-run-shown');
  if (shown) shown.textContent = formatShown(run.lastShown, run.decisions?.at(-1) || null);
}

async function openSavedRun(id) {
  try {
    state.selectedRunId = id;
    state.savedRun = await api(`/api/console/runs/${encodeURIComponent(id)}`);
    paintRunHistory(state.replayStatus?.runs || []);
    state.consolePanelUserPicked = true;
    showConsolePanel('run');
  } catch (error) {
    showError(error.message);
  }
}

async function refreshAgentDetail({ quiet = false } = {}) {
  if (!state.selectedAgentId) {
    state.agentDetail = null;
    paintAgentDetail();
    return;
  }
  if (state.agentDetailLoading) return;
  state.agentDetailLoading = true;
  try {
    state.agentDetail = await api(`/api/console/agents/${encodeURIComponent(state.selectedAgentId)}`);
    paintAgentDetail();
  } catch (error) {
    if (!quiet) showError(error.message);
  } finally {
    state.agentDetailLoading = false;
  }
}

function paintAgentDetail() {
  const box = document.getElementById('agent-detail');
  if (!box) return;
  const detail = state.agentDetail;
  if (!detail || detail.id !== state.selectedAgentId) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const title = document.getElementById('agent-detail-title');
  if (title) title.textContent = detail.name;
  const nameInput = document.getElementById('agent-edit-name');
  const promptInput = document.getElementById('agent-edit-prompt');
  const editing =
    document.activeElement === nameInput || document.activeElement === promptInput;
  if (!editing) {
    if (nameInput) nameInput.value = detail.name || '';
    if (promptInput) promptInput.value = detail.prompt || '';
  }
  const memoryList = document.getElementById('agent-memory-list');
  if (memoryList) {
    const rows = detail.memory || [];
    memoryList.innerHTML = rows.length
      ? rows
          .map((row) => {
            const kind = row.kind === 'lesson' ? 'Bài học' : row.kind === 'rewrite' ? 'Kinh nghiệm viết lại' : 'Kinh nghiệm';
            const run = row.runId ? ` · lần chạy ${row.runId}` : '';
            return `<li class="memory-entry"><strong>${escapeHtml(kind)}</strong> · tháng ${escapeHtml(row.month || '—')}${escapeHtml(run)}<pre>${escapeHtml(row.text || '')}</pre></li>`;
          })
          .join('')
      : '<li class="muted">Chưa có bài học hay kinh nghiệm đã lưu.</li>';
  }
  const runList = document.getElementById('agent-run-list');
  if (runList) {
    const runs = detail.runs || [];
    runList.innerHTML = runs.length
      ? runs
          .map(
            (run) => `
              <li>
                <button type="button" class="run-card" data-agent-run="${escapeHtml(run.id)}">
                  ${escapeHtml(String(run.coin || '').toUpperCase())}
                  · ${escapeHtml(run.month || '—')}
                  · ${escapeHtml(statusLabel(run.status))}
                  · khớp ${run.fillCount || 0}
                </button>
              </li>`,
          )
          .join('')
      : '<li class="muted">Agent này chưa có lần chạy đã lưu.</li>';
    runList.querySelectorAll('[data-agent-run]').forEach((button) => {
      button.addEventListener('click', () => openSavedRun(button.dataset.agentRun));
    });
  }
  const shownEl = document.getElementById('agent-shown');
  if (shownEl) {
    shownEl.textContent = formatShown(detail.lastShown, detail.lastDecisions?.at(-1) || null);
  }
  const deleteBtn = document.getElementById('agent-delete-btn');
  if (deleteBtn) deleteBtn.disabled = runIsActive(state.replayStatus?.run);
}

function formatShown(shown, decision) {
  if (!shown && !decision) return 'Chưa có ngữ cảnh quyết định.';
  const lines = [];
  if (shown) {
    lines.push(`Thời điểm: ${shown.now || '—'}`);
    lines.push(`Đồng: ${String(shown.coin || '').toUpperCase()} · giá ${shown.price ?? '—'}`);
    lines.push(shown.priceHistory?.note || 'Chỉ nến đã lộ.');
    lines.push(`Cửa sổ đã lộ: ${shown.priceHistory?.count || 0} nến, bắt đầu giá ${shown.priceHistory?.startClose ?? '—'}`);
    const closes = (shown.priceHistory?.candles || []).slice(-8).map((row) => row.close).join(', ');
    lines.push(`Giá đã lộ gần đây: ${closes || '—'}`);
    lines.push(shown.rateText || shown.rate?.vndNote || 'Không có tỷ giá lịch sử. Không bịa tỷ giá.');
    const play = shown.play || {};
    lines.push(`Tiền mặt ${play.cash ?? '—'} · đang giữ ${play.holdings ?? '—'} · lãi/lỗ ${play.pnl ?? '—'}`);
    lines.push(`Quyết định trước: ${(play.decisions || []).length} · lệnh khớp: ${(play.fills || []).length}`);
    const exp = shown.experience || [];
    lines.push(exp.length ? `Kinh nghiệm đã hoàn tất: ${exp.map((row) => `${row.month}${row.runId ? `/${row.runId}` : ''}`).join(', ')}` : 'Chưa có kinh nghiệm đã hoàn tất.');
  }
  if (decision) {
    lines.push(`Quyết định: ${decision.action || '—'} · quy mô ${decision.amountAll ? 'all' : decision.quantity ?? decision.amount ?? '—'}`);
    if (decision.reason) lines.push(`Lý do: ${decision.reason}`);
  }
  lines.push('Không phải khuyến nghị đầu tư.');
  return lines.join('\n');
}

function paintRun(run) {
  setText('run-status', statusLabel(run.status));
  setText('run-time', run.time ? formatMs(run.time) : '—');
  setText('run-index', run.total ? `${run.index || 0} / ${run.total}` : '—');
  setText('run-price', run.price == null ? '—' : formatUsdt(run.price));
  const sizeText = run.decision?.amountAll
    ? ' · hết mức'
    : run.decision?.quantity != null
      ? ` · ${run.decision.quantity}`
      : run.decision?.amount != null
        ? ` · ${run.decision.amount}`
        : '';
  setText('run-decision', run.decision?.action ? `${actionLabel(run.decision.action)}${sizeText}` : '—');
  const shownEl = document.getElementById('run-shown');
  if (shownEl) shownEl.textContent = formatShown(run.lastShown || run.decision?.shown, run.decision);
  const reason = run.decision?.unreachable
    ? `Model không quyết định. ${run.decision.reason || ''}`
    : run.decision?.modelReply || run.decision?.reason || '—';
  setText('run-reason', reason);
  setText(
    'run-who',
    run.decision?.decidedBy === 'user'
      ? 'Người dùng'
      : run.decision?.unreachable
        ? 'Không có quyết định của model'
        : run.decision
          ? 'Agent'
          : '—',
  );
  setText('run-pending', run.pending ? actionLabel(run.pending.action) : 'không');
  setText('run-fill', run.lastFill ? formatUsdt(run.lastFill.price) : '—');
  setText('run-fee', run.lastFill ? formatUsdt(run.lastFill.fee) : '—');
  setText('run-cash', run.cash == null ? '—' : formatUsdt(run.cash));
  setText('run-holdings', run.holdings == null ? '—' : String(run.holdings));
  setText('run-equity', run.equity == null ? '—' : formatUsdt(run.equity));
  setText('run-limit', run.limitBlocked ? 'Có, lệnh bị chặn' : 'Không');

  const manualBox = document.getElementById('manual-box');
  if (manualBox) manualBox.hidden = run.status !== 'paused';

  const holdSummary = document.getElementById('run-hold-summary');
  const inspect = document.getElementById('run-hold-inspect');
  const detail = document.getElementById('run-hold-detail');
  if (holdSummary) {
    holdSummary.textContent = run.holdCount
      ? `Đã giữ ${run.holdCount} lần (đã thu gọn trong nhật ký).`
      : '';
  }
  if (inspect) inspect.hidden = !run.lastHold;
  if (detail && run.lastHold) {
    detail.textContent = `Lần giữ gần nhất · nến ${run.lastHold.index} · ${run.lastHold.decidedBy === 'user' ? 'người dùng' : 'agent'} · ${run.lastHold.reason || ''}`;
  }

  paintEventLog(run);
  paintSummary(run);
  if (run.status === 'error') showError(run.error || 'Lần chạy thất bại.');
}

function paintEventLog(run) {
  const log = document.getElementById('event-log');
  if (!log) return;
  const events = (run.events || []).filter((event) => event.type !== 'hold' || event.manual || event.unreachable);
  const rows = events
    .slice()
    .reverse()
    .map((event) => {
      const cls = `${event.manual ? 'manual' : ''} ${event.type === 'reject' ? 'reject' : ''}`.trim();
      const who = event.decidedBy === 'user' ? ' · tay' : '';
      return `<li class="event-row ${cls}">${escapeHtml(event.message || event.type)}${who}</li>`;
    });
  if (run.holdCount) {
    rows.push(`<li class="event-row">Giữ nguyên ${run.holdCount} lần, đã thu gọn.</li>`);
  }
  log.innerHTML = rows.join('') || '<li class="muted">Chưa có sự kiện.</li>';
}

function paintSummary(run) {
  const summaryCard = document.getElementById('replay-summary-card');
  const summary = document.getElementById('replay-summary');
  const note = document.getElementById('replay-summary-note');
  if (!summaryCard || !summary) return;
  if ((run.status === 'done' || run.status === 'stopped') && run.result) {
    const result = run.result;
    summaryCard.hidden = false;
    const rows = [
      ['Tháng', result.month],
      ['Số nến đã chạy', `${result.candleCount} / ${result.expectedCandles || result.candleCount}`],
      ['Vốn đầu', `${formatUsdt(result.startEquity)} ảo`],
      ['Vốn cuối', `${formatUsdt(result.endEquity)} ảo`],
      ['Lãi/lỗ sau phí', `${formatUsdt(result.pnl)} (${((result.pnlPct || 0) * 100).toFixed(2)}%)`],
      ['Phí đã trả', formatUsdt(result.feesPaid)],
      ['Số lần khớp', String(result.fillCount)],
      ['Dừng giữa chừng', result.stoppedEarly ? 'Có' : 'Không'],
      ['Quyết định tay', result.hadManual ? 'Có — không phải bài kiểm tra thuần của agent' : 'Không'],
    ];
    summary.innerHTML = rows
      .map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(String(value))}</dd></div>`)
      .join('');
    note.textContent = result.hadManual
      ? 'Tháng này có quyết định tay. Đây không phải bài kiểm tra thuần của agent.'
      : result.report?.lines?.slice(-2).join(' ') || '';
    const lessonEl = document.getElementById('replay-lesson');
    if (lessonEl) {
      const rewrite = result.experienceRewrite || result.lesson;
      if (rewrite?.written && rewrite.text) {
        lessonEl.textContent = `${rewrite.text} (Kinh nghiệm agent tự viết lại, không phải khuyến nghị đầu tư.)`;
      } else {
        lessonEl.textContent =
          rewrite?.reason ||
          'Không viết lại kinh nghiệm. Nếu API AI local không kết nối được, lần chạy vẫn được lưu.';
      }
    }
    return;
  }
  summaryCard.hidden = true;
}

async function onConsoleDownload() {
  try {
    const coin = document.getElementById('console-coin')?.value || 'btc';
    state.consoleCoin = coin;
    await apiPost('/api/console/download', { coin });
    await refreshReplayStatus();
    startReplayPoll();
  } catch (error) {
    showError(error.message);
  }
}

async function onCreateWallet(event) {
  event.preventDefault();
  try {
    const wallet = await apiPost('/api/console/wallets', {
      name: document.getElementById('wallet-name')?.value,
      startingCash: document.getElementById('wallet-start')?.value,
      maxNotional: document.getElementById('wallet-notional')?.value,
      maxEquityShare: document.getElementById('wallet-share')?.value,
    });
    state.selectedWalletId = wallet.id;
    document.getElementById('wallet-create-dialog')?.close();
    await refreshReplayStatus();
    const runWallet = document.getElementById('run-wallet');
    if (runWallet && [...runWallet.options].some((option) => option.value === wallet.id)) {
      runWallet.value = wallet.id;
    }
  } catch (error) {
    showError(error.message);
  }
}

function openWalletEdit() {
  const wallets = state.replayStatus?.wallets || [];
  const wallet = wallets.find((row) => row.id === state.selectedWalletId);
  if (!wallet) {
    showError('Chọn ví trước khi sửa.');
    return;
  }
  const name = document.getElementById('wallet-edit-name');
  const start = document.getElementById('wallet-edit-start');
  const notional = document.getElementById('wallet-edit-notional');
  const share = document.getElementById('wallet-edit-share');
  if (name) name.value = wallet.name || '';
  if (start) start.value = wallet.startingCash ?? '';
  if (notional) notional.value = wallet.maxNotional ?? '';
  if (share) share.value = wallet.maxEquityShare ?? '';
  document.getElementById('wallet-edit-dialog')?.showModal();
}

async function onEditWallet(event) {
  event.preventDefault();
  try {
    if (!state.selectedWalletId) throw new Error('Chọn ví trước khi sửa.');
    await apiPost(`/api/console/wallets/${encodeURIComponent(state.selectedWalletId)}`, {
      name: document.getElementById('wallet-edit-name')?.value,
      startingCash: document.getElementById('wallet-edit-start')?.value,
      maxNotional: document.getElementById('wallet-edit-notional')?.value,
      maxEquityShare: document.getElementById('wallet-edit-share')?.value,
    });
    document.getElementById('wallet-edit-dialog')?.close();
    await refreshReplayStatus();
  } catch (error) {
    showError(error.message);
  }
}

async function onDeleteWallet() {
  try {
    if (!state.selectedWalletId) throw new Error('Chọn ví trước khi xóa.');
    await apiDelete(`/api/console/wallets/${encodeURIComponent(state.selectedWalletId)}`);
    state.selectedWalletId = '';
    await refreshReplayStatus();
  } catch (error) {
    showError(error.message);
  }
}

async function onEditAgent(event) {
  event.preventDefault();
  try {
    if (!state.selectedAgentId) throw new Error('Chọn agent trước khi lưu.');
    await apiPost(`/api/console/agents/${encodeURIComponent(state.selectedAgentId)}`, {
      name: document.getElementById('agent-edit-name')?.value,
      prompt: document.getElementById('agent-edit-prompt')?.value,
    });
    await refreshReplayStatus();
    await refreshAgentDetail();
  } catch (error) {
    showError(error.message);
  }
}

async function onDeleteAgent() {
  try {
    if (!state.selectedAgentId) throw new Error('Chọn agent trước khi xóa.');
    await apiDelete(`/api/console/agents/${encodeURIComponent(state.selectedAgentId)}`);
    state.selectedAgentId = '';
    state.agentDetail = null;
    await refreshReplayStatus();
  } catch (error) {
    showError(error.message);
  }
}

async function onDepositWallet() {
  try {
    if (!state.selectedWalletId) throw new Error('Chọn ví trước khi nạp.');
    await apiPost(`/api/console/wallets/${encodeURIComponent(state.selectedWalletId)}/deposit`, {
      amount: document.getElementById('wallet-deposit')?.value,
    });
    await refreshReplayStatus();
  } catch (error) {
    showError(error.message);
  }
}

async function onCreateAgent(event) {
  event.preventDefault();
  try {
    const agent = await apiPost('/api/console/agents', {
      name: document.getElementById('agent-name')?.value,
      prompt: document.getElementById('agent-prompt')?.value,
    });
    state.selectedAgentId = agent.id;
    document.getElementById('agent-create-dialog')?.close();
    await refreshReplayStatus();
    await refreshAgentDetail();
  } catch (error) {
    showError(error.message);
  }
}

async function onConsoleStart() {
  const summaryCard = document.getElementById('replay-summary-card');
  if (summaryCard) summaryCard.hidden = true;
  const summaryBtn = document.getElementById('console-menu-summary');
  if (summaryBtn) summaryBtn.hidden = true;
  const runAgentEl = document.getElementById('run-agent');
  if (runAgentEl?.value) state.selectedAgentId = runAgentEl.value;
  try {
    if (!state.selectedAgentId) throw new Error('Chọn agent trước khi bắt đầu.');
    const walletId = document.getElementById('run-wallet')?.value || state.selectedWalletId;
    const coin = document.getElementById('run-coin')?.value || state.consoleCoin;
    const month = document.getElementById('run-month')?.value || state.consoleMonth;
    if (!walletId) throw new Error('Chọn ví giấy trước khi bắt đầu.');
    if (!coin) throw new Error('Chọn đồng trước khi bắt đầu.');
    if (!month) throw new Error('Chọn tháng trước khi bắt đầu.');
    state.selectedWalletId = walletId;
    state.consoleCoin = coin;
    state.consoleMonth = month;
    state.selectedRunId = '';
    state.savedRun = null;
    await apiPost('/api/console/run/start', {
      agentId: state.selectedAgentId,
      walletId,
      coin,
      month,
      speed: document.getElementById('run-speed')?.value || 'watch',
      mode: 'paper',
    });
    state.consolePanelUserPicked = true;
    showConsolePanel('run');
    await refreshReplayStatus();
    startReplayPoll();
  } catch (error) {
    showError(error.message);
  }
}

async function runControl(path) {
  try {
    await apiPost(path, {});
    await refreshReplayStatus();
  } catch (error) {
    showError(error.message);
  }
}

function startReplayPoll() {
  if (state.replayPoll) return;
  state.replayPoll = setInterval(() => {
    if (parseRoute().name !== 'replay') {
      stopReplayPoll();
      return;
    }
    refreshReplayStatus();
  }, 200);
}

function stopReplayPoll() {
  if (state.replayPoll) {
    clearInterval(state.replayPoll);
    state.replayPoll = null;
  }
}

function statusLabel(status) {
  return (
    {
      idle: 'chưa chạy',
      running: 'đang chạy',
      paused: 'tạm dừng',
      stopped: 'đã dừng',
      done: 'xong',
      error: 'lỗi',
    }[status] || status || 'chưa chạy'
  );
}

function actionLabel(action) {
  return { buy: 'mua', sell: 'bán', hold: 'giữ' }[action] || action;
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function formatUsdt(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return '—';
  return `${amount.toLocaleString('vi-VN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT`;
}

function formatMs(ms) {
  if (!ms) return '—';
  return formatTime(new Date(ms).toISOString());
}

async function apiPost(path, payload) {
  return api(path, {
    method: 'POST',
    body: JSON.stringify(payload || {}),
  });
}

async function apiDelete(path) {
  return api(path, { method: 'DELETE' });
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    ...options,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body?.error?.message || `Lỗi ${response.status}`);
  }
  return body;
}

function setBusy(el, busy, label) {
  if (!el) return;
  if (busy) {
    if (el.dataset.busyLabel == null) el.dataset.busyLabel = el.textContent;
    el.setAttribute('aria-busy', 'true');
    if ('disabled' in el) el.disabled = true;
    if (label && el.tagName !== 'SELECT' && el.tagName !== 'A') el.textContent = label;
  } else {
    el.removeAttribute('aria-busy');
    if ('disabled' in el && !el.dataset.keepDisabled) el.disabled = false;
    if (el.dataset.busyLabel != null && el.tagName !== 'SELECT' && el.tagName !== 'A') {
      el.textContent = el.dataset.busyLabel;
    }
    delete el.dataset.busyLabel;
  }
}

function showWarning(payload) {
  if (payload?.stale && payload.warning) {
    bannerEl.hidden = false;
    bannerEl.className = 'banner';
    bannerEl.textContent = `Đang hiện dữ liệu cũ vì nguồn chưa làm mới được. ${payload.warning}`;
    return;
  }
  bannerEl.hidden = true;
}

function showError(message) {
  bannerEl.hidden = false;
  bannerEl.className = 'banner error';
  bannerEl.textContent = message;
}

function formatPrice(value, currency) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return '—';
  if (currency === 'vnd') {
    return new Intl.NumberFormat('vi-VN', {
      style: 'currency',
      currency: 'VND',
      maximumFractionDigits: 0,
    }).format(amount);
  }
  const digits = amount >= 100 ? 2 : amount >= 1 ? 4 : 6;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: digits,
  }).format(amount);
}

function formatChange(value) {
  if (value == null || Number.isNaN(Number(value))) {
    return { text: '—', cls: '' };
  }
  const amount = Number(value);
  const sign = amount > 0 ? '+' : '';
  return {
    text: `${sign}${amount.toFixed(2)}%`,
    cls: amount > 0 ? 'up' : amount < 0 ? 'down' : '',
  };
}

function formatTime(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Saigon',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

function formatChartTime(ms) {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Saigon',
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
  }).format(date);
}

function rangeLabel(range) {
  return { '1d': '1 ngày', '7d': '7 ngày', '30d': '30 ngày' }[range] || range;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
