import { randomUUID } from 'node:crypto';
import { actor } from './catalog.mjs';

const SLUG_RE = /^[a-z][a-z0-9-]{1,39}$/;
const VALID_ACCESS_MODES = new Set(['public', 'authenticated', 'granted', 'admin']);
const PASSIVE_FETCH_DESTS = new Set(['image', 'font', 'style', 'script', 'manifest', 'serviceworker', 'audio', 'video']);
const PASSIVE_PATH_RE =
  /(?:^|\/)(?:favicon\.ico|robots\.txt|sitemap\.xml|manifest\.webmanifest|sw\.js|ailab-health\.json|api\/health|api\/ready)$|\.(?:svg|png|jpe?g|webp|gif|ico|css|js|mjs|map|woff2?|ttf|eot|mp4|webm|mp3|wav)$/i;
const BOT_UA_RE =
  /(?:bot|spider|crawl|slurp|mediapartners|facebookexternalhit|bingpreview|headlesschrome|lighthouse|pingdom|uptimerobot|statuscake|zgrab|censys|shodan|masscan|nuclei|sqlmap|nikto|gobuster|dirbuster|nmap|python-requests|go-http-client|curl\/|wget\/)/i;

const publicWakeRateMap = new Map();
const PUBLIC_RATE_WINDOW_MS = 60_000;
const PUBLIC_RATE_MAX = 12;

const WAKE_ERROR_LABELS = {
  HOST_MEMORY_LOW: '宿主机当前可用内存不足，请稍后重试或在管理后台释放内存。',
  HOST_MEMORY_LOW_ALL_PINNED: '宿主机内存紧张，且当前运行中的应用均被设为「常驻后台」，无法自动让位。请前往管理后台取消部分应用的常驻锁定。',
  LITE_CAPACITY_EXCEEDED: '已达宿主机并发上限，请前往管理后台调整策略。',
  HEALTH_IDENTITY_FAILED: '应用容器已启动但健康检查超时，请在管理后台查看运行日志。',
  CONTAINER_NOT_RUNNING: '容器未能正常启动，请在管理后台查看运行日志。',
  WAKE_FAILED: '唤醒过程出现异常，请点击重试或在管理后台排查日志。',
};

const safeHtml = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const json = (v, status = 200, extraHeaders = {}) =>
  Response.json(v, {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });

const sessionToken = (req) =>
  req.headers
    .get('cookie')
    ?.split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith('np_session='))
    ?.slice(11) || '';

function clientIp(req) {
  const fwd = req.headers.get('x-forwarded-for') || '';
  const first = fwd.split(',')[0]?.trim();
  return first || req.headers.get('x-real-ip') || 'unknown';
}

function checkPublicWakeRate(ip, now = Date.now()) {
  if (publicWakeRateMap.size > 2000) {
    for (const [k, v] of publicWakeRateMap.entries()) {
      if (now - v.start > PUBLIC_RATE_WINDOW_MS) publicWakeRateMap.delete(k);
    }
  }
  const entry = publicWakeRateMap.get(ip);
  if (!entry || now - entry.start > PUBLIC_RATE_WINDOW_MS) {
    publicWakeRateMap.set(ip, { start: now, count: 1 });
    return true;
  }
  entry.count += 1;
  return entry.count <= PUBLIC_RATE_MAX;
}

export function shouldTriggerWake(req, subpath = '') {
  const dest = (req.headers.get('sec-fetch-dest') || '').toLowerCase();
  if (PASSIVE_FETCH_DESTS.has(dest)) return { allow: false, reason: 'PASSIVE_SUBRESOURCE' };
  if (subpath && PASSIVE_PATH_RE.test(subpath) && dest !== 'document') {
    return { allow: false, reason: 'PASSIVE_ASSET_PATH' };
  }
  const accept = (req.headers.get('accept') || '').toLowerCase();
  if (accept.startsWith('image/') && !accept.includes('text/html')) {
    return { allow: false, reason: 'IMAGE_REQUEST' };
  }
  const ua = req.headers.get('user-agent') || '';
  if (ua && BOT_UA_RE.test(ua)) {
    return { allow: false, reason: 'BOT_USER_AGENT' };
  }
  return { allow: true, reason: 'OK' };
}

