// ==UserScript==
// @name         NGA 网页文本转译 (disroot / PrivateBin)
// @namespace    https://github.com/heart06215/nga_disroot_plugin
// @version      0.2.0
// @description  把 NGA 帖子里的 disroot / paste.to / PrivateBin 外链在本地解密并直接显示在楼层下方（支持 v1/v2、Markdown、永久缓存）
// @author       NGAExt
// @match        *://bbs.nga.cn/read.php*
// @match        *://bbs.nga.cn/thread.php*
// @match        *://nga.178.com/read.php*
// @match        *://nga.178.com/thread.php*
// @match        *://ngabbs.com/read.php*
// @match        *://ngabbs.com/thread.php*
// @match        *://g.nga.cn/read.php*
// @match        *://g.nga.cn/thread.php*
// @grant        GM_xmlhttpRequest
// @connect      *
// @updateURL    https://raw.githubusercontent.com/heart06215/nga_disroot_plugin/main/userscript/ngaext.user.js
// @downloadURL  https://raw.githubusercontent.com/heart06215/nga_disroot_plugin/main/userscript/ngaext.user.js
// @run-at       document-end
// @license      GPL-3.0
// ==/UserScript==

(function () {
  /* ---------- PrivateBin v2 / v1 解密器（WebCrypto + AES-CCM + RFC1951） ---------- */
  var PrivateBin = (function () {
    var B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    var MAX_INFLATE_BYTES = 10 * 1024 * 1024;

    function b64(s) {
      var clean = String(s || '').replace(/[\r\n\s]/g, '').replace(/-/g, '+').replace(/_/g, '/');
      while (clean.length % 4) clean += '=';
      var bin = atob(clean);
      var out = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }

    function b58(s) {
      var n = 0n, base = 58n;
      for (var i = 0; i < s.length; i++) {
        var d = B58.indexOf(s.charAt(i));
        if (d < 0) throw new Error('非法 base58');
        n = n * base + BigInt(d);
      }
      var hex = n.toString(16);
      if (hex.length % 2) hex = '0' + hex;
      var mag = (hex === '00' || hex === '0')
        ? new Uint8Array(0)
        : new Uint8Array(hex.match(/../g).map(function (h) { return parseInt(h, 16); }));
      var zeros = 0;
      while (zeros < s.length && s.charAt(zeros) === '1') zeros++;
      var out = new Uint8Array(zeros + mag.length);
      out.set(mag, zeros);
      return out;
    }

    function pad32(b) {
      if (b.length === 32) return b;
      if (b.length > 32) return null;
      var o = new Uint8Array(32);
      o.set(b, 32 - b.length);
      return o;
    }

    function keyLengths(frag) {
      var out = [], cands = [44, 43, 45, 46];
      for (var i = 0; i < cands.length; i++) {
        var l = cands[i];
        if (l > frag.length) continue;
        try { if (b58(frag.slice(0, l)).length === 32) out.push(l); } catch (e) {}
      }
      if (!out.length) { out = [Math.min(46, frag.length), 44, 43, 45]; }
      return out;
    }

    function extractArray(s, start) {
      if (start < 0 || s.charAt(start) !== '[') return null;
      var depth = 0, inStr = false, esc = false;
      for (var i = start; i < s.length; i++) {
        var c = s.charAt(i);
        if (inStr) {
          if (esc) esc = false;
          else if (c === '\\') esc = true;
          else if (c === '"') inStr = false;
        } else {
          if (c === '"') inStr = true;
          else if (c === '[') depth++;
          else if (c === ']') { depth--; if (depth === 0) return s.substring(start, i + 1); }
        }
      }
      return null;
    }

    function unescapeSlash(s) { return s.replace(/\\\//g, '/'); }

    /* ---------- 纯 JS raw-deflate 解压兜底（兼容无 DecompressionStream 环境） ---------- */
    var inflateJs = (function () {
      var S_BOX = null;
      var LBASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
      var LEXT = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
      var DBASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
      var DEXT = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
      var CL_ORD = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

      function buildTree(lengths) {
        var maxBits = 0, i;
        for (i = 0; i < lengths.length; i++) if (lengths[i] > maxBits) maxBits = lengths[i];
        var blCount = new Int32Array(maxBits + 1);
        for (i = 0; i < lengths.length; i++) if (lengths[i] > 0) blCount[lengths[i]]++;
        var nextCode = new Int32Array(maxBits + 1), code = 0;
        for (i = 1; i <= maxBits; i++) { code = (code + blCount[i - 1]) << 1; nextCode[i] = code; }
        var map = {};
        for (i = 0; i < lengths.length; i++) {
          var len = lengths[i];
          if (len > 0) {
            var c = nextCode[len]++, rev = 0;
            for (var b = 0; b < len; b++) rev = (rev << 1) | ((c >>> b) & 1);
            map[(len << 16) | rev] = i;
          }
        }
        return { map: map, maxBits: maxBits };
      }

      function fixedTrees() {
        if (S_BOX) return S_BOX;
        var lit = new Uint8Array(288), dist = new Uint8Array(32), i;
        for (i = 0; i <= 143; i++) lit[i] = 8;
        for (; i <= 255; i++) lit[i] = 9;
        for (; i <= 279; i++) lit[i] = 7;
        for (; i <= 287; i++) lit[i] = 8;
        for (i = 0; i < 32; i++) dist[i] = 5;
        S_BOX = { lit: buildTree(lit), dist: buildTree(dist) };
        return S_BOX;
      }

      return function (src) {
        var pos = 0, bitBuf = 0, bitCnt = 0;
        function need(n) {
          while (bitCnt < n) {
            if (pos >= src.length) throw new Error('deflate 数据截断');
            bitBuf |= src[pos++] << bitCnt;
            bitCnt += 8;
          }
        }
        function bits(n) { need(n); var v = bitBuf & ((1 << n) - 1); bitBuf >>>= n; bitCnt -= n; return v; }
        function sym(tree) {
          var code = 0;
          for (var len = 1; len <= tree.maxBits; len++) {
            code |= bits(1) << (len - 1);
            var k = (len << 16) | code;
            if (tree.map[k] !== undefined) return tree.map[k];
          }
          throw new Error('deflate 哈夫曼解码失败');
        }
        var out = [], bfinal = 0;
        function pushByte(b) {
          if (out.length >= MAX_INFLATE_BYTES) throw new Error('解压内容超过大小上限');
          out.push(b);
        }
        do {
          bfinal = bits(1);
          var btype = bits(2);
          if (btype === 0) {
            bitBuf = 0; bitCnt = 0;
            if (pos + 4 > src.length) throw new Error('deflate 未压缩块截断');
            var len = src[pos] | (src[pos + 1] << 8);
            var nlen = src[pos + 2] | (src[pos + 3] << 8);
            pos += 4;
            if (((len ^ nlen) & 0xFFFF) !== 0xFFFF) throw new Error('deflate 块长度校验失败');
            if (pos + len > src.length) throw new Error('deflate 未压缩块越界');
            for (var k = 0; k < len; k++) pushByte(src[pos++]);
          } else if (btype === 1 || btype === 2) {
            var litTree, distTree;
            if (btype === 1) {
              var fx = fixedTrees(); litTree = fx.lit; distTree = fx.dist;
            } else {
              var hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
              var clens = new Uint8Array(19);
              for (var ci = 0; ci < hclen; ci++) clens[CL_ORD[ci]] = bits(3);
              var clTree = buildTree(clens);
              var all = new Uint8Array(hlit + hdist), ai = 0;
              while (ai < all.length) {
                var s = sym(clTree);
                if (s < 16) all[ai++] = s;
                else {
                  var rep = 0, val = 0;
                  if (s === 16) { val = all[ai - 1]; rep = 3 + bits(2); }
                  else if (s === 17) { rep = 3 + bits(3); }
                  else { rep = 11 + bits(7); }
                  while (rep-- > 0 && ai < all.length) all[ai++] = val;
                }
              }
              litTree = buildTree(all.subarray(0, hlit));
              distTree = buildTree(all.subarray(hlit));
            }
            for (;;) {
              var code = sym(litTree);
              if (code < 256) pushByte(code);
              else if (code === 256) break;
              else {
                var li = code - 257;
                if (li >= LBASE.length) throw new Error('deflate 长度符号越界');
                var length = LBASE[li] + (LEXT[li] ? bits(LEXT[li]) : 0);
                var di = sym(distTree);
                if (di >= DBASE.length) throw new Error('deflate 距离符号越界');
                var dist = DBASE[di] + (DEXT[di] ? bits(DEXT[di]) : 0);
                if (dist > out.length) throw new Error('deflate 回溯距离越界');
                for (var cp = 0; cp < length; cp++) pushByte(out[out.length - dist]);
              }
            }
          } else {
            throw new Error('不支持的 deflate 块类型');
          }
        } while (!bfinal);
        return new Uint8Array(out);
      };
    })();

    async function inflateRaw(bytes) {
      if (typeof DecompressionStream !== 'undefined') {
        try {
          var ds = new DecompressionStream('deflate-raw');
          var stream = new Blob([bytes]).stream().pipeThrough(ds);
          var reader = stream.getReader();
          var chunks = [], total = 0;
          for (;;) {
            var r = await reader.read();
            if (r.done) break;
            total += r.value.byteLength;
            if (total > MAX_INFLATE_BYTES) {
              try { reader.cancel(); } catch (e) {}
              throw new Error('解压内容超过大小上限');
            }
            chunks.push(r.value);
          }
          var out = new Uint8Array(total), off = 0;
          for (var i = 0; i < chunks.length; i++) { out.set(chunks[i], off); off += chunks[i].byteLength; }
          return out;
        } catch (e) {
          if (/大小上限/.test(String(e && e.message))) throw e;
        }
      }
      return inflateJs(bytes);
    }

    /* ---------- 纯 JS AES-128/192/256 + RFC 3610 AES-CCM（PrivateBin v1 / SJCL） ---------- */
    var AesCcm = (function () {
      var SBOX = new Uint8Array([
        99,124,119,123,242,107,111,197,48,1,103,43,254,215,171,118,
        202,130,201,125,250,89,71,240,173,212,162,175,156,164,114,192,
        183,253,147,38,54,63,247,204,52,165,229,241,113,216,49,21,
        4,199,35,195,24,150,5,154,7,18,128,226,235,39,178,117,
        9,131,44,26,27,110,90,160,82,59,214,179,41,227,47,132,
        83,209,0,237,32,252,177,91,106,203,190,57,74,76,88,207,
        208,239,170,251,67,77,51,133,69,249,2,127,80,60,159,168,
        81,163,64,143,146,157,56,245,188,182,218,33,16,255,243,210,
        205,12,19,236,95,151,68,23,196,167,126,61,100,93,25,115,
        96,129,79,220,34,42,144,136,70,238,184,20,222,94,11,219,
        224,50,58,10,73,6,36,92,194,211,172,98,145,149,228,121,
        231,200,55,109,141,213,78,169,108,86,244,234,101,122,174,8,
        186,120,37,46,28,166,180,198,232,221,116,31,75,189,139,138,
        112,62,181,102,72,3,246,14,97,53,87,185,134,193,29,158,
        225,248,152,17,105,217,142,148,155,30,135,233,206,85,40,223,
        140,161,137,13,191,230,66,104,65,153,45,15,176,84,187,22
      ]);
      var RCON = [0,1,2,4,8,16,32,64,128,27,54];
      function xtime(x) { return ((x << 1) ^ ((x & 0x80) ? 0x1B : 0)) & 0xFF; }

      function expandKey(key) {
        var nk = key.length >>> 2, nr = nk + 6;
        var w = new Uint8Array((nr + 1) * 16);
        w.set(key);
        for (var i = nk; i < (nr + 1) * 4; i++) {
          var off = i * 4, prev = (i - 1) * 4, base = (i - nk) * 4;
          var t0 = w[prev], t1 = w[prev + 1], t2 = w[prev + 2], t3 = w[prev + 3];
          if (i % nk === 0) {
            var nt = SBOX[t1] ^ RCON[i / nk];
            t1 = SBOX[t2]; t2 = SBOX[t3]; t3 = SBOX[t0]; t0 = nt;
          } else if (nk > 6 && (i % nk === 4)) {
            t0 = SBOX[t0]; t1 = SBOX[t1]; t2 = SBOX[t2]; t3 = SBOX[t3];
          }
          w[off] = w[base] ^ t0;
          w[off + 1] = w[base + 1] ^ t1;
          w[off + 2] = w[base + 2] ^ t2;
          w[off + 3] = w[base + 3] ^ t3;
        }
        return { w: w, nr: nr };
      }

      function encryptBlock(ek, src, out) {
        var w = ek.w, nr = ek.nr, s = new Uint8Array(16), i;
        for (i = 0; i < 16; i++) s[i] = src[i] ^ w[i];
        for (var r = 1; r <= nr; r++) {
          var t = new Uint8Array(16);
          t[0] = SBOX[s[0]]; t[4] = SBOX[s[4]]; t[8] = SBOX[s[8]]; t[12] = SBOX[s[12]];
          t[1] = SBOX[s[5]]; t[5] = SBOX[s[9]]; t[9] = SBOX[s[13]]; t[13] = SBOX[s[1]];
          t[2] = SBOX[s[10]]; t[6] = SBOX[s[14]]; t[10] = SBOX[s[2]]; t[14] = SBOX[s[6]];
          t[3] = SBOX[s[15]]; t[7] = SBOX[s[3]]; t[11] = SBOX[s[7]]; t[15] = SBOX[s[11]];
          if (r < nr) {
            for (var c = 0; c < 16; c += 4) {
              var a0 = t[c], a1 = t[c + 1], a2 = t[c + 2], a3 = t[c + 3];
              var x = a0 ^ a1 ^ a2 ^ a3;
              s[c] = a0 ^ x ^ xtime(a0 ^ a1);
              s[c + 1] = a1 ^ x ^ xtime(a1 ^ a2);
              s[c + 2] = a2 ^ x ^ xtime(a2 ^ a3);
              s[c + 3] = a3 ^ x ^ xtime(a3 ^ a0);
            }
          } else {
            s.set(t);
          }
          var rk = r * 16;
          for (i = 0; i < 16; i++) s[i] ^= w[rk + i];
        }
        out.set(s);
      }

      function ccmDecrypt(key, iv, aad, ct, tagBits) {
        var tLen = (tagBits || 64) >>> 3;
        if (ct.length < tLen) throw new Error('CCM 密文过短');
        var msgLen = ct.length - tLen;
        var L = 2;
        while (L < 4 && (msgLen >>> (8 * L)) > 0) L++;
        if (L < 15 - iv.length) L = 15 - iv.length;
        var nLen = 15 - L;
        var nonce = iv.subarray(0, nLen);

        var ek = expandKey(key);
        var ctr = new Uint8Array(16), s0 = new Uint8Array(16), keystream = new Uint8Array(16);
        ctr[0] = L - 1;
        ctr.set(nonce, 1);
        encryptBlock(ek, ctr, s0);

        var tag = new Uint8Array(tLen);
        for (var i = 0; i < tLen; i++) tag[i] = ct[msgLen + i] ^ s0[i];

        var plain = new Uint8Array(msgLen);
        var off = 0, blkIdx = 1;
        while (off < msgLen) {
          for (var j = 0; j < L; j++) ctr[15 - j] = (blkIdx >>> (8 * j)) & 0xFF;
          encryptBlock(ek, ctr, keystream);
          var take = Math.min(16, msgLen - off);
          for (var k = 0; k < take; k++) plain[off + k] = ct[off + k] ^ keystream[k];
          off += take;
          blkIdx++;
        }

        var mac = new Uint8Array(16), blk = new Uint8Array(16);
        blk[0] = (aad && aad.length > 0 ? 64 : 0) | (((tLen - 2) >>> 1) << 3) | (L - 1);
        blk.set(nonce, 1);
        for (var lj = 0; lj < L; lj++) blk[15 - lj] = (msgLen >>> (8 * lj)) & 0xFF;
        encryptBlock(ek, blk, mac);

        if (aad && aad.length > 0) {
          var aLen = aad.length;
          var hdr = new Uint8Array(aLen < 0xFF00 ? 2 : 6);
          if (aLen < 0xFF00) { hdr[0] = (aLen >>> 8) & 0xFF; hdr[1] = aLen & 0xFF; }
          else { hdr[0] = 0xFF; hdr[1] = 0xFE; hdr[2] = (aLen >>> 24) & 0xFF; hdr[3] = (aLen >>> 16) & 0xFF; hdr[4] = (aLen >>> 8) & 0xFF; hdr[5] = aLen & 0xFF; }
          var aadBuf = new Uint8Array(hdr.length + aLen);
          aadBuf.set(hdr, 0); aadBuf.set(aad, hdr.length);
          for (var ao = 0; ao < aadBuf.length; ao += 16) {
            for (var ak = 0; ak < 16 && ao + ak < aadBuf.length; ak++) mac[ak] ^= aadBuf[ao + ak];
            encryptBlock(ek, mac, mac);
          }
        }

        for (var mo = 0; mo < msgLen; mo += 16) {
          for (var mk = 0; mk < 16 && mo + mk < msgLen; mk++) mac[mk] ^= plain[mo + mk];
          encryptBlock(ek, mac, mac);
        }

        var diff = 0;
        for (var ti = 0; ti < tLen; ti++) diff |= (mac[ti] ^ tag[ti]);
        if (diff !== 0) throw new Error('CCM tag verify failed');
        return plain;
      }

      return { decrypt: ccmDecrypt };
    })();

    function parseBodyObj(text) {
      try {
        var j = JSON.parse(text);
        if (j && typeof j === 'object') {
          return {
            text: typeof j.paste === 'string' ? j.paste : text,
            attachment: typeof j.attachment === 'string' ? j.attachment : '',
            attachmentName: typeof j.attachment_name === 'string' ? j.attachment_name : ''
          };
        }
      } catch (e) {}
      return { text: text, attachment: '', attachmentName: '' };
    }

    function domainOf(url) { try { return new URL(url).host; } catch (e) { return 'unknown'; } }

    async function sha256Hex(str) {
      var buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
      var arr = new Uint8Array(buf), out = '';
      for (var i = 0; i < arr.length; i++) out += (arr[i] < 16 ? '0' : '') + arr[i].toString(16);
      return out;
    }

    async function decryptV1(obj, frag, url, pws) {
      var payload = obj;
      if (typeof obj.data === 'string') {
        try { payload = JSON.parse(obj.data); } catch (e) { throw new Error('v1 data 解析失败'); }
      } else if (obj.data && typeof obj.data === 'object') {
        payload = obj.data;
      }
      if (!payload || !payload.iv || !payload.ct || !payload.salt) {
        throw new Error('不是有效的 PrivateBin v1 响应');
      }
      var iter = parseInt(payload.iter || 10000, 10);
      var ks = parseInt(payload.ks || 256, 10);
      var ts = parseInt(payload.ts || 64, 10);
      if (iter < 1 || iter > 1000000) throw new Error('PBKDF2 迭代次数异常');
      if (ks !== 128 && ks !== 192 && ks !== 256) throw new Error('AES 密钥长度异常');
      var iv = b64(payload.iv), salt = b64(payload.salt), ct = b64(payload.ct);
      var adataStr = typeof payload.adata === 'string' ? payload.adata : '';
      var aad = new TextEncoder().encode(adataStr);
      var mode = String(payload.mode || 'ccm').toLowerCase();

      var list = [''];
      for (var i = 0; i < (pws || []).length; i++) {
        if (pws[i] && list.indexOf(pws[i]) < 0) list.push(pws[i]);
      }

      var fragBytes = new TextEncoder().encode(frag);
      var fragDecoded = null;
      try { fragDecoded = b64(frag); } catch (e) {}

      var last = null;
      for (var pi = 0; pi < list.length; pi++) {
        var pw = list[pi];
        var secrets = [];
        if (!pw) {
          secrets.push(fragBytes);
          if (fragDecoded && fragDecoded.length > 0) secrets.push(fragDecoded);
        } else {
          var pwHash = await sha256Hex(pw);
          secrets.push(new TextEncoder().encode(frag + pwHash));
          secrets.push(new TextEncoder().encode(frag + pw));
        }

        for (var si = 0; si < secrets.length; si++) {
          try {
            var base = await crypto.subtle.importKey('raw', secrets[si], 'PBKDF2', false, ['deriveBits']);
            var derived = new Uint8Array(await crypto.subtle.deriveBits(
              { name: 'PBKDF2', salt: salt, iterations: iter, hash: 'SHA-256' }, base, ks));
            var plain;
            if (mode === 'gcm') {
              var aes = await crypto.subtle.importKey('raw', derived, 'AES-GCM', false, ['decrypt']);
              plain = new Uint8Array(await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: iv, additionalData: aad, tagLength: ts }, aes, ct));
            } else {
              plain = AesCcm.decrypt(derived, iv, aad, ct, ts);
            }
            var text = new TextDecoder().decode(plain);
            var parsed = null;
            if (text.trim().charAt(0) === '{') {
              try { parsed = JSON.parse(text); } catch (e) {}
            }
            if (!parsed) {
              try {
                var inf1 = await inflateRaw(plain);
                var t1 = new TextDecoder().decode(inf1);
                text = t1;
              } catch (e1) {
                try {
                  var inf2 = await inflateRaw(b64(text));
                  text = new TextDecoder().decode(inf2);
                } catch (e2) {}
              }
            }
            var info = parseBodyObj(text);
            return {
              ok: true,
              text: info.text,
              format: 'plaintext',
              attachment: info.attachment,
              attachmentName: info.attachmentName,
              matchedPassword: pw || '',
              domain: domainOf(url),
              chars: info.text.length
            };
          } catch (e) { last = e; }
        }
      }
      var msg = last && last.message ? last.message : '';
      if (/tag|authenticate|operation/i.test(msg)) throw new Error('密码不匹配或密钥不完整');
      throw new Error(msg || 'v1 解密失败');
    }

    async function decrypt(jsonText, url, pws) {
      var hash = url.indexOf('#');
      if (hash < 0) throw new Error('链接缺少密钥');
      var frag = url.slice(hash + 1).trim();
      var raw = String(jsonText || '').replace(/^\uFEFF/, '');
      var obj = JSON.parse(raw);
      if (obj && obj.status === 1) throw new Error('外链已失效（内容不存在、已过期或服务已停止维护）');

      if (!obj.adata && (obj.data || (obj.ct && obj.iv && obj.salt))) {
        return decryptV1(obj, frag, url, pws);
      }

      if (!/^[1-9A-HJ-NP-Za-km-z]+$/.test(frag)
          && frag.charAt(0) === '-' && /^[1-9A-HJ-NP-Za-km-z]+$/.test(frag.slice(1))) {
        // PrivateBin 阅后即焚链接：#-<Base58 密钥>
        frag = frag.slice(1);
      }
      if (!/^[1-9A-HJ-NP-Za-km-z]+$/.test(frag)) {
        throw new Error('解密密钥格式无效');
      }
      if (!obj.adata || !obj.ct) throw new Error('不是有效的 PrivateBin 响应');
      var adata = obj.adata, inner = adata[0];
      var iv = b64(inner[0]), salt = b64(inner[1]);
      var iter = inner[2], bits = inner[3], compression = inner[7];
      var format = typeof adata[1] === 'string' ? adata[1] : 'plaintext';
      if (iter < 1 || iter > 1000000) throw new Error('PBKDF2 迭代次数异常');
      if (bits !== 128 && bits !== 192 && bits !== 256) throw new Error('AES 密钥长度异常');
      var aStart = raw.indexOf('[', raw.indexOf('"adata"'));
      var aadText = unescapeSlash(extractArray(raw, aStart) || '');
      var ct = b64(obj.ct);
      var aad = new TextEncoder().encode(aadText);
      var lens = keyLengths(frag);

      var list = [''];
      for (var i = 0; i < (pws || []).length; i++) {
        if (pws[i] && list.indexOf(pws[i]) < 0) list.push(pws[i]);
      }

      var last = null;
      for (var pi = 0; pi < list.length; pi++) {
        var pwStr = list[pi];
        var pw = new TextEncoder().encode(pwStr || '');
        for (var li = 0; li < lens.length; li++) {
          var kb = pad32(b58(frag.slice(0, lens[li])));
          if (!kb) continue;
          try {
            var secret = new Uint8Array(kb.length + pw.length);
            secret.set(kb, 0);
            secret.set(pw, kb.length);
            var base = await crypto.subtle.importKey('raw', secret, 'PBKDF2', false, ['deriveBits']);
            var derived = await crypto.subtle.deriveBits(
              { name: 'PBKDF2', salt: salt, iterations: iter, hash: 'SHA-256' }, base, bits);
            var aes = await crypto.subtle.importKey('raw', new Uint8Array(derived), 'AES-GCM', false, ['decrypt']);
            var plain = new Uint8Array(await crypto.subtle.decrypt(
              { name: 'AES-GCM', iv: iv, additionalData: aad, tagLength: 128 }, aes, ct));
            if (compression === 'zlib') plain = await inflateRaw(plain);
            var text = new TextDecoder().decode(plain);
            var info = parseBodyObj(text);
            return {
              ok: true,
              text: info.text,
              format: format,
              attachment: info.attachment,
              attachmentName: info.attachmentName,
              matchedPassword: pwStr || '',
              domain: domainOf(url),
              chars: info.text.length
            };
          } catch (e) { last = e; }
        }
      }
      var msg = last && last.message ? last.message : '';
      if (/authenticate|tag|operation/i.test(msg)) throw new Error('密码不匹配或密钥不完整');
      throw new Error(msg || '解密失败');
    }

    function noteId(url) {
      var m = String(url || '').match(/^https:\/\/notes\.henr\.ee\/((?:[A-Za-z0-9_]+-)*[A-Za-z0-9]{6})(?:[?#].*)?$/i);
      return m ? m[1] : '';
    }

    function isNoteUrl(url) { return !!noteId(url); }

    function noteApiUrl(url) {
      var id = noteId(url);
      return id ? ('https://notes.henr.ee/api/fetch/' + id) : url;
    }

    async function decryptNote(jsonText, url, pws) {
      var raw = String(jsonText || '').replace(/^\uFEFF/, '');
      var obj = JSON.parse(raw);
      if (obj && obj.error) {
        var em = String(obj.error);
        if (/not.*found|deleted|expired/i.test(em)) throw new Error('外链已失效（笔记不存在或已被删除）');
        throw new Error(em);
      }
      var content = typeof obj.content === 'string' ? obj.content : '';
      var domain = 'notes.henr.ee';
      if (obj.encryptionMethod === null || obj.encryptionMethod === undefined || obj.encryptionMethod === '') {
        return {
          ok: true, text: content, format: 'markdown', attachment: '', attachmentName: '',
          matchedPassword: '', domain: domain, chars: content.length, kind: 'henr', plain: true
        };
      }
      var blob = b64(content);
      var list = [];
      for (var i = 0; i < (pws || []).length; i++) {
        if (pws[i] && list.indexOf(pws[i]) < 0) list.push(pws[i]);
      }
      var last = null;
      for (var pi = 0; pi < list.length; pi++) {
        var pwStr = list[pi];
        try {
          var iv, ct, key;
          if (pwStr.length >= 44) {
            key = await crypto.subtle.importKey('raw', b64(pwStr), 'AES-GCM', false, ['decrypt']);
            if (blob.length <= 12) throw new Error('密文过短');
            iv = blob.slice(0, 12);
            ct = blob.slice(12);
          } else {
            if (blob.length <= 44) throw new Error('密文过短');
            var salt = blob.slice(0, 32);
            iv = blob.slice(32, 44);
            ct = blob.slice(44);
            var base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pwStr), 'PBKDF2', false, ['deriveKey']);
            key = await crypto.subtle.deriveKey(
              { name: 'PBKDF2', salt: salt, iterations: 1500000, hash: 'SHA-256' },
              base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
          }
          var plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv, tagLength: 128 }, key, ct);
          var text = new TextDecoder().decode(plain);
          return {
            ok: true, text: text, format: 'markdown', attachment: '', attachmentName: '',
            matchedPassword: pwStr, domain: domain, chars: text.length, kind: 'henr', plain: false
          };
        } catch (e) { last = e; }
      }
      throw new Error('密码不匹配或密钥不正确');
    }

    return {
      decrypt: decrypt,
      decryptNote: decryptNote,
      isNoteUrl: isNoteUrl,
      noteApiUrl: noteApiUrl,
      keyLengths: keyLengths,
      b58: b58,
      inflateRaw: inflateRaw,
      aesCcmDecrypt: AesCcm.decrypt
    };
  })();
  /* ---------- NGA 常见本地密文解码器（佛曰 / 熊曰 / 兽音 / 文言4字 / 核心价值观 / Base64 / Base32 / Unicode / HTML实体 / 摩斯 / Hex / URL / 零宽 / 凯撒&ROT13） ---------- */
  var LocalDecoders = (function () {
    var CORE_WORDS = '富强民主文明和谐自由平等公正法治爱国敬业诚信友善';
    var FO_YUE = [
      '滅','苦','婆','娑','耶','陀','跋','多','漫','都','殿','悉','夜','爍','帝','吉',
      '利','阿','無','南','那','怛','喝','羯','勝','摩','伽','謹','波','者','穆','僧',
      '室','藝','尼','瑟','地','彌','菩','提','蘇','醯','盧','呼','舍','佛','參','沙',
      '伊','隸','麼','遮','闍','度','蒙','孕','薩','夷','迦','他','姪','豆','特','逝',
      '朋','輸','楞','栗','寫','數','曳','諦','羅','曰','咒','即','密','若','般','故',
      '不','實','真','訶','切','一','除','能','等','是','上','明','大','神','知','三',
      '藐','耨','得','依','諸','世','槃','涅','竟','究','想','夢','倒','顛','離','遠',
      '怖','恐','有','礙','心','所','以','亦','智','道','。','集','盡','死','老','至'
    ];
    var FO_BYTEMARK = ['冥','奢','梵','呐','俱','哆','怯','諳','罰','侄','缽','皤'];
    var FO_MAP = {};
    var FO_MARK_MAP = {};
    (function () {
      for (var i = 0; i < FO_YUE.length; i++) FO_MAP[FO_YUE[i]] = i;
      for (var j = 0; j < FO_BYTEMARK.length; j++) FO_MARK_MAP[FO_BYTEMARK[j]] = true;
    })();
    var FO_KEY = 'XDXDtudou@KeyFansClub^_^Encode!!';
    var FO_IV = 'Potato@Key@_@=_=';

    // 与熊论道（2020+ Base91 + Raw Deflate），字典与算法参考 SheepChef/Abracadabra Issue #123
    var XIONG_DICT = '食性很雜既溫和會誘捕動物家住山洞沒有冬眠偶爾襲擊人類呱哞嗄哈嘍啽唬咯呦嗷嗡哮嗥嗒嗚吖吃嗅嘶噔咬噗嘿嚁噤囑非常喜歡堅果魚肉蜂蜜註取象發達你覺出更盜森氏我誒怎寶麼圖現破嚄告訴樣呆萌笨拙意';
    var XIONG_MAP = {};
    (function () {
      for (var i = 0; i < XIONG_DICT.length; i++) XIONG_MAP[XIONG_DICT.charAt(i)] = i;
    })();

    var MAX_INFLATE_BYTES = 2 * 1024 * 1024;
    var MORSE_MAP = {
      '.-': 'A', '-...': 'B', '-.-.': 'C', '-..': 'D', '.': 'E', '..-.': 'F',
      '--.': 'G', '....': 'H', '..': 'I', '.---': 'J', '-.-': 'K', '.-..': 'L',
      '--': 'M', '-.': 'N', '---': 'O', '.--.': 'P', '--.-': 'Q', '.-.': 'R',
      '...': 'S', '-': 'T', '..-': 'U', '...-': 'V', '.--': 'W', '-..-': 'X',
      '-.--': 'Y', '--..': 'Z',
      '-----': '0', '.----': '1', '..---': '2', '...--': '3', '....-': '4',
      '.....': '5', '-....': '6', '--...': '7', '---..': '8', '----.': '9',
      '.-.-.-': '.', '--..--': ',', '..--..': '?', '-..-.': '/', '.--.-.': '@',
      '---...': ':', '-.-.-.': ';', '-...-': '=', '.-..-.': '"', '-.--.': '(',
      '-.--.-': ')', '-....-': '-', '..--.-': '_'
    };

    function hasCjk(s) {
      return /[\u4e00-\u9fff]/.test(s);
    }

    function isReadableText(s) {
      if (!s || s.length < 2) return false;
      var bad = 0, cjk = 0, printable = 0;
      for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i);
        if (c === 0xFFFD || (c >= 0xE000 && c <= 0xF8FF) || (c < 0x20 && c !== 0x09 && c !== 0x0A && c !== 0x0D)) {
          bad++;
        } else if (c >= 0x4E00 && c <= 0x9FFF) {
          cjk++; printable++;
        } else if ((c >= 0x20 && c <= 0x7E) || (c >= 0x3000 && c <= 0x303F) || (c >= 0xFF00 && c <= 0xFFEF) || c === 0x09 || c === 0x0A || c === 0x0D) {
          printable++;
        }
      }
      if (bad > 0) return false;
      if (printable / s.length < 0.85) return false;
      if (cjk >= 2) return true;
      if (/https?:\/\/\S+\.\S+/i.test(s)) return true;
      return printable / s.length >= 0.9 && /[A-Za-z]{3,}/.test(s);
    }

    function readabilityScore(s) {
      if (!s) return -1;
      var score = 0;
      if (/https?:\/\/\S+\.\S+|magnet:\?/i.test(s)) score += 20;
      for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i);
        if ((c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A) || c === 0x20) score += 2;
        else if (c >= 0x4E00 && c <= 0x9FFF) score += 1;
        else if (c === 0x3002 || c === 0xFF0C || c === 0xFF01 || c === 0xFF1F || c === 0xFF1A) score += 3;
      }
      return score;
    }

    function bytesToUtf8(bytes) {
      try {
        if (typeof TextDecoder !== 'undefined') {
          return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        }
      } catch (e) {
        return null;
      }
      try {
        var hex = '';
        for (var i = 0; i < bytes.length; i++) {
          hex += '%' + (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
        }
        return decodeURIComponent(hex);
      } catch (e) {
        return null;
      }
    }

    /* ---------- 纯 JS AES-256-CBC 解密（供佛曰 / 与佛论禅使用） ---------- */
    var AesCbc = (function () {
      var SBOX = new Uint8Array([
        99,124,119,123,242,107,111,197,48,1,103,43,254,215,171,118,
        202,130,201,125,250,89,71,240,173,212,162,175,156,164,114,192,
        183,253,147,38,54,63,247,204,52,165,229,241,113,216,49,21,
        4,199,35,195,24,150,5,154,7,18,128,226,235,39,178,117,
        9,131,44,26,27,110,90,160,82,59,214,179,41,227,47,132,
        83,209,0,237,32,252,177,91,106,203,190,57,74,76,88,207,
        208,239,170,251,67,77,51,133,69,249,2,127,80,60,159,168,
        81,163,64,143,146,157,56,245,188,182,218,33,16,255,243,210,
        205,12,19,236,95,151,68,23,196,167,126,61,100,93,25,115,
        96,129,79,220,34,42,144,136,70,238,184,20,222,94,11,219,
        224,50,58,10,73,6,36,92,194,211,172,98,145,149,228,121,
        231,200,55,109,141,213,78,169,108,86,244,234,101,122,174,8,
        186,120,37,46,28,166,180,198,232,221,116,31,75,189,139,138,
        112,62,181,102,72,3,246,14,97,53,87,185,134,193,29,158,
        225,248,152,17,105,217,142,148,155,30,135,233,206,85,40,223,
        140,161,137,13,191,230,66,104,65,153,45,15,176,84,187,22
      ]);
      var INV_SBOX = new Uint8Array(256);
      for (var si = 0; si < 256; si++) INV_SBOX[SBOX[si]] = si;
      var RCON = [0,1,2,4,8,16,32,64,128,27,54];

      function gmul(a, b) {
        var p = 0;
        for (var i = 0; i < 8; i++) {
          if (b & 1) p ^= a;
          var hi = a & 0x80;
          a = (a << 1) & 0xFF;
          if (hi) a ^= 0x1B;
          b >>>= 1;
        }
        return p;
      }

      function expandKey(key) {
        var nk = key.length >>> 2, nr = nk + 6;
        var w = new Uint8Array((nr + 1) * 16);
        w.set(key);
        for (var i = nk; i < (nr + 1) * 4; i++) {
          var off = i * 4, prev = (i - 1) * 4, base = (i - nk) * 4;
          var t0 = w[prev], t1 = w[prev + 1], t2 = w[prev + 2], t3 = w[prev + 3];
          if (i % nk === 0) {
            var nt = SBOX[t1] ^ RCON[i / nk];
            t1 = SBOX[t2]; t2 = SBOX[t3]; t3 = SBOX[t0]; t0 = nt;
          } else if (nk > 6 && (i % nk === 4)) {
            t0 = SBOX[t0]; t1 = SBOX[t1]; t2 = SBOX[t2]; t3 = SBOX[t3];
          }
          w[off] = w[base] ^ t0;
          w[off + 1] = w[base + 1] ^ t1;
          w[off + 2] = w[base + 2] ^ t2;
          w[off + 3] = w[base + 3] ^ t3;
        }
        return { w: w, nr: nr };
      }

      function decryptBlock(ek, src, out) {
        var w = ek.w, nr = ek.nr, s = new Uint8Array(16), t = new Uint8Array(16), i;
        var kOff = nr * 16;
        for (i = 0; i < 16; i++) s[i] = src[i] ^ w[kOff + i];
        for (var r = nr - 1; r >= 0; r--) {
          // InvShiftRows + InvSubBytes
          t[0] = INV_SBOX[s[0]]; t[4] = INV_SBOX[s[4]]; t[8] = INV_SBOX[s[8]]; t[12] = INV_SBOX[s[12]];
          t[1] = INV_SBOX[s[13]]; t[5] = INV_SBOX[s[1]]; t[9] = INV_SBOX[s[5]]; t[13] = INV_SBOX[s[9]];
          t[2] = INV_SBOX[s[10]]; t[6] = INV_SBOX[s[14]]; t[10] = INV_SBOX[s[2]]; t[14] = INV_SBOX[s[6]];
          t[3] = INV_SBOX[s[7]]; t[7] = INV_SBOX[s[11]]; t[11] = INV_SBOX[s[15]]; t[15] = INV_SBOX[s[3]];
          kOff = r * 16;
          for (i = 0; i < 16; i++) t[i] ^= w[kOff + i];
          if (r > 0) {
            // InvMixColumns
            for (var c = 0; c < 16; c += 4) {
              var a0 = t[c], a1 = t[c + 1], a2 = t[c + 2], a3 = t[c + 3];
              s[c] = gmul(a0, 14) ^ gmul(a1, 11) ^ gmul(a2, 13) ^ gmul(a3, 9);
              s[c + 1] = gmul(a0, 9) ^ gmul(a1, 14) ^ gmul(a2, 11) ^ gmul(a3, 13);
              s[c + 2] = gmul(a0, 13) ^ gmul(a1, 9) ^ gmul(a2, 14) ^ gmul(a3, 11);
              s[c + 3] = gmul(a0, 11) ^ gmul(a1, 13) ^ gmul(a2, 9) ^ gmul(a3, 14);
            }
          } else {
            for (i = 0; i < 16; i++) s[i] = t[i];
          }
        }
        for (i = 0; i < 16; i++) out[i] = s[i];
      }

      function asciiBytes(str) {
        var b = new Uint8Array(str.length);
        for (var i = 0; i < str.length; i++) b[i] = str.charCodeAt(i) & 0xFF;
        return b;
      }

      function decrypt(data, keyStr, ivStr) {
        if (!data || data.length === 0 || data.length % 16 !== 0) return null;
        var ek = expandKey(asciiBytes(keyStr));
        var prev = asciiBytes(ivStr);
        var out = new Uint8Array(data.length);
        var blk = new Uint8Array(16);
        var dec = new Uint8Array(16);
        for (var off = 0; off < data.length; off += 16) {
          for (var j = 0; j < 16; j++) blk[j] = data[off + j];
          decryptBlock(ek, blk, dec);
          for (var k = 0; k < 16; k++) out[off + k] = dec[k] ^ prev[k];
          prev = blk.slice(0);
        }
        var pad = out[out.length - 1];
        if (pad < 1 || pad > 16 || pad > out.length) return null;
        for (var p = out.length - pad; p < out.length; p++) {
          if (out[p] !== pad) return null;
        }
        return out.subarray(0, out.length - pad);
      }

      return { decrypt: decrypt };
    })();

    /* ---------- 纯 JS 同步 Raw Inflate（供熊曰 / 与熊论道使用） ---------- */
    var inflateRawSync = (function () {
      var FIXED = null;
      var LBASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
      var LEXT = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
      var DBASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
      var DEXT = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
      var CL_ORD = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

      function buildTree(lengths) {
        var maxBits = 0, i;
        for (i = 0; i < lengths.length; i++) if (lengths[i] > maxBits) maxBits = lengths[i];
        var blCount = new Int32Array(maxBits + 1);
        for (i = 0; i < lengths.length; i++) if (lengths[i] > 0) blCount[lengths[i]]++;
        var nextCode = new Int32Array(maxBits + 1), code = 0;
        for (i = 1; i <= maxBits; i++) { code = (code + blCount[i - 1]) << 1; nextCode[i] = code; }
        var map = {};
        for (i = 0; i < lengths.length; i++) {
          var len = lengths[i];
          if (len > 0) {
            var c = nextCode[len]++, rev = 0;
            for (var b = 0; b < len; b++) rev = (rev << 1) | ((c >>> b) & 1);
            map[(len << 16) | rev] = i;
          }
        }
        return { map: map, maxBits: maxBits };
      }

      function fixedTrees() {
        if (FIXED) return FIXED;
        var lit = new Uint8Array(288), dist = new Uint8Array(32), i;
        for (i = 0; i <= 143; i++) lit[i] = 8;
        for (; i <= 255; i++) lit[i] = 9;
        for (; i <= 279; i++) lit[i] = 7;
        for (; i <= 287; i++) lit[i] = 8;
        for (i = 0; i < 32; i++) dist[i] = 5;
        FIXED = { lit: buildTree(lit), dist: buildTree(dist) };
        return FIXED;
      }

      return function (src) {
        var pos = 0, bitBuf = 0, bitCnt = 0;
        function need(n) {
          while (bitCnt < n) {
            if (pos >= src.length) throw new Error('truncated');
            bitBuf |= src[pos++] << bitCnt;
            bitCnt += 8;
          }
        }
        function bits(n) { need(n); var v = bitBuf & ((1 << n) - 1); bitBuf >>>= n; bitCnt -= n; return v; }
        function sym(tree) {
          var code = 0;
          for (var len = 1; len <= tree.maxBits; len++) {
            code |= bits(1) << (len - 1);
            var k = (len << 16) | code;
            if (tree.map[k] !== undefined) return tree.map[k];
          }
          throw new Error('huffman');
        }
        var out = [], bfinal = 0;
        function pushByte(b) {
          if (out.length >= MAX_INFLATE_BYTES) throw new Error('size');
          out.push(b);
        }
        do {
          bfinal = bits(1);
          var btype = bits(2);
          if (btype === 0) {
            bitBuf = 0; bitCnt = 0;
            if (pos + 4 > src.length) throw new Error('stored');
            var len = src[pos] | (src[pos + 1] << 8);
            var nlen = src[pos + 2] | (src[pos + 3] << 8);
            pos += 4;
            if (((len ^ nlen) & 0xFFFF) !== 0xFFFF) throw new Error('len');
            if (pos + len > src.length) throw new Error('bound');
            for (var k = 0; k < len; k++) pushByte(src[pos++]);
          } else if (btype === 1 || btype === 2) {
            var litTree, distTree;
            if (btype === 1) {
              var fx = fixedTrees(); litTree = fx.lit; distTree = fx.dist;
            } else {
              var hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
              var clens = new Uint8Array(19);
              for (var ci = 0; ci < hclen; ci++) clens[CL_ORD[ci]] = bits(3);
              var clTree = buildTree(clens);
              var all = new Uint8Array(hlit + hdist), ai = 0;
              while (ai < all.length) {
                var s = sym(clTree);
                if (s < 16) all[ai++] = s;
                else {
                  var rep = 0, val = 0;
                  if (s === 16) { val = all[ai - 1]; rep = 3 + bits(2); }
                  else if (s === 17) { rep = 3 + bits(3); }
                  else { rep = 11 + bits(7); }
                  while (rep-- > 0 && ai < all.length) all[ai++] = val;
                }
              }
              litTree = buildTree(all.subarray(0, hlit));
              distTree = buildTree(all.subarray(hlit));
            }
            for (;;) {
              var code = sym(litTree);
              if (code < 256) pushByte(code);
              else if (code === 256) break;
              else {
                var li = code - 257;
                if (li >= LBASE.length) throw new Error('len_sym');
                var length = LBASE[li] + (LEXT[li] ? bits(LEXT[li]) : 0);
                var di = sym(distTree);
                if (di >= DBASE.length) throw new Error('dist_sym');
                var dist = DBASE[di] + (DEXT[di] ? bits(DEXT[di]) : 0);
                if (dist > out.length) throw new Error('dist');
                for (var cp = 0; cp < length; cp++) pushByte(out[out.length - dist]);
              }
            }
          } else {
            throw new Error('btype');
          }
        } while (!bfinal);
        return new Uint8Array(out);
      };
    })();

    function bytesToUtf16Le(bytes) {
      if (!bytes || bytes.length < 2 || bytes.length % 2 !== 0) return null;
      try {
        if (typeof TextDecoder !== 'undefined') {
          return new TextDecoder('utf-16le', { fatal: true }).decode(bytes);
        }
      } catch (e) {}
      var out = '';
      for (var i = 0; i < bytes.length; i += 2) {
        out += String.fromCharCode(bytes[i] | (bytes[i + 1] << 8));
      }
      return out;
    }

    /* ---------- 佛曰 / 与佛论禅（TudouCode AES-256-CBC + UTF-16LE） ---------- */
    function decodeFoYue(raw) {
      var s = String(raw || '').replace(/^\s*(?:佛曰|与佛论禅)\s*[:：]?\s*/, '').replace(/\s+/g, '');
      if (s.length < 16) return null;
      var bytes = [];
      for (var i = 0; i < s.length; i++) {
        var ch = s.charAt(i);
        if (FO_MARK_MAP[ch]) {
          if (++i >= s.length) return null;
          var idx2 = FO_MAP[s.charAt(i)];
          if (idx2 === undefined) return null;
          bytes.push(idx2 + 128);
        } else {
          var idx1 = FO_MAP[ch];
          if (idx1 === undefined) return null;
          bytes.push(idx1);
        }
      }
      if (bytes.length === 0 || bytes.length % 16 !== 0) return null;
      var plain = AesCbc.decrypt(new Uint8Array(bytes), FO_KEY, FO_IV);
      if (!plain || plain.length === 0) return null;
      var txt = bytesToUtf16Le(plain);
      if (!txt || !isReadableText(txt)) return null;
      return { label: '佛曰解码（与佛论禅）', text: txt };
    }

    function findFoYue(text) {
      var hits = [];
      var src = String(text || '');
      // 1) 带“佛曰：”/“与佛论禅：”前缀（允许中间夹换行或空格）
      var preRe = /(?:佛曰|与佛论禅)\s*[:：]\s*([^\r\n]{16,}(?:\r?\n[^\r\n]{16,})*)/g;
      var m;
      while ((m = preRe.exec(src)) !== null) {
        var body = m[1].replace(/\s+/g, '');
        var end = 0;
        while (end < body.length && (FO_MAP[body.charAt(end)] !== undefined || FO_MARK_MAP[body.charAt(end)])) end++;
        if (end >= 16) {
          var d = decodeFoYue(body.slice(0, end));
          if (d) hits.push(d);
        }
        if (hits.length >= 4) return hits;
      }
      // 2) 无前缀的纯佛曰密文连续段（>= 24 字，依赖 AES+PKCS7+UTF-16LE 强校验防误报）
      var rawRun = '';
      for (var i = 0; i <= src.length; i++) {
        var c = i < src.length ? src.charAt(i) : '\n';
        if (/\s/.test(c)) {
          if (rawRun.length > 0 && c !== '\n' && c !== '\r') continue;
        }
        if (i < src.length && (FO_MAP[c] !== undefined || FO_MARK_MAP[c])) {
          rawRun += c;
        } else {
          if (rawRun.length >= 24) {
            var d2 = decodeFoYue(rawRun);
            if (d2) hits.push(d2);
          }
          rawRun = '';
          if (hits.length >= 4) break;
        }
      }
      return hits;
    }

    /* ---------- 熊曰 / 与熊论道（Base91 + Raw Deflate） ---------- */
    function base91Decode(vals) {
      var v = -1, b = 0, n = 0, out = [];
      for (var i = 0; i < vals.length; i++) {
        var c = vals[i];
        if (c < 0 || c > 90) return null;
        if (v < 0) {
          v = c;
        } else {
          v += c * 91;
          b |= v << n;
          n += (v & 8191) > 88 ? 13 : 14;
          do {
            out.push(b & 0xFF);
            b >>>= 8;
            n -= 8;
          } while (n > 7);
          v = -1;
        }
      }
      if (v > -1) out.push((b | (v << n)) & 0xFF);
      return new Uint8Array(out);
    }

    function decodeXiongYue(raw) {
      var s = String(raw || '').replace(/^\s*(?:熊曰|与熊论道)\s*[:：]?\s*/, '').replace(/\s+/g, '');
      if (s.length < 6) return null;
      if (s.charAt(0) === '呋') s = s.slice(1);
      if (s.length < 4) return null;
      var vals = [];
      for (var i = s.length - 1; i >= 0; i--) {
        var idx = XIONG_MAP[s.charAt(i)];
        if (idx === undefined) return null;
        vals.push(idx);
      }
      var deflated = base91Decode(vals);
      if (!deflated || deflated.length < 2) return null;
      try {
        var plain = inflateRawSync(deflated);
        var txt = bytesToUtf8(plain);
        if (!txt || !isReadableText(txt)) return null;
        return { label: '熊曰解码（与熊论道）', text: txt };
      } catch (e) {
        return null;
      }
    }

    function findXiongYue(text) {
      var hits = [];
      var src = String(text || '');
      // 1) 带“熊曰：”/“与熊论道：”前缀
      var preRe = /(?:熊曰|与熊论道)\s*[:：]\s*([^\r\n]{6,})/g;
      var m;
      while ((m = preRe.exec(src)) !== null) {
        var body = m[1].replace(/\s+/g, '');
        var start = body.charAt(0) === '呋' ? 1 : 0;
        var end = start;
        while (end < body.length && XIONG_MAP[body.charAt(end)] !== undefined) end++;
        if (end - start >= 4) {
          var d = decodeXiongYue(body.slice(0, end));
          if (d) hits.push(d);
        }
        if (hits.length >= 4) return hits;
      }
      // 2) 无前缀但带“呋”头标
      var fuRe = /呋[^\s]{5,}/g;
      while ((m = fuRe.exec(src)) !== null) {
        var b = m[0];
        var e = 1;
        while (e < b.length && XIONG_MAP[b.charAt(e)] !== undefined) e++;
        if (e >= 6) {
          var d2 = decodeXiongYue(b.slice(0, e));
          if (d2) hits.push(d2);
        }
        if (hits.length >= 4) break;
      }
      return hits;
    }

    /* ---------- 兽音译者 / 多变种 / 任意 4 字文言变体 ---------- */
    var PUNCT_RE = /[。，！？；：、（）()【】\[\]「」『』“”‘’"'…—–·,.!?;:\-+=<>\/\\|]/;
    var KNOWN_BEAST_DICTS = [
      { dict: ['嗷', '呜', '啊', '~'], name: '兽音译者' },
      { dict: ['呜', '嗷', '啊', '~'], name: '兽音变体（呜嗷啊~）' },
      { dict: ['啊', '呜', '呀', '~'], name: '兽音变体（啊呜呀~）' },
      { dict: ['嗷', '呜', '喵', '~'], name: '喵音变体（嗷呜喵~）' },
      { dict: ['喵', '呜', '啊', '~'], name: '喵音变体（喵呜啊~）' },
      { dict: ['呜', '喵', '啊', '~'], name: '喵音变体（呜喵啊~）' },
      { dict: ['嘤', '呜', '啊', '~'], name: '兽音变体（嘤呜啊~）' },
      { dict: ['汪', '呜', '啊', '~'], name: '犬音变体（汪呜啊~）' },
      { dict: ['哼', '啊', '哦', '~'], name: '兽音变体（哼啊哦~）' },
      { dict: ['咕', '嘎', '呱', '咯'], name: '兽音变体（咕嘎呱咯）' },
      { dict: ['之', '乎', '者', '也'], name: '4字文言（之乎者也）' },
      { dict: ['天', '地', '玄', '黄'], name: '4字文言（天地玄黄）' }
    ];

    function normalizeRoarText(s) {
      return String(s || '')
        .replace(/^\s*(?:兽音|兽语|喵音|喵语|犬音|狗音|猪音|咆哮体)\s*[:：]\s*/, '')
        .replace(/[～〜∼]/g, '~')
        .replace(/\s+/g, '');
    }

    function isKnownBeastDict(d0, d1, d2, d3) {
      for (var i = 0; i < KNOWN_BEAST_DICTS.length; i++) {
        var kd = KNOWN_BEAST_DICTS[i].dict;
        if (kd[0] === d0 && kd[1] === d1 && kd[2] === d2 && kd[3] === d3) return KNOWN_BEAST_DICTS[i].name;
      }
      return '';
    }

    function isDefaultBeastTuple(d0, d1, d2, d3) {
      return d0 === '嗷' && d1 === '呜' && d2 === '啊' && d3 === '~';
    }

    function decodeRoarBody(body, d0, d1, d2, d3, useOffset, strictBalance) {
      if (!body || body.length < 8 || body.length % 8 !== 0) return null;
      if (d0 === d1 || d0 === d2 || d0 === d3 || d1 === d2 || d1 === d3 || d2 === d3) return null;
      var knownName = isKnownBeastDict(d0, d1, d2, d3);
      var isDefault = isDefaultBeastTuple(d0, d1, d2, d3);
      if (!isDefault && !knownName) {
        if (body.length < 16) return null;
        if (PUNCT_RE.test(d0) || PUNCT_RE.test(d1) || PUNCT_RE.test(d2) || PUNCT_RE.test(d3)) return null;
      }
      var map = {};
      map[d0] = 0; map[d1] = 1; map[d2] = 2; map[d3] = 3;
      var counts = [0, 0, 0, 0];
      var out = '';
      var hexBuf = [];
      for (var i = 0; i < body.length; i += 2) {
        var a = map[body.charAt(i)], b = map[body.charAt(i + 1)];
        if (a === undefined || b === undefined) return null;
        counts[a]++; counts[b]++;
        var k = (a << 2) | b;
        var pos = (i >>> 1) % 16;
        var nib = useOffset ? ((k - pos + 16) % 16) : k;
        hexBuf.push(nib);
        if (hexBuf.length === 4) {
          var code = (hexBuf[0] << 12) | (hexBuf[1] << 8) | (hexBuf[2] << 4) | hexBuf[3];
          hexBuf = [];
          if (code === 0) return null;
          out += String.fromCharCode(code);
        }
      }
      if (strictBalance && !isDefault) {
        var total = body.length;
        for (var ci = 0; ci < 4; ci++) {
          if (counts[ci] === 0 || counts[ci] / total > 0.55) return null;
        }
      }
      if (!out || !isReadableText(out)) return null;
      return out;
    }

    function permute4(arr) {
      var res = [];
      function go(cur, rest) {
        if (rest.length === 0) { res.push(cur); return; }
        for (var i = 0; i < rest.length; i++) {
          go(cur.concat([rest[i]]), rest.slice(0, i).concat(rest.slice(i + 1)));
        }
      }
      go([], arr);
      return res;
    }

    function decodeRoarSegment(seg, allowPermute) {
      var s = normalizeRoarText(seg);
      var cands = [];
      function pushCand(text, label, bonus) {
        if (text) cands.push({ label: label, text: text, score: readabilityScore(text) + (bonus || 0) });
      }
      // 1) 标准带头尾格式：head = [d3, d1, d0], tail = [d2]
      if (s.length >= 12 && (s.length - 4) % 8 === 0) {
        var d0 = s.charAt(2), d1 = s.charAt(1), d2 = s.charAt(s.length - 1), d3 = s.charAt(0);
        var body = s.slice(3, s.length - 1);
        var kn = isKnownBeastDict(d0, d1, d2, d3);
        var std = decodeRoarBody(body, d0, d1, d2, d3, true, true);
        if (std) {
          pushCand(std, isDefaultBeastTuple(d0, d1, d2, d3) ? '兽音译者解码'
            : (kn ? (kn + '解码') : ('4字变体解码（' + d0 + d1 + d2 + d3 + '）')), 1);
        }
        // 2) 无位移偏移简化变体（同一头尾格式，nib = k）
        var noOff = decodeRoarBody(body, d0, d1, d2, d3, false, true);
        if (noOff) {
          pushCand(noOff, (kn ? kn : ('4字变体（' + d0 + d1 + d2 + d3 + '）')) + '解码（无位移）', 0);
        }
        // 3) 顺序头尾变体：head = [d0, d1, d2], tail = [d3]
        var s0 = s.charAt(0), s1 = s.charAt(1), s2 = s.charAt(2), s3 = s.charAt(s.length - 1);
        var kn3 = isKnownBeastDict(s0, s1, s2, s3);
        var seq1 = decodeRoarBody(body, s0, s1, s2, s3, true, true);
        if (seq1) pushCand(seq1, (kn3 ? kn3 : ('4字变体（' + s0 + s1 + s2 + s3 + '）')) + '解码', 0);
        var seq2 = decodeRoarBody(body, s0, s1, s2, s3, false, true);
        if (seq2) pushCand(seq2, (kn3 ? kn3 : ('4字变体（' + s0 + s1 + s2 + s3 + '）')) + '解码（无位移）', 0);
      }

      if (cands.length > 0) {
        cands.sort(function (a, b) { return b.score - a.score; });
        return { label: cands[0].label, text: cands[0].text };
      }

      // 4) 无头尾已知兽音字典（length % 8 === 0）
      if (s.length >= 8 && s.length % 8 === 0) {
        for (var ki = 0; ki < KNOWN_BEAST_DICTS.length; ki++) {
          var kd = KNOWN_BEAST_DICTS[ki].dict;
          var kh1 = decodeRoarBody(s, kd[0], kd[1], kd[2], kd[3], true, false);
          if (kh1) pushCand(kh1, KNOWN_BEAST_DICTS[ki].name + '解码（无头尾）', 1);
          var kh2 = decodeRoarBody(s, kd[0], kd[1], kd[2], kd[3], false, false);
          if (kh2) pushCand(kh2, KNOWN_BEAST_DICTS[ki].name + '解码（无头尾/无位移）', 0);
        }
        if (cands.length > 0) {
          cands.sort(function (a, b) { return b.score - a.score; });
          return { label: cands[0].label, text: cands[0].text };
        }
      }

      // 5) 手动解码模式：遍历 4 唯一字符全部 24 种排列（支持带头尾 & 无头尾）
      if (allowPermute) {
        var uniqChars = [];
        var seenC = {};
        for (var ui = 0; ui < s.length; ui++) {
          var uc = s.charAt(ui);
          if (!seenC[uc]) { seenC[uc] = true; uniqChars.push(uc); }
        }
        if (uniqChars.length === 4) {
          var bodies = [];
          if (s.length >= 12 && (s.length - 4) % 8 === 0) bodies.push(s.slice(3, s.length - 1));
          if (s.length >= 8 && s.length % 8 === 0) bodies.push(s);
          var perms = permute4(uniqChars);
          for (var bi = 0; bi < bodies.length; bi++) {
            for (var pi = 0; pi < perms.length; pi++) {
              var pm = perms[pi];
              var p1 = decodeRoarBody(bodies[bi], pm[0], pm[1], pm[2], pm[3], true, false);
              if (p1 && hasCjk(p1)) return { label: '兽音排列穷举解码（' + pm.join('') + '）', text: p1 };
              var p2 = decodeRoarBody(bodies[bi], pm[0], pm[1], pm[2], pm[3], false, false);
              if (p2 && hasCjk(p2)) return { label: '兽音排列穷举解码（' + pm.join('') + '/无位移）', text: p2 };
            }
          }
        }
      }
      return null;
    }

    function findRoar(text) {
      var hits = [];
      var cleaned = String(text || '').replace(/[～〜∼]/g, '~');
      // 0) 先尝试整段（合并多行换行后的纯兽音密文）
      var wholeBlock = decodeRoarSegment(cleaned, false);
      if (wholeBlock) return [wholeBlock];

      // 1) 按行扫描（支持行内带前缀、尾部句号及多段连续 4 字符区间）
      var lines = cleaned.split(/[\r\n]+/);
      for (var li = 0; li < lines.length; li++) {
        var line = lines[li].trim().replace(/^\s*(?:兽音|兽语|喵音|喵语|犬音|狗音|猪音|咆哮体)\s*[:：]\s*/, '');
        var trimmed = line.replace(/[。！!？?，,]+$/, '');
        var whole = decodeRoarSegment(trimmed, false);
        if (whole) { hits.push(whole); continue; }
        // 在一行内滑动查找纯 4 不同字符连续区间（长度 >= 8，兼容无头尾已知字典与带头尾标准格式）
        var i = 0;
        while (i + 8 <= line.length) {
          var set = {}, uniq = 0, j = i;
          while (j < line.length) {
            var ch = line.charAt(j);
            if (/\s/.test(ch)) { j++; continue; }
            if (set[ch] === undefined) {
              if (uniq === 4) break;
              set[ch] = true; uniq++;
            }
            j++;
          }
          if (uniq === 4 && j - i >= 8) {
            var rawCand = line.slice(i, j).replace(/\s+/g, '');
            var cands = [];
            if (rawCand.length >= 12) {
              var rem = (rawCand.length - 4) % 8;
              cands.push(rem !== 0 && rawCand.length - rem >= 12 ? rawCand.slice(0, rawCand.length - rem) : rawCand);
            }
            if (rawCand.length >= 8) {
              var rem8 = rawCand.length % 8;
              if (rem8 === 0) cands.push(rawCand);
            }
            var found = false;
            for (var ci = 0; ci < cands.length; ci++) {
              var dec = decodeRoarSegment(cands[ci], false);
              if (dec) {
                hits.push(dec);
                i = j;
                found = true;
                break;
              }
            }
            if (found) continue;
          }
          i++;
        }
      }
      return hits;
    }

    /* ---------- 社会主义核心价值观编码 ---------- */
    function decodeCoreValues(text) {
      var duo = [];
      for (var i = 0; i + 1 < text.length; i++) {
        var pair = text.slice(i, i + 2);
        var idx = CORE_WORDS.indexOf(pair);
        if (idx >= 0 && idx % 2 === 0) {
          duo.push(idx >>> 1);
          i++;
        }
      }
      if (duo.length < 4) return null;

      // 模式 A: sym233/core-values-encoder 12 词变长编码
      var hexA = '';
      for (var a = 0; a < duo.length; a++) {
        var v = duo[a];
        if (v < 10) {
          hexA += v.toString(10);
        } else if (v === 10 && a + 1 < duo.length) {
          hexA += (duo[++a] + 10).toString(16);
        } else if (v === 11 && a + 1 < duo.length) {
          hexA += (duo[++a] + 6).toString(16);
        }
      }
      if (hexA.length >= 4 && hexA.length % 2 === 0) {
        var bytesA = new Uint8Array(hexA.length / 2);
        for (var ba = 0; ba < bytesA.length; ba++) {
          bytesA[ba] = parseInt(hexA.slice(ba * 2, ba * 2 + 2), 16);
        }
        var resA = bytesToUtf8(bytesA);
        if (resA && isReadableText(resA)) return { label: '核心价值观解码', text: resA };
      }

      // 模式 B: 单字 24 进制双字字节编码
      var chars = [];
      for (var k = 0; k < text.length; k++) {
        if (CORE_WORDS.indexOf(text.charAt(k)) >= 0) chars.push(text.charAt(k));
      }
      if (chars.length >= 8 && chars.length % 2 === 0) {
        var bytesB = new Uint8Array(chars.length / 2);
        var okB = true;
        for (var bb = 0; bb < bytesB.length; bb++) {
          var val = CORE_WORDS.indexOf(chars[bb * 2]) * 24 + CORE_WORDS.indexOf(chars[bb * 2 + 1]);
          if (val < 0 || val > 255) { okB = false; break; }
          bytesB[bb] = val;
        }
        if (okB) {
          var resB = bytesToUtf8(bytesB);
          if (resB && isReadableText(resB)) return { label: '核心价值观解码', text: resB };
        }
      }
      return null;
    }

    /* ---------- Base64 解码（高置信度防误报） ---------- */
    function decodeBase64Str(b64) {
      try {
        var clean = b64.replace(/[\r\n\s]/g, '');
        if (clean.length < 16 || clean.length % 4 === 1) return null;
        while (clean.length % 4) clean += '=';
        var bin = atob(clean);
        var bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        var txt = bytesToUtf8(bytes);
        if (!txt || !isReadableText(txt)) return null;
        // 避免误解普通纯英文长词：必须含中文、URL 或空格/常见标点
        if (!hasCjk(txt) && !/https?:\/\//i.test(txt) && txt.indexOf(' ') < 0) return null;
        return txt;
      } catch (e) {
        return null;
      }
    }

    function findBase64(text) {
      var hits = [];
      var re = /(?:^|[\s:："'（「【\[])([A-Za-z0-9+/]{16,}={0,2})(?=$|[\s,，。；、"'」】\]])/g;
      var m;
      while ((m = re.exec(text)) !== null) {
        var cand = m[1];
        // 排除看起来像 URL fragment 密钥或纯十六进制
        if (/^[0-9a-fA-F]+$/.test(cand)) continue;
        var prev = text.slice(Math.max(0, m.index - 4), m.index + 1);
        if (prev.indexOf('#') >= 0) continue;
        var txt = decodeBase64Str(cand);
        if (txt) hits.push({ label: 'Base64 解码', text: txt });
        if (hits.length >= 6) break;
      }
      return hits;
    }

    /* ---------- 摩斯电码 ---------- */
    function decodeMorse(text) {
      var norm = text.replace(/[·。]/g, '.').replace(/[—–−－]/g, '-');
      var re = /(?:[.\-]{1,6}(?:[\s/]+|$)){4,}/g;
      var hits = [], m;
      while ((m = re.exec(norm)) !== null) {
        var raw = m[0].trim();
        if (raw.length < 10) continue;
        var words = raw.split(/\s*\/\s*|\s{3,}/);
        var outWords = [], okCount = 0;
        for (var w = 0; w < words.length; w++) {
          var tokens = words[w].trim().split(/\s+/);
          var wStr = '';
          for (var t = 0; t < tokens.length; t++) {
            var ch = MORSE_MAP[tokens[t]];
            if (ch) { wStr += ch; okCount++; }
          }
          if (wStr) outWords.push(wStr);
        }
        var decoded = outWords.join(' ');
        if (okCount >= 4 && decoded.length >= 3) {
          hits.push({ label: '摩斯电码解码', text: decoded });
        }
        if (hits.length >= 4) break;
      }
      return hits;
    }

    /* ---------- URL 编码 (%E4%B8%AD...) ---------- */
    function findUrlEncoded(text) {
      var hits = [];
      var re = /(?:%[0-9A-Fa-f]{2}|[A-Za-z0-9_.~-]){8,}/g;
      var m;
      while ((m = re.exec(text)) !== null) {
        var count = (m[0].match(/%[0-9A-Fa-f]{2}/g) || []).length;
        if (count < 4) continue;
        try {
          var dec = decodeURIComponent(m[0]);
          if (dec && dec !== m[0] && isReadableText(dec)) {
            hits.push({ label: 'URL 编码解码', text: dec });
          }
        } catch (e) {}
        if (hits.length >= 4) break;
      }
      return hits;
    }

    /* ---------- UTF-8 十六进制 Hex ---------- */
    function findHexEncoded(text) {
      var hits = [];
      var re = /(?:^|[\s:：])((?:[0-9A-Fa-f]{2}\s*){8,})(?=$|[\s,，。])/g;
      var m;
      while ((m = re.exec(text)) !== null) {
        var hex = m[1].replace(/\s+/g, '');
        if (hex.length < 16 || hex.length % 2 !== 0) continue;
        // 跳过 16 位纯 hex（PrivateBin ID 特征）
        if (hex.length === 16) continue;
        var bytes = new Uint8Array(hex.length / 2);
        for (var i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
        var dec = bytesToUtf8(bytes);
        if (dec && isReadableText(dec) && (hasCjk(dec) || /https?:\/\//i.test(dec))) {
          hits.push({ label: 'Hex 十六进制解码', text: dec });
        }
        if (hits.length >= 4) break;
      }
      return hits;
    }

    /* ---------- Unicode 转义 (\uXXXX) & HTML 数字实体 (&#xXXXX; / &#DDDDD;) ---------- */
    function findUnicodeEscapes(text) {
      var hits = [];
      var re = /(?:\\u[0-9A-Fa-f]{4}){2,}/g;
      var m;
      while ((m = re.exec(text)) !== null) {
        try {
          var dec = m[0].replace(/\\u([0-9A-Fa-f]{4})/g, function (_, h) {
            return String.fromCharCode(parseInt(h, 16));
          });
          if (dec && dec !== m[0] && isReadableText(dec)) {
            hits.push({ label: 'Unicode 转义解码', text: dec });
          }
        } catch (e) {}
        if (hits.length >= 4) break;
      }
      var hre = /(?:&#(?:x[0-9A-Fa-f]+|\d+);){2,}/gi;
      while ((m = hre.exec(text)) !== null) {
        try {
          var dec2 = m[0].replace(/&#(x[0-9A-Fa-f]+|\d+);/gi, function (_, n) {
            var cp = (n.charAt(0) === 'x' || n.charAt(0) === 'X')
              ? parseInt(n.slice(1), 16) : parseInt(n, 10);
            if (!isFinite(cp) || cp < 1 || cp > 0x10FFFF) return _;
            return cp <= 0xFFFF ? String.fromCharCode(cp)
              : String.fromCharCode(0xD800 + ((cp - 0x10000) >> 10), 0xDC00 + ((cp - 0x10000) & 0x3FF));
          });
          if (dec2 && dec2 !== m[0] && isReadableText(dec2)) {
            hits.push({ label: 'HTML 实体解码', text: dec2 });
          }
        } catch (e) {}
        if (hits.length >= 4) break;
      }
      return hits;
    }

    /* ---------- Base32 解码（RFC 4648，高置信度防误报） ---------- */
    var B32_ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    function decodeBase32Str(str) {
      var clean = String(str || '').replace(/[\r\n\s]/g, '').toUpperCase().replace(/=+$/, '');
      if (clean.length < 16 || !/^[A-Z2-7]+$/.test(clean)) return null;
      var bits = 0, val = 0, out = [];
      for (var i = 0; i < clean.length; i++) {
        var idx = B32_ALPHA.indexOf(clean.charAt(i));
        if (idx < 0) return null;
        val = (val << 5) | idx;
        bits += 5;
        if (bits >= 8) {
          bits -= 8;
          out.push((val >>> bits) & 0xFF);
        }
      }
      var txt = bytesToUtf8(new Uint8Array(out));
      if (!txt || !isReadableText(txt)) return null;
      if (!hasCjk(txt) && !/https?:\/\//i.test(txt) && txt.indexOf(' ') < 0) return null;
      return txt;
    }

    function findBase32(text) {
      var hits = [];
      var re = /(?:^|[\s:："'（「【\[])([A-Z2-7]{24,}={0,6})(?=$|[\s,，。；、"'」】\]])/gi;
      var m;
      while ((m = re.exec(text)) !== null) {
        var cand = m[1];
        if (/^[0-9]+$/.test(cand) || !/[2-7]/.test(cand)) continue;
        var prev = text.slice(Math.max(0, m.index - 4), m.index + 1);
        if (prev.indexOf('#') >= 0) continue;
        var txt = decodeBase32Str(cand);
        if (txt) hits.push({ label: 'Base32 解码', text: txt });
        if (hits.length >= 4) break;
      }
      return hits;
    }

    /* ---------- 零宽字符隐写 ---------- */
    function findZeroWidth(text) {
      var bits = '';
      for (var i = 0; i < text.length; i++) {
        var c = text.charCodeAt(i);
        if (c === 0x200B) bits += '0';
        else if (c === 0x200C) bits += '1';
      }
      if (bits.length < 16) return [];
      var byteCount = Math.floor(bits.length / 8);
      var bytes = new Uint8Array(byteCount);
      for (var b = 0; b < byteCount; b++) {
        bytes[b] = parseInt(bits.slice(b * 8, b * 8 + 8), 2);
      }
      var dec = bytesToUtf8(bytes);
      if (dec && isReadableText(dec)) {
        return [{ label: '零宽字符隐写解码', text: dec }];
      }
      return [];
    }

    function caesarShift(s, shift) {
      var sh = ((shift % 26) + 26) % 26;
      return s.replace(/[A-Za-z]/g, function (ch) {
        var base = ch <= 'Z' ? 65 : 97;
        return String.fromCharCode(((ch.charCodeAt(0) - base + sh) % 26) + base);
      });
    }

    function rot13(s) {
      return caesarShift(s, 13);
    }

    function scanLocalCiphers(text) {
      if (!text || text.length < 6) return [];
      var results = [], seen = {};
      function addAll(arr) {
        for (var i = 0; i < arr.length; i++) {
          var item = arr[i];
          if (!item || !item.text) continue;
          var k = item.label + '\n' + item.text;
          if (!seen[k]) { seen[k] = true; results.push(item); }
        }
      }
      addAll(findFoYue(text));
      addAll(findXiongYue(text));
      var cv = decodeCoreValues(text);
      if (cv) addAll([cv]);
      addAll(findRoar(text));
      addAll(findUnicodeEscapes(text));
      addAll(findZeroWidth(text));
      addAll(findUrlEncoded(text));
      addAll(decodeMorse(text));
      addAll(findHexEncoded(text));
      addAll(findBase32(text));
      addAll(findBase64(text));
      return results;
    }

    function decodeManual(raw) {
      var text = String(raw || '').trim();
      if (!text) return null;
      var auto = scanLocalCiphers(text);
      if (auto.length > 0) return auto[0];
      var fo = decodeFoYue(text);
      if (fo) return fo;
      var xy = decodeXiongYue(text);
      if (xy) return xy;
      var b64 = decodeBase64Str(text);
      if (b64) return { label: 'Base64 解码', text: b64 };
      var b32 = decodeBase32Str(text);
      if (b32) return { label: 'Base32 解码', text: b32 };
      var r = decodeRoarSegment(text, true);
      if (r) return r;
      if (/^[ -~]+$/.test(text) && /[A-Za-z]{4,}/.test(text)) {
        for (var sh = 1; sh < 26; sh++) {
          var cand = caesarShift(text, sh);
          if (/https?:\/\/|magnet:\?|pan\.baidu\.com|notes\.henr\.ee|bin\.disroot\.org/i.test(cand)) {
            return { label: '凯撒移位解码（+' + sh + '）', text: cand };
          }
        }
        return { label: 'ROT13 解码', text: rot13(text) };
      }
      return null;
    }

    return {
      scanLocalCiphers: scanLocalCiphers,
      decodeManual: decodeManual,
      decodeFoYue: decodeFoYue,
      decodeXiongYue: decodeXiongYue,
      decodeRoarSegment: decodeRoarSegment,
      decodeCoreValues: decodeCoreValues,
      decodeMorse: decodeMorse,
      decodeBase64Str: decodeBase64Str,
      decodeBase32Str: decodeBase32Str,
      rot13: rot13,
      caesarShift: caesarShift
    };
  })();

  var MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
  var inflightMap = {};

  var USER_DB = (function () {
    var dbPromise = null;
    function openDb() {
      if (dbPromise) return dbPromise;
      if (typeof indexedDB === 'undefined') return Promise.resolve(null);
      dbPromise = new Promise(function (resolve) {
        try {
          var req = indexedDB.open('ngaext_perm_cache', 1);
          req.onupgradeneeded = function () {
            try { req.result.createObjectStore('pastes', { keyPath: 'url' }); } catch (e) {}
          };
          req.onsuccess = function () { resolve(req.result); };
          req.onerror = function () { resolve(null); };
        } catch (e) { resolve(null); }
      });
      return dbPromise;
    }
    return {
      get: function (url) {
        return openDb().then(function (db) {
          if (!db) return null;
          return new Promise(function (resolve) {
            try {
              var tx = db.transaction('pastes', 'readonly').objectStore('pastes').get(url);
              tx.onsuccess = function () { resolve(tx.result ? tx.result.payload : null); };
              tx.onerror = function () { resolve(null); };
            } catch (e) { resolve(null); }
          });
        });
      },
      put: function (url, payload) {
        return openDb().then(function (db) {
          if (!db) return;
          try {
            var json = JSON.stringify(payload);
            db.transaction('pastes', 'readwrite').objectStore('pastes').put({
              url: url, payload: payload, bytes: json.length
            });
          } catch (e) {}
        });
      },
      stats: function () {
        return openDb().then(function (db) {
          if (!db) return { files: 0, bytes: 0 };
          return new Promise(function (resolve) {
            try {
              var req = db.transaction('pastes', 'readonly').objectStore('pastes').getAll();
              req.onsuccess = function () {
                var arr = req.result || [], bytes = 0;
                for (var i = 0; i < arr.length; i++) bytes += (arr[i].bytes || 0);
                resolve({ files: arr.length, bytes: bytes });
              };
              req.onerror = function () { resolve({ files: 0, bytes: 0 }); };
            } catch (e) { resolve({ files: 0, bytes: 0 }); }
          });
        });
      },
      clear: function () {
        return openDb().then(function (db) {
          if (!db) return;
          try { db.transaction('pastes', 'readwrite').objectStore('pastes').clear(); } catch (e) {}
        });
      }
    };
  })();

  function plainPasteRawUrl(urlStr) {
    try {
      var u = new URL(urlStr);
      var h = u.hostname.toLowerCase();
      var p = u.pathname.replace(/\/+$/, '');
      if (h === 'rentry.co' || h === 'rentry.org') {
        return { url: 'https://' + h + (p.slice(-4) === '/raw' ? p : (p + '/raw')), format: 'markdown', host: h };
      }
      if (h === 'pastebin.com') {
        if (p.indexOf('/raw/') === 0) return { url: 'https://pastebin.com' + p, format: 'plaintext', host: h };
        return { url: 'https://pastebin.com/raw' + p, format: 'plaintext', host: h };
      }
      if (h === 'dpaste.org') {
        return { url: 'https://dpaste.org' + (p.slice(-4) === '/raw' ? p : (p + '/raw')), format: 'plaintext', host: h };
      }
      if (h === 'dpaste.com') {
        return { url: 'https://dpaste.com' + (p.slice(-4) === '.txt' ? p : (p + '.txt')), format: 'plaintext', host: h };
      }
      if (h === 'paste.rs') {
        return { url: 'https://paste.rs' + p, format: 'plaintext', host: h };
      }
      if (h === 'paste.ee') {
        if (p.indexOf('/p/') === 0) return { url: 'https://paste.ee/r/' + p.slice(3), format: 'plaintext', host: h };
        return { url: 'https://paste.ee' + p, format: 'plaintext', host: h };
      }
      if (h === 'pastes.io' || h === 'bpa.st' || h === 'pastecode.io' || h === 'hastebin.com') {
        return { url: 'https://' + h + (p.indexOf('/raw/') === 0 ? p : ('/raw' + p)), format: 'plaintext', host: h };
      }
      if (h === 'paste.debian.net') {
        return { url: 'https://paste.debian.net' + (p.indexOf('/plain/') === 0 ? p : ('/plain' + p)), format: 'plaintext', host: h };
      }
      if (h === 'paste.c-net.org' || h === 'termbin.com') {
        return { url: 'https://' + h + p, format: 'plaintext', host: h };
      }
      if (h === 'paste.centos.org') {
        if (p.indexOf('/view/raw/') === 0) return { url: 'https://paste.centos.org' + p, format: 'plaintext', host: h };
        if (p.indexOf('/view/') === 0) return { url: 'https://paste.centos.org/view/raw/' + p.slice(6), format: 'plaintext', host: h };
        return { url: 'https://paste.centos.org/view/raw' + p, format: 'plaintext', host: h };
      }
    } catch (e) {}
    return null;
  }

  function isAllowedUrl(urlStr, extraHosts) {
    try {
      var u = new URL(urlStr);
      if (u.protocol !== 'https:') return false;
      var host = u.hostname.toLowerCase();
      var ALLOWED_SET = [
        'paste.to','notes.henr.ee','disroot.org','privatebin.net','paste.mozilla.org','bin.idrix.fr',
        'paste.plus','privatebin.cc','anonpaste.org','0bin.ch','bin.bloat.cat','bin.0xfc.de','bin.2255.me',
        'bin.outv.im','bin.garbaye.fr','0g.gg','0.0g.gg','03c.de','paste.utilibre.org','paste.coalserver.de',
        'paste.dunkelheit.org','paste.encrypt.co.il','privatebin.oxidizer.de','privatebin.unige.ch','p.bittenbyt.es',
        'rentry.co','rentry.org','pastebin.com','dpaste.org','dpaste.com','paste.rs','paste.ee',
        'pastes.io','paste.debian.net','bpa.st','pastecode.io','paste.c-net.org','termbin.com','hastebin.com','paste.centos.org'
      ];
      if (host.slice(-12) === '.disroot.org' || ALLOWED_SET.indexOf(host) >= 0) {
        return true;
      }
      if (Array.isArray(extraHosts)) {
        for (var i = 0; i < extraHosts.length; i++) {
          if (String(extraHosts[i] || '').toLowerCase() === host) return true;
        }
      }
      return false;
    } catch (e) { return false; }
  }

  function gmFetchText(url, extraHosts, expectJson) {
    return new Promise(function (resolve, reject) {
      var reqUrl = url.split('#')[0];
      if (!isAllowedUrl(reqUrl, extraHosts)) {
        return reject(new Error('不支持的链接域名'));
      }
      var headers = expectJson
        ? { 'X-Requested-With': 'JSONHttpRequest', 'Accept': 'application/json' }
        : { 'Accept': 'text/plain,*/*' };
      if (typeof GM_xmlhttpRequest === 'function') {
        GM_xmlhttpRequest({
          method: 'GET',
          url: reqUrl,
          timeout: 25000,
          headers: headers,
          onload: function (res) {
            if (res.finalUrl && !isAllowedUrl(res.finalUrl, extraHosts)) {
              return reject(new Error('重定向目标不在信任域名白名单内'));
            }
            if (res.status === 404 || res.status === 410) return reject(new Error('外链已失效（内容不存在或已被删除）'));
            if (res.status !== 200) return reject(new Error('HTTP ' + res.status));
            var body = String(res.responseText || '');
            if (body.length > MAX_RESPONSE_BYTES) return reject(new Error('响应体超过大小上限'));
            body = body.replace(/^\uFEFF/, '');
            if (expectJson && body.trim().charAt(0) !== '{') {
              return reject(new Error('站点返回了非 PrivateBin 内容（可能正在维护或被拦截）'));
            }
            resolve(body);
          },
          onerror: function () { reject(new Error('网络请求失败')); },
          ontimeout: function () { reject(new Error('请求超时')); }
        });
      } else if (typeof fetch === 'function') {
        fetch(reqUrl, { headers: headers }).then(function (r) {
          if (r.url && !isAllowedUrl(r.url, extraHosts)) throw new Error('重定向目标不在信任域名白名单内');
          if (r.status === 404 || r.status === 410) throw new Error('外链已失效（内容不存在或已被删除）');
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.text();
        }).then(function (body) {
          if (body.length > MAX_RESPONSE_BYTES) throw new Error('响应体超过大小上限');
          body = body.replace(/^\uFEFF/, '');
          if (expectJson && body.trim().charAt(0) !== '{') throw new Error('站点返回了非 PrivateBin 内容');
          resolve(body);
        }, reject);
      } else {
        reject(new Error('当前环境不支持跨域请求'));
      }
    });
  }

  var Platform = {
    request: function (cbId, url, pws, extraHosts) {
      USER_DB.get(url).then(function (cached) {
        if (cached && cached.ok) {
          window.__ngaext.onResult(cbId, cached);
          return;
        }
        var key = url + '\n' + JSON.stringify(pws || []);
        var plainInfo = plainPasteRawUrl(url);
        var isNote = PrivateBin.isNoteUrl(url);
        var fetchUrl = plainInfo ? plainInfo.url : (isNote ? PrivateBin.noteApiUrl(url) : url);
        if (!inflightMap[key]) {
          inflightMap[key] = gmFetchText(fetchUrl, extraHosts, !plainInfo).then(function (rawText) {
            if (plainInfo) {
              return { ok: true, plain: true, text: rawText, format: plainInfo.format, domain: plainInfo.host, chars: rawText.length };
            }
            return isNote ? PrivateBin.decryptNote(rawText, url, pws) : PrivateBin.decrypt(rawText, url, pws);
          }).then(function (payload) {
            if (payload && payload.ok) USER_DB.put(url, payload);
            return payload;
          }).catch(function (e) {
            return { ok: false, error: String((e && e.message) || e || '解析失败') };
          });
          inflightMap[key].then(function () { delete inflightMap[key]; }, function () { delete inflightMap[key]; });
        }
        inflightMap[key].then(function (payload) {
          window.__ngaext.onResult(cbId, payload);
        });
      });
    },
    clearCache: function () { USER_DB.clear(); },
    cacheStats: function () { return USER_DB.stats(); }
  };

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
  var REPO_URL = 'https://github.com/heart06215/nga_disroot_plugin';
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
        '<h3>NGA 转译设置 <span style="font-size:12px;font-weight:400;color:#8B7857;">v0.2.0</span></h3>' +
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
})();
