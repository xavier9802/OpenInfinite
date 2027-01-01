// Shared standalone HTML renderer for CCVV / OpenInfinite unified login & OAuth authorize pages.
// Pure inline CSS + inline CCVV SVG vectors (zero external font/asset requests, strict CSP safe).

const safe = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function ccvvHorizontalSvg(fill, width, height) {
  return (
    `<svg width="${width}" height="${height}" viewBox="64.7333 190.8944 335.4157 74.9626" role="img" aria-label="CCVV">` +
    `<path d="M64.7333 257.1113 L87.0138 205.0540 C90.3455 197.5577 95.3430 190.8944 102.6310 190.8944 L138.2382 190.8944 C143.8604 190.8944 148.8579 196.7248 155.7295 203.1799 L147.6085 212.1338 L140.3205 204.8458 C139.2099 203.8740 137.9606 203.3882 136.5724 203.3882 L109.5026 203.3882 C107.1426 203.3882 105.4074 204.5681 104.2968 206.9281 L84.0986 257.1113 L64.7333 257.1113 Z" fill="${fill}"/>` +
    `<path d="M95.9677 247.7410 L110.3355 215.0490 L144.9015 215.0490 L135.1148 226.0851 L121.1634 226.0851 L110.9602 247.7410 L95.9677 247.7410 Z" fill="${fill}"/>` +
    `<path d="M87.2220 265.8569 L94.3018 253.9879 L102.2145 253.9879 C113.2507 253.9879 120.3305 247.5328 129.4926 237.7460 L158.6447 205.0540 C166.5574 196.3084 171.5549 190.8944 178.0100 190.8944 L211.7431 190.8944 C220.4888 190.8944 229.2344 199.8483 229.0262 208.1774 C229.0262 209.9821 228.6097 211.7867 227.7768 213.5914 L214.2419 247.7410 C210.0773 258.1525 201.9564 265.8569 190.0873 265.8569 L168.8479 265.8569 C163.6422 265.8569 160.1023 263.7747 156.3541 259.4018 L144.6933 244.8258 L154.8965 233.5814 L165.7245 246.2834 C169.0561 250.6562 172.1796 253.9879 176.9688 253.9879 L191.5449 253.9879 L212.7843 203.3882 L181.7581 203.3882 C179.0511 203.3882 174.8866 207.1363 168.8479 213.7996 L129.2843 257.1113 C123.8704 262.9417 117.6235 265.8569 110.3355 265.8569 L87.2220 265.8569 Z" fill="${fill}"/>` +
    `<path d="M165.0998 245.6587 L180.0923 215.0490 L196.7506 215.0490 L182.1746 245.6587 L165.0998 245.6587 Z" fill="${fill}"/>` +
    `<path d="M283.9570 215.2572 L279.0845 220.5046 C276.0860 217.5061 273.0875 216.3817 268.9645 216.3817 C262.2179 216.3817 258.4698 221.2542 258.4698 228.3757 C258.4698 235.4971 262.2179 240.3697 268.9645 240.3697 C273.0875 240.3697 276.0860 238.8704 279.0845 235.8719 L283.9570 241.1193 C279.8341 245.2422 274.9615 247.1163 268.9645 247.1163 C258.4698 247.1163 251.7231 239.6201 251.7231 228.3757 C251.7231 217.1313 258.4698 209.6350 268.9645 209.6350 C274.9615 209.6350 279.8341 211.5091 283.9570 215.2572 Z" fill="${fill}"/>` +
    `<path d="M320.6887 215.2572 L315.8161 220.5046 C312.8176 217.5061 309.8191 216.3817 305.6962 216.3817 C298.9495 216.3817 295.2014 221.2542 295.2014 228.3757 C295.2014 235.4971 298.9495 240.3697 305.6962 240.3697 C309.8191 240.3697 312.8176 238.8704 315.8161 235.8719 L320.6887 241.1193 C316.5657 245.2422 311.6931 247.1163 305.6962 247.1163 C295.2014 247.1163 288.4548 239.6201 288.4548 228.3757 C288.4548 217.1313 295.2014 209.6350 305.6962 209.6350 C311.6931 209.6350 316.5657 211.5091 320.6887 215.2572 Z" fill="${fill}"/>` +
    `<path d="M325.1864 209.6350 L332.6827 209.6350 L342.8026 237.3712 L352.9226 209.6350 L360.4188 209.6350 L346.1759 247.1163 L339.4293 247.1163 L325.1864 209.6350 Z" fill="${fill}"/>` +
    `<path d="M364.9166 209.6350 L372.4128 209.6350 L382.5327 237.3712 L392.6527 209.6350 L400.1490 209.6350 L385.9061 247.1163 L379.1595 247.1163 L364.9166 209.6350 Z" fill="${fill}"/>` +
    `</svg>`
  );
}

