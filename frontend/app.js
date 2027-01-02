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
  replayStatus: null,
  replayPoll: null,
  consoleCoin: 'btc',
  consoleMonth: '',
  selectedAgentId: '',
  selectedWalletId: '',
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
  syncNav(route.name);
  if (route.name === 'coin') {
    stopReplayPoll();
    await renderDetail(route.id);
  } else if (route.name === 'replay') {
    await renderReplay();
  } else {
    stopReplayPoll();
    await renderHome();
  }
}

function parseRoute() {
  const hash = location.hash.replace(/^#/, '') || '/';
  if (hash === '/replay') return { name: 'replay' };
  const coinMatch = hash.match(/^\/coin\/([a-z0-9-]+)$/i);
  if (coinMatch) return { name: 'coin', id: coinMatch[1].toLowerCase() };
  return { name: 'home' };
}

function syncNav(name) {
  document.getElementById('nav-home')?.setAttribute('aria-current', name === 'home' || name === 'coin' ? 'page' : 'false');
  document.getElementById('nav-replay')?.setAttribute('aria-current', name === 'replay' ? 'page' : 'false');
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
      <p><a href="#/replay">Mở bảng giao dịch giấy (tiền ảo, xem từng bước)</a></p>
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

async function renderReplay() {
  if (!document.getElementById('console-root')) {
    viewEl.innerHTML = `
      <section class="card" id="console-root">
        <h1>Bảng giao dịch giấy</h1>
        <p class="muted">Xem từng bước trên máy đang chạy ứng dụng. Tiền ảo. Giao dịch thật đang tắt. Không nối ví hay sàn.</p>
        <p class="muted">Phí 0,10% giá trị lệnh là giả định demo, không phải báo giá từ một sàn được cấp phép tại Việt Nam.</p>
        <p class="muted">Trường mẫu, prompt và chữ của model local không phải khuyến nghị đầu tư.</p>
        <p id="console-ai-status" class="muted">Đang kiểm tra API AI local trên máy đang chạy ứng dụng…</p>
      </section>

      <section class="card">
        <h2>1. Dữ liệu</h2>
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

      <section class="card">
        <h2>2. Ví giấy</h2>
        <form id="wallet-form" class="console-form">
          <label class="field"><span>Tên ví</span><input id="wallet-name" type="text" value="Ví giấy" /></label>
          <label class="field"><span>Vốn đầu (USDT ảo)</span><input id="wallet-start" type="number" min="1" step="1" value="10000" /></label>
          <label class="field"><span>Giới hạn số tiền mỗi lệnh</span><input id="wallet-notional" type="number" min="1" step="1" placeholder="Để trống nếu không giới hạn" /></label>
          <label class="field"><span>Tỷ trọng tối đa của đồng (0–1)</span><input id="wallet-share" type="number" min="0.01" max="1" step="0.01" placeholder="Ví dụ 0.5 = 50%" /></label>
          <button type="submit" class="primary">Tạo ví giấy</button>
        </form>
        <div class="console-grid two">
          <label class="field"><span>Nạp thêm tiền ảo</span><input id="wallet-deposit" type="number" min="1" step="1" value="1000" /></label>
          <button type="button" class="ghost" id="wallet-deposit-btn">Nạp vào ví đang chọn</button>
        </div>
        <ul id="wallet-list" class="wallet-list"></ul>
        <p id="wallet-limit-flag" class="muted"></p>
      </section>

      <section class="card">
        <h2>3. Agent</h2>
        <form id="agent-form" class="console-form">
          <label class="field"><span>Tên agent</span><input id="agent-name" type="text" value="Agent mẫu" /></label>
          <label class="field">
            <span>Loại chiến lược</span>
            <select id="agent-strategy">
              <option value="ma-cross">Trường mẫu: cắt trung bình động</option>
              <option value="local-ai">Agent prompt AI local</option>
            </select>
          </label>
          <p id="agent-cadence" class="muted">Trường mẫu quyết định mỗi nến 5 phút.</p>
          <label class="field"><span>Prompt (bắt buộc với AI local)</span><textarea id="agent-prompt">Xem nến đã lộ và ví giấy. Chỉ trả buy, sell hoặc hold. Đây là giao dịch giấy, không phải khuyến nghị đầu tư.</textarea></label>
          <label class="field"><span>Đồng gán cho agent</span><select id="agent-coin"></select></label>
          <label class="field"><span>Ví gán cho agent</span><select id="agent-wallet"></select></label>
          <label class="field"><span>Tháng hoặc bộ dữ liệu</span><select id="agent-month"></select></label>
          <button type="submit" class="primary">Tạo agent</button>
        </form>
        <ul id="agent-list" class="agent-list"></ul>
      </section>

      <section class="card">
        <h2>4. Chạy và theo dõi</h2>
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
        <h3>Nhật ký</h3>
        <ul id="event-log" class="event-log"></ul>
      </section>

      <section class="card" id="replay-summary-card" hidden>
        <h2>Tổng kết</h2>
        <dl class="summary-list" id="replay-summary"></dl>
        <p class="muted" id="replay-summary-note"></p>
        <h3>Bài học sau tháng</h3>
        <p id="replay-lesson" class="lesson-text"></p>
      </section>
    `;
    bindConsoleUi();
  }
  await refreshReplayStatus();
  startReplayPoll();
}

function bindConsoleUi() {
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
  document.getElementById('wallet-form')?.addEventListener('submit', onCreateWallet);
  document.getElementById('wallet-deposit-btn')?.addEventListener('click', onDepositWallet);
  document.getElementById('agent-form')?.addEventListener('submit', onCreateAgent);
  document.getElementById('agent-strategy')?.addEventListener('change', paintCadence);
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
        await apiPost('/api/console/run/manual', { action: button.dataset.manual });
        await refreshReplayStatus();
      } catch (error) {
        showError(error.message);
      }
    });
  });
  paintCadence();
}

