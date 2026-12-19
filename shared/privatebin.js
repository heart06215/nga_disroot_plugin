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