const WATERMARK_SVG =
  '<svg class="oi-watermark" viewBox="55 182 184 92" fill="none" aria-hidden="true">' +
  '<g stroke="rgba(255,255,255,0.085)" stroke-width="0.85">' +
  '<path d="M64.7333 257.1113 L87.0138 205.0540 C90.3455 197.5577 95.3430 190.8944 102.6310 190.8944 L138.2382 190.8944 C143.8604 190.8944 148.8579 196.7248 155.7295 203.1799 L147.6085 212.1338 L140.3205 204.8458 C139.2099 203.8740 137.9606 203.3882 136.5724 203.3882 L109.5026 203.3882 C107.1426 203.3882 105.4074 204.5681 104.2968 206.9281 L84.0986 257.1113 L64.7333 257.1113 Z"/>' +
  '<path d="M95.9677 247.7410 L110.3355 215.0490 L144.9015 215.0490 L135.1148 226.0851 L121.1634 226.0851 L110.9602 247.7410 L95.9677 247.7410 Z" fill="rgba(255,255,255,0.025)"/>' +
  '<path d="M87.2220 265.8569 L94.3018 253.9879 L102.2145 253.9879 C113.2507 253.9879 120.3305 247.5328 129.4926 237.7460 L158.6447 205.0540 C166.5574 196.3084 171.5549 190.8944 178.0100 190.8944 L211.7431 190.8944 C220.4888 190.8944 229.2344 199.8483 229.0262 208.1774 C229.0262 209.9821 228.6097 211.7867 227.7768 213.5914 L214.2419 247.7410 C210.0773 258.1525 201.9564 265.8569 190.0873 265.8569 L168.8479 265.8569 C163.6422 265.8569 160.1023 263.7747 156.3541 259.4018 L144.6933 244.8258 L154.8965 233.5814 L165.7245 246.2834 C169.0561 250.6562 172.1796 253.9879 176.9688 253.9879 L191.5449 253.9879 L212.7843 203.3882 L181.7581 203.3882 C179.0511 203.3882 174.8866 207.1363 168.8479 213.7996 L129.2843 257.1113 C123.8704 262.9417 117.6235 265.8569 110.3355 265.8569 L87.2220 265.8569 Z" fill="rgba(255,255,255,0.02)"/>' +
  '<path d="M165.0998 245.6587 L180.0923 215.0490 L196.7506 215.0490 L182.1746 245.6587 L165.0998 245.6587 Z" fill="rgba(36,88,211,0.16)" stroke="rgba(36,88,211,0.45)"/>' +
  '</g></svg>';

