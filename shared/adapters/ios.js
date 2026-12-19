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

  var Platform = {
    request: function (cbId, url, pws, extraHosts) {
      var isNote = PrivateBin.isNoteUrl(url);
      var fetchUrl = isNote ? PrivateBin.noteApiUrl(url) : url;
      pendingMeta[cbId] = { url: url, pws: pws || [], isNote: isNote };
      IOS_DB.get(url).then(function (cached) {
        if (cached && cached.ok) {
          delete pendingMeta[cbId];
          window.__ngaext.onResult(cbId, cached);
          return;
        }
        if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers[HANDLER]) {
          window.webkit.messageHandlers[HANDLER].postMessage({
            cbId: cbId, url: fetchUrl, passwords: pws || [], extraHosts: extraHosts || []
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
