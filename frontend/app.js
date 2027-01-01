const WATCHLIST_KEY = 'money-trade.watchlist';
const PREFS_KEY = 'money-trade.prefs';
const DEFAULT_WATCHLIST = ['btc', 'eth'];

const state = {
  providers: [],
  defaultProvider: 'coingecko',
  provider: 'coingecko',
  currency: 'usd',
  range: '1d',
  watchlist: loadWatchlist(),
  coins: [],
  quotes: null,
  history: null,
  error: null,
  loading: false,
};

const viewEl = document.getElementById('view');
const bannerEl = document.getElementById('banner');
const providerSelect = document.getElementById('provider-select');
const providerNote = document.getElementById('provider-note');
const attributionEl = document.getElementById('attribution');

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
  window.addEventListener('hashchange', renderRoute);
  await renderRoute();
}

function bindChrome() {
  providerSelect.addEventListener('change', async () => {
    state.provider = providerSelect.value;
    ensureCurrencySupported();
    savePrefs();
    await renderRoute();
  });

  document.querySelectorAll('[data-currency]').forEach((button) => {
    button.addEventListener('click', async () => {
      if (button.disabled) return;
      state.currency = button.dataset.currency;
      savePrefs();
      syncCurrencyButtons();
      await renderRoute();
    });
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
  const showCg = provider?.id === 'coingecko';
  attributionEl.hidden = !showCg;
}

async function renderRoute() {
  ensureCurrencySupported();
  providerSelect.value = state.provider;
  updateFooter();
  const route = parseRoute();
  if (route.name === 'coin') {
    await renderDetail(route.id);
  } else {
    await renderHome();
  }
}

function parseRoute() {
  const hash = location.hash.replace(/^#/, '') || '/';
  const coinMatch = hash.match(/^\/coin\/([a-z0-9-]+)$/i);
  if (coinMatch) return { name: 'coin', id: coinMatch[1].toLowerCase() };
  return { name: 'home' };
}

async function renderHome() {
  viewEl.innerHTML = `<section class="card"><p class="muted">Đang tải giá…</p></section>`;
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
      state.error = null;
      paintHome();
      bannerEl.hidden = true;
      return;
    }
    const quotesPayload = await api(
      `/api/quotes?provider=${encodeURIComponent(state.provider)}` +
        `&ids=${encodeURIComponent(state.watchlist.join(','))}` +
        `&vs=${encodeURIComponent(state.currency)}`,
    );
    state.quotes = quotesPayload;
    state.error = null;
    paintHome();
    showWarning(quotesPayload);
  } catch (error) {
    if (!renderHome.retrying && /giới hạn|429|RATE_LIMIT/i.test(error.message)) {
      renderHome.retrying = true;
      await new Promise((resolve) => setTimeout(resolve, 4000));
      try {
        await renderHome();
        return;
      } finally {
        renderHome.retrying = false;
      }
    }
    state.error = error.message;
    showError(error.message);
    viewEl.innerHTML = `
      <section class="card">
        <h1>Không tải được giá</h1>
        <p>${escapeHtml(error.message)}</p>
        <button type="button" class="primary" id="retry-home">Thử lại</button>
      </section>`;
    document.getElementById('retry-home')?.addEventListener('click', renderHome);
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
    <section class="card">
      <div class="meta-row">
        <div>
          <h1>Danh sách theo dõi</h1>
          <p class="muted">Nguồn: ${escapeHtml(state.quotes?.provider?.name || currentProvider()?.name || '')}</p>
        </div>
        <button type="button" class="ghost" id="refresh-home">Làm mới</button>
      </div>
      <p class="muted">Cập nhật: ${formatTime(state.quotes?.updatedAt)}${state.quotes?.cached ? ' · bộ nhớ đệm' : ''}</p>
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
        <input id="coin-search" type="search" placeholder="Ví dụ: SOL, BNB, XRP" autocomplete="off" />
      </label>
      <div id="search-results" class="search-results"></div>
    </section>
  `;

  document.getElementById('refresh-home')?.addEventListener('click', renderHome);
  const search = document.getElementById('coin-search');
  const paintSearch = () => paintSearchResults(search.value);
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
      toggleWatch(button.dataset.coin);
      await renderHome();
    });
  });
}

async function renderDetail(id) {
  viewEl.innerHTML = `<section class="card"><p class="muted">Đang tải chi tiết…</p></section>`;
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
    paintDetail(id);
    showWarning(historyPayload.warning ? historyPayload : quotesPayload);
  } catch (error) {
    showError(error.message);
    viewEl.innerHTML = `
      <section class="card">
        <a href="#/" class="muted">← Danh sách</a>
        <h1>Không tải được đồng này</h1>
        <p>${escapeHtml(error.message)}</p>
        <button type="button" class="primary" id="retry-detail">Thử lại</button>
      </section>`;
    document.getElementById('retry-detail')?.addEventListener('click', () => renderDetail(id));
  }
}

function paintDetail(id) {
  const quote = state.quotes?.quotes?.[0];
  const change = formatChange(quote?.change24h);
  const watched = state.watchlist.includes(id);
  viewEl.innerHTML = `
    <section class="card">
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

  document.getElementById('toggle-watch')?.addEventListener('click', async () => {
    toggleWatch(id);
    paintDetail(id);
  });
  viewEl.querySelectorAll('[data-range]').forEach((button) => {
    button.addEventListener('click', async () => {
      state.range = button.dataset.range;
      await renderDetail(id);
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
  localStorage.setItem(
    PREFS_KEY,
    JSON.stringify({ provider: state.provider, currency: state.currency }),
  );
}

async function api(path) {
  const response = await fetch(path);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body?.error?.message || `Lỗi ${response.status}`);
  }
  return body;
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