const AUTH_STYLE = `
  :root {
    --ink: #141414;
    --paper: #ffffff;
    --surface: #f7f7f5;
    --muted: #6b6b66;
    --line: #e2e2dd;
    --blue: #2458d3;
    --wx: #07c160;
    --err: #b91c1c;
    --sans: Inter, "Noto Sans CJK SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", -apple-system, sans-serif;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    min-height: 100%;
    background: var(--paper);
    color: var(--ink);
    font-family: var(--sans);
    -webkit-font-smoothing: antialiased;
  }
  .oi-auth {
    min-height: 100vh;
    display: grid;
    grid-template-columns: 46% 54%;
  }
  .oi-aside {
    position: relative;
    background: var(--ink);
    color: #fff;
    padding: 44px 52px 40px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    overflow: hidden;
  }
  .oi-aside::before {
    content: "";
    position: absolute;
    inset: 0;
    background: linear-gradient(155deg, rgba(255,255,255,0.03) 0%, transparent 45%, rgba(36,88,211,0.05) 100%);
    pointer-events: none;
  }
  .oi-watermark {
    position: absolute;
    right: -76px;
    top: 43%;
    transform: translateY(-50%);
    width: 610px;
    height: auto;
    pointer-events: none;
  }
  .oi-aside-top { position: relative; z-index: 2; }
  .oi-brand-w {
    display: inline-flex;
    align-items: center;
    gap: 13px;
    text-decoration: none;
    color: #fff;
    font-size: 19px;
    font-weight: 700;
    letter-spacing: -0.03em;
  }
  .oi-sep-w { width: 1px; height: 19px; background: rgba(255,255,255,0.22); }
  .oi-aside-bottom { position: relative; z-index: 2; margin-top: auto; }
  .oi-bar { width: 28px; height: 3px; background: var(--blue); margin-bottom: 24px; }
  .oi-aside-title {
    margin: 0 0 18px;
    font-size: clamp(38px, 3.8vw, 54px);
    font-weight: 700;
    line-height: 1.16;
    letter-spacing: -0.04em;
    color: #fff;
  }
  .oi-aside-desc {
    margin: 0 0 40px;
    max-width: 380px;
    font-size: 15px;
    line-height: 1.75;
    color: rgba(255,255,255,0.62);
  }
  .oi-pillars {
    display: flex;
    align-items: center;
    gap: 28px;
    padding-top: 24px;
    border-top: 1px solid rgba(255,255,255,0.12);
    font-size: 13px;
    font-weight: 500;
    color: rgba(255,255,255,0.72);
    letter-spacing: 0.02em;
  }
  .oi-pillars span { display: inline-flex; align-items: center; gap: 8px; }
  .oi-pillars i { width: 4px; height: 4px; border-radius: 50%; background: rgba(255,255,255,0.36); }
  .oi-main {
    background: var(--paper);
    padding: 36px 52px 40px;
    display: flex;
    flex-direction: column;
  }
  .oi-main-top {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 24px;
    min-height: 28px;
  }
  .oi-mobile-brand {
    display: none;
    align-items: center;
    gap: 10px;
    text-decoration: none;
    color: var(--ink);
    font-size: 18px;
    font-weight: 700;
    letter-spacing: -0.03em;
    margin-right: auto;
  }
  .oi-sep-d { width: 1px; height: 18px; background: var(--line); }
  .oi-top-link { font-size: 13.5px; color: var(--muted); text-decoration: none; }
  .oi-top-link:hover { color: var(--ink); }
  .oi-center { flex: 1; display: grid; place-items: center; padding: 32px 0; }
  .oi-panel { width: min(380px, 100%); }
  .oi-panel h1 {
    margin: 0 0 8px;
    font-size: 28px;
    font-weight: 720;
    letter-spacing: -0.035em;
    color: var(--ink);
  }
  .oi-sub { margin: 0 0 28px; font-size: 14.5px; line-height: 1.6; color: var(--muted); }
  .oi-target {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 14px;
    margin-bottom: 22px;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 6px;
    font-size: 13.5px;
  }
  .oi-target span { color: var(--muted); flex-shrink: 0; }
  .oi-target strong { font-weight: 600; color: var(--ink); overflow-wrap: anywhere; text-align: right; }
  .oi-err {
    padding: 12px 14px;
    margin-bottom: 20px;
    border: 1px solid #eccaca;
    background: #fdf7f7;
    border-radius: 6px;
    font-size: 13px;
    color: var(--err);
  }
  .oi-field { display: block; margin-bottom: 18px; }
  .oi-label { display: block; font-size: 13px; font-weight: 600; color: var(--ink); margin-bottom: 8px; }
  .oi-input {
    width: 100%;
    height: 46px;
    padding: 0 14px;
    font: 14.5px/1 var(--sans);
    color: var(--ink);
    background: var(--surface);
    border: 1px solid #e9e9e5;
    border-radius: 6px;
    outline: none;
    transition: background 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
  }
  .oi-input:hover { border-color: #d6d6d0; }
  .oi-input:focus { background: var(--paper); border-color: var(--ink); box-shadow: 0 0 0 1px var(--ink); }
  .oi-btn-primary {
    width: 100%;
    height: 46px;
    margin-top: 8px;
    border: 1px solid var(--ink);
    border-radius: 6px;
    background: var(--ink);
    color: #fff;
    font: 600 14px/1 var(--sans);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .oi-btn-primary:hover { background: #2c2c2c; }
  .oi-or {
    display: flex;
    align-items: center;
    gap: 14px;
    margin: 22px 0;
    font-size: 12.5px;
    color: var(--muted);
  }
  .oi-or::before, .oi-or::after { content: ""; flex: 1; height: 1px; background: var(--line); }
  .oi-btn-wx {
    width: 100%;
    height: 46px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--paper);
    color: var(--ink);
    font: 600 14px/1 var(--sans);
    text-decoration: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 9px;
  }
  .oi-btn-wx:hover { border-color: var(--ink); background: var(--surface); }
  .oi-wx-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--wx); flex-shrink: 0; }
  .oi-account {
    display: flex;
    align-items: center;
    gap: 13px;
    padding: 15px;
    margin-bottom: 18px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--surface);
  }
  .oi-avatar {
    width: 40px;
    height: 40px;
    border-radius: 50%;
    background: var(--ink);
    color: #fff;
    display: grid;
    place-items: center;
    font-size: 15px;
    font-weight: 700;
    flex-shrink: 0;
  }
  .oi-account strong { display: block; font-size: 14.5px; }
  .oi-account span { display: block; font-size: 12.5px; color: var(--muted); margin-top: 2px; }
  .oi-foot-note { margin-top: 20px; font-size: 12.5px; line-height: 1.6; color: var(--muted); }
  @media (max-width: 960px) {
    .oi-auth { grid-template-columns: 1fr; }
    .oi-aside { display: none; }
    .oi-main { padding: 24px 22px 36px; }
    .oi-mobile-brand { display: inline-flex; }
  }
`;

