import fs from 'node:fs';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { createCipheriv, createHash, pbkdf2Sync, webcrypto } from 'node:crypto';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function b58encode(buf) {
  let n = BigInt('0x' + Buffer.from(buf).toString('hex'));
  let out = '';
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of buf) {
    if (b === 0) out = '1' + out;
    else break;
  }
  return out;
}

function makeElement(tag) {
  const e = {
    tagName: tag || 'DIV',
    nodeType: 1,
    parentNode: null,
    children: [],
    attributes: {},
    style: { setProperty() {} },
    textContent: '',
    innerHTML: '',
    classList: {
      _s: new Set(),
      add(c) { this._s.add(c); },
      remove(c) { this._s.delete(c); },
      toggle(c, on) { if (on === undefined) { this._s.has(c) ? this._s.delete(c) : this._s.add(c); } else if (on) this._s.add(c); else this._s.delete(c); },
      contains(c) { return this._s.has(c); }
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    cloneNode() { return this; },
    addEventListener() {},
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
    insertBefore(c, ref) { c.parentNode = this; this.children.splice(Math.max(0, this.children.indexOf(ref)), 0, c); return c; },
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; },
    getAttribute(k) { return this.attributes[k] == null ? null : this.attributes[k]; },
    setAttribute(k, v) { this.attributes[k] = String(v); },
    removeAttribute(k) { delete this.attributes[k]; },
    closest() { return null; },
    focus() {},
    click() {}
  };
  return e;
}

