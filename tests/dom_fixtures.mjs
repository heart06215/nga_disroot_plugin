import fs from 'node:fs';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

const fixture = fs.readFileSync('tests/fixtures/nga-thread.html', 'utf8');
const { window, document } = parseHTML(fixture);
const store = new Map();
window.localStorage = {
  getItem(k) { return store.has(k) ? store.get(k) : null; },
  setItem(k, v) { store.set(k, String(v)); },
  removeItem(k) { store.delete(k); }
};
window.NgaExtBridge = {
  request(id, url, pws) {
    setTimeout(() => {
      window.__ngaext.onResult(id, JSON.stringify({
        ok: true,
        text: 'fixture text for ' + url,
        domain: new URL(url).host
      }));
    }, 0);
  },
  clearCache() {}
};
globalThis.window = window;
globalThis.document = document;
globalThis.localStorage = window.localStorage;
globalThis.MutationObserver = class { observe() {} };
globalThis.setInterval = () => 0;
globalThis.setTimeout = setTimeout;
globalThis.clearTimeout = clearTimeout;
globalThis.URL = URL;

vm.runInThisContext(fs.readFileSync('ngaext/app/src/main/assets/ngaext.js', 'utf8'), { filename: 'ngaext.js' });
await new Promise((resolve) => setTimeout(resolve, 150));

const cards = document.querySelectorAll('.ngaext-card');
const bodies = [...document.querySelectorAll('.ngaext-body')].map((x) => x.textContent);
console.log('fixture cards:', cards.length);
console.log('fixture bodies:', bodies.length);
if (cards.length !== 4) throw new Error('expected 4 cards, got ' + cards.length);
if (bodies.length !== 4) throw new Error('expected 4 rendered bodies, got ' + bodies.length);
if (document.querySelectorAll('.ngaext-err').length !== 0) throw new Error('unexpected error card');
console.log('dom fixture test OK');