export function renderAuthShell({ title, heading, subtitle, targetLabel, targetValue, message, bodyHtml, footNote }) {
  return (
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">' +
    '<title>' + safe(title) + '</title>' +
    '<style>' + AUTH_STYLE + '</style></head><body>' +
    '<div class="oi-auth">' +
      '<aside class="oi-aside">' +
        WATERMARK_SVG +
        '<div class="oi-aside-top">' +
          '<a class="oi-brand-w" href="/" aria-label="OpenInfinite 首页">' +
            ccvvHorizontalSvg('#ffffff', 98, 22) +
            '<span class="oi-sep-w" aria-hidden="true"></span><span>OpenInfinite</span>' +
          '</a>' +
        '</div>' +
        '<div class="oi-aside-bottom">' +
          '<div class="oi-bar" aria-hidden="true"></div>' +
          '<h2 class="oi-aside-title">从创意，<br>到无限。</h2>' +
          '<p class="oi-aside-desc">一次登录，进入你的全部独立应用空间。</p>' +
          '<div class="oi-pillars">' +
            '<span><i aria-hidden="true"></i>独立运行</span>' +
            '<span><i aria-hidden="true"></i>统一身份</span>' +
            '<span><i aria-hidden="true"></i>按需唤醒</span>' +
          '</div>' +
        '</div>' +
      '</aside>' +
      '<main class="oi-main">' +
        '<header class="oi-main-top">' +
          '<a class="oi-mobile-brand" href="/" aria-label="OpenInfinite 首页">' +
            ccvvHorizontalSvg('#141414', 92, 20) +
            '<span class="oi-sep-d" aria-hidden="true"></span><span>OpenInfinite</span>' +
          '</a>' +
          '<a class="oi-top-link" href="/">首页</a>' +
          '<a class="oi-top-link" href="/applications">应用中心 ↗</a>' +
        '</header>' +
        '<div class="oi-center"><div class="oi-panel">' +
          '<h1>' + safe(heading) + '</h1>' +
          (subtitle ? '<p class="oi-sub">' + safe(subtitle) + '</p>' : '') +
          (targetValue ? '<div class="oi-target"><span>' + safe(targetLabel || '即将进入') + '</span><strong>' + safe(targetValue) + '</strong></div>' : '') +
          (message ? '<div class="oi-err" role="alert">' + safe(message) + '</div>' : '') +
          bodyHtml +
          (footNote ? '<p class="oi-foot-note">' + safe(footNote) + '</p>' : '') +
        '</div></div>' +
      '</main>' +
    '</div></body></html>'
  );
}
