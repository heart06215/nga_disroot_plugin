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