function paintCadence() {
  const strategy = document.getElementById('agent-strategy')?.value;
  const el = document.getElementById('agent-cadence');
  if (!el) return;
  el.textContent =
    strategy === 'local-ai'
      ? 'Mặc định: agent prompt AI local hỏi model một lần mỗi giờ mô phỏng, không hỏi mỗi nến 5 phút. Nếu API local không kết nối được, bảng sẽ nói rõ và không giả là model đã quyết định.'
      : 'Trường mẫu quyết định mỗi nến 5 phút. Không phải khuyến nghị đầu tư.';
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
  paintWallets(payload.wallets || [], payload.run);
  paintAgents(payload.agents || []);
  paintRun(payload.run || {});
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
  const agentCoin = document.getElementById('agent-coin');
  const options = catalog
    .map((coin) => `<option value="${coin.id}">${escapeHtml(coin.symbol)} · ${escapeHtml(coin.name)}</option>`)
    .join('');
  if (coinSelect && coinSelect.dataset.ready !== '1') {
    coinSelect.innerHTML = options;
    coinSelect.dataset.ready = '1';
  }
  if (agentCoin && agentCoin.dataset.ready !== '1') {
    agentCoin.innerHTML = options;
    agentCoin.dataset.ready = '1';
  }
  if (coinSelect) coinSelect.value = state.consoleCoin || 'btc';
  if (agentCoin && !agentCoin.value) agentCoin.value = state.consoleCoin || 'btc';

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
  const agentMonth = document.getElementById('agent-month');
  const monthHtml = months
    .map((item) => `<option value="${item.month}">${item.month} · ${item.candleCount} nến</option>`)
    .join('');
  if (monthSelect) {
    const current = state.consoleMonth || monthSelect.value || payload.defaultMonth || '';
    monthSelect.innerHTML = monthHtml;
    if (months.some((item) => item.month === current)) monthSelect.value = current;
    else if (payload.defaultMonth) monthSelect.value = payload.defaultMonth;
    state.consoleMonth = monthSelect.value;
  }
  if (agentMonth) {
    const current = agentMonth.value || state.consoleMonth || payload.defaultMonth || '';
    agentMonth.innerHTML = monthHtml;
    if (months.some((item) => item.month === current)) agentMonth.value = current;
  }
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

function paintWallets(wallets, run) {
  const list = document.getElementById('wallet-list');
  const agentWallet = document.getElementById('agent-wallet');
  if (!list) return;
  if (!state.selectedWalletId && wallets[0]) state.selectedWalletId = wallets[0].id;
  list.innerHTML = wallets.length
    ? wallets
        .map((wallet) => {
          const selected = wallet.id === state.selectedWalletId;
          const holdings = Object.entries(wallet.holdings || {})
            .map(([coin, qty]) => `${coin.toUpperCase()} ${qty}`)
            .join(', ') || 'không giữ đồng';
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
              </button>
            </li>`;
        })
        .join('')
    : '<li class="muted">Chưa có ví. Tạo ví giấy trước khi tạo agent.</li>';
  list.querySelectorAll('[data-wallet]').forEach((button) => {
    button.addEventListener('click', () => {
      state.selectedWalletId = button.dataset.wallet;
      paintWallets(wallets, run);
    });
  });
  if (agentWallet) {
    agentWallet.innerHTML = wallets
      .map((wallet) => `<option value="${wallet.id}">${escapeHtml(wallet.name)}</option>`)
      .join('');
    if (state.selectedWalletId) agentWallet.value = state.selectedWalletId;
  }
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
  if (!state.selectedAgentId && agents[0]) state.selectedAgentId = agents[0].id;
  list.innerHTML = agents.length
    ? agents
        .map((agent) => {
          const selected = agent.id === state.selectedAgentId;
          return `
            <li>
              <button type="button" class="agent-card" data-agent="${agent.id}" aria-selected="${selected}">
                <strong>${escapeHtml(agent.name)}</strong>
                · ${escapeHtml(agent.strategyType)}
                · ${escapeHtml(agent.coin.toUpperCase())}
                · tháng ${escapeHtml(agent.month || 'mặc định')}
                · ${escapeHtml(agent.decideEveryLabel || '')}
              </button>
            </li>`;
        })
        .join('')
    : '<li class="muted">Chưa có agent. Tạo agent rồi chọn để chạy.</li>';
  list.querySelectorAll('[data-agent]').forEach((button) => {
    button.addEventListener('click', () => {
      state.selectedAgentId = button.dataset.agent;
      paintAgents(agents);
    });
  });
}

function paintRun(run) {
  setText('run-status', statusLabel(run.status));
  setText('run-time', run.time ? formatMs(run.time) : '—');
  setText('run-index', run.total ? `${run.index || 0} / ${run.total}` : '—');
  setText('run-price', run.price == null ? '—' : formatUsdt(run.price));
  setText('run-decision', run.decision?.action ? actionLabel(run.decision.action) : '—');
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
      if (result.lesson?.written && result.lesson.text) {
        lessonEl.textContent = `${result.lesson.text} (Ghi chú học tập, không phải khuyến nghị đầu tư.)`;
      } else {
        lessonEl.textContent =
          result.lesson?.reason ||
          'Chưa có bài học. Nếu API AI local không kết nối được, phần này được bỏ qua.';
      }
    }
  }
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
      strategyType: document.getElementById('agent-strategy')?.value,
      prompt: document.getElementById('agent-prompt')?.value,
      coin: document.getElementById('agent-coin')?.value,
      datasetCoin: document.getElementById('console-dataset')?.value || document.getElementById('agent-coin')?.value,
      walletId: document.getElementById('agent-wallet')?.value,
      month: document.getElementById('agent-month')?.value,
      decideEvery: document.getElementById('agent-strategy')?.value === 'local-ai' ? 'hour' : 'candle',
    });
    state.selectedAgentId = agent.id;
    await refreshReplayStatus();
  } catch (error) {
    showError(error.message);
  }
}

async function onConsoleStart() {
  const summaryCard = document.getElementById('replay-summary-card');
  if (summaryCard) summaryCard.hidden = true;
  try {
    if (!state.selectedAgentId) throw new Error('Chọn agent trước khi bắt đầu.');
    await apiPost('/api/console/run/start', {
      agentId: state.selectedAgentId,
      speed: document.getElementById('run-speed')?.value || 'watch',
      mode: 'paper',
    });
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

async function api(path) {
  const response = await fetch(path);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body?.error?.message || `Lỗi ${response.status}`);
  }
  return body;
}

async function apiPost(path, payload) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
  });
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
