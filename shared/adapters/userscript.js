// ==UserScript==
// @name         NGA 网页文本转译 (disroot / PrivateBin)
// @namespace    https://github.com/heart06215/nga_disroot_plugin
// @version      __NGAEXT_VERSION__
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
__SHARED_PRIVATEBIN__
__SHARED_DECODERS__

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

__SHARED_CORE__
})();
