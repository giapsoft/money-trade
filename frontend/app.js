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
  document.querySelectorAll('[data-tab]').forEach((tab) => {
    const active = wallets ? tab.dataset.tab === 'wallets' : tab.dataset.tab === 'prices';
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
    if (route.name === 'coin') await renderDetail(route.id);
    else if (route.name === 'wallets') await renderWallets();
    else if (route.name === 'wallet') await renderWallet(route.id);
    else await renderHome();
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
