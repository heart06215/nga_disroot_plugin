import fs from 'node:fs';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function testAndroidFixture() {
  const fixture = fs.readFileSync('tests/fixtures/nga-thread.html', 'utf8');
  const { window, document } = parseHTML(fixture);
  const store = new Map();
  window.localStorage = {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); }
  };
  let callCount = 0;
  window.NgaExtBridge = {
    request(id, url, pwsJson) {
      callCount++;
      const pws = JSON.parse(pwsJson || '[]');
      setTimeout(() => {
        if (url.includes('fedcba9876543210') && !pws.includes('unlock-all')) {
          window.__ngaext.onResult(id, JSON.stringify({ ok: false, error: '密码不匹配' }));
          return;
        }
        const longMd = '# 安全标题\n\n<script>alert(1)</script> [bad](javascript:alert(1)) ' + '正文内容'.repeat(250);
        window.__ngaext.onResult(id, JSON.stringify({
          ok: true,
          text: longMd,
          format: 'markdown',
          matchedPassword: url.includes('abcdef0123456789') ? 'unlock-all' : '',
          domain: new URL(url).host
        }));
      }, url.includes('abcdef0123456789') ? 25 : 0);
    },
    clearCache() {},
    cacheStats() { return '{"files":1,"bytes":128,"mem":1}'; }
  };
  globalThis.window = window;
  globalThis.document = document;
  globalThis.localStorage = window.localStorage;
  globalThis.location = { href: 'https://bbs.nga.cn/read.php?tid=12345' };
  globalThis.MutationObserver = class { observe() {} };
  globalThis.setInterval = () => 0;
  globalThis.setTimeout = setTimeout;
  globalThis.clearTimeout = clearTimeout;
  globalThis.URL = URL;

  vm.runInThisContext(fs.readFileSync('ngaext/app/src/main/assets/ngaext.js', 'utf8'), { filename: 'ngaext.js' });
  await new Promise((resolve) => setTimeout(resolve, 250));

  const cards = document.querySelectorAll('.ngaext-card');
  const bodies = [...document.querySelectorAll('.ngaext-body')];
  assert(cards.length === 4, 'expected 4 cards, got ' + cards.length);
  assert(bodies.length === 4, 'expected 4 rendered bodies after password propagation, got ' + bodies.length);
  assert(document.querySelectorAll('.ngaext-err').length === 0, 'unexpected error card after propagation');

  // 展开全文 -> 导航按钮（跳到本卡结尾 / 下一张卡 / 收起正文） -> 收起正文 -> 安全 Markdown 防 XSS
  const moreBtn = cards[0].querySelector('.ngaext-more');
  assert(moreBtn && moreBtn.textContent.includes('展开全文'), 'missing expand button');
  moreBtn.click();
  assert(moreBtn.textContent === '收起正文', 'expand should toggle to collapse');
  const nav = cards[0].querySelector('.ngaext-nav');
  assert(nav && nav.style.display === 'flex', 'long-text nav bar should be visible when expanded');
  assert(nav.querySelector('[data-jump-end]') && nav.querySelector('[data-jump-next]'), 'jump buttons missing');
  assert(bodies[0].querySelectorAll('script').length === 0, 'XSS script tag must not exist in DOM');
  assert(bodies[0].querySelectorAll('a[href^="javascript:"]').length === 0, 'javascript: link must not be rendered');
  assert(bodies[0].querySelectorAll('h1').length === 1, 'Markdown heading should render');

  // 设置面板：目录汇总、导出按钮、特殊密文开关、手动解码输入框
  cards[0].querySelector('.ngaext-settings').click();
  const panel = document.getElementById('ngaext-settings-panel');
  assert(panel, 'settings panel did not open');
  assert(panel.querySelectorAll('.ngaext-toc-item').length === 4, 'TOC should list all 4 decrypted cards');
  assert(panel.querySelector('[data-copy-all]') && panel.querySelector('[data-export-txt]'), 'copy/export buttons missing');
  assert(panel.querySelector('[data-ldec]') && panel.querySelector('[data-manual-dec]'), 'local decode controls missing');
  panel.querySelector('.ngaext-settings-close').click();

  moreBtn.click();
  assert(moreBtn.textContent.includes('展开全文'), 'collapse should restore expand label');
  console.log('dom_fixtures (android): OK (4 cards, propagation=' + callCount + ' calls, expand/collapse/nav, TOC/export, safe markdown)');
}

async function testWebNgaFixture() {
  const webHtml = '<!doctype html><html><body>' +
    '<h3 id="postsubject0">网页端测试</h3>' +
    '<span id="postcontent0" class="postcontent">Web正文 https://paste.to/?0123456789abcdef#' + '1'.repeat(44) + '</span>' +
    '</body></html>';
  const { window, document } = parseHTML(webHtml);
  const store = new Map();
  window.localStorage = {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); }
  };
  globalThis.window = window;
  globalThis.document = document;
  globalThis.localStorage = window.localStorage;
  globalThis.location = { href: 'https://bbs.nga.cn/read.php?tid=88888' };
  globalThis.MutationObserver = class { observe() {} };
  globalThis.setInterval = () => 0;
  globalThis.setTimeout = setTimeout;
  globalThis.clearTimeout = clearTimeout;
  globalThis.URL = URL;
  globalThis.GM_xmlhttpRequest = undefined;

  vm.runInThisContext(fs.readFileSync('userscript/ngaext.user.js', 'utf8'), { filename: 'ngaext.user.js' });
  await new Promise((resolve) => setTimeout(resolve, 60));

  const cards = document.querySelectorAll('.ngaext-card');
  assert(cards.length === 1, 'web NGA fixture expected 1 card, got ' + cards.length);
  console.log('dom_fixtures (web userscript): OK');
}

async function testAdaptiveDomFixture() {
  const html = '<!doctype html><html><body>' +
    '<article><p>改版楼层内容 https://rentry.co/adaptive-test</p></article>' +
    '</body></html>';
  const { window, document } = parseHTML(html);
  const store = new Map();
  window.localStorage = {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); }
  };
  window.NgaExtBridge = {
    request(id, url) {
      setTimeout(() => {
        window.__ngaext.onResult(id, JSON.stringify({
          ok: true, plain: true, text: '自适应读取成功', format: 'markdown', domain: new URL(url).host
        }));
      }, 0);
    },
    clearCache() {}
  };
  globalThis.window = window;
  globalThis.document = document;
  globalThis.localStorage = window.localStorage;
  globalThis.location = { href: 'https://bbs.nga.cn/read.php?tid=99999' };
  globalThis.MutationObserver = class { observe() {} };
  globalThis.setInterval = () => 0;
  globalThis.setTimeout = setTimeout;
  globalThis.clearTimeout = clearTimeout;
  globalThis.URL = URL;

  vm.runInThisContext(fs.readFileSync('ngaext/app/src/main/assets/ngaext.js', 'utf8'), { filename: 'ngaext.js' });
  await new Promise((resolve) => setTimeout(resolve, 60));

  const cards = document.querySelectorAll('.ngaext-card');
  assert(cards.length === 1, 'adaptive DOM fixture expected 1 card, got ' + cards.length);
  console.log('dom_fixtures (adaptive DOM): OK');
}

await testAndroidFixture();
await testWebNgaFixture();
await testAdaptiveDomFixture();