function wantsHtmlNavigation(req, subpath = '') {
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return false;
  const dest = (req.headers.get('sec-fetch-dest') || '').toLowerCase();
  if (dest === 'document' || dest === 'iframe') return true;
  const xrw = (req.headers.get('x-requested-with') || '').toLowerCase();
  if (xrw === 'xmlhttprequest') return false;
  if (subpath.startsWith('api/') || subpath === 'api') return false;
  const accept = (req.headers.get('accept') || '').toLowerCase();
  return accept.includes('text/html');
}

function authorizeAccess(state, targetApp, req, env, originalPath, isHtml) {
  const mode = VALID_ACCESS_MODES.has(targetApp.accessMode) ? targetApp.accessMode : 'public';
  if (mode === 'public') return { ok: true, mode, user: null };
  const u = actor(state, sessionToken(req), env);
  if (!u) {
    if (!isHtml) return { ok: false, response: json({ error: 'AUTH_REQUIRED', accessMode: mode }, 401) };
    const loginUrl = '/api/identity/login?' + new URLSearchParams({ returnTo: originalPath }).toString();
    return {
      ok: false,
      response: new Response(null, {
        status: 302,
        headers: { Location: loginUrl, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
      }),
    };
  }
  if (mode === 'admin' && u.role !== 'admin') {
    if (!isHtml) return { ok: false, response: json({ error: 'FORBIDDEN', accessMode: mode }, 403) };
    return {
      ok: false,
      response: new Response('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>仅管理员可访问</title><body style="font:16px system-ui;display:grid;min-height:100vh;place-items:center;background:#070b16;color:#e2e8f0;margin:0"><main style="background:#111827;padding:28px;border:1px solid #1e293b;border-radius:16px;max-width:420px"><h2>仅管理员可访问</h2><p>该应用已设置为仅平台管理员访问。</p><p><a style="color:#38bdf8" href="/">返回首页</a></p></main></body></html>', {
        status: 403,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      }),
    };
  }
  if (mode === 'granted' && u.role !== 'admin') {
    const d = state.identity ?? { clients: [], grants: [] };
    const client = d.clients.find((c) => c.appId === targetApp.id);
    const hasGrant =
      Boolean(client && d.grants.some((g) => g.clientId === client.id && g.userId === u.id)) ||
      Boolean(state.wechatAuth?.autoGrantApps?.includes(targetApp.id));
    if (!hasGrant) {
      if (!isHtml) return { ok: false, response: json({ error: 'IDENTITY_GRANT_REQUIRED', accessMode: mode }, 403) };
      return {
        ok: false,
        response: new Response('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>需要应用授权</title><body style="font:16px system-ui;display:grid;min-height:100vh;place-items:center;background:#070b16;color:#e2e8f0;margin:0"><main style="background:#111827;padding:28px;border:1px solid #1e293b;border-radius:16px;max-width:420px"><h2>暂未获得该应用访问权限</h2><p>请联系管理员在「统一身份认证」中为当前账号授予访问权限。</p><p><a style="color:#38bdf8" href="/">返回首页</a></p></main></body></html>', {
          status: 403,
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
        }),
      };
    }
  }
  return { ok: true, mode, user: u };
}

async function enqueueWake(store, slug, appId) {
  const nowIso = new Date().toISOString();
  const res = await store.transact((s) => {
    const a = s.apps.find((x) => x.id === appId && x.installer?.kind === 'native' && !x.archived);
    if (!a) return { value: { missing: true } };
    if (a.managed?.status === 'RUNNING') return { value: { status: 'RUNNING', req: null } };
    if (!['SLEEPING', 'WAKING'].includes(a.managed?.status)) {
      return { value: { status: a.managed?.status || 'STOPPED', req: null } };
    }
    s.wakeRequests ??= {};
    const existing = s.wakeRequests[slug];
    const isFreshPending =
      existing &&
      ['QUEUED', 'WAKING'].includes(existing.status) &&
      Date.now() - Date.parse(existing.requestedAt || '') < 30_000;
    if (isFreshPending) {
      return { value: { status: a.managed.status, req: existing, shouldNotify: existing.status === 'QUEUED' } };
    }
    const next = {
      id: randomUUID(),
      appId: a.id,
      slug,
      status: 'QUEUED',
      requestedAt: nowIso,
    };
    s.wakeRequests[slug] = next;
    return { value: { status: a.managed.status, req: next, shouldNotify: true } };
  });
  if (res?.shouldNotify && typeof store.notify === 'function') {
    await store.notify('openinfinite_wake', slug).catch(() => {});
  }
  return res;
}

export function renderWakeLoadingPage({ appName, slug, targetUrl, version }) {
  const safeName = safeHtml(appName || slug);
  const safeSlug = safeHtml(slug);
  const safeRoute = safeHtml(`/apps/${slug}`);
  const safeVer = safeHtml(version || '');
  const pollUrl = `/api/wake/${encodeURIComponent(slug)}?poll=1`;

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<title>正在唤醒 ${safeName} · OpenInfinite</title>
<style>
  :root {
    --ink: #171717;
    --paper: #ffffff;
    --mist: #f5f5f3;
    --muted: #606060;
    --line: #dcdcd8;
    --blue: #2458d3;
    --green: #176b43;
    --err: #b91c1c;
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    --sans: Inter, "Noto Sans CJK SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, sans-serif;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    min-height: 100%;
    background: var(--mist);
    color: var(--ink);
    font-family: var(--sans);
    -webkit-font-smoothing: antialiased;
  }
  body {
    display: grid;
    place-items: center;
    padding: 24px 16px;
  }
  .mono {
    font-family: var(--mono);
    font-size: 11px;
    letter-spacing: 0.09em;
    text-transform: uppercase;
  }
  .card {
    width: min(640px, 100%);
    background: var(--paper);
    border: 1px solid var(--line);
    transition: opacity 0.28s ease, transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .card.exiting {
    opacity: 0;
    transform: translateY(-4px);
  }
  .meta {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 14px 28px;
    border-bottom: 1px solid var(--line);
  }
  .meta-left {
    display: inline-flex;
    align-items: center;
    gap: 9px;
    color: var(--ink);
  }
  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--blue);
    flex-shrink: 0;
    transition: background 0.25s ease;
  }
  .card.ready .dot { background: var(--green); }
  .card.failed .dot { background: var(--err); }
  .timer {
    color: var(--muted);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .center {
    padding: 44px 28px 36px;
  }
  .logo-stage {
    width: 124px;
    margin-bottom: 26px;
  }
  .ccvv-seg {
    fill: transparent;
    stroke: var(--ink);
    stroke-width: 2.2;
    stroke-dasharray: 420;
    stroke-dashoffset: 420;
    animation: ccvv-draw 2.6s cubic-bezier(0.22, 1, 0.36, 1) infinite;
  }
  .ccvv-seg.s2 { animation-delay: 0.16s; }
  .ccvv-seg.s3 { animation-delay: 0.32s; }
  .ccvv-seg.s4 { animation-delay: 0.48s; }
  .card.ready .ccvv-seg {
    animation: none;
    stroke-dashoffset: 0;
    fill: var(--ink);
    transition: fill 0.25s ease;
  }
  .card.failed .ccvv-seg {
    animation: none;
    stroke-dashoffset: 0;
    stroke: var(--muted);
    fill: transparent;
  }
  @keyframes ccvv-draw {
    0% { stroke-dashoffset: 420; fill: transparent; opacity: 1; }
    42% { stroke-dashoffset: 0; fill: transparent; opacity: 1; }
    64% { stroke-dashoffset: 0; fill: #171717; opacity: 1; }
    84% { stroke-dashoffset: 0; fill: #171717; opacity: 1; }
    100% { stroke-dashoffset: 0; fill: transparent; opacity: 0.22; }
  }
  .app-name {
    margin: 0 0 8px;
    font-size: clamp(26px, 4.5vw, 36px);
    font-weight: 750;
    letter-spacing: -0.04em;
    line-height: 1.12;
    color: var(--ink);
  }
  .sub {
    margin: 0 0 30px;
    font-size: 14px;
    line-height: 1.6;
    color: var(--muted);
    min-height: 22px;
  }
  .caliper {
    position: relative;
    height: 28px;
    border-top: 1px solid var(--line);
    border-bottom: 1px solid var(--line);
    background-image: repeating-linear-gradient(
      to right,
      var(--line) 0,
      var(--line) 1px,
      transparent 1px,
      transparent 10px
    );
    overflow: hidden;
  }
  .caliper-fill {
    position: absolute;
    inset: 0 auto 0 0;
    width: 16%;
    background: rgba(23, 23, 23, 0.055);
    border-right: 2px solid var(--ink);
    transition: width 0.4s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .caliper-dot {
    position: absolute;
    right: -4px;
    top: 50%;
    transform: translateY(-50%);
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--blue);
    transition: background 0.25s ease;
  }
  .card.ready .caliper-dot { background: var(--green); }
  .card.failed .caliper-dot { background: var(--err); }
  .err-box {
    display: none;
    margin-top: 22px;
    padding: 16px 18px;
    border: 1px solid #e4c1c1;
    background: #fdf8f8;
    font-size: 13.5px;
    line-height: 1.6;
    color: #5c1919;
  }
  .card.failed .err-box { display: block; }
  .err-actions {
    display: flex;
    gap: 10px;
    margin-top: 14px;
    flex-wrap: wrap;
  }
  .btn {
    appearance: none;
    border: 1px solid var(--ink);
    border-radius: 4px;
    padding: 9px 15px;
    font: 500 13px/1 var(--sans);
    cursor: pointer;
    text-decoration: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .btn-ink { background: var(--ink); color: #fff; }
  .btn-ink:hover { opacity: 0.88; }
  .btn-line { background: var(--paper); color: var(--ink); border-color: var(--line); }
  .btn-line:hover { border-color: var(--ink); }
  .foot {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    border-top: 1px solid var(--line);
  }
  .cell {
    padding: 14px 20px;
    border-right: 1px solid var(--line);
    min-width: 0;
  }
  .cell:last-child { border-right: 0; }
  .cell span {
    display: block;
    color: var(--muted);
    margin-bottom: 3px;
  }
  .cell strong {
    display: block;
    font-size: 12.5px;
    font-weight: 600;
    color: var(--ink);
    font-family: var(--mono);
    letter-spacing: 0.02em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  @media (max-width: 560px) {
    .meta { padding: 12px 18px; }
    .center { padding: 32px 18px 28px; }
    .foot { grid-template-columns: 1fr; }
    .cell { padding: 11px 18px; border-right: 0; border-bottom: 1px solid var(--line); }
    .cell:last-child { border-bottom: 0; }
  }
  @media (prefers-reduced-motion: reduce) {
    .ccvv-seg { animation: none !important; stroke-dashoffset: 0; fill: var(--ink); }
    .caliper-fill, .card { transition: none !important; }
  }
</style>
</head>
<body>
<article class="card" id="card" role="status" aria-live="polite">
  <header class="meta">
    <span class="mono meta-left">
      <i class="dot" aria-hidden="true"></i>
      <span>CCVV / OPENINFINITE · RUNTIME WAKE</span>
    </span>
    <span class="mono timer" id="timer">0.0s</span>
  </header>

  <section class="center">
    <div class="logo-stage">
      <svg viewBox="62 188 170 80" width="124" height="58" role="img" aria-label="CCVV">
        <path class="ccvv-seg s1" d="M64.7333 257.1113 L87.0138 205.0540 C90.3455 197.5577 95.3430 190.8944 102.6310 190.8944 L138.2382 190.8944 C143.8604 190.8944 148.8579 196.7248 155.7295 203.1799 L147.6085 212.1338 L140.3205 204.8458 C139.2099 203.8740 137.9606 203.3882 136.5724 203.3882 L109.5026 203.3882 C107.1426 203.3882 105.4074 204.5681 104.2968 206.9281 L84.0986 257.1113 L64.7333 257.1113 Z"/>
        <path class="ccvv-seg s2" d="M95.9677 247.7410 L110.3355 215.0490 L144.9015 215.0490 L135.1148 226.0851 L121.1634 226.0851 L110.9602 247.7410 L95.9677 247.7410 Z"/>
        <path class="ccvv-seg s3" d="M87.2220 265.8569 L94.3018 253.9879 L102.2145 253.9879 C113.2507 253.9879 120.3305 247.5328 129.4926 237.7460 L158.6447 205.0540 C166.5574 196.3084 171.5549 190.8944 178.0100 190.8944 L211.7431 190.8944 C220.4888 190.8944 229.2344 199.8483 229.0262 208.1774 C229.0262 209.9821 228.6097 211.7867 227.7768 213.5914 L214.2419 247.7410 C210.0773 258.1525 201.9564 265.8569 190.0873 265.8569 L168.8479 265.8569 C163.6422 265.8569 160.1023 263.7747 156.3541 259.4018 L144.6933 244.8258 L154.8965 233.5814 L165.7245 246.2834 C169.0561 250.6562 172.1796 253.9879 176.9688 253.9879 L191.5449 253.9879 L212.7843 203.3882 L181.7581 203.3882 C179.0511 203.3882 174.8866 207.1363 168.8479 213.7996 L129.2843 257.1113 C123.8704 262.9417 117.6235 265.8569 110.3355 265.8569 L87.2220 265.8569 Z"/>
        <path class="ccvv-seg s4" d="M165.0998 245.6587 L180.0923 215.0490 L196.7506 215.0490 L182.1746 245.6587 L165.0998 245.6587 Z"/>
      </svg>
    </div>

    <h1 class="app-name">${safeName}</h1>
    <p class="sub" id="sub">正在从 0 MiB 休眠态拉起容器实例，完成后自动跳转。</p>

    <div class="caliper" aria-hidden="true">
      <div class="caliper-fill" id="fill"><span class="caliper-dot"></span></div>
    </div>

    <div class="err-box" id="errBox">
      <strong style="display:block;margin-bottom:4px">服务唤醒未完成</strong>
      <div id="errText"></div>
      <div class="err-actions">
        <button class="btn btn-ink" id="retryBtn" type="button">重试唤醒</button>
        <a class="btn btn-line" href="/admin">管理控制台</a>
        <a class="btn btn-line" href="/applications">应用中心</a>
      </div>
    </div>
  </section>

  <footer class="foot">
    <div class="cell">
      <span class="mono">STATE</span>
      <strong id="stateLabel">CONTAINER START</strong>
    </div>
    <div class="cell">
      <span class="mono">IDLE FOOTPRINT</span>
      <strong>0 MiB RAM</strong>
    </div>
    <div class="cell">
      <span class="mono">ROUTE${safeVer ? ' · V' + safeVer : ''}</span>
      <strong title="${safeRoute}">${safeRoute}</strong>
    </div>
  </footer>
</article>
<script>
(function(){
  var pollUrl = ${JSON.stringify(pollUrl)};
  var targetUrl = ${JSON.stringify(targetUrl || `/apps/${slug}/`)};
  var card = document.getElementById('card');
  var sub = document.getElementById('sub');
  var fill = document.getElementById('fill');
  var timer = document.getElementById('timer');
  var stateLabel = document.getElementById('stateLabel');
  var errText = document.getElementById('errText');
  var retryBtn = document.getElementById('retryBtn');
  var started = performance.now();
  var stopped = false;

  function tickClock(){
    if(stopped) return;
    var sec = (performance.now() - started) / 1000;
    timer.textContent = sec.toFixed(1) + 's';
    if(sec < 0.9){
      stateLabel.textContent = 'CONTAINER START';
      fill.style.width = Math.min(34, 16 + sec * 20) + '%';
    } else if(sec < 2.2){
      stateLabel.textContent = 'HEALTH CHECK';
      sub.textContent = '容器已启动，正在执行内部健康探针…';
      fill.style.width = Math.min(68, 34 + (sec - 0.9) * 26) + '%';
    } else {
      stateLabel.textContent = 'ROUTING';
      sub.textContent = '健康检查接近完成，正在接入同域网关通道…';
      fill.style.width = Math.min(90, 68 + (sec - 2.2) * 8) + '%';
    }
    requestAnimationFrame(tickClock);
  }
  requestAnimationFrame(tickClock);

  function showFail(msg){
    stopped = true;
    card.classList.add('failed');
    stateLabel.textContent = 'FAILED';
    sub.textContent = '当前未能完成唤醒，请查看下方原因或重试。';
    errText.textContent = msg || '服务启动超时，请点击重试。';
    fill.style.width = '100%';
  }

  retryBtn.addEventListener('click', function(){
    window.location.reload();
  });

  function poll(){
    if(stopped) return;
    fetch(pollUrl, { cache: 'no-store', credentials: 'same-origin' })
      .then(function(r){ return r.json().then(function(d){ return { ok: r.ok, status: r.status, data: d }; }); })
      .then(function(res){
        var d = res.data || {};
        if(d.ready){
          stopped = true;
          card.classList.add('ready');
          stateLabel.textContent = 'READY';
          sub.textContent = '服务已就绪，正在进入 ' + ${JSON.stringify(appName || slug)} + '。';
          fill.style.width = '100%';
          setTimeout(function(){
            card.classList.add('exiting');
            setTimeout(function(){ window.location.replace(targetUrl); }, 200);
          }, 160);
          return;
        }
        if(d.error){
          showFail(d.message || d.error);
          return;
        }
        if(performance.now() - started > 30000){
          showFail('等待唤醒超过 30 秒，应用可能启动较慢或宿主机内存紧张，请重试。');
          return;
        }
        setTimeout(poll, 360);
      })
      .catch(function(){
        if(performance.now() - started > 30000){
          showFail('网络波动，未能获取唤醒状态，请刷新重试。');
          return;
        }
        setTimeout(poll, 700);
      });
  }
  setTimeout(poll, 240);
})();
</script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Pragma': 'no-cache',
      'Referrer-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'X-OpenInfinite-Wake': '1',
      'Content-Security-Policy':
        "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}

async function waitForRunning(store, slug, maxWaitMs = 15_000) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const s = await store.read();
    const a = s.apps.find((x) => x.installer?.slug === slug && !x.archived);
    if (!a) return { ready: false, error: 'APP_NOT_FOUND' };
    if (a.managed?.status === 'RUNNING') return { ready: true };
    const req = s.wakeRequests?.[slug];
    if (req?.status === 'FAILED') return { ready: false, error: req.error || 'WAKE_FAILED' };
    await new Promise((r) => setTimeout(r, 300));
  }
  return { ready: false, error: 'WAKE_TIMEOUT' };
}

async function proxyInFlightRequest(req, slug, originalPath, fetchImpl) {
  const target = `http://np-app-${slug}:3000${originalPath}`;
  const fwdHeaders = new Headers();
  const forwardable = [
    'accept',
    'accept-language',
    'authorization',
    'content-type',
    'cookie',
    'x-requested-with',
    'x-ailab-user-id',
    'x-ailab-user-name',
    'x-ailab-user-role',
    'x-ailab-access-mode',
  ];
  for (const h of forwardable) {
    const v = req.headers.get(h);
    if (v !== null) fwdHeaders.set(h, v);
  }
  const method = (req.method || 'GET').toUpperCase();
  const hasBody = !['GET', 'HEAD'].includes(method);
  const bodyBuf = hasBody ? await req.arrayBuffer() : undefined;
  const upstream = await fetchImpl(target, {
    method,
    headers: fwdHeaders,
    body: bodyBuf,
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  });
  const respHeaders = new Headers(upstream.headers);
  respHeaders.set('Cache-Control', respHeaders.get('Cache-Control') || 'no-store');
  return new Response(upstream.body, {
    status: upstream.status,
    headers: respHeaders,
  });
}

/**
 * @param {Request} req
 * @param {any} store
 * @param {{ slug: string, rest?: string[] }} target
 * @param {Record<string, any>} [env]
 * @param {{ fetchImpl?: typeof fetch, maxApiWaitMs?: number }} [opts]
 */
export async function runtimeWakeHandler(
  req,
  store,
  { slug, rest = [] },
  env = process.env,
  { fetchImpl = fetch, maxApiWaitMs = 15_000 } = {}
) {
  if (!slug || !SLUG_RE.test(slug)) return json({ error: 'INVALID_SLUG' }, 400);

  const url = new URL(req.url, 'http://localhost');
  const isPoll = url.searchParams.get('poll') === '1';
  const subpath = Array.isArray(rest) ? rest.filter(Boolean).join('/') : '';
  const basePath = `/apps/${slug}`;
  const searchWithoutPoll = isPoll ? '' : url.search;
  const originalPath = `${basePath}/${subpath}${searchWithoutPoll}`;

  const state = await store.read();
  const targetApp = state.apps.find((a) => !a.archived && a.installer?.slug === slug && a.installer?.kind === 'native');
  if (!targetApp) {
    return json({ error: 'APP_NOT_FOUND' }, 404);
  }

  const isHtml = !isPoll && wantsHtmlNavigation(req, subpath);
  const auth = authorizeAccess(state, targetApp, req, env, originalPath, isHtml);
  if (!auth.ok) return auth.response;

  const status = targetApp.managed?.status || 'STOPPED';
  const wakeReq = state.wakeRequests?.[slug] || null;

  if (isPoll) {
    if (status === 'RUNNING') {
      return json({ status: 'RUNNING', ready: true, waking: false, slug, appName: targetApp.name });
    }
    if (status === 'SLEEPING' && (!wakeReq || !['QUEUED', 'WAKING', 'FAILED'].includes(wakeReq.status))) {
      await enqueueWake(store, slug, targetApp.id);
    }
    const errCode = wakeReq?.status === 'FAILED' ? wakeReq.error || 'WAKE_FAILED' : null;
    return json({
      status,
      ready: false,
      waking: status === 'WAKING' || wakeReq?.status === 'QUEUED',
      slug,
      appName: targetApp.name,
      ...(errCode ? { error: errCode, message: WAKE_ERROR_LABELS[errCode] || WAKE_ERROR_LABELS.WAKE_FAILED } : {}),
    });
  }

  // If app is already RUNNING (e.g. during brief Traefik reload window), transparently proxy directly
  // instead of redirecting to the same URL (avoiding any redirect loop).
  if (status === 'RUNNING') {
    try {
      return await proxyInFlightRequest(req, slug, originalPath, fetchImpl);
    } catch {
      if (isHtml) {
        return renderWakeLoadingPage({
          appName: targetApp.name,
          slug,
          targetUrl: originalPath,
          version: targetApp.version,
        });
      }
      return json({ error: 'APP_WAKING', retryAfter: 2 }, 503, { 'Retry-After': '2' });
    }
  }

  if (!['SLEEPING', 'WAKING'].includes(status)) {
    return json({ error: 'APP_STOPPED', status }, 404);
  }

  const guard = shouldTriggerWake(req, subpath);
  if (!guard.allow) {
    return json({ error: 'WAKE_SUPPRESSED', reason: guard.reason }, guard.reason === 'BOT_USER_AGENT' ? 503 : 404, {
      'Retry-After': '30',
    });
  }

  if (auth.mode === 'public' && !checkPublicWakeRate(clientIp(req))) {
    return json({ error: 'WAKE_RATE_LIMITED' }, 429, { 'Retry-After': '10' });
  }

  await enqueueWake(store, slug, targetApp.id);

  if (isHtml) {
    return renderWakeLoadingPage({
      appName: targetApp.name,
      slug,
      targetUrl: originalPath,
      version: targetApp.version,
    });
  }

  const waited = await waitForRunning(store, slug, maxApiWaitMs);
  if (waited.ready) {
    try {
      return await proxyInFlightRequest(req, slug, originalPath, fetchImpl);
    } catch {
      return json({ error: 'APP_WAKING', retryAfter: 2 }, 503, { 'Retry-After': '2' });
    }
  }
  return json(
    {
      error: waited.error === 'WAKE_TIMEOUT' ? 'APP_WAKING' : waited.error,
      message: WAKE_ERROR_LABELS[waited.error] || '应用正在唤醒中，请稍后重试。',
      retryAfter: 3,
    },
    503,
    { 'Retry-After': '3' }
  );
}
