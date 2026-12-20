  /* ---------- NGA 常见本地密文解码器（兽音 / 文言4字 / 核心价值观 / Base64 / 摩斯 / Hex / URL / 零宽 / ROT13） ---------- */
  var LocalDecoders = (function () {
    var CORE_WORDS = '富强民主文明和谐自由平等公正法治爱国敬业诚信友善';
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
        if (c === 0xFFFD || (c < 0x20 && c !== 0x09 && c !== 0x0A && c !== 0x0D)) {
          bad++;
        } else if (c >= 0x4E00 && c <= 0x9FFF) {
          cjk++; printable++;
        } else if ((c >= 0x20 && c <= 0x7E) || (c >= 0x3000 && c <= 0x303F) || (c >= 0xFF00 && c <= 0xFFEF)) {
          printable++;
        }
      }
      if (bad > 0) return false;
      if (cjk >= 2) return true;
      if (/https?:\/\/\S+\.\S+/i.test(s)) return true;
      return printable / s.length >= 0.9 && /[A-Za-z]{3,}/.test(s);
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

    /* ---------- 兽音译者 / 任意 4 字文言变体 ---------- */
    var PUNCT_RE = /[。，！？；：、（）()【】\[\]「」『』“”‘’"'…—–·,.!?;:\-+=<>\/\\|]/;

    function decodeRoarSegment(seg) {
      var s = seg.replace(/\s+/g, '');
      if (s.length < 12 || (s.length - 4) % 8 !== 0) return null;
      // 标准格式：head = [d3, d1, d0], tail = [d2]
      var d0 = s.charAt(2), d1 = s.charAt(1), d2 = s.charAt(s.length - 1), d3 = s.charAt(0);
      if (d0 === d1 || d0 === d2 || d0 === d3 || d1 === d2 || d1 === d3 || d2 === d3) return null;
      var isDefaultBeast = (d0 === '嗷' && d1 === '呜' && d2 === '啊' && d3 === '~');
      // 非默认兽音变体：禁止标点混入字母表、提高最短长度门槛，防止“哈哈哈哈……”误判
      if (!isDefaultBeast) {
        if (s.length < 20) return null;
        if (PUNCT_RE.test(d0) || PUNCT_RE.test(d1) || PUNCT_RE.test(d2) || PUNCT_RE.test(d3)) return null;
      }
      var map = {};
      map[d0] = 0; map[d1] = 1; map[d2] = 2; map[d3] = 3;
      var body = s.slice(3, s.length - 1);
      var counts = [0, 0, 0, 0];
      var out = '';
      var hexBuf = [];
      for (var i = 0; i < body.length; i += 2) {
        var a = map[body.charAt(i)], b = map[body.charAt(i + 1)];
        if (a === undefined || b === undefined) return null;
        counts[a]++; counts[b]++;
        var k = (a << 2) | b;
        var pos = (i >>> 1) % 16;
        var nib = (k - pos + 16) % 16;
        hexBuf.push(nib);
        if (hexBuf.length === 4) {
          var code = (hexBuf[0] << 12) | (hexBuf[1] << 8) | (hexBuf[2] << 4) | hexBuf[3];
          hexBuf = [];
          if (code === 0) return null;
          out += String.fromCharCode(code);
        }
      }
      // 非默认变体要求 4 个字母分布均衡，过滤连续叠字（如“哈哈哈哈……”）
      if (!isDefaultBeast) {
        var total = body.length;
        for (var ci = 0; ci < 4; ci++) {
          if (counts[ci] === 0 || counts[ci] / total > 0.55) return null;
        }
      }
      if (!out || !isReadableText(out)) return null;
      return {
        label: isDefaultBeast ? '兽音译者解码' : ('4字变体解码（' + d0 + d1 + d2 + d3 + '）'),
        text: out
      };
    }

    function findRoar(text) {
      var hits = [];
      var cleaned = String(text || '');
      // 先找完整 4 字符构成的连续段落（允许段内含空格/换行，如“~呜嗷...啊”）
      var lines = cleaned.split(/[\r\n]+/);
      for (var li = 0; li < lines.length; li++) {
        var line = lines[li].trim();
        var whole = decodeRoarSegment(line);
        if (whole) { hits.push(whole); continue; }
        // 在一行内滑动查找纯 4 不同字符连续区间（长度 >= 12）
        var i = 0;
        while (i + 12 <= line.length) {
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
          if (uniq === 4 && j - i >= 12) {
            var cand = line.slice(i, j).replace(/\s+/g, '');
            // 对齐到 (len - 4) % 8 === 0
            var rem = (cand.length - 4) % 8;
            if (rem !== 0 && cand.length - rem >= 12) cand = cand.slice(0, cand.length - rem);
            var dec = decodeRoarSegment(cand);
            if (dec) {
              hits.push(dec);
              i = j;
              continue;
            }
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

    function rot13(s) {
      return s.replace(/[A-Za-z]/g, function (ch) {
        var base = ch <= 'Z' ? 65 : 97;
        return String.fromCharCode(((ch.charCodeAt(0) - base + 13) % 26) + base);
      });
    }

    function scanLocalCiphers(text) {
      if (!text || text.length < 8) return [];
      var results = [], seen = {};
      function addAll(arr) {
        for (var i = 0; i < arr.length; i++) {
          var item = arr[i];
          if (!item || !item.text) continue;
          var k = item.label + '\n' + item.text;
          if (!seen[k]) { seen[k] = true; results.push(item); }
        }
      }
      var cv = decodeCoreValues(text);
      if (cv) addAll([cv]);
      addAll(findRoar(text));
      addAll(findZeroWidth(text));
      addAll(findUrlEncoded(text));
      addAll(decodeMorse(text));
      addAll(findHexEncoded(text));
      addAll(findBase64(text));
      return results;
    }

    function decodeManual(raw) {
      var text = String(raw || '').trim();
      if (!text) return null;
      var auto = scanLocalCiphers(text);
      if (auto.length > 0) return auto[0];
      var b64 = decodeBase64Str(text);
      if (b64) return { label: 'Base64 解码', text: b64 };
      var r = decodeRoarSegment(text);
      if (r) return r;
      if (/^[ -~]+$/.test(text) && /[A-Za-z]{4,}/.test(text)) {
        return { label: 'ROT13 解码', text: rot13(text) };
      }
      return null;
    }

    return {
      scanLocalCiphers: scanLocalCiphers,
      decodeManual: decodeManual,
      decodeRoarSegment: decodeRoarSegment,
      decodeCoreValues: decodeCoreValues,
      decodeMorse: decodeMorse,
      decodeBase64Str: decodeBase64Str,
      rot13: rot13
    };
  })();
