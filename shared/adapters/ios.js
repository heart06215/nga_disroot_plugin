  var HANDLER = 'ngaext';
  var pendingMeta = {};

  var IOS_DB = (function () {
    var dbPromise = null;
    function openDb() {
      if (dbPromise) return dbPromise;
      if (typeof indexedDB === 'undefined') return Promise.resolve(null);
      dbPromise = new Promise(function (resolve) {
        try {
          var req = indexedDB.open('ngaext_ios_cache', 1);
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
        return { url: 'https://pastebin.com' + (p.indexOf('/raw/') === 0 ? p : ('/raw' + p)), format: 'plaintext', host: h };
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
        return { url: 'https://paste.ee' + (p.indexOf('/p/') === 0 ? ('/r/' + p.slice(3)) : p), format: 'plaintext', host: h };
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

  var Platform = {
    request: function (cbId, url, pws, extraHosts) {
      var plainInfo = plainPasteRawUrl(url);
      var isNote = PrivateBin.isNoteUrl(url);
      var fetchUrl = plainInfo ? plainInfo.url : (isNote ? PrivateBin.noteApiUrl(url) : url);
      pendingMeta[cbId] = { url: url, pws: pws || [], isNote: isNote, plainInfo: plainInfo };
      IOS_DB.get(url).then(function (cached) {
        if (cached && cached.ok) {
          delete pendingMeta[cbId];
          window.__ngaext.onResult(cbId, cached);
          return;
        }
        if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers[HANDLER]) {
          window.webkit.messageHandlers[HANDLER].postMessage({
            cbId: cbId, url: fetchUrl, passwords: pws || [], extraHosts: extraHosts || [], plain: !!plainInfo
          });
          return;
        }
        if (window.NgaExtBridge && window.NgaExtBridge.request) {
          window.NgaExtBridge.request(cbId, fetchUrl, JSON.stringify(pws || []), JSON.stringify(extraHosts || []));
          return;
        }
        delete pendingMeta[cbId];
        window.__ngaext.onResult(cbId, { ok: false, error: '原生桥接不可用' });
      });
    },
    clearCache: function () { IOS_DB.clear(); },
    cacheStats: function () { return IOS_DB.stats(); }
  };

  function wrapIosResult() {
    var orig = window.__ngaext.onResult;
    window.__ngaext.onResult = function (cbId, jsonStr) {
      var meta = pendingMeta[cbId];
      delete pendingMeta[cbId];
      var msg;
      try { msg = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr; } catch (e) {
        return orig(cbId, { ok: false, error: '结果解析失败' });
      }
      if (!meta || (msg && typeof msg.text === 'string') || !msg || !msg.ok || !msg.body) {
        return orig(cbId, msg);
      }
      if (meta.plainInfo) {
        var payload = {
          ok: true, plain: true, text: msg.body,
          format: meta.plainInfo.format, domain: meta.plainInfo.host, chars: msg.body.length
        };
        IOS_DB.put(meta.url, payload);
        return orig(cbId, payload);
      }
      var work = meta.isNote
        ? PrivateBin.decryptNote(msg.body, meta.url, meta.pws)
        : PrivateBin.decrypt(msg.body, meta.url, meta.pws);
      work.then(function (payload) {
        if (payload && payload.ok) IOS_DB.put(meta.url, payload);
        orig(cbId, payload);
      }, function (e) {
        orig(cbId, { ok: false, error: String((e && e.message) || e || '解密失败') });
      });
    };
  }
