/**
 * 构建后给 out/**\/*.html 注入 CSP <meta>（T-P2-989 L4）。
 *
 * 为什么用 meta + 哈希，而不是 vercel.json 里写一条 CSP 头：
 *   静态导出的每个页面都带若干内联 <script>（Next 的 self.__next_f.push 数据块、主题/语言启动脚本、
 *   Telegram 初始化），内容随构建变化。头里写死策略只能放开 'unsafe-inline'，等于没有 script-src。
 *   这里按构建产物逐页计算内联脚本的 sha256，script-src 只放行「自身 + telegram.org + 这些哈希」，
 *   注入的脚本跑不起来。frame-ancestors 不支持 meta，由 vercel.json 的响应头负责。
 * style-src 保留 'unsafe-inline'：React 的 style 属性无法按哈希放行（要 unsafe-hashes），样式注入的风险远低于脚本。
 * 用法：node scripts/gen-csp-meta.mjs [输出目录，默认 out]；幂等（已有则替换）。
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const OUT = resolve(process.argv[2] || 'out');
const MARK = 'data-fizz-csp';

export function buildCsp(inlineScripts) {
  const hashes = [...new Set(inlineScripts)].map(
    (s) => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`,
  );
  return [
    "default-src 'self'",
    `script-src 'self' https://telegram.org ${hashes.join(' ')}`.trim(),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "media-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

export function injectCsp(html) {
  html = html.replace(new RegExp(`<meta ${MARK}[^>]*>`, 'g'), '');
  // 无 src 且不是数据块（带 type 且不是 JS 的不执行）的内联脚本
  const re = /<script(?![^>]*\ssrc=)([^>]*)>([\s\S]*?)<\/script>/g;
  const inline = [];
  for (const m of html.matchAll(re)) {
    const attrs = m[1];
    const t = /\stype="([^"]*)"/.exec(attrs);
    if (t && !/^(text|application)\/(javascript|ecmascript)$|^module$/.test(t[1])) continue;
    inline.push(m[2]);
  }
  const meta = `<meta ${MARK} http-equiv="Content-Security-Policy" content="${buildCsp(inline).replace(/"/g, '&quot;')}">`;
  // 必须在任何 <script> 之前生效：紧跟 <head ...> 开标签
  const next = html.replace(/<head(\s[^>]*)?>/, (h) => h + meta);
  if (next === html) throw new Error('找不到 <head>，无法注入 CSP');
  return { html: next, count: inline.length };
}

function* walk(dir) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) yield* walk(p);
    else if (p.endsWith('.html')) yield p;
  }
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('gen-csp-meta.mjs')) {
  let pages = 0, scripts = 0;
  for (const p of walk(OUT)) {
    const { html, count } = injectCsp(readFileSync(p, 'utf8'));
    writeFileSync(p, html);
    pages += 1; scripts += count;
  }
  if (pages === 0) { console.error(`CSP 注入：${OUT} 下没有 html`); process.exit(1); }
  console.log(`CSP 注入：${pages} 个页面，${scripts} 段内联脚本已按哈希放行`);
}
