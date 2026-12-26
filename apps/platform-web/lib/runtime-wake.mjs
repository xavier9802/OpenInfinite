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
  const safeTarget = safeHtml(targetUrl || `/apps/${slug}/`);
  const safeVer = safeHtml(version || '');
  const initialChar = safeHtml([...(appName || slug || 'O')][0]?.toUpperCase() || 'O');
  const pollUrl = `/api/runtime/wake/${encodeURIComponent(slug)}?poll=1`;

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex,nofollow">
<title>正在唤醒 ${safeName} · OpenInfinite</title>
<style>
  :root {
    --bg-0: #050814;
    --bg-1: #0b1224;
    --cyan: #38bdf8;
    --indigo: #818cf8;
    --mint: #34d399;
    --amber: #fbbf24;
    --rose: #fb7185;
    --ink: #f8fafc;
    --muted: #94a3b8;
    --card: rgba(15, 23, 42, 0.72);
    --line: rgba(148, 163, 184, 0.16);
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    min-height: 100%;
    font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
    background: var(--bg-0);
    color: var(--ink);
    overflow-x: hidden;
    -webkit-font-smoothing: antialiased;
  }
  body {
    display: grid;
    place-items: center;
    padding: 24px 16px;
    background:
      radial-gradient(900px 540px at 18% 12%, rgba(56, 189, 248, 0.15), transparent 60%),
      radial-gradient(840px 520px at 84% 88%, rgba(129, 140, 248, 0.16), transparent 58%),
      radial-gradient(620px 360px at 50% 45%, rgba(52, 211, 153, 0.08), transparent 65%),
      linear-gradient(160deg, var(--bg-0) 0%, var(--bg-1) 100%);
  }
  .grid-bg {
    position: fixed;
    inset: 0;
    pointer-events: none;
    background-image:
      linear-gradient(rgba(148, 163, 184, 0.05) 1px, transparent 1px),
      linear-gradient(90deg, rgba(148, 163, 184, 0.05) 1px, transparent 1px);
    background-size: 36px 36px;
    mask-image: radial-gradient(circle at 50% 46%, black 22%, transparent 78%);
    -webkit-mask-image: radial-gradient(circle at 50% 46%, black 22%, transparent 78%);
  }
  .stage {
    position: relative;
    width: min(470px, 100%);
    padding: 34px 28px 28px;
    border-radius: 28px;
    background: var(--card);
    border: 1px solid var(--line);
    box-shadow:
      0 28px 90px rgba(2, 6, 23, 0.72),
      inset 0 1px 0 rgba(255, 255, 255, 0.08);
    backdrop-filter: blur(22px);
    -webkit-backdrop-filter: blur(22px);
    text-align: center;
    transition: transform 0.35s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.35s ease;
  }
  .stage.ignited {
    transform: scale(1.03);
    opacity: 0;
  }
  .brand-row {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 5px 12px;
    border-radius: 999px;
    border: 1px solid rgba(56, 189, 248, 0.25);
    background: rgba(56, 189, 248, 0.08);
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.08em;
    color: #bae6fd;
    text-transform: uppercase;
  }
  .dot-live {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--cyan);
    box-shadow: 0 0 10px var(--cyan);
    animation: pulse-dot 1.4s ease-in-out infinite;
  }
  .stage.ready .dot-live {
    background: var(--mint);
    box-shadow: 0 0 14px var(--mint);
  }
  .stage.failed .dot-live {
    background: var(--rose);
    box-shadow: 0 0 12px var(--rose);
    animation: none;
  }
  .orb-wrap {
    position: relative;
    width: 280px;
    height: 156px;
    margin: 22px auto 12px;
    display: grid;
    place-items: center;
    cursor: pointer;
    user-select: none;
    -webkit-tap-highlight-color: transparent;
  }
  .orb-svg {
    width: 280px;
    height: 156px;
    overflow: visible;
    filter: drop-shadow(0 0 18px rgba(56, 189, 248, 0.24));
  }
  .track-ghost {
    fill: none;
    stroke: rgba(148, 163, 184, 0.16);
    stroke-width: 6;
    stroke-linecap: round;
  }
  .track-glow {
    fill: none;
    stroke: url(#oi-grad);
    stroke-width: 3.5;
    stroke-linecap: round;
    stroke-dasharray: 120 340;
    animation: flow 2.8s linear infinite;
  }
  .stage.ready .track-glow {
    stroke: var(--mint);
    stroke-dasharray: 460 0;
    stroke-width: 4.5;
    transition: all 0.3s ease;
  }
  .core-badge {
    position: absolute;
    width: 58px;
    height: 58px;
    border-radius: 18px;
    background: linear-gradient(145deg, rgba(30, 41, 59, 0.95), rgba(15, 23, 42, 0.92));
    border: 1px solid rgba(148, 163, 184, 0.28);
    box-shadow:
      0 10px 28px rgba(2, 6, 23, 0.65),
      0 0 26px rgba(56, 189, 248, 0.26),
      inset 0 1px 0 rgba(255, 255, 255, 0.14);
    display: grid;
    place-items: center;
    font-size: 24px;
    font-weight: 800;
    color: #fff;
    animation: float-core 3.2s ease-in-out infinite;
    transition: transform 0.25s cubic-bezier(0.34, 1.56, 0.64, 1), box-shadow 0.3s ease, border-color 0.3s ease;
  }
  .orb-wrap:active .core-badge {
    transform: scale(0.92);
  }
  .stage.ready .core-badge {
    border-color: rgba(52, 211, 153, 0.7);
    box-shadow: 0 0 42px rgba(52, 211, 153, 0.55);
    transform: scale(1.1);
  }
  .sonar {
    position: absolute;
    width: 68px;
    height: 68px;
    border-radius: 22px;
    border: 1.5px solid rgba(56, 189, 248, 0.42);
    pointer-events: none;
    animation: sonar-ring 2.4s cubic-bezier(0.16, 1, 0.3, 1) infinite;
  }
  .sonar.s2 {
    animation-delay: 1.2s;
    border-color: rgba(129, 140, 248, 0.35);
  }
  .burst {
    position: absolute;
    width: 64px;
    height: 64px;
    border-radius: 50%;
    border: 2px solid var(--mint);
    pointer-events: none;
    animation: burst-out 0.65s ease-out forwards;
  }
  h1 {
    margin: 6px 0 6px;
    font-size: 22px;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: #fff;
  }
  .subtitle {
    margin: 0 auto 20px;
    min-height: 22px;
    max-width: 360px;
    font-size: 13.5px;
    line-height: 1.5;
    color: var(--muted);
    transition: opacity 0.25s ease;
  }
  .stepper {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
    margin: 0 0 18px;
  }
  .step {
    padding: 10px 8px;
    border-radius: 14px;
    background: rgba(15, 23, 42, 0.55);
    border: 1px solid rgba(148, 163, 184, 0.12);
    font-size: 12px;
    color: #64748b;
    transition: all 0.28s ease;
  }
  .step .k {
    display: block;
    font-size: 10px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    opacity: 0.7;
    margin-bottom: 3px;
  }
  .step.active {
    color: #e0f2fe;
    border-color: rgba(56, 189, 248, 0.45);
    background: rgba(56, 189, 248, 0.12);
    box-shadow: 0 0 18px rgba(56, 189, 248, 0.14);
  }
  .step.done {
    color: #d1fae5;
    border-color: rgba(52, 211, 153, 0.4);
    background: rgba(52, 211, 153, 0.1);
  }
  .meter {
    position: relative;
    height: 6px;
    border-radius: 999px;
    background: rgba(148, 163, 184, 0.14);
    overflow: hidden;
    margin-bottom: 14px;
  }
  .meter-fill {
    height: 100%;
    width: 18%;
    border-radius: 999px;
    background: linear-gradient(90deg, var(--cyan), var(--indigo), var(--mint));
    background-size: 200% 100%;
    animation: shimmer 1.8s linear infinite;
    transition: width 0.35s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .meta-foot {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    font-size: 12px;
    color: #64748b;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  }
  .pill-mem {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 9px;
    border-radius: 999px;
    background: rgba(52, 211, 153, 0.1);
    border: 1px solid rgba(52, 211, 153, 0.25);
    color: #6ee7b7;
    font-family: inherit;
    font-size: 11px;
  }
  .err-box {
    display: none;
    margin-top: 16px;
    padding: 14px;
    border-radius: 16px;
    background: rgba(251, 113, 133, 0.1);
    border: 1px solid rgba(251, 113, 133, 0.3);
    text-align: left;
    font-size: 13px;
    color: #fecdd3;
  }
  .stage.failed .err-box { display: block; }
  .err-actions {
    display: flex;
    gap: 10px;
    margin-top: 12px;
    flex-wrap: wrap;
  }
  .btn {
    appearance: none;
    border: 0;
    border-radius: 10px;
    padding: 9px 14px;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    text-decoration: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .btn-primary {
    background: linear-gradient(135deg, #0ea5e9, #6366f1);
    color: #fff;
  }
  .btn-ghost {
    background: rgba(148, 163, 184, 0.14);
    color: #e2e8f0;
  }
  @keyframes flow {
    from { stroke-dashoffset: 460; }
    to { stroke-dashoffset: 0; }
  }
  @keyframes float-core {
    0%, 100% { transform: translateY(0); }
    50% { transform: translateY(-5px); }
  }
  @keyframes pulse-dot {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.45; transform: scale(0.82); }
  }
  @keyframes sonar-ring {
    0% { transform: scale(0.95); opacity: 0.65; }
    100% { transform: scale(1.95); opacity: 0; }
  }
  @keyframes burst-out {
    0% { transform: scale(0.8); opacity: 0.9; }
    100% { transform: scale(2.4); opacity: 0; }
  }
  @keyframes shimmer {
    from { background-position: 200% 0; }
    to { background-position: 0% 0; }
  }
  @media (prefers-reduced-motion: reduce) {
    .track-glow, .core-badge, .sonar, .dot-live, .meter-fill { animation: none !important; }
  }
</style>
</head>
<body>
<div class="grid-bg" aria-hidden="true"></div>
<main class="stage" id="stage" role="status" aria-live="polite">
  <div class="brand-row">
    <span class="dot-live"></span>
    <span>OpenInfinite · 智能休眠唤醒</span>
  </div>

  <div class="orb-wrap" id="orb" title="轻点能量核加速共鸣 ✨">
    <div class="sonar"></div>
    <div class="sonar s2"></div>
    <svg class="orb-svg" viewBox="0 0 280 156" aria-hidden="true">
      <defs>
        <linearGradient id="oi-grad" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#38bdf8"/>
          <stop offset="50%" stop-color="#818cf8"/>
          <stop offset="100%" stop-color="#34d399"/>
        </linearGradient>
        <filter id="oi-bloom" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="3.2" result="blur"/>
          <feMerge>
            <feMergeNode in="blur"/>
            <feMergeNode in="SourceGraphic"/>
          </feMerge>
        </filter>
        <path id="oi-inf-path" d="M 140 78 C 176 26, 248 26, 248 78 C 248 130, 176 130, 140 78 C 104 26, 32 26, 32 78 C 32 130, 104 130, 140 78 Z"/>
      </defs>
      <use href="#oi-inf-path" class="track-ghost"/>
      <use href="#oi-inf-path" class="track-glow" filter="url(#oi-bloom)"/>
      <circle r="5.5" fill="#38bdf8" filter="url(#oi-bloom)">
        <animateMotion dur="2.6s" repeatCount="indefinite" rotate="auto">
          <mpath href="#oi-inf-path"/>
        </animateMotion>
      </circle>
      <circle r="4.2" fill="#34d399" filter="url(#oi-bloom)">
        <animateMotion dur="2.6s" begin="-1.3s" repeatCount="indefinite" rotate="auto">
          <mpath href="#oi-inf-path"/>
        </animateMotion>
      </circle>
    </svg>
    <div class="core-badge" id="coreBadge">${initialChar}</div>
  </div>

  <h1 id="title">正在唤醒「${safeName}」</h1>
  <p class="subtitle" id="sub">已为你省下 100% 闲置内存，正在瞬时恢复服务现场…</p>

  <div class="stepper" aria-hidden="true">
    <div class="step active" id="st1"><span class="k">01</span>唤醒休眠舱</div>
    <div class="step" id="st2"><span class="k">02</span>健康自检</div>
    <div class="step" id="st3"><span class="k">03</span>热切通道</div>
  </div>

  <div class="meter"><div class="meter-fill" id="fill"></div></div>

  <div class="meta-foot">
    <span class="pill-mem">⚡ 0 MiB 闲置休眠</span>
    <span id="timer">0.0s · ${safeSlug}${safeVer ? ' v' + safeVer : ''}</span>
  </div>

  <div class="err-box" id="errBox">
    <strong style="display:block;margin-bottom:4px">唤醒暂未完成</strong>
    <div id="errText"></div>
    <div class="err-actions">
      <button class="btn btn-primary" id="retryBtn" type="button">重试唤醒</button>
      <a class="btn btn-ghost" href="/admin">前往管理后台</a>
      <a class="btn btn-ghost" href="/applications">返回应用中心</a>
    </div>
  </div>
</main>
<script>
(function(){
  var pollUrl = ${JSON.stringify(pollUrl)};
  var targetUrl = ${JSON.stringify(targetUrl || `/apps/${slug}/`)};
  var stage = document.getElementById('stage');
  var sub = document.getElementById('sub');
  var title = document.getElementById('title');
  var fill = document.getElementById('fill');
  var timer = document.getElementById('timer');
  var orb = document.getElementById('orb');
  var errText = document.getElementById('errText');
  var retryBtn = document.getElementById('retryBtn');
  var s1 = document.getElementById('st1'), s2 = document.getElementById('st2'), s3 = document.getElementById('st3');
  var quips = [
    '已为你省下 100% 闲置内存，正在瞬时恢复服务现场…',
    '休眠舱舱门开启，正在注入 Node.js 运行算力…',
    '正在执行毫秒级健康探针与数据库握手…',
    '几乎就绪，正在为你接入同域高速通道…'
  ];
  var tapQuips = [
    '能量核共鸣 +1 ⚡ 马上就好！',
    '正在全速唤醒，省内存和丝滑体验我全都要 ✨',
    '就像唤醒 iOS 后台 App 一样优雅…'
  ];
  var started = performance.now();
  var stopped = false;
  var taps = 0;
  var suffix = ${JSON.stringify(` · ${slug}${version ? ' v' + version : ''}`)};

  function tickClock(){
    if(stopped) return;
    var sec = (performance.now() - started) / 1000;
    timer.textContent = sec.toFixed(1) + 's' + suffix;
    if(sec > 0.7 && !s2.classList.contains('done')){
      s1.className = 'step done'; s2.className = 'step active';
      fill.style.width = Math.min(62, 24 + sec * 14) + '%';
    }
    if(sec > 2.2 && !s3.classList.contains('done')){
      s2.className = 'step done'; s3.className = 'step active';
      fill.style.width = Math.min(88, 56 + sec * 8) + '%';
    }
    if(taps === 0){
      var idx = Math.min(quips.length - 1, Math.floor(sec / 1.4));
      if(sub.textContent !== quips[idx]) sub.textContent = quips[idx];
    }
    requestAnimationFrame(tickClock);
  }
  requestAnimationFrame(tickClock);

  orb.addEventListener('click', function(){
    if(stopped) return;
    var b = document.createElement('div');
    b.className = 'burst';
    orb.appendChild(b);
    setTimeout(function(){ b.remove(); }, 680);
    sub.textContent = tapQuips[taps % tapQuips.length];
    taps++;
  });

  function showFail(msg){
    stopped = true;
    stage.classList.add('failed');
    title.textContent = '唤醒受阻';
    sub.textContent = '请检查宿主机可用内存或稍后重试';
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
          s1.className = 'step done'; s2.className = 'step done'; s3.className = 'step done';
          fill.style.width = '100%';
          stage.classList.add('ready');
          title.textContent = '唤醒完成 · 正在进入';
          sub.textContent = '高速通道已就绪，正在为你无缝跳转…';
          setTimeout(function(){
            stage.classList.add('ignited');
            setTimeout(function(){ window.location.replace(targetUrl); }, 200);
          }, 180);
          return;
        }
        if(d.error){
          showFail(d.message || d.error);
          return;
        }
        if(performance.now() - started > 30000){
          showFail('等待唤醒超过 30 秒，应用可能启动较慢或内存紧张，请重试。');
          return;
        }
        setTimeout(poll, 380);
      })
      .catch(function(){
        if(performance.now() - started > 30000){
          showFail('网络波动，未能获取唤醒状态，请刷新重试。');
          return;
        }
        setTimeout(poll, 700);
      });
  }
  setTimeout(poll, 260);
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
