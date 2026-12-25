  /* ---------- NGAExt 共享核心逻辑（Android / iOS / Userscript 共用） ---------- */
  if (window.__ngaext_init) { try { window.__ngaext.scan(); } catch (e) {} return; }
  window.__ngaext_init = true;

  var PREVIEW = 400;
  var MAX_LINKS_PER_BLOCK = 300;
  var MAX_CARDS = 600;
  var TEXT_CAP = 200000;
  var CONCURRENCY = 3;
  var AUTO_RETRY_TRANSIENT_MAX = 5;
  var AUTO_RETRY_OTHER_MAX = 2;
  var AUTO_RETRY_TRANSIENT_DELAYS = [1000, 2000, 4000, 8000, 12000];
  var AUTO_RETRY_OTHER_DELAYS = [1500, 4000];
  var STYLE_ID = 'ngaext-style-v10';
  var THEME_KEY = 'ngaext.theme.v3';
  var PREVIEW_KEY = 'ngaext.preview.v2';
  var SHOW_FULL_KEY = 'ngaext.showFull';
  var MD_KEY = 'ngaext.markdown';
  var LOCAL_DEC_KEY = 'ngaext.localDecode';
  var FONT_KEY = 'ngaext.fontsize';
  var HOSTS_KEY = 'ngaext.extraHosts';
  var LAST_THREAD_KEY = 'ngaext.lastThreadKey';
  var STORE_KEY = 'ngaext.pwstore.v3';
  var REPO_URL = 'https://github.com/heart06215/nga_privatebin_plugin';
  var REQUEST_TIMEOUT = 45000;

  var BUILTIN_HOSTS = [
    'bin.disroot.org',
    'paste.disroot.org',
    'paste.to',
    'privatebin.net',
    'paste.mozilla.org',
    'bin.idrix.fr',
    'notes.henr.ee',
    'paste.plus',
    'privatebin.cc',
    'anonpaste.org',
    '0bin.ch',
    'bin.bloat.cat',
    'bin.0xfc.de',
    'bin.2255.me',
    'bin.outv.im',
    'bin.garbaye.fr',
    '0g.gg',
    '0.0g.gg',
    '03c.de',
    'paste.utilibre.org',
    'paste.coalserver.de',
    'paste.dunkelheit.org',
    'paste.encrypt.co.il',
    'privatebin.oxidizer.de',
    'privatebin.unige.ch',
    'p.bittenbyt.es'
  ];

  var callbacks = {};
  var cache = {};
  var queue = [];
  var inflight = 0;
  var seq = 0;
  var serviceNoticeShown = false;
  var capNoticeShown = false;
  var mutationTimer = null;

  /* ---------- 设置读写 ---------- */
  function lsGet(k, def) {
    try {
      var v = localStorage.getItem(k);
      return v === null || v === undefined ? def : v;
    } catch (e) { return def; }
  }
  function lsSet(k, v) {
    try { localStorage.setItem(k, String(v)); } catch (e) {}
  }
  function lsDel(k) {
    try { localStorage.removeItem(k); } catch (e) {}
  }

  function getExtraHosts() {
    try {
      var arr = JSON.parse(lsGet(HOSTS_KEY, '[]'));
      if (!Array.isArray(arr)) return [];
      var out = [];
      for (var i = 0; i < arr.length; i++) {
        var h = normalizeHost(arr[i]);
        if (h && BUILTIN_HOSTS.indexOf(h) < 0 && out.indexOf(h) < 0) out.push(h);
      }
      return out;
    } catch (e) { return []; }
  }
  function normalizeHost(h) {
    var s = String(h || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
    if (!/^[a-z0-9.-]{3,120}$/.test(s) || s.indexOf('.') < 0 || s.charAt(0) === '.' || s.charAt(s.length - 1) === '.') return '';
    return s;
  }
  function saveExtraHosts(list) {
    lsSet(HOSTS_KEY, JSON.stringify(list || []));
  }
  function allHosts() {
    return BUILTIN_HOSTS.concat(getExtraHosts());
  }

  /* ---------- 主题模式（light / dark / auto，默认 light） ---------- */
  function getThemeMode() {
    var m = lsGet(THEME_KEY, '');
    if (m === 'light' || m === 'dark' || m === 'auto') return m;
    if (lsGet('ngaext.dark.v2', '') === '1') return 'dark';
    return 'light';
  }
  function systemPrefersDark() {
    try {
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return true;
    } catch (e) {}
    try {
      var bg = window.getComputedStyle && document.body ? window.getComputedStyle(document.body).backgroundColor : '';
      var m = bg && bg.match(/\d+/g);
      if (m && m.length >= 3) {
        var lum = (parseInt(m[0], 10) * 299 + parseInt(m[1], 10) * 587 + parseInt(m[2], 10) * 114) / 1000;
        if (lum < 90) return true;
      }
    } catch (e) {}
    return false;
  }
  function isDark() {
    var m = getThemeMode();
    if (m === 'dark') return true;
    if (m === 'auto') return systemPrefersDark();
    return false;
  }
  function applyDark(on) {
    try {
      if (on) document.documentElement.classList.add('ngaext-night');
      else document.documentElement.classList.remove('ngaext-night');
    } catch (e) {}
    var btns = document.querySelectorAll('.ngaext-mode');
    for (var i = 0; i < btns.length; i++) btns[i].textContent = on ? '☀' : '☾';
  }
  function setThemeMode(mode) {
    lsSet(THEME_KEY, mode);
    applyDark(isDark());
  }
  function toggleDark() {
    setThemeMode(isDark() ? 'light' : 'dark');
  }
  applyDark(isDark());
  try {
    if (window.matchMedia) {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      if (mq && mq.addEventListener) {
        mq.addEventListener('change', function () { if (getThemeMode() === 'auto') applyDark(isDark()); });
      }
    }
  } catch (e) {}

  function previewLen() {
    var v = parseInt(lsGet(PREVIEW_KEY, '400'), 10);
    return (v >= 100 && v <= 20000) ? v : PREVIEW;
  }
  function showFull() { return lsGet(SHOW_FULL_KEY, '0') === '1'; }
  function useMarkdown() { return lsGet(MD_KEY, '1') !== '0'; }
  function useLocalDecode() { return lsGet(LOCAL_DEC_KEY, '1') !== '0'; }
  function fontSize() {
    var v = parseInt(lsGet(FONT_KEY, '15'), 10);
    return (v === 14 || v === 15 || v === 17) ? v : 15;
  }
  function applyFontSize() {
    try {
      if (document.documentElement && document.documentElement.style && document.documentElement.style.setProperty) {
        document.documentElement.style.setProperty('--ngaext-fs', fontSize() + 'px');
      }
    } catch (e) {}
  }
  applyFontSize();

  /* ---------- 指纹识别（支持 v2 Base58 + v1 Base64 + 自定义站点） ---------- */
  function normalizeWide(text) {
    var out = '';
    for (var i = 0; i < text.length; i++) {
      var c = text.charCodeAt(i);
      if (c >= 0xFF01 && c <= 0xFF5E) { out += String.fromCharCode(c - 0xFEE0); continue; }
      if (c === 0x3000) { out += ' '; continue; }
      out += text.charAt(i);
    }
    return out;
  }
  function compactOf(text) { return normalizeWide(text).replace(/[^A-Za-z0-9?#]/g, ''); }

  // NGA 楼层 DOM 会把隐藏外链与紧随其后的日期拼在一起（如 #KEY2025-11-29），剥离日期尾巴
  function stripTrailingDate(key, minLen) {
    var min = minLen || 16;
    var out = String(key || '').replace(/(?:19|20)\d{2}-\d{1,2}-\d{1,2}$/, '');
    out = out.replace(/\d{1,2}-\d{1,2}$/, '');
    return out.length >= min ? out : key;
  }

  // 兼容“密码mouko”这种紧贴写法、粘在密码尾部的中文正文/楼层日期（mouko2024-7-1、beifang06-30、glass…我服了）
  function cleanPassword(raw) {
    var v = String(raw || '').trim();
    if (!v) return '';
    v = v.replace(/^(?:统一为?|全部为?|全为?|均为?|都是|为|是)\s*/, '');
    if (/^[\x21-\x7e]/.test(v)) {
      var m = v.match(/^[!-~]+/);
      if (m) v = m[0];
    }
    var byDate = stripTrailingDate(v, 2);
    if (byDate) v = byDate;
    return v;
  }

  var B58_CHARS = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  function isBase58Text(s) { return /^[1-9A-HJ-NP-Za-km-z]+$/.test(s); }
  function b58Decodes32Bytes(s) {
    if (!s || s.length < 40 || s.length > 60) return false;
    try {
      var n = 0n;
      for (var i = 0; i < s.length; i++) {
        var d = B58_CHARS.indexOf(s.charAt(i));
        if (d < 0) return false;
        n = n * 58n + BigInt(d);
      }
      var hex = n.toString(16);
      if (hex === '0') hex = '';
      if (hex.length % 2) hex = '0' + hex;
      var zeros = 0;
      while (zeros < s.length && s.charAt(zeros) === '1') zeros++;
      return zeros + hex.length / 2 === 32;
    } catch (e) { return false; }
  }

  // Base58 32 字节密钥通常是 43/44 位；若后面紧贴“pass/密码/114514/楼层日期”，按合法密钥长度切开
  function splitBase58Key(raw) {
    var s = String(raw || '');
    if (!isBase58Text(s)) return { key: s, tail: '', valid32: false };
    if (s.length > 44) {
      var lens = [44, 43];
      for (var i = 0; i < lens.length; i++) {
        var l = lens[i];
        if (s.length >= l && b58Decodes32Bytes(s.slice(0, l))) {
          return { key: s.slice(0, l), tail: s.slice(l), valid32: true };
        }
      }
    }
    if (s.length <= 44) {
      return { key: s, tail: '', valid32: (s.length === 43 || s.length === 44) ? b58Decodes32Bytes(s) : false };
    }
    if (s.length > 46) return { key: s.slice(0, 46), tail: s.slice(46), valid32: false };
    return { key: s, tail: '', valid32: false };
  }

  function cleanGluedPassword(raw) {
    var t = String(raw || '').trim();
    if (!t) return '';
    var m = t.match(/^(?:password|passwd|pass|pwd|pw|key)([!-~]*)$/i);
    if (m) {
      t = m[1].replace(/^[:：=是为]+/, '');
      if (!t) return '';
    }
    if (t.length < 2 || t.length > 40) return '';
    // 紧凑化后的楼层日期（如 2025-11-29 → 20251129）不是密码
    if (/^(?:(?:19|20)\d{2})\d{2,4}$/.test(t)) return '';
    if (/^\d{1,2}-\d{1,2}$/.test(t)) return '';
    return cleanPassword(t);
  }

  function detectHost(beforeRaw, hosts) {
    var b = beforeRaw.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (b.indexOf('pastedisroot') >= 0) return 'paste.disroot.org';
    if (b.indexOf('bindisroot') >= 0 || b.indexOf('disroot') >= 0) return 'bin.disroot.org';
    if (b.indexOf('pasteto') >= 0) return 'paste.to';
    for (var i = 0; i < hosts.length; i++) {
      var token = hosts[i].replace(/[^a-z0-9]/g, '');
      if (token && b.indexOf(token) >= 0) return hosts[i];
    }
    return '';
  }

  function hasAnyHostHint(compact, hosts) {
    if (/dis|pasteto|privatebin|mozilla|idrix|henr|anonpaste|0bin|0g\.gg|0gg|03c|bloat|0xfc|2255|outv|garbaye|utilibre|coalserver|dunkelheit|encrypt|oxidizer|unige|bittenbyt|pasteplus/i.test(compact)) return true;
    var low = compact.toLowerCase();
    for (var i = 0; i < hosts.length; i++) {
      var token = hosts[i].replace(/[^a-z0-9]/g, '');
      if (token && low.indexOf(token) >= 0) return true;
    }
    return false;
  }

  function findPlainPasteLinks(norm) {
    var out = [], seen = {};
    var re = /(?:https?:\/\/)?(rentry\.co|rentry\.org|pastebin\.com|dpaste\.org|dpaste\.com|paste\.rs|paste\.ee|pastes\.io|paste\.debian\.net|bpa\.st|pastecode\.io|paste\.c-net\.org|termbin\.com|hastebin\.com|paste\.centos\.org)\/((?:view\/raw\/|view\/|plain\/|raw\/|p\/|r\/|s\/)?[A-Za-z0-9_-]{3,40})(?:\/raw)?/gi;
    var m;
    while ((m = re.exec(norm)) !== null) {
      var host = m[1].toLowerCase();
      var path = stripTrailingDate(m[2], 3);
      if (/^(api|login|signup|register|archive|about|faq|tools|doc|docs|privacy|terms|settings|messages|hidden|view)$/i.test(path)) continue;
      var url = 'https://' + host + '/' + path;
      if ((host === 'rentry.co' || host === 'rentry.org') && /\/raw$/i.test(m[0])) url += '/raw';
      if (!seen[url]) {
        seen[url] = true;
        out.push({ url: url, pos: m.index, plain: true });
      }
    }
    return out;
  }

  function findLinksDetailed(text) {
    var hosts = allHosts();
    // 兼容社区防爬/防自动转链接：URL 中间插入“删”字或零宽字符
    var norm = normalizeWide(text).replace(/[删刪\u200b-\u200d\ufeff]/g, '');
    // 去掉中文/非 ASCII 后兜底，兼容 “?密ID#码-KEY” 这类任意插字
    var loose = norm.replace(/[^\x00-\x7F]/g, '');
    var compact = norm.replace(/[^A-Za-z0-9?#]/g, '');

    var byId = {}, hostById = {}, posById = {}, pwById = {}, order = [];

    function putLink(id, key, host, pos, tailPw) {
      if (!id || !key || !host) return;
      if (!byId[id]) {
        byId[id] = key; hostById[id] = host; posById[id] = pos || 0; order.push(id);
        if (tailPw && !pwById[id]) pwById[id] = tailPw;
        return;
      }
      var cur = byId[id];
      if (isBase58Text(cur) && isBase58Text(key)) {
        var curValid = splitBase58Key(cur).valid32;
        if (!curValid && key.length > cur.length) {
          byId[id] = key;
          if (tailPw && !pwById[id]) pwById[id] = tailPw;
        }
      }
      if (tailPw && !pwById[id]) pwById[id] = tailPw;
    }

    if (hasAnyHostHint(compact, hosts)) {
      // 1) 保留 Base64 符号(+/=_-)的链接（兼容 PrivateBin v1 和常规链接）
      var v1Re = /\?([0-9a-fA-F]{8,32})#(-?)([A-Za-z0-9+/=_-]{16,96})/g;
      function scanV1(source) {
        var m;
        v1Re.lastIndex = 0;
        while ((m = v1Re.exec(source)) !== null) {
          var id1 = m[1].toLowerCase();
          var before1 = source.slice(Math.max(0, m.index - 80), m.index);
          var host1 = detectHost(before1, hosts);
          if (!host1) continue;
          var prefix1 = m[2];
          var rawKey1 = stripTrailingDate(m[3], 16);
          var key1 = rawKey1;
          var tail1 = '';
          if (isBase58Text(rawKey1)) {
            var sp1 = splitBase58Key(rawKey1);
            key1 = sp1.key;
            tail1 = sp1.tail;
          } else if (prefix1 === '-') {
            key1 = '-' + rawKey1;
          }
          putLink(id1, key1, host1, m.index, tail1 ? cleanGluedPassword(tail1) : '');
        }
      }
      scanV1(norm);
      if (loose !== norm) scanV1(loose);

      // 2) 混淆/空格/插字/全角字符容错匹配（v2 Base58 指纹）
      var v2Re = /\?([0-9a-fA-F]{8,32})#([1-9A-HJ-NP-Za-km-z]{16,80})/g;
      var m2;
      while ((m2 = v2Re.exec(compact)) !== null) {
        var id2 = m2[1].toLowerCase();
        var before2 = compact.slice(Math.max(0, m2.index - 64), m2.index);
        var host2 = detectHost(before2, hosts);
        if (!host2) continue;
        var sp2 = splitBase58Key(m2[2]);
        var tail2 = sp2.tail ? cleanGluedPassword(sp2.tail) : '';
        if (tail2 && !/^\d{2,12}$/.test(sp2.tail)) tail2 = '';
        putLink(id2, sp2.key, host2, m2.index, tail2);
      }
    }

    var out = [];
    for (var i = 0; i < order.length && out.length < MAX_LINKS_PER_BLOCK; i++) {
      var id = order[i];
      out.push({
        url: 'https://' + hostById[id] + '/?' + id + '#' + byId[id],
        pos: posById[id] || 0,
        gluedPw: pwById[id] || ''
      });
    }

    // 3) notes.henr.ee 新外链
    var noteRe = /notes\.henr\.ee\/([A-Za-z0-9_-]{3,80})/gi;
    var seenNotes = {};
    var nm;
    while ((nm = noteRe.exec(norm)) !== null) {
      if (out.length >= MAX_LINKS_PER_BLOCK) break;
      var noteId = stripTrailingDate(nm[1], 3);
      if (/^(paste|api)$/i.test(noteId)) continue;
      if (seenNotes[noteId]) continue;
      seenNotes[noteId] = true;
      out.push({ url: 'https://notes.henr.ee/' + noteId, pos: nm.index });
    }

    // 4) 常见纯文本粘贴板外链（rentry / pastebin / dpaste / paste.rs / paste.ee）
    var plainLinks = findPlainPasteLinks(norm);
    for (var pl = 0; pl < plainLinks.length && out.length < MAX_LINKS_PER_BLOCK; pl++) {
      out.push(plainLinks[pl]);
    }
    return out;
  }

  function findLinks(text) {
    var items = findLinksDetailed(text), out = [];
    for (var i = 0; i < items.length; i++) out.push(items[i].url);
    return out;
  }

  /* ---------- 单楼多密码就近匹配 ---------- */
  var PW_SKIP_RE = /^(bin|paste|http|https|www|disroot|org|com|net|cn|privatebin|mozilla|idrix|全都是|都是|统一|无密码|没有密码)$/i;

  function findPasswordsWithPos(text) {
    var out = [], seen = {};
    function addPw(v, pos) {
      v = cleanPassword(v);
      if (!v || v.length < 2) return;
      if (PW_SKIP_RE.test(v)) return;
      if (/^https?:\/\//i.test(v) || /\.(org|com|net|to|fr)\//i.test(v)) return;
      if (!seen[v]) {
        seen[v] = true;
        out.push({ pw: v, pos: pos });
      }
    }
    var re = /(?:密码|口令|提取码|暗号|password|passwd|pwd|pass|pw|key)(?:\s*(?:[:：=是为]|\s)\s*|(?:统一为?|全部为?|都是|全为?|均为?|统一)\s*)[「『"'【\[]?([^\s，。；！？、,…\n\r"'」』】\]]{2,40})[」』"'】\]]?/gi;
    var m;
    while ((m = re.exec(text)) !== null) addPw(m[1], m.index);
    // 兼容“密码mouko”这种没有冒号/空格的紧贴写法（密码为 ASCII 字符时）
    var reAscii = /(?:密码|口令|提取码|暗号)([A-Za-z0-9][!-~]{1,39})/g;
    while ((m = reAscii.exec(text)) !== null) addPw(m[1], m.index);
    out.sort(function (a, b) { return a.pos - b.pos; });
    return out;
  }

  function findPassword(text) {
    var list = findPasswordsWithPos(text);
    return list.length > 0 ? list[0].pw : '';
  }

  function isStickyPassword(text) {
    return /(?:密码|口令|提取码|暗号)[^。\n]{0,12}(全|都|统一|均)|(后面|以下|之后|接下来)[^。\n]{0,12}(?:密码|口令)/.test(text);
  }

  function floorPasswordsNear(pwItems, linkPos) {
    if (!pwItems || pwItems.length === 0) return [];
    var copy = pwItems.slice();
    copy.sort(function (a, b) {
      return Math.abs(a.pos - linkPos) - Math.abs(b.pos - linkPos);
    });
    var out = [];
    for (var i = 0; i < copy.length; i++) out.push(copy[i].pw);
    return out;
  }

  /* ---------- 按帖子精准隔离的密码记忆 ---------- */
  function loadStore() {
    try {
      var s = JSON.parse(lsGet(STORE_KEY, '{}'));
      return (s && typeof s === 'object') ? s : {};
    } catch (e) { return {}; }
  }
  function saveStore(s) { lsSet(STORE_KEY, JSON.stringify(s)); }
  function clearPasswordStore() { lsDel(STORE_KEY); lsDel(LAST_THREAD_KEY); }

  function extractTidFromPage() {
    try {
      if (typeof location !== 'undefined' && location && location.href) {
        var u = location.href.match(/[?&#]tid=(\d+)/i);
        if (u) return u[1];
      }
      var links = document.querySelectorAll ? document.querySelectorAll('a[href*="tid="]') : [];
      for (var i = 0; i < links.length && i < 12; i++) {
        var href = links[i].getAttribute('href') || '';
        var m = href.match(/[?&]tid=(\d+)/i);
        if (m) return m[1];
      }
    } catch (e) {}
    return '';
  }

  function threadKey() {
    try {
      var tid = extractTidFromPage();
      if (tid) {
        var tk0 = 'tid:' + tid;
        lsSet(LAST_THREAD_KEY, tk0);
        return tk0;
      }
      var title = document.querySelector('.articleTitle, .titleBlock, .wrapBox h1, .title, #postsubject, .postsubject, h3#postsubject0');
      if (title) {
        var tt = (title.textContent || '').replace(/\s+/g, ' ').trim();
        if (tt.length >= 2) {
          var tk = 't' + tt.slice(0, 60);
          lsSet(LAST_THREAD_KEY, tk);
          return tk;
        }
      }
      var first = document.querySelector('.columnItem, .postbox, tr.postrow');
      if (first) {
        var m = (first.innerHTML || '').match(/doAction\(304,\[\s*'(\d+)'\s*\]\)/);
        if (m) {
          var uk = 'u' + m[1];
          lsSet(LAST_THREAD_KEY, uk);
          return uk;
        }
      }
      var last = lsGet(LAST_THREAD_KEY, '');
      if (last) return last;
      if (first) {
        var t = (first.textContent || '').replace(/\s+/g, '');
        return t ? 'h' + t.slice(0, 24) : '';
      }
      return '';
    } catch (e) { return ''; }
  }

  function threadEntry(key) {
    if (!key) return { sticky: '', pws: [] };
    var s = loadStore();
    var e = s[key];
    if (!e || typeof e !== 'object') return { sticky: '', pws: [] };
    var rawPws = Array.isArray(e.pws) ? e.pws : [];
    var pws = [];
    for (var i = 0; i < rawPws.length; i++) {
      var cp = cleanPassword(rawPws[i]);
      if (cp && cp.length >= 2 && pws.indexOf(cp) < 0) pws.push(cp);
    }
    return { sticky: cleanPassword(e.sticky || ''), pws: pws };
  }

  function rememberPw(key, p) {
    p = cleanPassword(p);
    if (!key || !p || p.length < 2) return;
    var s = loadStore();
    var e = s[key] || { sticky: '', pws: [] };
    if (!Array.isArray(e.pws)) e.pws = [];
    var idx = e.pws.indexOf(p);
    if (idx >= 0) e.pws.splice(idx, 1);
    e.pws.push(p);
    while (e.pws.length > 50) e.pws.shift();
    s[key] = e;
    var keys = Object.keys(s);
    while (keys.length > 20) { delete s[keys[0]]; keys = Object.keys(s); }
    saveStore(s);
  }

  function setStickyPw(key, p) {
    if (!key) return;
    p = cleanPassword(p);
    if (!p || p.length < 2) return;
    var s = loadStore();
    var e = s[key] || { sticky: '', pws: [] };
    e.sticky = p;
    s[key] = e;
    saveStore(s);
  }

  function candidatesFor(floorPws, sticky, memory) {
    var out = [];
    function add(p) {
      p = cleanPassword(p);
      if (p && p.length >= 2 && out.indexOf(p) < 0 && out.length < 8) out.push(p);
    }
    if (Array.isArray(floorPws)) {
      for (var f = 0; f < floorPws.length; f++) add(floorPws[f]);
    } else {
      add(floorPws);
    }
    add(sticky);
    var mem = memory || [];
    for (var i = mem.length - 1; i >= 0; i--) add(mem[i]);
    return out;
  }

  function showVersionBanner() {
    var v = window.NGAEXT_VER;
    if (!v || v.ok) return;
    if (document.getElementById('ngaext-ver')) return;
    ensureStyle();
    var d = document.createElement('div');
    d.className = 'ngaext-card';
    d.id = 'ngaext-ver';
    var head = document.createElement('div');
    head.className = 'ngaext-head';
    var dot = document.createElement('span'); dot.className = 'ngaext-dot';
    var ttl = document.createElement('span'); ttl.className = 'ngaext-title';
    ttl.textContent = '插件未适配当前 NGA 版本';
    head.appendChild(dot); head.appendChild(ttl);
    var body = document.createElement('div');
    body.className = 'ngaext-body';
    body.textContent = '当前 NGA ' + (v.name || '') + '（' + (v.code || '?') + '），' +
      '插件按 ' + (v.targetName || '') + ' 开发，部分楼层可能解析不出来。';
    d.appendChild(head); d.appendChild(body);
    var host = document.querySelector('.wrapBox') || document.body;
    if (host) host.insertBefore(d, host.firstChild);
  }

  function textOf(el) {
    try {
      if (!el.querySelector || !el.querySelector('.ngaext-card')) return el.textContent || '';
      var clone = el.cloneNode(true);
      var cards = clone.querySelectorAll('.ngaext-card');
      for (var i = 0; i < cards.length; i++) {
        if (cards[i].parentNode) cards[i].parentNode.removeChild(cards[i]);
      }
      return clone.textContent || '';
    } catch (e) { return el.textContent || ''; }
  }

  function cardCount() {
    var n = document.querySelectorAll('.ngaext-card').length;
    return document.getElementById('ngaext-ver') ? n - 1 : n;
  }

  /* ---------- 样式 ---------- */
  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var st = document.createElement('style');
    st.id = STYLE_ID;
    st.textContent = [
      ':root{--ngaext-fs:15px;}',
      '.ngaext-card{position:relative;margin:10px auto 8px auto;max-width:960px;padding:13px 15px 12px 17px;',
      'background:linear-gradient(180deg,#FDF9F1 0%,#FAF3E6 100%) !important;',
      'border:1.5px solid #B68F46 !important;border-bottom:4px solid #8A6118 !important;border-radius:9px !important;',
      'box-shadow:0 4px 12px rgba(92,64,18,.20), inset 0 1px 0 #FFFDF8 !important;',
      'color:#2F271C !important;font-size:var(--ngaext-fs,15px) !important;line-height:1.72 !important;',
      'font-family:-apple-system,"Noto Sans SC",sans-serif !important;text-align:left !important;overflow:hidden;}',
      '.ngaext-card:before{content:"";position:absolute;left:0;top:0;bottom:0;width:4px;',
      'background:linear-gradient(180deg,#A67A28 0%,#8A6118 55%,#6E4B10 100%);}',
      '.ngaext-card:after{content:"";position:absolute;left:5px;right:5px;top:5px;bottom:5px;',
      'border:1px solid rgba(138,97,24,.30);border-radius:6px;pointer-events:none;}',
      '.ngaext-head{display:flex;align-items:center;gap:7px;margin:0 0 7px 0;padding-bottom:7px;',
      'border-bottom:1px solid rgba(138,97,24,.32);}',
      '.ngaext-dot{width:7px;height:7px;background:#C8A44D;transform:rotate(45deg);flex:0 0 auto;}',
      '.ngaext-title{font-size:13px !important;font-weight:700 !important;letter-spacing:.4px;color:#8A6A22 !important;}',
      '.ngaext-idx{margin-left:auto;font-size:11px !important;color:#A08B63 !important;}',
      '.ngaext-mode,.ngaext-settings{flex:0 0 auto;width:24px;height:24px;line-height:22px;padding:0;text-align:center;',
      'background:#FFFDF8 !important;border:1px solid #D8BE84 !important;border-radius:50% !important;',
      'color:#8A6A22 !important;font-size:13px !important;cursor:pointer;}',
      '.ngaext-settings{margin-left:2px;}',
      '.ngaext-body{position:relative;z-index:1;color:#33291C !important;white-space:pre-wrap;word-break:break-word;font-size:var(--ngaext-fs,15px) !important;}',
      '.ngaext-md{white-space:normal;line-height:1.72;}',
      '.ngaext-md p{margin:0 0 8px 0;}.ngaext-md p:last-child{margin-bottom:0;}',
      '.ngaext-md h1,.ngaext-md h2,.ngaext-md h3{margin:10px 0 6px 0;color:#6B4E12;font-weight:700;}',
      '.ngaext-md h1{font-size:1.22em;}.ngaext-md h2{font-size:1.12em;}.ngaext-md h3{font-size:1.04em;}',
      '.ngaext-md blockquote{margin:6px 0;padding:4px 10px;border-left:3px solid #C8A44D;background:rgba(200,164,77,.09);}',
      '.ngaext-md pre{margin:6px 0;padding:8px 10px;background:rgba(0,0,0,.06);border-radius:6px;overflow:auto;font-family:monospace;font-size:0.9em;white-space:pre-wrap;}',
      '.ngaext-md code{padding:1px 4px;background:rgba(0,0,0,.07);border-radius:4px;font-family:monospace;font-size:0.92em;}',
      '.ngaext-md pre code{padding:0;background:transparent;}',
      '.ngaext-md ul,.ngaext-md ol{margin:4px 0 8px 20px;padding:0;}',
      '.ngaext-md hr{border:0;border-top:1px dashed rgba(200,164,77,.45);margin:10px 0;}',
      '.ngaext-md a{color:#8A6A22;text-decoration:underline;}',
      '.ngaext-att{margin-top:10px;padding-top:8px;border-top:1px dashed rgba(200,164,77,.35);}',
      '.ngaext-att img{max-width:100%;height:auto;border-radius:6px;display:block;margin-bottom:6px;}',
      '.ngaext-att a{color:#8A6A22;font-size:12px;text-decoration:underline;}',
      '.ngaext-fade{position:absolute;left:0;right:0;bottom:0;height:64px;pointer-events:none;',
      'background:linear-gradient(180deg,rgba(250,243,230,0) 0%,rgba(250,243,230,.92) 70%,#FAF3E6 100%);}',
      '.ngaext-more{position:relative;z-index:2;display:block;width:100%;margin:10px 0 0 0;padding:9px 12px;',
      'background:#FFFDF8 !important;border:1px solid #B68F46 !important;border-radius:7px !important;',
      'color:#8A6A22 !important;font-size:13px !important;font-weight:600;letter-spacing:.3px;',
      'cursor:pointer;text-align:center;font-family:inherit !important;}',
      '.ngaext-nav{display:flex;gap:6px;flex-wrap:wrap;margin:0 0 8px 0;}',
      '.ngaext-nav button{padding:4px 9px;border:1px solid #D8BE84;border-radius:6px;background:#FFFDF8;',
      'color:#8A6A22;font-size:12px;cursor:pointer;font-family:inherit !important;}',
      '.ngaext-toc{max-height:180px;overflow:auto;border:1px solid rgba(200,164,77,.4);border-radius:8px;padding:6px;margin:6px 0;}',
      '.ngaext-toc-item{display:block;width:100%;text-align:left;padding:6px 8px;border:0;border-bottom:1px dashed rgba(200,164,77,.28);',
      'background:transparent;color:#33291C;font-size:12px;cursor:pointer;word-break:break-word;}',
      '.ngaext-toc-item:last-child{border-bottom:0;}',
      '.ngaext-manual-out{margin-top:6px;padding:8px;border-radius:6px;background:rgba(200,164,77,.1);font-size:12px;white-space:pre-wrap;word-break:break-word;}',
      '.ngaext-foot{margin-top:10px;padding-top:6px;border-top:1px dashed rgba(200,164,77,.40);',
      'font-size:12px !important;color:#8B7857 !important;display:flex;align-items:center;gap:8px;flex-wrap:wrap;}',
      '.ngaext-tag{color:#A98530 !important;font-weight:600;}',
      '.ngaext-tag.ngaext-dead{color:#9A3B2E !important;}',
      '.ngaext-card.ngaext-expired{border-color:#D9A79B !important;}',
      '.ngaext-src{margin-right:auto;}',
      '.ngaext-act{background:transparent !important;border:0 !important;color:#8A6A22 !important;',
      'font-size:12px !important;padding:2px 4px !important;cursor:pointer;font-family:inherit !important;}',
      '.ngaext-err{color:#9A3B2E !important;font-size:13px !important;white-space:pre-wrap;}',
      '.ngaext-load{color:#8B7857 !important;font-size:13px !important;}',
      '.ngaext-wrap{position:relative;}',
      '.ngaext-notice{margin:10px 8px;padding:12px 14px;border:1px solid #D8BE84;border-radius:8px;',
      'background:#FFF8E8;color:#5C4B33;font-size:13px;line-height:1.6;}',
      '.ngaext-notice b{color:#9A3B2E;}',
      '.ngaext-notice button{margin-top:6px;margin-right:8px;padding:5px 10px;border:1px solid #D8BE84;border-radius:6px;',
      'background:#FFFDF8;color:#8A6A22;font-size:12px;cursor:pointer;}',
      '.ngaext-pwbox{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;}',
      '.ngaext-pwbox input,.ngaext-host-in{flex:1;min-width:120px;padding:7px 8px;border:1px solid #D8BE84;border-radius:6px;',
      'background:#FFFDF8;color:#2F271C;font-size:13px;}',
      '.ngaext-pwbox button{padding:7px 10px;border:1px solid #D8BE84;border-radius:6px;background:#FFFDF8;',
      'color:#8A6A22;font-size:12px;cursor:pointer;}',
      '.ngaext-settings-panel{position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,.45);',
      'z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:16px;}',
      '.ngaext-settings-box{width:88%;max-width:440px;max-height:84vh;overflow:auto;background:#FBF7F0;',
      'border:1px solid #D8BE84;border-radius:12px;padding:16px;color:#2F271C;font-size:14px;line-height:1.6;}',
      '.ngaext-settings-box h3{margin:0 0 8px 0;font-size:17px;color:#2F271C;}',
      '.ngaext-settings-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:8px 0;}',
      '.ngaext-set-btn{padding:5px 10px;border:1px solid #D8BE84;border-radius:6px;background:#FFFDF8;',
      'color:#8A6A22;font-size:12px;cursor:pointer;}',
      '.ngaext-set-btn.on{background:#8A6A22;color:#FFFDF8;}',
      '.ngaext-host-chip{display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border:1px solid #D8BE84;',
      'border-radius:12px;font-size:12px;background:#FFFDF8;color:#6B4E12;}',
      '.ngaext-host-chip button{border:0;background:transparent;color:#9A3B2E;cursor:pointer;padding:0 2px;font-weight:700;}',
      '.ngaext-settings-highlight{display:flex;align-items:center;justify-content:space-between;gap:10px;',
      'margin:10px 0 12px 0;padding:12px;border:2px solid #C8A44D;border-radius:9px;',
      'background:linear-gradient(180deg,#FFF6D9 0%,#FFEDBB 100%);}',
      '.ngaext-settings-highlight b{display:block;font-size:15px;color:#6B4E12;}',
      '.ngaext-settings-sub{font-size:11px;color:#8B7857;line-height:1.4;margin-top:3px;}',
      '.ngaext-full-toggle{flex:0 0 auto;min-width:64px;padding:8px 10px;font-weight:700;}',
      '.ngaext-set-link{display:block;margin:4px 0 8px 0;color:#8A6A22;font-size:13px;word-break:break-all;}',
      '.ngaext-settings-close{float:right;border:0;background:transparent;font-size:18px;color:#8A6A22;cursor:pointer;}',

      'html.ngaext-night .ngaext-card{background:linear-gradient(180deg,#241F19 0%,#1C1813 100%) !important;',
      'border-color:#6B5730 !important;color:#E9DFCB !important;',
      'box-shadow:0 2px 12px rgba(0,0,0,.45), inset 0 1px 0 rgba(255,255,255,.04) !important;}',
      'html.ngaext-night .ngaext-card:after{border-color:rgba(216,180,95,.28);}',
      'html.ngaext-night .ngaext-title{color:#D8B45F !important;}',
      'html.ngaext-night .ngaext-idx{color:#9A8A6C !important;}',
      'html.ngaext-night .ngaext-body{color:#E9DFCB !important;}',
      'html.ngaext-night .ngaext-md h1,html.ngaext-night .ngaext-md h2,html.ngaext-night .ngaext-md h3{color:#F0D58A;}',
      'html.ngaext-night .ngaext-md pre,html.ngaext-night .ngaext-md code{background:rgba(255,255,255,.08);}',
      'html.ngaext-night .ngaext-md a,html.ngaext-night .ngaext-att a{color:#D8B45F;}',
      'html.ngaext-night .ngaext-head{border-bottom-color:rgba(216,180,95,.22);}',
      'html.ngaext-night .ngaext-foot{border-top-color:rgba(216,180,95,.26);color:#A8987A !important;}',
      'html.ngaext-night .ngaext-tag{color:#D8B45F !important;}',
      'html.ngaext-night .ngaext-tag.ngaext-dead{color:#E08A7A !important;}',
      'html.ngaext-night .ngaext-card.ngaext-expired{border-color:#6D443C !important;}',
      'html.ngaext-night .ngaext-mode,html.ngaext-night .ngaext-more{background:#2A241C !important;',
      'border-color:#6B5730 !important;color:#D8B45F !important;}',
      'html.ngaext-night .ngaext-act{color:#C9A85F !important;}',
      'html.ngaext-night .ngaext-fade{background:linear-gradient(180deg,rgba(28,24,19,0) 0%,rgba(28,24,19,.92) 70%,#1C1813 100%);}',
      'html.ngaext-night .ngaext-err{color:#E08A7A !important;}',
      'html.ngaext-night .ngaext-load{color:#A8987A !important;}',
      'html.ngaext-night .ngaext-settings,html.ngaext-night .ngaext-set-btn,html.ngaext-night .ngaext-pwbox button,',
      'html.ngaext-night .ngaext-notice button,html.ngaext-night .ngaext-host-chip,html.ngaext-night .ngaext-nav button{background:#2A241C !important;border-color:#6B5730 !important;color:#D8B45F !important;}',
      'html.ngaext-night .ngaext-toc-item{color:#E9DFCB;}',
      'html.ngaext-night .ngaext-notice{background:#2A241C;border-color:#6B5730;color:#E9DFCB;}',
      'html.ngaext-night .ngaext-pwbox input,html.ngaext-night .ngaext-host-in{background:#2A241C;border-color:#6B5730;color:#E9DFCB;}',
      'html.ngaext-night .ngaext-settings-box{background:#1C1813;border-color:#6B5730;color:#E9DFCB;}',
      'html.ngaext-night .ngaext-settings-box h3{color:#E9DFCB;}',
      'html.ngaext-night .ngaext-settings-highlight{background:#2A241C;border-color:#6B5730;}',
      'html.ngaext-night .ngaext-settings-highlight b{color:#F0D58A;}',
      'html.ngaext-night .ngaext-settings-sub{color:#A8987A;}',
      'html.ngaext-night .ngaext-set-btn.on{background:#D8B45F;color:#1C1813;}'
    ].join('');
    (document.head || document.documentElement).appendChild(st);
  }

  /* ---------- 安全 Markdown 渲染（纯 DOM 构建，防 XSS） ---------- */
  function unescapeMd(s) {
    return String(s || '').replace(/\\([\\`*_{}\[\]()#+\-.!~])/g, '$1');
  }

  function looksLikeMarkdown(text) {
    var s = String(text || '');
    if (s.length < 4) return false;
    return /\*\*[^*\n]{1,120}\*\*/.test(s) ||
      /(?:^|\n)#{1,3}\s+\S/.test(s) ||
      /(?:^|\n)(?:={3,}|-{3,})\s*(?:\n|$)/.test(s) ||
      /\\[*_`]/.test(s);
  }

  function appendInlineMd(parent, line) {
    // 规范化 notes.henr.ee 常见的相邻粗体标记（如 q群****1098891980****）
    var normalized = String(line || '').replace(/\*{4,}/g, '');
    var re = /(\*\*[^*\n]+?\*\*|\*[^*\n]+?\*|`[^`\n]+?`|\[[^\]\n]+?\]\(https?:\/\/[^\s)]+?\))/g;
    var last = 0, m;
    while ((m = re.exec(normalized)) !== null) {
      if (m.index > last) parent.appendChild(document.createTextNode(unescapeMd(normalized.slice(last, m.index))));
      var tok = m[0];
      if (tok.slice(0, 2) === '**' && tok.slice(-2) === '**') {
        var b = document.createElement('strong');
        b.textContent = unescapeMd(tok.slice(2, -2));
        parent.appendChild(b);
      } else if (tok.charAt(0) === '*' && tok.slice(-1) === '*') {
        var em = document.createElement('em');
        em.textContent = unescapeMd(tok.slice(1, -1));
        parent.appendChild(em);
      } else if (tok.charAt(0) === '`') {
        var c = document.createElement('code');
        c.textContent = tok.slice(1, -1);
        parent.appendChild(c);
      } else {
        var lm = tok.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
        if (lm) {
          var a = document.createElement('a');
          a.href = lm[2]; a.target = '_blank'; a.rel = 'noopener noreferrer';
          a.textContent = unescapeMd(lm[1]);
          parent.appendChild(a);
        } else {
          parent.appendChild(document.createTextNode(unescapeMd(tok)));
        }
      }
      last = m.index + tok.length;
    }
    if (last < normalized.length) parent.appendChild(document.createTextNode(unescapeMd(normalized.slice(last))));
  }

  function renderBodyContent(container, text, format) {
    container.innerHTML = '';
    var renderAsMd = useMarkdown() && (format === 'markdown' || looksLikeMarkdown(text));
    if (!renderAsMd) {
      container.classList.remove('ngaext-md');
      container.textContent = text;
      return;
    }
    container.classList.add('ngaext-md');
    var lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      if (/^```/.test(line)) {
        var codeLines = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i])) { codeLines.push(lines[i]); i++; }
        if (i < lines.length) i++;
        var pre = document.createElement('pre');
        var code = document.createElement('code');
        code.textContent = codeLines.join('\n');
        pre.appendChild(code);
        container.appendChild(pre);
        continue;
      }
      var hm = line.match(/^(#{1,3})\s+(.*)$/);
      if (hm) {
        var h = document.createElement('h' + hm[1].length);
        appendInlineMd(h, hm[2]);
        container.appendChild(h);
        i++;
        continue;
      }
      if (/^(-{3,}|\*{3,}|={3,})\s*$/.test(line) || /^=\s*$/.test(line)) {
        container.appendChild(document.createElement('hr'));
        i++;
        continue;
      }
      if (/^>\s?/.test(line)) {
        var bq = document.createElement('blockquote');
        var qLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) { qLines.push(lines[i].replace(/^>\s?/, '')); i++; }
        for (var qi = 0; qi < qLines.length; qi++) {
          if (qi > 0) bq.appendChild(document.createElement('br'));
          appendInlineMd(bq, qLines[qi]);
        }
        container.appendChild(bq);
        continue;
      }
      if (/^[-*+]\s+/.test(line)) {
        var ul = document.createElement('ul');
        while (i < lines.length && /^[-*+]\s+/.test(lines[i])) {
          var li = document.createElement('li');
          appendInlineMd(li, lines[i].replace(/^[-*+]\s+/, ''));
          ul.appendChild(li);
          i++;
        }
        container.appendChild(ul);
        continue;
      }
      if (/^\d+\.\s+/.test(line)) {
        var ol = document.createElement('ol');
        while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
          var oli = document.createElement('li');
          appendInlineMd(oli, lines[i].replace(/^\d+\.\s+/, ''));
          ol.appendChild(oli);
          i++;
        }
        container.appendChild(ol);
        continue;
      }
      if (!line.trim()) { i++; continue; }
      var p = document.createElement('p');
      var pLines = [];
      while (i < lines.length && lines[i].trim() &&
             !/^(```|#{1,3}\s|>\s?|[-*+]\s|\d+\.\s|-{3,}$|\*{3,}$)/.test(lines[i])) {
        pLines.push(lines[i]);
        i++;
      }
      for (var pi = 0; pi < pLines.length; pi++) {
        if (pi > 0) p.appendChild(document.createElement('br'));
        appendInlineMd(p, pLines[pi]);
      }
      container.appendChild(p);
    }
  }

  function renderAttachment(main, attachment, attachmentName) {
    if (!attachment || typeof attachment !== 'string') return;
    if (!/^data:/i.test(attachment)) return;
    var wrap = document.createElement('div');
    wrap.className = 'ngaext-att';
    if (/^data:image\/(png|jpeg|jpg|gif|webp);base64,/i.test(attachment)) {
      var img = document.createElement('img');
      img.src = attachment;
      img.alt = attachmentName || 'attachment';
      wrap.appendChild(img);
    }
    var a = document.createElement('a');
    a.href = attachment;
    a.download = attachmentName || 'attachment';
    a.textContent = '附件：' + (attachmentName || '下载附件');
    wrap.appendChild(a);
    main.appendChild(wrap);
  }

  /* ---------- 卡片 ---------- */
  function makeCard(idxLabel) {
    ensureStyle();
    var card = document.createElement('div');
    card.className = 'ngaext-card';
    card.innerHTML =
      '<div class="ngaext-head"><span class="ngaext-dot"></span>' +
      '<span class="ngaext-title">网页文本已转译到此处</span>' +
      '<span class="ngaext-idx"></span>' +
      '<button class="ngaext-mode" title="切换夜色模式">' + (isDark() ? '☀' : '☾') + '</button>' +
      '<button class="ngaext-settings" title="插件设置">⚙</button></div>' +
      '<div class="ngaext-main"><div class="ngaext-load">正在解析外链…</div></div>' +
      '<div class="ngaext-foot"><span class="ngaext-tag">解析中</span><span class="ngaext-src"></span></div>';
    card.querySelector('.ngaext-idx').textContent = idxLabel || '';
    card.querySelector('.ngaext-mode').addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation(); toggleDark();
    });
    var setBtn = card.querySelector('.ngaext-settings');
    if (setBtn) {
      setBtn.addEventListener('click', function (e) {
        e.preventDefault(); e.stopPropagation(); openSettings();
      });
    }
    return card;
  }

  function addAction(foot, label, handler) {
    var b = document.createElement('button');
    b.className = 'ngaext-act';
    b.textContent = label;
    b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); handler(); });
    foot.appendChild(b);
    return b;
  }

  function retryAllFailed(extraPw) {
    var cards = document.querySelectorAll('.ngaext-card');
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i];
      if (c.querySelector('.ngaext-err') && c.__ngaextCtx) {
        if (extraPw) {
          if (c.__ngaextPropagatedPw === extraPw) continue;
          c.__ngaextPropagatedPw = extraPw;
          var pws = c.__ngaextCtx.pws || [];
          if (pws.indexOf(extraPw) < 0) c.__ngaextCtx.pws = [extraPw].concat(pws);
        }
        retry(c, c.__ngaextCtx);
      }
    }
  }

  function showServiceNotice(detail) {
    if (serviceNoticeShown) return;
    serviceNoticeShown = true;
    try {
      var host = document.querySelector('.wrapBox') || document.body;
      if (!host) return;
      var box = document.createElement('div');
      box.className = 'ngaext-notice';
      box.innerHTML = '<div><b>无法读取外链内容。</b></div>' +
        '<div>请确认目标站点是否可访问，或稍后重试。</div>' +
        '<div class="ngaext-notice-detail" style="font-size:12px;opacity:.75;margin-top:4px;"></div>' +
        '<button type="button" data-ok>知道了</button>' +
        '<button type="button" data-retry>重新解析失败项</button>';
      var d = box.querySelector('.ngaext-notice-detail');
      if (d) d.textContent = detail || '';
      box.querySelector('[data-ok]').addEventListener('click', function () {
        if (box.parentNode) box.parentNode.removeChild(box);
      });
      box.querySelector('[data-retry]').addEventListener('click', function () {
        if (box.parentNode) box.parentNode.removeChild(box);
        retryAllFailed();
      });
      host.insertBefore(box, host.firstChild);
    } catch (e) {}
  }

  function showCapNotice() {
    if (capNoticeShown) return;
    capNoticeShown = true;
    try {
      var host = document.querySelector('.wrapBox') || document.body;
      if (!host) return;
      var box = document.createElement('div');
      box.className = 'ngaext-notice';
      box.innerHTML = '<div><b>本页链接较多，只解析了前面的内容。</b></div>' +
        '<div>单楼层最多 ' + MAX_LINKS_PER_BLOCK + ' 条、整页最多 ' + MAX_CARDS + ' 条，请分页查看。</div>' +
        '<button type="button">知道了</button>';
      box.querySelector('button').addEventListener('click', function () {
        if (box.parentNode) box.parentNode.removeChild(box);
      });
      host.insertBefore(box, host.firstChild);
    } catch (e) {}
  }

  function showPasswordInput(card, ctx) {
    try {
      cancelAutoRetry(card);
      card.__ngaextAutoRetry = 0;
      var main = card.querySelector('.ngaext-main');
      if (!main) return;
      var old = main.querySelector('.ngaext-pwbox');
      if (old && old.parentNode) old.parentNode.removeChild(old);
      var box = document.createElement('div');
      box.className = 'ngaext-pwbox';
      var input = document.createElement('input');
      input.type = 'password';
      input.placeholder = '输入本帖密码';
      input.autocomplete = 'off';
      var ok = document.createElement('button');
      ok.type = 'button';
      ok.textContent = '确定';
      var cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.textContent = '取消';
      box.appendChild(input);
      box.appendChild(ok);
      box.appendChild(cancel);
      main.appendChild(box);
      input.focus();
      ok.addEventListener('click', function () {
        var pw = (input.value || '').trim();
        if (!pw) { input.focus(); return; }
        var tk = threadKey();
        if (tk) rememberPw(tk, pw);
        ctx.pws = [pw].concat(ctx.pws || []);
        ctx.manualPw = pw;
        if (box.parentNode) box.parentNode.removeChild(box);
        retry(card, ctx);
      });
      cancel.addEventListener('click', function () {
        if (box.parentNode) box.parentNode.removeChild(box);
      });
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); ok.click(); }
      });
    } catch (e) {}
  }

  function collectDecryptedMetas() {
    var cards = document.querySelectorAll('.ngaext-card');
    var out = [];
    for (var i = 0; i < cards.length; i++) {
      var m = cards[i].__ngaextMeta;
      if (m && m.text) out.push({ card: cards[i], meta: m });
    }
    return out;
  }

  function buildCombinedText(items) {
    var parts = [];
    var title = (document.title || 'NGA_转译合集').trim();
    parts.push('《' + title + '》\n共 ' + items.length + ' 段转译内容\n' + '================================');
    for (var i = 0; i < items.length; i++) {
      var m = items[i].meta;
      parts.push('\n\n【第 ' + (i + 1) + ' 段 · ' + (m.domain || m.label || '外链') + ' · ' + m.text.length + ' 字】\n' + m.text);
    }
    return parts.join('\n');
  }

  function exportCombinedTxt(items, statusEl) {
    var text = buildCombinedText(items);
    var fname = ((document.title || 'nga_export').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) || 'nga_export') + '.txt';
    try {
      if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && URL.createObjectURL) {
        var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = fname;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { try { URL.revokeObjectURL(a.href); } catch (e) {} }, 2000);
        if (statusEl) statusEl.textContent = '已导出 ' + fname + '（共 ' + items.length + ' 段）。';
        return;
      }
    } catch (e) {}
    copyText(text, statusEl || { textContent: '' });
    if (statusEl) statusEl.textContent = '当前环境不支持直接下载，已复制全部 ' + items.length + ' 段汇总到剪贴板。';
  }

  function scrollToNextCard(currentCard) {
    var cards = document.querySelectorAll('.ngaext-card');
    for (var i = 0; i < cards.length; i++) {
      if (cards[i] === currentCard && i + 1 < cards.length) {
        var next = cards[i + 1];
        if (next.scrollIntoView) next.scrollIntoView({ behavior: 'smooth', block: 'start' });
        return;
      }
    }
    if (currentCard && currentCard.scrollIntoView) {
      currentCard.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }

  function openSettings() {
    try {
      var old = document.getElementById('ngaext-settings-panel');
      if (old && old.parentNode) old.parentNode.removeChild(old);
      var panel = document.createElement('div');
      panel.id = 'ngaext-settings-panel';
      panel.className = 'ngaext-settings-panel';
      panel.innerHTML =
        '<div class="ngaext-settings-box">' +
        '<button class="ngaext-settings-close" type="button">×</button>' +
        '<h3>NGA 转译设置 <span style="font-size:12px;font-weight:400;color:#8B7857;">v__NGAEXT_VERSION__</span></h3>' +
        '<div class="ngaext-settings-highlight">' +
        '<div><b>直接显示全文</b><div class="ngaext-settings-sub">开启后卡片不再折叠，正文直接展示完整内容</div></div>' +
        '<button class="ngaext-set-btn ngaext-full-toggle" data-full type="button"></button></div>' +
        '<div style="font-size:12px;color:#8B7857;">本页转译目录与导出</div>' +
        '<div class="ngaext-toc"></div>' +
        '<div class="ngaext-settings-row">' +
        '<button class="ngaext-set-btn" data-copy-all type="button">复制全部汇总</button>' +
        '<button class="ngaext-set-btn" data-export-txt type="button">导出合并 TXT</button></div>' +
        '<div style="font-size:12px;color:#8B7857;margin-top:8px;">手动密文解码（佛曰/熊曰/兽音/4字文言/核心价值观/Base64/Base32/Unicode/HTML实体/摩斯/Hex/URL/零宽/凯撒）</div>' +
        '<div class="ngaext-settings-row">' +
        '<input class="ngaext-host-in ngaext-manual-in" type="text" placeholder="粘贴密文后点解码" />' +
        '<button class="ngaext-set-btn" data-manual-dec type="button">解码</button></div>' +
        '<div class="ngaext-manual-out" style="display:none;"></div>' +
        '<div style="font-size:12px;color:#8B7857;margin-top:8px;">GitHub 仓库</div>' +
        '<a class="ngaext-set-link" href="' + REPO_URL + '" target="_blank" rel="noopener">' + REPO_URL + '</a>' +
        '<div style="font-size:12px;color:#8B7857;">内置站点：disroot / notes.henr.ee / paste.plus / privatebin 等 26 个私密节点 + rentry / pastebin / dpaste / pastes.io / hastebin 等 15 个粘贴板</div>' +
        '<div class="ngaext-settings-row"><span>解密缓存</span><span class="ngaext-cache-stat" style="font-size:12px;color:#8B7857;">读取中…</span></div>' +
        '<div class="ngaext-settings-row"><span>夜色模式</span>' +
        '<button class="ngaext-set-btn" data-theme="light" type="button">浅色</button>' +
        '<button class="ngaext-set-btn" data-theme="dark" type="button">深色</button>' +
        '<button class="ngaext-set-btn" data-theme="auto" type="button">跟随系统</button></div>' +
        '<div class="ngaext-settings-row"><span>正文预览</span>' +
        '<button class="ngaext-set-btn" data-pv="400" type="button">400 字</button>' +
        '<button class="ngaext-set-btn" data-pv="1000" type="button">1000 字</button>' +
        '<button class="ngaext-set-btn" data-pv="3000" type="button">3000 字</button></div>' +
        '<div class="ngaext-settings-row"><span>卡片字号</span>' +
        '<button class="ngaext-set-btn" data-fs="14" type="button">小 14</button>' +
        '<button class="ngaext-set-btn" data-fs="15" type="button">中 15</button>' +
        '<button class="ngaext-set-btn" data-fs="17" type="button">大 17</button></div>' +
        '<div class="ngaext-settings-row"><span>Markdown 渲染</span>' +
        '<button class="ngaext-set-btn" data-md type="button"></button>' +
        '<span>特殊密文解码</span>' +
        '<button class="ngaext-set-btn" data-ldec type="button"></button></div>' +
        '<div style="font-size:12px;color:#8B7857;margin-top:8px;">自定义信任域名（PrivateBin 实例）</div>' +
        '<div class="ngaext-settings-row">' +
        '<input class="ngaext-host-in ngaext-add-host-in" type="text" placeholder="如 bin.example.com" />' +
        '<button class="ngaext-set-btn" data-add-host type="button">添加</button></div>' +
        '<div class="ngaext-settings-row ngaext-host-list"></div>' +
        '<div class="ngaext-settings-row">' +
        '<button class="ngaext-set-btn" data-cache type="button">清理解密缓存</button>' +
        '<button class="ngaext-set-btn" data-pw type="button">清除密码记忆</button></div>' +
        '<div style="font-size:12px;color:#8B7857;margin-top:8px;">解密结果永久保存在本机，可随时在此手动清理；密码只保存在本机。</div>' +
        '<div class="ngaext-settings-status" style="font-size:12px;color:#2E7D4F;margin-top:6px;"></div>' +
        '</div>';
      document.body.appendChild(panel);

      var status = panel.querySelector('.ngaext-settings-status');
      var cacheStat = panel.querySelector('.ngaext-cache-stat');
      var tocItems = collectDecryptedMetas();
      var tocEl = panel.querySelector('.ngaext-toc');
      if (tocItems.length === 0) {
        tocEl.textContent = '本页暂无已转译内容';
        tocEl.style.fontSize = '12px';
        tocEl.style.color = '#8B7857';
      } else {
        for (var ti = 0; ti < tocItems.length; ti++) {
          (function (item, idx) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'ngaext-toc-item';
            var snippet = item.meta.text.replace(/\s+/g, ' ').slice(0, 36);
            btn.textContent = (idx + 1) + '. [' + (item.meta.domain || item.meta.label || '外链') + ' · ' + item.meta.text.length + '字] ' + snippet;
            btn.addEventListener('click', function () {
              if (panel.parentNode) panel.parentNode.removeChild(panel);
              if (item.card && item.card.scrollIntoView) {
                item.card.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }
            });
            tocEl.appendChild(btn);
          })(tocItems[ti], ti);
        }
      }
      panel.querySelector('[data-copy-all]').addEventListener('click', function () {
        if (!tocItems.length) { status.textContent = '本页暂无可汇总内容。'; return; }
        copyText(buildCombinedText(tocItems), status);
        status.textContent = '已复制本页全部 ' + tocItems.length + ' 段转译汇总。';
      });
      panel.querySelector('[data-export-txt]').addEventListener('click', function () {
        if (!tocItems.length) { status.textContent = '本页暂无可导出内容。'; return; }
        exportCombinedTxt(tocItems, status);
      });

      var manualIn = panel.querySelector('.ngaext-manual-in');
      var manualOut = panel.querySelector('.ngaext-manual-out');
      panel.querySelector('[data-manual-dec]').addEventListener('click', function () {
        var raw = (manualIn.value || '').trim();
        if (!raw) { manualOut.style.display = 'none'; return; }
        var res = (typeof LocalDecoders !== 'undefined' && LocalDecoders.decodeManual)
          ? LocalDecoders.decodeManual(raw) : null;
        manualOut.style.display = 'block';
        if (res && res.text) {
          manualOut.textContent = '【' + res.label + '】\n' + res.text;
        } else {
          manualOut.textContent = '未能识别该密文格式，请确认内容完整。';
        }
      });
      function fmtBytes(n) {
        if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
        if (n >= 1024) return Math.round(n / 1024) + ' KB';
        return n + ' B';
      }
      function refreshCacheStats() {
        try {
          if (typeof Platform.cacheStats !== 'function') {
            cacheStat.textContent = '当前环境不支持统计';
            return;
          }
          var res = Platform.cacheStats();
          if (res && typeof res.then === 'function') {
            res.then(function (s) {
              cacheStat.textContent = '磁盘 ' + (s.files || 0) + ' 项 · ' + fmtBytes(s.bytes || 0) +
                (s.mem !== undefined ? (' / 内存 ' + s.mem + ' 项') : '');
            }, function () { cacheStat.textContent = '读取失败'; });
          } else {
            var s = typeof res === 'string' ? JSON.parse(res) : res;
            cacheStat.textContent = '磁盘 ' + (s.files || 0) + ' 项 · ' + fmtBytes(s.bytes || 0) +
              (s.mem !== undefined ? (' / 内存 ' + s.mem + ' 项') : '');
          }
        } catch (e) {
          cacheStat.textContent = '读取失败';
        }
      }
      refreshCacheStats();

      var themeBtns = panel.querySelectorAll('[data-theme]');
      function paintTheme() {
        var cur = getThemeMode();
        for (var t = 0; t < themeBtns.length; t++) {
          themeBtns[t].classList.toggle('on', themeBtns[t].getAttribute('data-theme') === cur);
        }
      }
      paintTheme();
      for (var t = 0; t < themeBtns.length; t++) {
        themeBtns[t].addEventListener('click', function () {
          setThemeMode(this.getAttribute('data-theme'));
          paintTheme();
        });
      }

      var fullBtn = panel.querySelector('[data-full]');
      function paintFull() {
        fullBtn.textContent = showFull() ? '已开启' : '已关闭';
        fullBtn.classList.toggle('on', showFull());
      }
      paintFull();
      fullBtn.addEventListener('click', function () {
        var on = !showFull();
        lsSet(SHOW_FULL_KEY, on ? '1' : '0');
        paintFull();
        if (on) {
          var more = document.querySelectorAll('.ngaext-more');
          for (var m = 0; m < more.length; m++) {
            try {
              if (more[m].textContent && more[m].textContent.indexOf('展开全文') >= 0) more[m].click();
            } catch (e) {}
          }
        }
        status.textContent = on
          ? '已开启：当前和后续卡片都直接显示全文。'
          : '已关闭：后续卡片恢复按预览长度折叠。';
      });

      var pvBtns = panel.querySelectorAll('[data-pv]');
      for (var i = 0; i < pvBtns.length; i++) {
        pvBtns[i].classList.toggle('on', parseInt(pvBtns[i].getAttribute('data-pv'), 10) === previewLen());
        pvBtns[i].addEventListener('click', function () {
          var v = this.getAttribute('data-pv');
          lsSet(PREVIEW_KEY, v);
          for (var j = 0; j < pvBtns.length; j++) pvBtns[j].classList.remove('on');
          this.classList.add('on');
          status.textContent = '预览长度已改为 ' + v + ' 字，新解析的卡片生效。';
        });
      }

      var fsBtns = panel.querySelectorAll('[data-fs]');
      for (var fi = 0; fi < fsBtns.length; fi++) {
        fsBtns[fi].classList.toggle('on', parseInt(fsBtns[fi].getAttribute('data-fs'), 10) === fontSize());
        fsBtns[fi].addEventListener('click', function () {
          var v = this.getAttribute('data-fs');
          lsSet(FONT_KEY, v);
          applyFontSize();
          for (var fj = 0; fj < fsBtns.length; fj++) fsBtns[fj].classList.remove('on');
          this.classList.add('on');
          status.textContent = '字号已切换为 ' + v + 'px。';
        });
      }

      var mdBtn = panel.querySelector('[data-md]');
      function paintMd() {
        mdBtn.textContent = useMarkdown() ? '已开启' : '已关闭';
        mdBtn.classList.toggle('on', useMarkdown());
      }
      paintMd();
      mdBtn.addEventListener('click', function () {
        var next = !useMarkdown();
        lsSet(MD_KEY, next ? '1' : '0');
        paintMd();
        status.textContent = 'Markdown 渲染已' + (next ? '开启' : '关闭') + '（新解析或展开卡片生效）。';
      });

      var ldecBtn = panel.querySelector('[data-ldec]');
      function paintLdec() {
        ldecBtn.textContent = useLocalDecode() ? '已开启' : '已关闭';
        ldecBtn.classList.toggle('on', useLocalDecode());
      }
      paintLdec();
      ldecBtn.addEventListener('click', function () {
        var next = !useLocalDecode();
        lsSet(LOCAL_DEC_KEY, next ? '1' : '0');
        paintLdec();
        status.textContent = '特殊密文自动解码已' + (next ? '开启' : '关闭') + '（刷新页面生效）。';
      });

      var hostListEl = panel.querySelector('.ngaext-host-list');
      var hostInput = panel.querySelector('.ngaext-add-host-in');
      function paintHosts() {
        hostListEl.innerHTML = '';
        var list = getExtraHosts();
        for (var hi = 0; hi < list.length; hi++) {
          (function (h) {
            var chip = document.createElement('span');
            chip.className = 'ngaext-host-chip';
            chip.appendChild(document.createTextNode(h));
            var del = document.createElement('button');
            del.type = 'button';
            del.textContent = '×';
            del.addEventListener('click', function () {
              var cur = getExtraHosts().filter(function (x) { return x !== h; });
              saveExtraHosts(cur);
              paintHosts();
            });
            chip.appendChild(del);
            hostListEl.appendChild(chip);
          })(list[hi]);
        }
      }
      paintHosts();
      panel.querySelector('[data-add-host]').addEventListener('click', function () {
        var h = normalizeHost(hostInput.value);
        if (!h) { status.textContent = '域名格式无效（如 bin.example.com）。'; return; }
        var cur = getExtraHosts();
        if (BUILTIN_HOSTS.indexOf(h) < 0 && cur.indexOf(h) < 0) {
          cur.push(h);
          saveExtraHosts(cur);
        }
        hostInput.value = '';
        paintHosts();
        status.textContent = '已添加站点：' + h + '，刷新或重新扫描即可生效。';
      });

      panel.querySelector('[data-cache]').addEventListener('click', function () {
        try {
          if (typeof Platform.clearCache === 'function') Platform.clearCache();
          cache = {};
          setTimeout(refreshCacheStats, 80);
          status.textContent = '永久解密缓存已清理。';
        } catch (e) { status.textContent = '清理失败，请重试。'; }
      });
      panel.querySelector('[data-pw]').addEventListener('click', function () {
        clearPasswordStore();
        status.textContent = '本机密码记忆已清除。';
      });
      panel.querySelector('.ngaext-settings-close').addEventListener('click', function () {
        if (panel.parentNode) panel.parentNode.removeChild(panel);
      });
      panel.addEventListener('click', function (e) {
        if (e.target === panel) panel.parentNode.removeChild(panel);
      });
    } catch (e) {}
  }

  function cancelAutoRetry(card) {
    if (card && card.__ngaextAutoTimer) {
      clearTimeout(card.__ngaextAutoTimer);
      card.__ngaextAutoTimer = null;
    }
  }

  function isExpiredError(err) {
    if (!err) return false;
    return /已失效|不存在或已过期|expired|not found|deleted|HTTP 404|HTTP 410/i.test(String(err));
  }

  function isTransientError(err) {
    if (!err) return false;
    if (isExpiredError(err)) return false;
    if (/密码|密钥|不支持|格式|不存在|已过期|expired|not found|deleted/i.test(err)) return false;
    return /维护|PrivateBin|HTTP|Failed to connect|UnknownHost|连接|超时|timed out|Socket|timeout|network|502|503|504/i.test(err);
  }

  function scheduleAutoRetry(card, ctx, err) {
    if (!ctx || !ctx.url) return false;
    if (isExpiredError(err)) return false;
    var transient = isTransientError(err);
    var max = transient ? AUTO_RETRY_TRANSIENT_MAX : AUTO_RETRY_OTHER_MAX;
    var delays = transient ? AUTO_RETRY_TRANSIENT_DELAYS : AUTO_RETRY_OTHER_DELAYS;
    var n = card.__ngaextAutoRetry || 0;
    if (n >= max) return false;
    card.__ngaextAutoRetry = n + 1;
    var delay = delays[Math.min(n, delays.length - 1)];
    cancelAutoRetry(card);
    card.__ngaextAutoTimer = setTimeout(function () {
      card.__ngaextAutoTimer = null;
      if (!card.parentNode) return;
      retry(card, ctx, true);
    }, delay);
    return true;
  }

  function fillCard(card, payload, ctx) {
    try {
      if (!card || !card.parentNode) return;
      var main = card.querySelector('.ngaext-main');
      var tag = card.querySelector('.ngaext-tag');
      var src = card.querySelector('.ngaext-src');
      var foot = card.querySelector('.ngaext-foot');
      if (!main || !tag || !src) return;

      var old = foot.querySelectorAll('.ngaext-act');
      for (var i = 0; i < old.length; i++) old[i].parentNode.removeChild(old[i]);
      tag.classList.remove('ngaext-dead');
      card.classList.remove('ngaext-expired');

      if (!payload || !payload.ok) {
        var errText = (payload && payload.error) || '未知错误';
        var expired = isExpiredError(errText);
        main.innerHTML = '<div class="ngaext-err"></div>';
        var e = main.querySelector('.ngaext-err');
        var autoRetry = false;
        src.textContent = '';
        if (expired) {
          tag.textContent = '已失效';
          tag.classList.add('ngaext-dead');
          card.classList.add('ngaext-expired');
          if (e) {
            e.textContent = /已失效/.test(errText)
              ? errText
              : '外链已失效（内容不存在、已过期或服务已停止维护）';
          }
          if (ctx && ctx.url) {
            addAction(foot, '打开原链', function () { openUrl(ctx.url); });
          }
          return;
        }
        tag.textContent = '解析失败';
        if (isTransientError(errText)) showServiceNotice(errText);
        if (ctx && ctx.url) {
          card.__ngaextCtx = { url: ctx.url, pws: ctx.pws || [] };
          autoRetry = scheduleAutoRetry(card, ctx, errText);
          addAction(foot, '输入密码', function () { showPasswordInput(card, ctx); });
          addAction(foot, '重新解析', function () { retry(card, ctx); });
          addAction(foot, '打开原链', function () { openUrl(ctx.url); });
        }
        if (e) {
          var attempt = card.__ngaextAutoRetry || 0;
          e.textContent = errText + (autoRetry ? '\n（正在自动重试 ' + attempt + '…）' : '');
        }
        return;
      }

      cancelAutoRetry(card);
      card.__ngaextAutoRetry = 0;
      card.__ngaextCtx = null;

      // 解密成功且使用了密码：记住并联动解锁本帖其他失败卡片
      var hitPw = payload.matchedPassword || (ctx && ctx.manualPw) || '';
      if (hitPw) {
        var tk = threadKey();
        if (tk) rememberPw(tk, hitPw);
        retryAllFailed(hitPw);
      }

      var full = String(payload.text || '');
      if (full.length > TEXT_CAP) full = full.substring(0, TEXT_CAP) + '\n\n…（内容过长，已截断）';
      var fmt = payload.format || 'plaintext';
      var label = payload.label
        ? payload.label
        : (payload.kind === 'henr'
          ? (payload.plain ? '已读取正文' : '已本地解密')
          : (payload.plain ? '已读取正文' : '已本地解密'));
      card.__ngaextMeta = { text: full, domain: payload.domain || '', label: label };
      tag.textContent = label;
      src.textContent = (payload.domain || label) + ' · ' + full.length + ' 字';

      addAction(foot, '复制', function () { copyText(full, tag); });
      if (ctx && ctx.url) addAction(foot, '原链', function () { openUrl(ctx.url); });

      var preview = previewLen();
      if (showFull() || full.length <= preview) {
        main.innerHTML = '';
        if (full.length > preview) {
          var navFull = document.createElement('div');
          navFull.className = 'ngaext-nav';
          var bEndF = document.createElement('button');
          bEndF.type = 'button'; bEndF.textContent = '跳到本卡结尾';
          bEndF.addEventListener('click', function () { if (foot.scrollIntoView) foot.scrollIntoView({ behavior: 'smooth', block: 'end' }); });
          var bNextF = document.createElement('button');
          bNextF.type = 'button'; bNextF.textContent = '下一张卡';
          bNextF.addEventListener('click', function () { scrollToNextCard(card); });
          navFull.appendChild(bEndF);
          navFull.appendChild(bNextF);
          main.appendChild(navFull);
        }
        var fullBody = document.createElement('div');
        fullBody.className = 'ngaext-body';
        renderBodyContent(fullBody, full, fmt);
        main.appendChild(fullBody);
        renderAttachment(main, payload.attachment, payload.attachmentName);
        return;
      }

      main.innerHTML = '<div class="ngaext-nav" style="display:none;">' +
        '<button type="button" data-jump-end>跳到本卡结尾</button>' +
        '<button type="button" data-jump-next>下一张卡</button>' +
        '<button type="button" data-top-collapse>收起正文</button></div>' +
        '<div class="ngaext-wrap"><div class="ngaext-body"></div><div class="ngaext-fade"></div></div>' +
        '<button class="ngaext-more"></button>';
      var nav = main.querySelector('.ngaext-nav');
      var body = main.querySelector('.ngaext-body');
      var fade = main.querySelector('.ngaext-fade');
      var more = main.querySelector('.ngaext-more');
      var expanded = false;
      function paintCollapsed() {
        expanded = false;
        nav.style.display = 'none';
        body.classList.remove('ngaext-md');
        body.textContent = full.substring(0, preview);
        fade.style.display = '';
        more.textContent = '展开全文（共 ' + full.length + ' 字）';
        src.textContent = (payload.domain || label) + ' · ' + full.length + ' 字';
      }
      function paintExpanded() {
        expanded = true;
        nav.style.display = 'flex';
        renderBodyContent(body, full, fmt);
        fade.style.display = 'none';
        more.textContent = '收起正文';
        src.textContent = (payload.domain || label) + ' · 全文 ' + full.length + ' 字';
      }
      main.querySelector('[data-jump-end]').addEventListener('click', function () {
        if (foot.scrollIntoView) foot.scrollIntoView({ behavior: 'smooth', block: 'end' });
      });
      main.querySelector('[data-jump-next]').addEventListener('click', function () {
        scrollToNextCard(card);
      });
      main.querySelector('[data-top-collapse]').addEventListener('click', function () {
        paintCollapsed();
        if (card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      paintCollapsed();
      renderAttachment(main, payload.attachment, payload.attachmentName);
      more.addEventListener('click', function () {
        if (expanded) paintCollapsed();
        else paintExpanded();
      });
    } catch (e) {}
  }

  function copyText(text, tag) {
    function done(ok) {
      var old = tag.textContent;
      tag.textContent = ok ? '已复制' : '复制失败';
      setTimeout(function () { tag.textContent = old; }, 1200);
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
        return;
      }
    } catch (e) {}
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      done(ok);
    } catch (e) { done(false); }
  }

  function openUrl(url) {
    try {
      var a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch (e) {}
  }

  function retry(card, ctx, auto) {
    cancelAutoRetry(card);
    if (!auto) card.__ngaextAutoRetry = 0;
    card.__ngaextCtx = null;
    var main = card.querySelector('.ngaext-main');
    var tag = card.querySelector('.ngaext-tag');
    var foot = card.querySelector('.ngaext-foot');
    var acts = foot.querySelectorAll('.ngaext-act');
    for (var i = 0; i < acts.length; i++) acts[i].parentNode.removeChild(acts[i]);
    main.innerHTML = '<div class="ngaext-load">正在重试…</div>';
    tag.classList.remove('ngaext-dead');
    card.classList.remove('ngaext-expired');
    tag.textContent = '解析中';
    delete cache[ctx.url];
    var cbId = 'cb' + (++seq);
    callbacks[cbId] = { card: card, url: ctx.url, pws: ctx.pws || [], manualPw: ctx.manualPw || '' };
    queue.push({ cbId: cbId, url: ctx.url, pws: ctx.pws || [] });
    pump();
  }

  /* ---------- 调度 ---------- */
  function armTimeout(cbId, cb) {
    cb.timer = setTimeout(function () {
      var c = callbacks[cbId];
      if (!c) return;
      delete callbacks[cbId];
      inflight = Math.max(0, inflight - 1);
      fillCard(c.card, { ok: false, error: '解析超时，请重试' }, c);
      pump();
    }, REQUEST_TIMEOUT);
  }

  function pump() {
    while (inflight < CONCURRENCY && queue.length > 0) {
      var job = queue.shift();
      var cb = callbacks[job.cbId];
      if (!cb) continue;
      inflight++;
      try {
        Platform.request(job.cbId, job.url, job.pws || [], getExtraHosts());
        armTimeout(job.cbId, cb);
      } catch (e) {
        inflight--;
        if (cb) fillCard(cb.card, { ok: false, error: String((e && e.message) || '桥接调用失败') }, cb);
        delete callbacks[job.cbId];
      }
    }
  }

  function onResult(cbId, jsonStr) {
    var cb = callbacks[cbId];
    if (!cb) return;
    delete callbacks[cbId];
    if (cb.timer) clearTimeout(cb.timer);
    inflight = Math.max(0, inflight - 1);
    try {
      var payload = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr;
      if (payload && payload.ok) cache[cb.url] = payload;
      fillCard(cb.card, payload, cb);
    } catch (e) {
      fillCard(cb.card, { ok: false, error: '结果解析失败' }, cb);
    } finally {
      pump();
    }
  }

  /* ---------- 楼层扫描（兼容 App WebView 与网页端 NGA DOM） ---------- */
  function isNestedUnit(node) {
    return !!(node && node.nodeType === 1 && node.classList &&
      (node.classList.contains('commentItem') || node.classList.contains('replyItem') ||
       node.classList.contains('subCommentItem') || node.classList.contains('subFloorItem') ||
       node.classList.contains('comment-item') || node.classList.contains('reply-item') ||
       node.classList.contains('comment') || node.classList.contains('reply') ||
       node.classList.contains('subcomment') || node.classList.contains('subreply')));
  }

  function insideColumn(node) {
    while (node && node !== document.body) {
      if (node.nodeType === 1 && node.classList &&
        (node.classList.contains('columnItem') || node.classList.contains('postbox') || node.classList.contains('postrow'))) {
        return true;
      }
      node = node.parentNode;
    }
    return false;
  }

  function hasNestedUnitAncestor(node) {
    node = node && node.parentNode;
    while (node && node !== document.body) {
      if (isNestedUnit(node)) return true;
      node = node.parentNode;
    }
    return false;
  }

  function collectUnits() {
    var out = [];
    var cols = document.querySelectorAll('.columnItem');
    for (var i = 0; i < cols.length; i++) out.push({ el: cols[i], byItem: true });

    var extra = document.querySelectorAll('.commentItem,.replyItem,.subCommentItem,.subFloorItem,.comment-item,.reply-item,.comment,.reply,.subcomment,.subreply');
    for (var j = 0; j < extra.length; j++) {
      var el = extra[j];
      if (insideColumn(el) || hasNestedUnitAncestor(el)) continue;
      out.push({ el: el, byItem: false });
    }

    if (out.length === 0) {
      var blocks = document.querySelectorAll('.articleBlock');
      for (var k = 0; k < blocks.length; k++) out.push({ el: blocks[k], byItem: false });
    }

    // 桌面/手机网页端 NGA DOM 支持
    if (out.length === 0) {
      var webPosts = document.querySelectorAll('span[id^="postcontent"], div[id^="postcontent"], .postcontent');
      for (var w = 0; w < webPosts.length; w++) out.push({ el: webPosts[w], byItem: false });
    }

    // 自适应兜底：若未来 NGA 改版更换了类名，启发式定位含外链/密文特征的最小块级容器
    if (out.length === 0 && document.body && document.body.querySelectorAll) {
      var cands = document.body.querySelectorAll('div, p, article, section, td, span');
      for (var c = 0; c < cands.length && out.length < 80; c++) {
        var node = cands[c];
        if (!node || !node.tagName || /^(SCRIPT|STYLE|NAV|HEADER|FOOTER)$/i.test(node.tagName)) continue;
        if (insideCard(node) || (node.classList && node.classList.contains('ngaext-card'))) continue;
        var txt = node.textContent || '';
        if (txt.length < 16 || txt.length > 20000) continue;
        if (!/disroot|paste\.to|notes\.henr\.ee|privatebin|paste\.plus|anonpaste|0bin\.ch|0g\.gg|03c\.de|bin\.|rentry\.|pastebin\.|dpaste\.|paste\.rs|paste\.ee|pastes\.io|paste\.debian|bpa\.st|pastecode\.io|paste\.c-net|termbin\.com|hastebin\.com|paste\.centos|佛曰|与佛论禅|熊曰|与熊论道|呋|富强|嗷|呜|\\u[0-9a-f]{4}|&#x?[0-9a-f]+;|[\u200B\u200C]{8}|%[0-9a-fA-F]{2}|[.\-]{3}/i.test(txt)) {
          continue;
        }
        var hasMatchingChild = false;
        var kids = node.children || [];
        for (var ki = 0; ki < kids.length; ki++) {
          var kt = kids[ki].textContent || '';
          if (kt.length >= 16 && /disroot|paste\.to|notes\.henr\.ee|privatebin|paste\.plus|anonpaste|0bin\.ch|0g\.gg|03c\.de|bin\.|rentry\.|pastebin\.|dpaste\.|paste\.rs|paste\.ee|pastes\.io|paste\.debian|bpa\.st|pastecode\.io|paste\.c-net|termbin\.com|hastebin\.com|paste\.centos|佛曰|与佛论禅|熊曰|与熊论道|富强|嗷|呜/i.test(kt)) {
            hasMatchingChild = true;
            break;
          }
        }
        if (!hasMatchingChild) out.push({ el: node, byItem: false });
      }
    }
    return out;
  }

  function scan() {
    try {
      showVersionBanner();
      var units = collectUnits();

      var tkey = threadKey();
      var entry = threadEntry(tkey);
      var stickyPw = entry.sticky;
      var capped = false;

      for (var i = 0; i < units.length; i++) {
        var unit = units[i].el;
        var byItem = units[i].byItem;
        if (unit.getAttribute('data-ngaext')) continue;

        var text = textOf(unit);
        var pwItems = findPasswordsWithPos(text);
        for (var pIdx = 0; pIdx < pwItems.length; pIdx++) {
          var pwVal = pwItems[pIdx].pw;
          rememberPw(tkey, pwVal);
          if (!entry.pws) entry.pws = [];
          if (entry.pws.indexOf(pwVal) < 0) entry.pws.push(pwVal);
        }
        if (pwItems.length > 0 && isStickyPassword(text)) {
          stickyPw = pwItems[0].pw;
          setStickyPw(tkey, stickyPw);
        }

        var links = findLinksDetailed(text);
        var localHits = (useLocalDecode() && typeof LocalDecoders !== 'undefined' && LocalDecoders.scanLocalCiphers)
          ? LocalDecoders.scanLocalCiphers(text) : [];
        if (links.length >= MAX_LINKS_PER_BLOCK) capped = true;
        if (links.length === 0 && localHits.length === 0) { unit.setAttribute('data-ngaext', 'none'); continue; }

        var anchor = byItem ? (unit.querySelector('.articleBlock') || unit) : unit;
        if (!anchor || !anchor.parentNode) continue;
        var made = 0;
        var totalItems = links.length + localHits.length;

        for (var lh = 0; lh < localHits.length; lh++) {
          if (cardCount() >= MAX_CARDS) { capped = true; break; }
          var lCard = makeCard(totalItems > 1 ? ('解码 ' + (lh + 1) + '/' + totalItems) : localHits[lh].label);
          anchor.parentNode.insertBefore(lCard, anchor.nextSibling);
          anchor = lCard;
          made++;
          fillCard(lCard, {
            ok: true,
            local: true,
            label: localHits[lh].label,
            domain: localHits[lh].label,
            text: localHits[lh].text,
            format: 'plaintext'
          }, null);
        }

        for (var k = 0; k < links.length; k++) {
          if (cardCount() >= MAX_CARDS) { capped = true; break; }
          var url = links[k].url;
          var floorPws = floorPasswordsNear(pwItems, links[k].pos);
          if (links[k].gluedPw) {
            if (floorPws.indexOf(links[k].gluedPw) < 0) floorPws.unshift(links[k].gluedPw);
            rememberPw(tkey, links[k].gluedPw);
            if (!entry.pws) entry.pws = [];
            if (entry.pws.indexOf(links[k].gluedPw) < 0) entry.pws.push(links[k].gluedPw);
          }
          var pws = candidatesFor(floorPws, stickyPw, entry.pws);

          var card = makeCard(totalItems > 1 ? ('外链 ' + (k + 1) + '/' + links.length) : '');
          card.setAttribute('data-ngaext-url', url);
          anchor.parentNode.insertBefore(card, anchor.nextSibling);
          anchor = card;
          made++;

          // 同页重复外链（如回复楼层引用楼主外链）：默认折叠为精简提示，避免重复刷出几万字卡片
          var prevCards = document.querySelectorAll ? document.querySelectorAll('.ngaext-card[data-ngaext-url]') : [];
          var dupTarget = null;
          for (var pc = 0; pc < prevCards.length; pc++) {
            if (prevCards[pc] !== card && prevCards[pc].getAttribute('data-ngaext-url') === url) {
              dupTarget = prevCards[pc];
              break;
            }
          }
          if (dupTarget) {
            var dMain = card.querySelector('.ngaext-main');
            var dTag = card.querySelector('.ngaext-tag');
            var dSrc = card.querySelector('.ngaext-src');
            var dFoot = card.querySelector('.ngaext-foot');
            if (dTag) dTag.textContent = '同上已转译';
            if (dSrc) dSrc.textContent = '引用重复外链';
            if (dMain) dMain.textContent = '此链接已在本页上方转译，点击下方按钮可跳转到上方卡片或在此展开。';
            if (dFoot) {
              addAction(dFoot, '跳到上方', (function (tgt) {
                return function () { if (tgt && tgt.scrollIntoView) tgt.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
              })(dupTarget));
              addAction(dFoot, '在此展开', (function (cEl, u, ps) {
                return function () {
                  if (cache[u]) fillCard(cEl, cache[u], { url: u, pws: ps });
                  else retry(cEl, { url: u, pws: ps });
                };
              })(card, url, pws));
            }
            continue;
          }

          var cached = cache[url];
          if (cached) { fillCard(card, cached, { url: url, pws: pws }); continue; }

          var cbId = 'cb' + (++seq);
          callbacks[cbId] = { card: card, url: url, pws: pws };
          queue.push({ cbId: cbId, url: url, pws: pws });
        }
        unit.setAttribute('data-ngaext', made > 0 ? 'pending' : 'skipped');
      }
      if (capped) showCapNotice();
      pump();
    } catch (e) {}
  }

  window.__ngaext = {
    scan: scan,
    onResult: onResult,
    toggleDark: toggleDark,
    _dbg: {
      threadKey: threadKey, entry: threadEntry, cands: candidatesFor,
      pw: findPassword, pws: findPasswordsWithPos, nearPws: floorPasswordsNear,
      links: findLinks, linkItems: findLinksDetailed, cardCount: cardCount, hosts: allHosts,
      expired: isExpiredError
    }
  };
  if (typeof PrivateBin !== 'undefined') window.__ngaext._privatebin = PrivateBin;
  if (typeof LocalDecoders !== 'undefined') window.__ngaext._decoders = LocalDecoders;

  function unitOf(node) {
    var block = null;
    while (node && node !== document.body) {
      if (node.nodeType === 1 && node.classList) {
        if (node.classList.contains('columnItem')) return node;
        if (!block && node.classList.contains('articleBlock')) block = node;
        if (!block && node.classList.contains('postcontent')) block = node;
        if (!block && isNestedUnit(node) && !insideColumn(node)) block = node;
      }
      if (!block && node.nodeType === 1 && node.id && /^postcontent/.test(node.id)) block = node;
      node = node.parentNode;
    }
    return block;
  }

  function insideCard(node) {
    while (node && node !== document.body) {
      if (node.nodeType === 1 && node.classList && node.classList.contains('ngaext-card')) return true;
      node = node.parentNode;
    }
    return false;
  }

  function isCardNode(node) {
    return node && node.nodeType === 1 && node.classList && node.classList.contains('ngaext-card');
  }

  function isMediaNode(node) {
    return node && node.nodeType === 1 &&
      /^(IMG|PICTURE|SOURCE|SVG|CANVAS|VIDEO|AUDIO|IFRAME)$/.test(node.tagName || '');
  }

  function removeCardsFor(unit) {
    if (unit.querySelectorAll) {
      var cards = unit.querySelectorAll('.ngaext-card');
      for (var i = cards.length - 1; i >= 0; i--) {
        cancelAutoRetry(cards[i]);
        if (cards[i].parentNode) cards[i].parentNode.removeChild(cards[i]);
      }
    }
    var n = unit.nextElementSibling;
    while (n && isCardNode(n)) {
      var next = n.nextElementSibling;
      cancelAutoRetry(n);
      n.parentNode.removeChild(n);
      n = next;
    }
  }

  function onMutations(muts) {
    var dirty = [];
    var relevant = false;
    for (var i = 0; i < muts.length; i++) {
      var m = muts[i];
      if (insideCard(m.target)) continue;
      if (m.type === 'childList' && (m.addedNodes.length + m.removedNodes.length) > 0) {
        var onlyCards = true;
        for (var a = 0; a < m.addedNodes.length; a++) {
          var an = m.addedNodes[a];
          if (!isCardNode(an) && !isMediaNode(an)) { onlyCards = false; break; }
        }
        if (onlyCards) {
          for (var r = 0; r < m.removedNodes.length; r++) {
            var rn = m.removedNodes[r];
            if (!isCardNode(rn) && !isMediaNode(rn)) { onlyCards = false; break; }
          }
        }
        if (onlyCards) continue;
      }
      relevant = true;
      var u = unitOf(m.target);
      if (u && dirty.indexOf(u) < 0) dirty.push(u);
    }
    if (!relevant) return;
    for (var k = 0; k < dirty.length; k++) {
      removeCardsFor(dirty[k]);
      dirty[k].removeAttribute('data-ngaext');
    }
    if (mutationTimer) clearTimeout(mutationTimer);
    mutationTimer = setTimeout(function () {
      mutationTimer = null;
      if (!document.hidden) scan();
    }, 350);
  }

  var autoStarted = false;
  function startAuto() {
    if (autoStarted || !document.body) return;
    autoStarted = true;
    try {
      new MutationObserver(onMutations).observe(document.body, { childList: true, subtree: true, characterData: true });
    } catch (e) {}
    setInterval(function () { if (!document.hidden) scan(); }, 8000);
  }

  var _scan = scan;
  scan = function () { startAuto(); _scan(); };
  window.__ngaext.scan = scan;

  scan();
  document.addEventListener('DOMContentLoaded', function () { scan(); });
