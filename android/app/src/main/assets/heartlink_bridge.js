/*
 * HeartLink 桥接脚本 v1
 *
 * 只做四件事：
 *   1. Notification 垫片 —— WebView 没有 Web Notifications API，把站点的
 *      new Notification(...) 转成系统通知（弹不弹由站点自己决定）。
 *   2. Blob 导出截获 —— 站点导出是 a.href=URL.createObjectURL(blob); a.click()，
 *      WebView 的 DownloadListener 读不了 blob: 地址，这里读成 data URL 交原生落盘。
 *   3. Permissions API 兜底 —— WebView 不实现 navigator.permissions.query。
 *   4. 网易云搜索接管 —— 页面原本走第三方 CORS 代理，这里换成原生桥 + weapi 加密，
 *      直连 music.163.com 官方接口。
 *
 * 注入点：assets/heartlink_bridge.js（document-start，幂等）。
 */
(function () {
  'use strict';
  if (window.__hlBridge) return;
  window.__hlBridge = true;

  var DEBUG = false;
  window.__hlDebug = [];

  function native() {
    return (window.HeartLinkNative && typeof window.HeartLinkNative.postMessage === 'function')
      ? window.HeartLinkNative : (window.AndroidNotify || null);
  }

  function post(title, body, icon, tag) {
    title = String(title || '').trim();
    body = String(body || '').trim();
    if (!title && !body) return false;
    var n = native();
    if (!n || typeof n.postMessage !== 'function') return false;
    try {
      n.postMessage(JSON.stringify({
        title: title || 'HeartLink',
        body: body,
        icon: String(icon || ''),
        tag: String(tag || '')
      }));
      if (DEBUG) window.__hlDebug.push({ t: Date.now(), title: title, body: body });
      return true;
    } catch (e) {
      if (DEBUG) window.__hlDebug.push({ error: String(e) });
      return false;
    }
  }

  /* ============ 1. Notification 垫片 ============ */

  function HLNotification(title, options) {
    if (!(this instanceof HLNotification)) return new HLNotification(title, options);
    options = options || {};
    this.title = String(title || '');
    this.body = String(options.body || '');
    this.tag = options.tag || '';
    this.icon = options.icon || '';
    this.onclick = null;
    this.onshow = null;
    this.onclose = null;
    this.onerror = null;
    post(this.title, this.body, this.icon, this.tag);
  }
  Object.defineProperty(HLNotification, 'permission', {
    value: 'granted', writable: false, configurable: false
  });
  HLNotification.requestPermission = function (cb) {
    if (typeof cb === 'function') { try { cb('granted'); } catch (e) {} }
    return Promise.resolve('granted');
  };
  HLNotification.maxActions = 0;
  HLNotification.prototype.close = function () {};
  HLNotification.prototype.addEventListener = function () {};
  HLNotification.prototype.removeEventListener = function () {};
  HLNotification.prototype.dispatchEvent = function () {};

  // WebView 内核可能暴露只读的 Notification，普通赋值会静默失败 → 用 defineProperty
  try {
    Object.defineProperty(window, 'Notification', {
      value: HLNotification, writable: true, configurable: true
    });
  } catch (e) {
    try { window.Notification = HLNotification; } catch (e2) {}
  }

  /* 站点有 ServiceWorker 分支时优先走 ready/controller，WebView 不实现 → Promise 永挂 */
  try {
    var sw = navigator.serviceWorker;
    if (sw) {
      try { Object.defineProperty(sw, 'ready', { value: undefined, configurable: true }); } catch (e) {}
      try { Object.defineProperty(sw, 'controller', { value: null, configurable: true }); } catch (e) {}
    }
  } catch (e) {}

  /* ============ 2. Blob 导出截获 ============ */

  var urlToBlob = {};
  try {
    var origCreate = URL.createObjectURL.bind(URL);
    URL.createObjectURL = function (obj) {
      var u = origCreate(obj);
      try {
        if (obj && typeof Blob !== 'undefined' && obj instanceof Blob) urlToBlob[u] = obj;
      } catch (e) {}
      return u;
    };
    var origRevoke = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = function (u) {
      setTimeout(function () { delete urlToBlob[u]; }, 15000);
      return origRevoke(u);
    };
  } catch (e) {}

  function saveBlobAs(href, filename, mime) {
    var blob = urlToBlob[href];
    if (!blob) return false;
    var n = native();
    if (!n || typeof n.saveFile !== 'function') return false;
    try {
      var reader = new FileReader();
      reader.onload = function () {
        try {
          n.saveFile(String(filename || 'HeartLink_export'),
                     String(mime || blob.type || ''), String(reader.result));
        } catch (e) {}
      };
      reader.readAsDataURL(blob);   // -> data:<mime>;base64,...
      return true;
    } catch (e) {
      return false;
    }
  }

  function anchorHref(a) {
    try { return String(a.href || a.getAttribute('href') || ''); } catch (e) { return ''; }
  }

  var handledAnchors = [];

  function trySaveAnchor(a) {
    var href = anchorHref(a);
    if (href.indexOf('blob:') !== 0) return false;
    var name = '';
    try { name = a.download || a.getAttribute('download') || ''; } catch (e) {}
    if (!name) {
      // 站点把文件名放在 download 属性上；拿不到就按时间命名
      name = 'HeartLink_export_' + Date.now();
    }
    return saveBlobAs(href, name, '');
  }

  // 主拦截：patch 原型方法，不依赖事件冒泡（游离节点也能命中）
  try {
    var origAnchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      try { if (trySaveAnchor(this)) return undefined; } catch (e) {}
      return origAnchorClick.apply(this, arguments);
    };
  } catch (e) {}

  // 次级拦截：真实点击（元素已在 DOM 中）
  document.addEventListener('click', function (ev) {
    try {
      var a = ev.target && ev.target.closest ? ev.target.closest('a[download]') : null;
      if (!a) return;
      if (trySaveAnchor(a)) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    } catch (e) {}
  }, true);

  try {
    var origOpen = window.open;
    window.open = function (u, t, f) {
      try {
        if (typeof u === 'string' && u.indexOf('blob:') === 0) {
          if (saveBlobAs(u, 'HeartLink_export', '')) return null;
        }
      } catch (e) {}
      return origOpen.call(window, u, t, f);
    };
  } catch (e) {}

  /* ============ 3. Permissions API 兜底 ============ */

  try {
    if (!navigator.permissions || typeof navigator.permissions.query !== 'function') {
      var perms = { query: function (d) {
        var name = (d && d.name) || '';
        var state = (name === 'microphone' || name === 'camera' || name === 'notifications')
          ? 'granted' : 'prompt';
        return Promise.resolve({ name: name, state: state, onchange: null });
      }};
      Object.defineProperty(navigator, 'permissions', {
        value: perms, configurable: true, writable: false
      });
    }
  } catch (e) {}

  /* ============ 4. 网易云：原生桥 + weapi ============ */

  var HL_HOST = 'https://music.163.com';
  var pending = {};
  var seq = 0;

  window.__hlHttpDone = function (id, res) {
    var p = pending[id];
    if (!p) return;
    delete pending[id];
    clearTimeout(p.timer);
    res = res || {};
    if (res.error) { p.reject(new Error(String(res.error))); return; }
    p.resolve({ status: res.status || 0, body: res.body == null ? '' : String(res.body) });
  };

  /**
   * 走原生桥发请求。WebView 里 fetch 到 music.163.com 会被 CORS 拦，
   * 所以必须由 Native 代发（Java 侧不处理加解密，只转发）。
   */
  function hlHttp(method, url, headers, body) {
    return new Promise(function (resolve, reject) {
      var n = window.HeartLinkNative;
      if (!n || typeof n.httpRequest !== 'function') {
        reject(new Error('native bridge unavailable'));
        return;
      }
      var id = 'req' + (++seq) + '_' + Date.now();
      var timer = setTimeout(function () {
        delete pending[id];
        reject(new Error('timeout'));
      }, 25000);
      pending[id] = { resolve: resolve, reject: reject, timer: timer };
      try {
        n.httpRequest(id, String(method || 'GET'), String(url),
                      JSON.stringify(headers || {}), body == null ? '' : String(body));
      } catch (e) {
        clearTimeout(timer);
        delete pending[id];
        reject(e);
      }
    });
  }

  /* ---- weapi 加密（纯前端：crypto.subtle + BigInt） ---- */
  var __WEAPI_KEY = '0CoJUm6Qyw8W8jud';
  var __WEAPI_IV = '0102030405060708';
  var __WEAPI_B62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

  function __aesCbc(text, keyStr) {
    var enc = new TextEncoder();
    return crypto.subtle.importKey('raw', enc.encode(keyStr), { name: 'AES-CBC' }, false, ['encrypt'])
      .then(function (key) {
        return crypto.subtle.encrypt({ name: 'AES-CBC', iv: enc.encode(__WEAPI_IV) }, key, enc.encode(text));
      })
      .then(function (buf) {
        var bytes = new Uint8Array(buf), bin = '';
        for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return btoa(bin);
      });
  }

  function __rsa(text) {
    var n = BigInt('0x00e0b509f6259df8642dbc35662901477df22677ec152b5ff68ace615bb7b725152b3ab17a876aea8a5aa76d2e417629ec4ee341f56135fccf695280104e0312ecbda92557c93870114af6c9d05c4f7f0c3685b7a46bee255932575cce10b424d813cfe4875d3e82047b97ddef52741d546b8e289dc6935b3ece0462db0a22b8e7');
    var e = 65537n;
    var rev = text.split('').reverse().join('');
    var hex = '';
    for (var i = 0; i < rev.length; i++) {
      var h = rev.charCodeAt(i).toString(16);
      hex += (h.length < 2 ? '0' : '') + h;
    }
    var m = BigInt('0x' + hex);
    var r = 1n, b = m % n, x = e;
    while (x > 0n) { if (x & 1n) r = (r * b) % n; b = (b * b) % n; x >>= 1n; }
    var o = r.toString(16);
    while (o.length < 256) o = '0' + o;
    return o;
  }

  function __weapi(obj) {
    var text = JSON.stringify(obj);
    var sk = '';
    for (var i = 0; i < 16; i++) sk += __WEAPI_B62[Math.floor(Math.random() * 62)];
    return __aesCbc(text, __WEAPI_KEY)
      .then(function (first) { return __aesCbc(first, sk); })
      .then(function (params) { return { params: params, encSecKey: __rsa(sk) }; });
  }

  var NCM_HEADERS = {
    'Referer': 'https://music.163.com/',
    'Origin': 'https://music.163.com',
    'Content-Type': 'application/x-www-form-urlencoded',
    'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36'
  };

  function weapiPost(path, obj) {
    return __weapi(obj).then(function (body) {
      var form = 'params=' + encodeURIComponent(body.params) +
                 '&encSecKey=' + encodeURIComponent(body.encSecKey);
      return hlHttp('POST', HL_HOST + '/weapi' + path, NCM_HEADERS, form);
    }).then(function (r) {
      if (!r.body) throw new Error('empty response');
      return JSON.parse(r.body);
    });
  }

  /* 搜索：weapi 优先，官方 /api 兜底 */
  function apiSearch(key) {
    var form = 's=' + encodeURIComponent(key) + '&type=1&limit=30&offset=0';
    return hlHttp('POST', HL_HOST + '/api/search/get', NCM_HEADERS, form)
      .then(function (r) { return JSON.parse(r.body || '{}'); });
  }

  function normalize(list) {
    var seen = {};
    return (list || []).filter(function (s) {
      if (!s || !s.id || seen[s.id]) return false;
      seen[s.id] = 1;
      return true;
    }).map(function (s) {
      var artist = '';
      if (s.artists && s.artists.length) artist = s.artists[0].name || '';
      else if (s.ar && s.ar.length) artist = s.ar[0].name || '';
      var cover = '';
      if (s.album && s.album.picUrl) cover = s.album.picUrl;
      else if (s.al && s.al.picUrl) cover = s.al.picUrl;
      return {
        id: s.id,
        name: s.name || '',
        artist: artist,
        url: '',
        cover: cover
      };
    }).filter(function (s) { return s.name; });
  }

  /* 直链：weapi v1 优先，老 /api 兜底 */
  function weapiSongUrl(songId) {
    return weapiPost('/song/enhance/player/url/v1', {
      ids: '[' + songId + ']', level: 'exhigh', encodeType: 'aac', csrf_token: ''
    }).then(function (j) {
      var d = (j && j.data && j.data[0]) ? j.data[0] : null;
      return d && d.url ? forceHttps(d.url) : null;
    });
  }

  function apiSongUrl(songId) {
    var url = HL_HOST + '/api/song/enhance/player/url?ids=%5B' + songId + '%5D&br=320000';
    return hlHttp('GET', url, NCM_HEADERS, null).then(function (r) {
      var j = JSON.parse(r.body || '{}');
      var d = (j && j.data && j.data[0]) ? j.data[0] : null;
      return d && d.url ? forceHttps(d.url) : null;
    });
  }

  // 页面在 https 下运行，音频直链若是 http 会被 WebView 当混合内容拦掉
  function forceHttps(u) {
    return String(u).replace(/^http:\/\//i, 'https://');
  }

  function getSongUrl(songId) {
    return weapiSongUrl(songId).catch(function () {
      return apiSongUrl(songId);
    }).catch(function () { return null; });
  }

  function searchSongs(key) {
    return weapiPost('/search/get', {
      s: key, type: 1, limit: 30, offset: 0, csrf_token: ''
    }).then(function (j) {
      var songs = (j.result && j.result.songs) ? j.result.songs : (j.songs || []);
      return normalize(songs);
    }).catch(function () {
      return apiSearch(key).then(function (j) {
        var songs = (j.result && j.result.songs) ? j.result.songs : [];
        return normalize(songs);
      });
    }).catch(function () { return []; });
  }

  /* ---- 接管页面里的搜索入口 ---- */

  function toastSafe(msg) {
    try {
      if (typeof window.toast === 'function') { window.toast(msg); return; }
    } catch (e) {}
    try { console.log('[HeartLink]', msg); } catch (e) {}
  }

  // 给搜索结果补直链：只补前几首，避免一次打十几个请求
  function fillTopUrls(list, n) {
    var head = list.slice(0, n);
    return Promise.all(head.map(function (s) {
      return getSongUrl(s.id).then(function (u) { if (u) s.url = u; return s; })
        .catch(function () { return s; });
    })).then(function () { return list; });
  }

  function hlSearch(key) {
    return searchSongs(key).then(function (list) {
      if (!list.length) return list;
      return fillTopUrls(list, 3);
    });
  }

  /*
   * 页面整个 script 包在 (function(){ 'use strict'; ... })() 里，
   * ncmAddToPlaylist / musicPlaylist 都是闭包局部变量，外部拿不到 —— 这正是
   * 上一版「能搜到歌但加入歌单失败」的原因。
   * 这里不碰页面代码，改为程序化驱动页面自己的第 ③ 个入口：
   * 把直链填进 #ncmDirectUrlInput，再点 #ncmDirectUrlBtn，
   * 让闭包内的 ncmAddDirectUrl -> ncmAddToPlaylist -> renderMusicTracks 正常跑完。
   */
  function pushToPlaylist(name, url) {
    var input = document.getElementById('ncmDirectUrlInput');
    var btn = document.getElementById('ncmDirectUrlBtn');
    if (!input || !btn) return 'no-anchor';
    var nameEl = document.getElementById('ncmDirectUrlName');
    if (nameEl) nameEl.value = String(name || '');
    input.value = String(url || '');
    var before = input.value;
    try {
      btn.click();
    } catch (e) {
      return 'click-error';
    }
    // 页面成功加入后会清空输入框
    if (input.value === '' || input.value !== before) return 'ok';
    return 'not-consumed';
  }

  function copyText(t) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(t);
        return true;
      }
    } catch (e) {}
    try {
      var ta = document.createElement('textarea');
      ta.value = t;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      return true;
    } catch (e) {
      return false;
    }
  }

  function renderResults(list) {
    var box = document.getElementById('ncmResults');
    if (!box) return;
    if (!list.length) {
      box.innerHTML = '<div class="ncm-empty">没搜到，换个关键词或直接粘贴音频直链</div>';
      return;
    }
    box.innerHTML = '';
    list.forEach(function (s) {
      var row = document.createElement('div');
      row.className = 'ncm-result-item';

      var strong = document.createElement('strong');
      strong.textContent = s.name + (s.artist ? ' - ' + s.artist : '');

      var span = document.createElement('span');
      span.textContent = s.url ? '可播放' : '需获取';

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = '加入歌单';
      btn.addEventListener('click', function () {
        var label = s.name + (s.artist ? ' - ' + s.artist : '');
        var add = function (url) {
          if (!url) {
            span.textContent = '获取失败';
            toastSafe('这首歌可能需要 VIP、已下架或需要登录');
            return;
          }
          var state = pushToPlaylist(label, url);
          if (state === 'ok') {
            s.url = url;
            span.textContent = '已加入';
            return;
          }
          // 兜底：万一页面以后把接口挂到了全局
          try {
            if (typeof window.ncmAddToPlaylist === 'function') {
              window.ncmAddToPlaylist({ name: label, url: url });
              s.url = url;
              span.textContent = '已加入';
              return;
            }
          } catch (e) {}
          var copied = copyText(url);
          span.textContent = '加入失败';
          toastSafe(copied
            ? '自动加入没成功，直链已复制到剪贴板：粘贴到「③ 粘贴音频直链」即可'
            : '自动加入没成功，可手动把音频链接粘贴到「③ 粘贴音频直链」');
        };
        if (s.url) { add(s.url); return; }
        span.textContent = '获取中…';
        getSongUrl(s.id).then(function (u) {
          if (u) s.url = u;
          add(u);
        }).catch(function () { span.textContent = '获取失败'; });
      });

      row.appendChild(strong);
      row.appendChild(span);
      row.appendChild(btn);
      box.appendChild(row);
    });
  }

  function hlDoSearch() {
    var input = document.getElementById('ncmSearchInput');
    var key = input ? String(input.value || '').trim() : '';
    if (!key) { toastSafe('输入歌名或歌手再搜索'); return; }
    var box = document.getElementById('ncmResults');
    if (box) box.innerHTML = '<div class="ncm-loading">搜索中…</div>';
    hlSearch(key).then(renderResults).catch(function () {
      if (box) box.innerHTML = '<div class="ncm-empty">搜索失败，可手动粘贴音频直链</div>';
    });
  }

  var wired = false;

  function wire() {
    if (wired) return true;
    var btn = document.getElementById('ncmSearchBtn');
    if (!btn) return false;

    // 覆盖全局函数，兼容页面内部其他调用点（如梦角自动推歌）
    try { window.ncmSearchSongs = hlSearch; } catch (e) {}
    try { window.ncmGetSongUrl = getSongUrl; } catch (e) {}

    // 重绑按钮：clone 一份清掉旧监听，确保点击走新逻辑
    try {
      var fresh = btn.cloneNode(true);
      btn.parentNode.replaceChild(fresh, btn);
      fresh.addEventListener('click', hlDoSearch);
    } catch (e) {
      btn.addEventListener('click', hlDoSearch);
    }

    var input = document.getElementById('ncmSearchInput');
    if (input) {
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); hlDoSearch(); }
      });
    }
    wired = true;
    return true;
  }

  if (!wire()) {
    var tries = 0;
    var timer = setInterval(function () {
      tries++;
      if (wire() || tries > 300) clearInterval(timer);
    }, 200);
  }
})();