function loadPlugin(file, options = {}) {
  const title = makeElement('DIV');
  title.textContent = options.title || '测试帖子标题';
  const column = options.column ? makeElement('DIV') : null;
  if (column) column.classList.add('columnItem');
  const doc = {
    documentElement: makeElement('HTML'),
    head: makeElement('HEAD'),
    body: makeElement('BODY'),
    title: '',
    createElement: makeElement,
    getElementById() { return null; },
    querySelector(sel) {
      if (sel.indexOf('articleTitle') >= 0 || sel.indexOf('titleBlock') >= 0 || sel === '.title') return title;
      if (sel === '.columnItem') return column;
      return null;
    },
    querySelectorAll() { return []; },
    addEventListener() {}
  };
  const store = new Map();
  const win = {
    NgaExtBridge: undefined,
    localStorage: {
      getItem(k) { return store.has(k) ? store.get(k) : null; },
      setItem(k, v) { store.set(k, String(v)); },
      removeItem(k) { store.delete(k); }
    },
    location: { href: options.href || 'https://bbs.nga.cn/misc.php' },
    document: doc
  };
  win.window = win;
  globalThis.window = win;
  globalThis.document = doc;
  globalThis.localStorage = win.localStorage;
  globalThis.location = win.location;
  globalThis.MutationObserver = class { constructor(cb) { this.cb = cb; } observe() {} };
  globalThis.setInterval = () => 0;
  globalThis.setTimeout = () => 0;
  globalThis.clearTimeout = () => {};
  globalThis.TextEncoder = TextEncoder;
  globalThis.TextDecoder = TextDecoder;
  globalThis.Blob = Blob;
  globalThis.Response = Response;
  globalThis.DecompressionStream = options.noDecompressionStream ? undefined : DecompressionStream;
  globalThis.atob = atob;
  globalThis.btoa = btoa;
  globalThis.URL = URL;

  vm.runInThisContext(fs.readFileSync(file, 'utf8'), { filename: file });
  return win.__ngaext;
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function testDetection(plugin, label) {
  const links = [];
  for (let i = 0; i < 50; i++) {
    const id = (i + 1).toString(16).padStart(16, '0');
    let key = '';
    for (let j = 0; j < 44; j++) key += B58[(i * 7 + j * 13) % 58];
    links.push('https://bin.disroot.org/?' + id + '#' + key);
  }
  links.push('https://paste.to/?0123456789abcdef#' + '1'.repeat(44));
  links.push('https://privatebin.net/?0123456789abcde0#' + '2'.repeat(44));
  // 全角混淆域名
  links.push('ｈｔｔｐｓ：／／ｂｉｎ．ｄｉｓｒｏｏｔ．ｏｒｇ／？abcdef0123456789#' + '3'.repeat(44));
  // v1 Base64 含 +/=
  links.push('https://bin.disroot.org/?1122334455667788#AbCd+EfG/HiJk=LmNoPqRsTuVwXyZ0123456789+==');
  // PrivateBin 阅后即焚链接：#- 前缀
  const burnKey = 'watTcvH6BHy672wQYfkmPMwfeiFVTWfSiR8brXGqE6j';
  links.push('https://bin.disroot.org/?a1b2c3d4e5f60718#-' + burnKey);
  // notes.henr.ee 新外链（无协议、带协议、紧邻日期边界）
  links.push('notes.henr.ee/untitled-t3j9wn');
  links.push('https://notes.henr.ee/8rjort');
  links.push('notes.henr.ee/untitled-4qcbwd11-20');
  // 宽松规则：自定义 slug、短 ID、非 16 位 PrivateBin ID 也能识别
  links.push('notes.henr.ee/custom-long-slug_2026');
  links.push('notes.henr.ee/abcd');
  links.push('https://bin.disroot.org/?deadbeef#' + '8'.repeat(44));
  links.push('notes.henr.ee/paste');
  // NGA 楼层里隐藏外链后紧跟日期，不能把日期吃进密钥
  const dirtyKey1 = '5Ldu9wEiNxN3XLrRtf3XWxkgAXohozK6LRtV3bofbhiD';
  const dirtyKey2 = 'Dhjs9iugUumM1ZbbGMzcLvp9b8z22WTRXxJR8wiTgiSB';
  links.push('https://bin.disroot.org/?69cb70ebc95f4e44#' + dirtyKey1 + '2025-11-29');
  links.push('https://bin.disroot.org/?f93a891e433b23e1#' + dirtyKey2 + '2025-12-1');
  // 社区防爬：链接中间插入“删”字
  links.push('https://bin.disroot.org/删?37a782dcf97e1c47#PBJHv71kCd2KXgx6dGMamigsV9Lx7SEwA9bgEEpDK8M');
  links.push('https://bin.disroot.org/?4eb29删fea528a1c25#G6PeVMkYRWZHafFjCG3T7HsEcV4f8vvPr2Zy8wkjGvt6密码mouko');

  const out = plugin._dbg.links(links.join(' '));
  assert(out.length === 65, label + ': expected 65 links, got ' + out.length);
  assert(out.includes('https://bin.disroot.org/?37a782dcf97e1c47#PBJHv71kCd2KXgx6dGMamigsV9Lx7SEwA9bgEEpDK8M'),
    label + ': inserted 删 before ? not handled');
  assert(out.includes('https://bin.disroot.org/?4eb29fea528a1c25#G6PeVMkYRWZHafFjCG3T7HsEcV4f8vvPr2Zy8wkjGvt6'),
    label + ': inserted 删 inside id not handled');
  assert(out.includes('https://bin.disroot.org/?69cb70ebc95f4e44#' + dirtyKey1),
    label + ': date suffix not stripped from key1');
  assert(out.includes('https://bin.disroot.org/?f93a891e433b23e1#' + dirtyKey2),
    label + ': date suffix not stripped from key2');
  assert(out.some((u) => u.includes('?a1b2c3d4e5f60718#' + burnKey)),
    label + ': burn-after-reading #- prefix was not stripped');
  assert(out.includes('https://notes.henr.ee/untitled-t3j9wn'), label + ': henr note without scheme missing');
  assert(out.includes('https://notes.henr.ee/8rjort'), label + ': henr note with scheme missing');
  assert(out.includes('https://notes.henr.ee/untitled-4qcbwd'), label + ': henr note trailing date not trimmed');
  assert(out.includes('https://notes.henr.ee/custom-long-slug_2026'), label + ': henr custom slug missing');
  assert(out.includes('https://notes.henr.ee/abcd'), label + ': henr short id missing');
  assert(!out.some((u) => u.includes('notes.henr.ee/paste')), label + ': reserved paste route should be ignored');
  assert(out.includes('https://bin.disroot.org/?deadbeef#' + '8'.repeat(44)), label + ': short hex id missing');
  assert(!out.some((u) => u.includes('4qcbwd11-20')), label + ': henr note id swallowed trailing date');
  assert(plugin._dbg.expired('外链已失效（笔记不存在或已被删除）'), label + ': expired detection failed');
  assert(!plugin._dbg.expired('HTTP 502'), label + ': transient 502 marked expired');
  const hosts = new Set(out.map((u) => new URL(u).host));
  assert(hosts.has('bin.disroot.org'), label + ': disroot host missing');
  assert(hosts.has('paste.to'), label + ': paste.to host missing');
  assert(hosts.has('privatebin.net'), label + ': privatebin.net host missing');
  assert(out.some((u) => u.includes('AbCd+EfG/HiJk=')), label + ': v1 base64 key corrupted');

  assert(plugin._dbg.pw('密码: abc12345') === 'abc12345', label + ': basic password detection failed');
  assert(plugin._dbg.pw('密码mouko先发这么多') === 'mouko', label + ': glued ASCII password failed');
  assert(plugin._dbg.pw('提取码：「龙猫」') === '龙猫', label + ': chinese quoted password failed');
  assert(plugin._dbg.pw('密码mouko2024-7-1') === 'mouko', label + ': floor date glued to password not stripped');
  assert(plugin._dbg.pw('pass：flash2025-10-11') === 'flash', label + ': labeled password with glued date failed');
  assert(plugin._dbg.pw('密码：102511省流：有大量R-18内容，被迫使用外链') === '102511',
    label + ': commentary glued after numeric password not stripped');
  assert(plugin._dbg.pw('pass:glass…我服了，以为是小偷') === 'glass',
    label + ': punctuation commentary glued after password not stripped');
  assert(plugin._dbg.pw('密码统一为inference') === 'inference',
    label + ': sticky phrase 密码统一为xxx failed');
  assert(plugin._dbg.pw('密码：beifang06-30') === 'beifang', label + ': short date glued to password not stripped');

  // 50 帖实测变体：插密/码、域名点后空格、密钥后紧贴密码、密码标签前紧贴密钥
  const realKey1 = '6VJGqrB2HpUWxNpdz7ocJgxf15HmE4VWdUrCgzoDoS4m';
  const realKey2 = 'H2FDa7DQd6znJUsfB5sDa64zY3WYApygqnB4NtTbKG7A';
  const realKey3 = 'Cv1JM4j7dirT6fJi5SYCs3229dfu83XjzfAT59LHckLN';
  const realText = [
    '后记外链 没bin.disroot.org/?密4681b4ea28e237b8#码-344KonhdnhQ91gwpVLpMju9veaejpwXj1NRB6dPYHU9Z',
    'bin. disroot. org/?5ccaaf683048bd73#' + realKey1 + '114514   网页文本',
    'ht删tps://bin.disroot.org/?6d4875fbac42fd88#33n9pfmi7Y41412X4WbpUuWnq7删oRFFNLStvuJayhkaDh 密码：beifang06-30',
    'bin.disro ot.org/?e5e10 f70093f6b1f#D PhNYQ Zfg9hXoMA8PSDzgJ3KF3g CMWZNKCSLwMEqRzfK密码：grass2025-10-15',
    'https://bin.disroot.org/?b40755928bac7f2f#H2FDa7DQd6znJUsfB5sDa64zY3WYApygqnB4NtTbKG7Apass:glass…我服了',
    'https://bin.disroot.org/?9603b801c3fbf2d3#' + realKey3 + '密码统一为inference',
    'https://bin.disroot.org/?e685b63c17b301d5#Au4na6pEALs3USewVAvLx8rhxvYuUNuLPr39Fha3Up1H密码：102511省流：有大量R-18内容'
  ].join('\n');
  const realItems = plugin._dbg.linkItems(realText);
  const realUrls = realItems.map((x) => x.url);
  assert(realUrls.includes('https://bin.disroot.org/?4681b4ea28e237b8#344KonhdnhQ91gwpVLpMju9veaejpwXj1NRB6dPYHU9Z'),
    label + ': inserted 密/码 around id/key not handled');
  assert(realUrls.includes('https://bin.disroot.org/?5ccaaf683048bd73#' + realKey1),
    label + ': spaced host + glued trailing password key not trimmed');
  const glued114514 = realItems.find((x) => x.url.includes('5ccaaf683048bd73'));
  assert(glued114514 && glued114514.gluedPw === '114514',
    label + ': password glued after key not captured: ' + JSON.stringify(glued114514));
  assert(realUrls.includes('https://bin.disroot.org/?6d4875fbac42fd88#33n9pfmi7Y41412X4WbpUuWnq7oRFFNLStvuJayhkaDh'),
    label + ': ht删tps/key 删 variant failed');
  assert(realUrls.includes('https://bin.disroot.org/?e5e10f70093f6b1f#DPhNYQZfg9hXoMA8PSDzgJ3KF3gCMWZNKCSLwMEqRzfK'),
    label + ': spaced host/id/key variant failed');
  assert(realUrls.includes('https://bin.disroot.org/?9603b801c3fbf2d3#' + realKey3),
    label + ': key followed immediately by 密码统一为 text not trimmed');
  const realPws = plugin._dbg.pws(realText).map((x) => x.pw);
  ['beifang', 'grass', 'glass', 'inference', '102511'].forEach((p) => {
    assert(realPws.includes(p), label + ': real post password missing ' + p + ' in ' + JSON.stringify(realPws));
  });

  // 单楼多密码就近匹配
  const text = '第一段 提取码: first11 后面还有很多字凑数凑数凑数凑数 第二段 密码: second22';
  const pwItems = plugin._dbg.pws(text);
  const near1 = plugin._dbg.nearPws(pwItems, text.indexOf('第一段') + 20);
  const near2 = plugin._dbg.nearPws(pwItems, text.indexOf('第二段') + 20);
  assert(near1[0] === 'first11', label + ': proximity near1 failed: ' + near1[0]);
  assert(near2[0] === 'second22', label + ': proximity near2 failed: ' + near2[0]);
}

async function makeV2Paste(pw = '') {
  const key = webcrypto.getRandomValues(new Uint8Array(32));
  const salt = webcrypto.getRandomValues(new Uint8Array(12));
  const iv = webcrypto.getRandomValues(new Uint8Array(16));
  const iterations = 1000;
  const aadArr = [[Buffer.from(iv).toString('base64'), Buffer.from(salt).toString('base64'), iterations, 256, 128, 'aes', 'gcm', 'zlib'], 'markdown', 0, 0];
  const aadText = JSON.stringify(aadArr);
  const pwBytes = Buffer.from(pw, 'utf8');
  const secret = Buffer.concat([Buffer.from(key), pwBytes]);
  const derived = pbkdf2Sync(secret, salt, iterations, 32, 'sha256');
  const plain = zlib.deflateRawSync(Buffer.from(JSON.stringify({
    paste: '# Hello\nPrivateBin v2',
    attachment: 'data:image/png;base64,AAAA',
    attachment_name: 'pic.png'
  }), 'utf8'));
  const cipher = createCipheriv('aes-256-gcm', derived, iv);
  cipher.setAAD(Buffer.from(aadText, 'utf8'));
  const ct = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  return {
    json: JSON.stringify({ ct: ct.toString('base64'), adata: aadArr, meta: { created: 0 } }),
    url: 'https://paste.to/?0123456789abcdef#' + b58encode(key)
  };
}

function makeV1Paste(pw = '') {
  const frag = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');
  const salt = webcrypto.getRandomValues(new Uint8Array(8));
  const iv = webcrypto.getRandomValues(new Uint8Array(16));
  const iter = 500;
  const pwSha = pw ? createHash('sha256').update(pw).digest('hex') : '';
  const key = pbkdf2Sync(Buffer.from(frag + pwSha, 'utf8'), salt, iter, 32, 'sha256');
  const plain = zlib.deflateRawSync(Buffer.from(JSON.stringify({ paste: 'Hello PrivateBin v1 SJCL' }), 'utf8'));
  let L = 2;
  while (L < 4 && (plain.length >>> (8 * L)) > 0) L++;
  if (L < 15 - iv.length) L = 15 - iv.length;
  const nonce = iv.slice(0, 15 - L);
  const cipher = createCipheriv('aes-256-ccm', key, nonce, { authTagLength: 8 });
  const ct = Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
  const inner = JSON.stringify({
    iv: Buffer.from(iv).toString('base64'),
    v: 1, iter, ks: 256, ts: 64, mode: 'ccm', adata: '', cipher: 'aes',
    salt: Buffer.from(salt).toString('base64'),
    ct: ct.toString('base64')
  });
  return {
    json: JSON.stringify({ data: inner }),
    url: 'https://bin.disroot.org/?1122334455667788#' + frag
  };
}

async function main() {
  const android = loadPlugin('ngaext/app/src/main/assets/ngaext.js');
  testDetection(android, 'android');
  assert(android._dbg.threadKey().indexOf('测试帖子标题') >= 0, 'android: stable title thread key failed');
  assert(!globalThis.document.documentElement.classList.contains('ngaext-night'),
    'android: default theme should be light');

  const tidPlugin = loadPlugin('userscript/ngaext.user.js', { href: 'https://bbs.nga.cn/read.php?tid=41234567&page=2' });
  testDetection(tidPlugin, 'userscript');
  assert(tidPlugin._dbg.threadKey() === 'tid:41234567', 'userscript: tid isolation failed');

  const ios = loadPlugin('ios-tweak/ngaext.js', { noDecompressionStream: true });
  testDetection(ios, 'ios');

  const v2 = await makeV2Paste('pw-99');
  const out2 = await ios._privatebin.decrypt(v2.json, v2.url, ['wrong', 'pw-99']);
  assert(out2 && out2.ok && out2.text === '# Hello\nPrivateBin v2', 'v2 decrypt failed');
  assert(out2.format === 'markdown', 'v2 format missing');
  assert(out2.attachmentName === 'pic.png', 'v2 attachmentName missing');
  assert(out2.matchedPassword === 'pw-99', 'v2 matchedPassword missing');
  const outBurn = await ios._privatebin.decrypt(v2.json, v2.url.replace('#', '#-'), ['pw-99']);
  assert(outBurn && outBurn.ok && outBurn.text === '# Hello\nPrivateBin v2',
    'v2 burn-after-reading #- URL decrypt failed');

  const noteJson = JSON.stringify({title: 'Untitled', content: '# 标题\n正文', encryptionMethod: null});
  const outNote = await ios._privatebin.decryptNote(noteJson, 'https://notes.henr.ee/untitled-t3j9wn', []);
  assert(outNote && outNote.ok && outNote.text === '# 标题\n正文' && outNote.kind === 'henr',
    'henr unencrypted note failed');
  const noteKey = webcrypto.getRandomValues(new Uint8Array(32));
  const noteKeyB64 = Buffer.from(noteKey).toString('base64');
  const noteIv = webcrypto.getRandomValues(new Uint8Array(12));
  const noteCipher = createCipheriv('aes-256-gcm', noteKey, noteIv);
  const noteCt = Buffer.concat([noteCipher.update('# 加密笔记', 'utf8'), noteCipher.final(), noteCipher.getAuthTag()]);
  const noteBlob = Buffer.concat([noteIv, noteCt]).toString('base64');
  const outEncNote = await ios._privatebin.decryptNote(
    JSON.stringify({title: 'x', content: noteBlob, encryptionMethod: 'key'}),
    'https://notes.henr.ee/abcdef', [noteKeyB64]);
  assert(outEncNote && outEncNote.ok && outEncNote.text === '# 加密笔记'
      && outEncNote.matchedPassword === noteKeyB64, 'henr key-encrypted note failed');
  assert(ios._privatebin.isNoteUrl('https://notes.henr.ee/8rjort'), 'henr isNoteUrl failed');
  assert(ios._privatebin.noteApiUrl('https://notes.henr.ee/8rjort') === 'https://notes.henr.ee/api/fetch/8rjort',
    'henr noteApiUrl failed');

  const v1 = makeV1Paste('v1secret');
  const out1 = await ios._privatebin.decrypt(v1.json, v1.url, ['v1secret']);
  assert(out1 && out1.ok && out1.text === 'Hello PrivateBin v1 SJCL', 'v1 SJCL CCM decrypt failed');
  assert(out1.matchedPassword === 'v1secret', 'v1 matchedPassword missing');

  // 新纯文本粘贴板外链识别 & 新增公共 PrivateBin 节点
  const plainOut = android._dbg.links(
    '看这里 https://rentry.co/demo-slug 和 pastebin.com/AbCd1234 还有 dpaste.org/xyz99、dpaste.com/XYZ99、paste.rs/ab12、paste.ee/p/pqrs1 ' +
    '以及 pastes.io/abc123、paste.debian.net/123456、bpa.st/XYZ12、pastecode.io/s/abc12、paste.c-net.org/Demo1、termbin.com/abcd、hastebin.com/hello123、paste.centos.org/view/abcdef ' +
    '私密节点 https://paste.plus/?0123456789abcdef#' + '4'.repeat(44) + ' 和 https://anonpaste.org/?fedcba9876543210#' + '5'.repeat(44)
  );
  assert(plainOut.includes('https://rentry.co/demo-slug'), 'rentry.co missing');
  assert(plainOut.includes('https://pastebin.com/AbCd1234'), 'pastebin.com missing');
  assert(plainOut.includes('https://dpaste.org/xyz99'), 'dpaste.org missing');
  assert(plainOut.includes('https://dpaste.com/XYZ99'), 'dpaste.com missing');
  assert(plainOut.includes('https://paste.rs/ab12'), 'paste.rs missing');
  assert(plainOut.includes('https://paste.ee/p/pqrs1'), 'paste.ee missing');
  assert(plainOut.includes('https://pastes.io/abc123'), 'pastes.io missing');
  assert(plainOut.includes('https://paste.debian.net/123456'), 'paste.debian.net missing');
  assert(plainOut.includes('https://bpa.st/XYZ12'), 'bpa.st missing');
  assert(plainOut.includes('https://paste.c-net.org/Demo1'), 'paste.c-net.org missing');
  assert(plainOut.includes('https://termbin.com/abcd'), 'termbin.com missing');
  assert(plainOut.includes('https://hastebin.com/hello123'), 'hastebin.com missing');
  assert(plainOut.includes('https://paste.centos.org/view/abcdef'), 'paste.centos.org missing');
  assert(plainOut.some((u) => u.startsWith('https://paste.plus/?0123456789abcdef#')), 'paste.plus missing');
  assert(plainOut.some((u) => u.startsWith('https://anonpaste.org/?fedcba9876543210#')), 'anonpaste.org missing');

  // 本地特殊密文解码测试（兽音、自定义文言4字、核心价值观、Base64、摩斯、URL、Hex、零宽、ROT13）
  function encodeRoar(str, dict) {
    let hex = '';
    for (let i = 0; i < str.length; i++) hex += str.charCodeAt(i).toString(16).padStart(4, '0');
    let out = dict[3] + dict[1] + dict[0];
    for (let i = 0; i < hex.length; i++) {
      const k = (parseInt(hex[i], 16) + (i % 16)) % 16;
      out += dict[k >> 2] + dict[k & 3];
    }
    return out + dict[2];
  }
  const dec = android._decoders;
  const beast = encodeRoar('测试兽音', ['嗷', '呜', '啊', '~']);
  const bHit = dec.decodeRoarSegment(beast);
  assert(bHit && bHit.text === '测试兽音', 'roar beast decode failed: ' + JSON.stringify(bHit));

  const classical = encodeRoar('文言测试', ['之', '乎', '者', '也']);
  const cHit = dec.decodeRoarSegment(classical);
  assert(cHit && cHit.text === '文言测试', '4-char classical decode failed: ' + JSON.stringify(cHit));

  // 回归：枯树洞“泥泞与稻妻”中连续“哈哈哈哈……”不应被误判为 4 字变体密文
  const laughFp = '哈哈哈哈哈哈哈哈哈哈哈哈哈哈哈哈哈哈！！！！！！\n哈哈哈哈哈哈！\n哈哈哈哈哈。\n到最后，我们都陷进泥潭当中了……';
  const laughHits = dec.scanLocalCiphers(laughFp);
  assert(laughHits.length === 0, 'false positive on laugh spam: ' + JSON.stringify(laughHits));

  // 兽音多变种测试：全角波浪号、多行换行、顺序头尾、无位移偏移、无头尾已知字典、手动 24 排列穷举
  function encodeRoarVariant(str, dict, opts) {
    let hex = '';
    for (let i = 0; i < str.length; i++) hex += str.charCodeAt(i).toString(16).padStart(4, '0');
    let body = '';
    for (let i = 0; i < hex.length; i++) {
      const k = opts && opts.noOffset ? parseInt(hex[i], 16) : (parseInt(hex[i], 16) + (i % 16)) % 16;
      body += dict[k >> 2] + dict[k & 3];
    }
    if (opts && opts.headerless) return body;
    if (opts && opts.seqHeader) return dict[0] + dict[1] + dict[2] + body + dict[3];
    return dict[3] + dict[1] + dict[0] + body + dict[2];
  }
  const beastFull = beast.replace(/~/g, '～');
  assert(dec.scanLocalCiphers(beastFull).some((h) => h.text === '测试兽音'), 'fullwidth tilde beast failed');

  const beastWrap = beast.slice(0, 10) + '\n' + beast.slice(10, 22) + '\n' + beast.slice(22);
  assert(dec.scanLocalCiphers(beastWrap).some((h) => h.text === '测试兽音'), 'multiline beast failed');

  const beastNoOff = encodeRoarVariant('测试无位移', ['嗷', '呜', '啊', '~'], { noOffset: true });
  assert(dec.scanLocalCiphers(beastNoOff).some((h) => h.text === '测试无位移'), 'no-offset beast failed');

  const beastSeq = encodeRoarVariant('喵呜顺序头尾', ['喵', '呜', '啊', '~'], { seqHeader: true });
  assert(dec.scanLocalCiphers(beastSeq).some((h) => h.text === '喵呜顺序头尾'), 'seq-header beast failed');

  const beastNoHead = encodeRoarVariant('无头尾兽音', ['嗷', '呜', '啊', '~'], { headerless: true });
  assert(dec.scanLocalCiphers(beastNoHead).some((h) => h.text === '无头尾兽音'), 'headerless beast failed');

  const meowNoHead = encodeRoarVariant('喵语无头尾', ['喵', '呜', '啊', '~'], { headerless: true });
  assert(dec.scanLocalCiphers(meowNoHead).some((h) => h.text === '喵语无头尾'), 'headerless meow failed');

  // 任意乱序自定义 4 字（手动解码穷举 24 排列）
  const customNoHead = encodeRoarVariant('穷举乱序测试', ['甲', '乙', '丙', '丁'], { headerless: true });
  const permHit = dec.decodeManual(customNoHead);
  assert(permHit && permHit.text === '穷举乱序测试', '24-perm manual beast decode failed: ' + JSON.stringify(permHit));

  const cvWords = '富强民主文明和谐自由平等公正法治爱国敬业诚信友善';
  const cvHex = Buffer.from('你好世界', 'utf8').toString('hex');
  let cvDuo = [];
  for (const ch of cvHex) {
    const n = parseInt(ch, 16);
    if (n < 10) cvDuo.push(n);
    else cvDuo.push(10, n - 10);
  }
  const cvCipher = cvDuo.map((d) => cvWords.slice(d * 2, d * 2 + 2)).join('');
  const cvHit = dec.decodeCoreValues(cvCipher);
  assert(cvHit && cvHit.text === '你好世界', 'core-values decode failed: ' + JSON.stringify(cvHit));

  const b64Str = Buffer.from('这是一段Base64隐藏正文', 'utf8').toString('base64');
  const b64Hits = dec.scanLocalCiphers('密文：' + b64Str);
  assert(b64Hits.some((h) => h.text === '这是一段Base64隐藏正文'), 'base64 auto decode failed');

  const mHits = dec.decodeMorse('.... . .-.. .-.. --- / .-- --- .-. .-.. -..');
  assert(mHits.some((h) => h.text === 'HELLO WORLD'), 'morse decode failed');

  const urlHits = dec.scanLocalCiphers('内容 ' + encodeURIComponent('测试URL解码'));
  assert(urlHits.some((h) => h.text === '测试URL解码'), 'url decode failed');

  const hexHits = dec.scanLocalCiphers('十六进制 ' + Buffer.from('测试Hex解码', 'utf8').toString('hex'));
  assert(hexHits.some((h) => h.text === '测试Hex解码'), 'hex decode failed');

  const zwSecret = Buffer.from('隐藏内容', 'utf8');
  let zw = '';
  for (const b of zwSecret) {
    const bits = b.toString(2).padStart(8, '0');
    for (const bit of bits) zw += bit === '0' ? '\u200B' : '\u200C';
  }
  const zwHits = dec.scanLocalCiphers('表层文字' + zw + '结束');
  assert(zwHits.some((h) => h.text === '隐藏内容'), 'zero-width decode failed');

  const r13 = dec.decodeManual('uryyb jbeyq');
  assert(r13 && r13.text === 'hello world', 'rot13 manual decode failed');

  // 佛曰 / 与佛论禅真实样本（来自 playGitboy/YuFoLunChan）
  const foSample = '佛曰：奢他奢所諳訶滅呐老至皤婆悉罰蒙怯諸侄遠諳知奢藐呐滅哆滅缽佛蘇諸薩大諳藐阿不有奢豆槃罰數怯室喝怯藝呐怖彌怯佛世滅怯耨冥無涅心佛無曰摩怖逝度無集呐耨羅輸罰帝奢朋冥究盧諸般參耨朋究寫瑟梵道梵遠勝涅皤婆怯醯者迦智奢遮缽姪俱朋世皤無舍寫呼悉迦集諳亦等冥若冥般心娑哆道冥倒俱故迦諳遮槃那';
  const foHits = dec.scanLocalCiphers(foSample);
  assert(foHits.length === 1 && foHits[0].label.includes('佛曰') && foHits[0].text.length > 5,
    'foYue real sample decode failed: ' + JSON.stringify(foHits));
  // 无前缀纯佛曰密文也应自动识别
  const foNoPrefix = dec.scanLocalCiphers(foSample.replace(/^佛曰：/, ''));
  assert(foNoPrefix.length === 1 && foNoPrefix[0].text === foHits[0].text,
    'foYue no-prefix decode failed: ' + JSON.stringify(foNoPrefix));

  // 熊曰 / 与熊论道（来自 SheepChef/Abracadabra Issue #123 真实样本）
  const xiongSample = '熊曰：呋食食很捕既嗡嗄嗥呱哞家嘿呦嗚咬很冬怎常發誘和更嚄喜沒性果嚁冬唬很擊覺咬喜溫擊發呦襲既哈噔非嗚山人訴你盜誘告既噔囑吖囑非歡蜜洞現象既果偶怎嗒和堅常嗄我偶嗥氏';
  const xiongHits = dec.scanLocalCiphers(xiongSample);
  assert(xiongHits.some((h) => h.text === 'magnet:?xt=urn:btih:00722F040871F58F011A38EA42FC206B494C1CF1'),
    'xiongYue real sample decode failed: ' + JSON.stringify(xiongHits));

  // Unicode 转义 & HTML 实体
  const uniHits = dec.scanLocalCiphers('正文 \\u6d4b\\u8bd5\\u89e3\\u7801');
  assert(uniHits.some((h) => h.text === '测试解码'), 'unicode escape decode failed: ' + JSON.stringify(uniHits));
  const entHits = dec.scanLocalCiphers('实体 &#27979;&#35797;&#x89e3;&#x7801;');
  assert(entHits.some((h) => h.text === '测试解码'), 'html entity decode failed: ' + JSON.stringify(entHits));

  // Base32 (RFC 4648)
  function b32Encode(buf) {
    const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = 0, val = 0, out = '';
    for (const byte of buf) {
      val = (val << 8) | byte;
      bits += 8;
      while (bits >= 5) { bits -= 5; out += alpha[(val >>> bits) & 31]; }
    }
    if (bits > 0) out += alpha[(val << (5 - bits)) & 31];
    while (out.length % 8) out += '=';
    return out;
  }
  const b32Sample = b32Encode(Buffer.from('测试Base32中文解码', 'utf8'));
  const b32Hits = dec.scanLocalCiphers('Base32: ' + b32Sample);
  assert(b32Hits.some((h) => h.text === '测试Base32中文解码'), 'base32 decode failed: ' + JSON.stringify(b32Hits));

  // 凯撒移位探测（自动识别出 https://）
  const shifted = dec.caesarShift('https://notes.henr.ee/test', 23);
  const caesarHit = dec.decodeManual(shifted);
  assert(caesarHit && caesarHit.text === 'https://notes.henr.ee/test',
    'caesar manual decode failed: ' + JSON.stringify(caesarHit));

  console.log('js_core: OK (android/ios/userscript, v1+v2, plain pastes, all local decoders incl. 佛曰/熊曰/Unicode/Base32/Caesar, pure-JS inflate)');
}

main().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
