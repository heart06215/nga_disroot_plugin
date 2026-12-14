  var BRIDGE = 'NgaExtBridge';
  var Platform = {
    request: function (cbId, url, pws, extraHosts) {
      if (!window[BRIDGE] || !window[BRIDGE].request) {
        throw new Error('原生桥接不可用');
      }
      if (window[BRIDGE].request.length === 3) {
        window[BRIDGE].request(cbId, url, JSON.stringify(pws || []));
      } else {
        window[BRIDGE].request(cbId, url, JSON.stringify(pws || []), JSON.stringify(extraHosts || []));
      }
    },
    clearCache: function () {
      if (window[BRIDGE] && window[BRIDGE].clearCache) window[BRIDGE].clearCache();
    },
    cacheStats: function () {
      if (window[BRIDGE] && window[BRIDGE].cacheStats) return window[BRIDGE].cacheStats();
      return null;
    }
  };
