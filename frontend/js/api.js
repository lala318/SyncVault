/**
 * SyncVault 统一 HTTP 请求封装（原生 fetch）
 * ------------------------------------------------------------------
 * - 所有页面只通过本文件与后端交互（契约见 docs/API.md）
 * - 统一处理 { code, message, data } 响应结构、超时与错误提示
 * - 后端不可达时按配置自动降级到本地演示后端（SV.mock）
 */
(function () {
  'use strict';

  var cfg = window.SV_CONFIG || {};
  var base = String(cfg.apiBase || 'http://localhost:5000/api').replace(/\/+$/, '');

  var mode = null;        // 'real' | 'mock'
  var modePromise = null; // 探测 Promise（只探测一次）

  function ApiError(code, message) {
    var err = new Error(message || '请求失败');
    err.name = 'ApiError';
    err.code = code;
    err.isApiError = true;
    return err;
  }

  function forcedMode() {
    try {
      var q = new URLSearchParams(window.location.search);
      if (q.get('mock') === '1') return 'mock';
      if (q.get('mock') === '0') return 'real';
    } catch (e) { /* ignore */ }
    if (cfg.mock === 'always') return 'mock';
    if (cfg.mock === 'never') return 'real';
    return null;
  }

  function fetchWithTimeout(url, options, timeout) {
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = null;
    var opts = Object.assign({}, options || {});
    if (ctrl) {
      opts.signal = ctrl.signal;
      timer = setTimeout(function () { ctrl.abort(); }, timeout || 8000);
    }
    return fetch(url, opts).then(
      function (res) { if (timer) clearTimeout(timer); return res; },
      function (err) { if (timer) clearTimeout(timer); throw err; }
    );
  }

  // 探测后端是否在线：优先请求匿名健康检查端点，避免未登录时产生 401 报错
  function probeBackend() {
    return fetchWithTimeout(base + '/health', { method: 'GET', headers: { Accept: 'application/json' } }, cfg.probeTimeout || 1800)
      .then(function () { return true; })
      .catch(function () { return false; });
  }

  function ensureMode() {
    if (mode) return Promise.resolve(mode);
    if (modePromise) return modePromise;
    modePromise = (function () {
      var forced = forcedMode();
      if (forced) {
        mode = forced;
        return Promise.resolve(mode);
      }
      return probeBackend().then(function (ok) {
        mode = ok ? 'real' : 'mock';
        if (mode === 'mock') {
          console.info('[SyncVault] 未检测到后端服务（' + base + '），已自动切换到本地演示模式（Mock）。');
        }
        return mode;
      });
    })();
    return modePromise;
  }

  function toApiError(err) {
    if (err && err.isApiError) {
      return err instanceof Error ? err : ApiError(err.code || 400, err.message);
    }
    return err;
  }

  /**
   * 通用请求
   * @param {string} method  GET / POST / PATCH ...
   * @param {string} path    以 / 开头的接口路径，如 /orders
   * @param {object} [opts]  { query, body }
   */
  function request(method, path, opts) {
    opts = opts || {};
    return ensureMode().then(function (currentMode) {
      if (currentMode === 'mock') {
        var mockToken = (!opts.skipAuthHeader && window.SV && SV.auth && SV.auth.getToken) ? SV.auth.getToken() : '';
        return window.SV.mock.handle(method, path, { query: opts.query || {}, body: opts.body || {}, token: mockToken }).catch(function (err) {
          var e = toApiError(err);
          if (e && Number(e.code) === 401 && path !== '/auth/login') {
            if (!opts.skipAuthRedirect && window.SV && SV.auth) SV.auth.handleUnauthorized();
          }
          throw e;
        });
      }

      var url;
      try {
        url = new URL(base + path);
      } catch (e) {
        return Promise.reject(ApiError(0, '接口地址配置有误：' + base + path));
      }
      if (opts.query) {
        Object.keys(opts.query).forEach(function (k) {
          var v = opts.query[k];
          if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
        });
      }
      if (path !== '/auth/login' && path !== '/users/directory') {
        // 后台静默同步用户姓名目录，用于单据/流水显示新建账号的操作人姓名
        prefetchUserDirectory();
      }

      var headers = { Accept: 'application/json' };
      if (!opts.skipAuthHeader && window.SV && SV.auth && SV.auth.getToken()) {
        headers['Authorization'] = 'Bearer ' + SV.auth.getToken();
      }
      var init = { method: method, headers: headers };
      if (opts.body !== undefined && opts.body !== null) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(opts.body);
      }

      return fetchWithTimeout(url.toString(), init, cfg.requestTimeout || 8000).then(
        function (res) {
          return res.text().then(function (text) {
            var payload = null;
            if (text) {
              try { payload = JSON.parse(text); } catch (e) { payload = null; }
            }
            var bizCode = payload && payload.code;
            if (res.status === 401 || bizCode === 401) {
              var unauthorizedMsg = (payload && payload.message) || '登录已过期，请重新登录';
              if (!opts.skipAuthRedirect && path !== '/auth/login' && window.SV && SV.auth) {
                SV.auth.handleUnauthorized();
              }
              throw ApiError(401, unauthorizedMsg);
            }
            if (!res.ok) {
              var msg = (payload && (payload.message || payload.title || payload.detail)) || (res.status === 403 ? '当前账号无权执行此操作' : ('请求失败（HTTP ' + res.status + '）'));
              throw ApiError((payload && payload.code) || res.status, msg);
            }
            // 统一响应结构 { code, message, data }
            if (payload && typeof payload === 'object' && !Array.isArray(payload) &&
                Object.prototype.hasOwnProperty.call(payload, 'code')) {
              if (payload.code !== 200) {
                throw ApiError(payload.code, payload.message || '操作失败');
              }
              return payload.data;
            }
            return payload;
          });
        },
        function (err) {
          if (err && err.isApiError) throw err;
          throw ApiError(0, '无法连接后端服务，请确认后端已启动（' + base + '）');
        }
      );
    });
  }

  /* ----------------------------- 后端 DTO → 前端视图模型 ----------------------------- */
  // 后端只返回 operatorId，前端展示名字：优先当前登录人、动态姓名目录、内置种子用户
  var KNOWN_USERS = { 1: '潘子衡', 2: '李娜', 3: '王强' };
  var directoryMap = {};
  var directoryPromise = null;
  function prefetchUserDirectory() {
    if (directoryPromise) return directoryPromise;
    if (window.SV && SV.auth && SV.auth.isLoggedIn && !SV.auth.isLoggedIn()) return Promise.resolve(directoryMap);
    directoryPromise = request('GET', '/users/directory').then(function (list) {
      (Array.isArray(list) ? list : []).forEach(function (u) { directoryMap[Number(u.id)] = u.name; });
      return directoryMap;
    }).catch(function () {
      directoryPromise = null;
      return directoryMap;
    });
    return directoryPromise;
  }
  function operatorName(id) {
    var op = cfg.operator || {};
    if (id == null) return '';
    if (Number(id) === 0) return '客户商城';
    if (Number(id) === Number(op.id) && op.name) return op.name;
    return directoryMap[Number(id)] || KNOWN_USERS[Number(id)] || ('操作员 #' + id);
  }

  function signed(n) {
    n = Number(n) || 0;
    return (n > 0 ? '+' : '') + n;
  }

  // 单据：补齐 operatorName / completedAt / shippedAt（幂等，Mock 模式下原样返回）
  function normalizeOrder(o) {
    if (!o || typeof o !== 'object') return o;
    if (o.operatorName === undefined) {
      o.operatorName = o.source === 'Customer'
        ? ('客户商城' + (o.customerOrderNo ? ' · ' + o.customerOrderNo : ''))
        : operatorName(o.operatorId);
    }
    if (o.status === 'Completed' && !o.completedAt) o.completedAt = o.updatedAt;
    if ((o.status === 'InTransit' || (o.status === 'Completed' && o.orderType === 'Transfer')) && !o.shippedAt) {
      o.shippedAt = o.updatedAt;
    }
    return o;
  }

  // 流水：后端字段 availableDelta/lockedDelta/availableAfter/lockedAfter → 前端 changeQty/afterQty/remark
  function normalizeLog(l) {
    if (!l || typeof l !== 'object' || l.availableDelta === undefined) return l;
    var a = Number(l.availableDelta) || 0;
    var k = Number(l.lockedDelta) || 0;
    if (l.changeQty === undefined) l.changeQty = a !== 0 ? a : k;
    if (l.afterQty === undefined) l.afterQty = l.availableAfter;
    if (l.operatorName === undefined) l.operatorName = operatorName(l.operatorId);
    if (!l.remark) l.remark = '可用 ' + signed(a) + ' · 锁定 ' + signed(k) + '（锁定后 ' + l.lockedAfter + '）';
    return l;
  }

  // 仓库：兼容后端 address 与 Mock location 字段
  function normalizeWarehouse(w) {
    if (!w || typeof w !== 'object') return w;
    if (w.location === undefined && w.address !== undefined) w.location = w.address;
    if (w.address === undefined && w.location !== undefined) w.address = w.location;
    return w;
  }

  function mapList(fn) {
    return function (data) { return Array.isArray(data) ? data.map(fn) : data; };
  }

  // 在真实模式下先确保用户姓名目录就绪，避免首次渲染新账号时闪现「操作员 #id」
  function withDirectory(fn) {
    return function (data) {
      if (mode !== 'real' || (window.SV && SV.auth && SV.auth.isLoggedIn && !SV.auth.isLoggedIn())) {
        return fn(data);
      }
      return prefetchUserDirectory().then(function () { return fn(data); });
    };
  }

  var api = {
    ensureMode: ensureMode,
    getMode: function () { return mode; },
    ApiError: ApiError,

    /* 登录认证 */
    login: function (username, password) {
      return request('POST', '/auth/login', {
        body: { username: username, password: password },
        skipAuthHeader: true,
        skipAuthRedirect: true
      });
    },
    getMe: function (opts) {
      opts = opts || {};
      return request('GET', '/auth/me', { skipAuthRedirect: opts.skipAuthRedirect !== false });
    },

    /* 本人改密 / 账号管理（账号管理仅 Admin 可用，非 Admin 后端一律 403） */
    changePassword: function (oldPassword, newPassword) {
      return request('PUT', '/auth/password', { body: { oldPassword: oldPassword, newPassword: newPassword } });
    },
    getUsers: function (params) {
      return request('GET', '/users', { query: params || {} });
    },
    createUser: function (payload) {
      return request('POST', '/users', { body: payload });
    },
    updateUser: function (userId, payload) {
      return request('PUT', '/users/' + encodeURIComponent(userId), { body: payload });
    },
    resetUserPassword: function (userId, newPassword) {
      return request('PUT', '/users/' + encodeURIComponent(userId) + '/password', { body: { newPassword: newPassword } });
    },
    getUserDirectory: prefetchUserDirectory,
    refreshUserDirectory: function () {
      directoryPromise = null;
      return prefetchUserDirectory();
    },

    /* 仓库 */
    getWarehouses: function () {
      return request('GET', '/warehouses').then(mapList(normalizeWarehouse));
    },
    createWarehouse: function (payload) {
      return request('POST', '/warehouses', { body: payload }).then(normalizeWarehouse);
    },
    updateWarehouse: function (warehouseId, payload) {
      return request('PUT', '/warehouses/' + encodeURIComponent(warehouseId), { body: payload }).then(normalizeWarehouse);
    },
    deleteWarehouse: function (warehouseId) {
      return request('DELETE', '/warehouses/' + encodeURIComponent(warehouseId));
    },

    /* 商品 */
    getProducts: function (keyword) {
      return request('GET', '/products', { query: { keyword: keyword || '' } });
    },
    createProduct: function (payload) {
      return request('POST', '/products', { body: payload });
    },
    updateProduct: function (productId, payload) {
      return request('PUT', '/products/' + encodeURIComponent(productId), { body: payload });
    },

    /* 库存 */
    getInventories: function (warehouseId) {
      return request('GET', '/inventories', { query: { warehouseId: warehouseId } });
    },
    getInventoryLogs: function (params) {
      params = params || {};
      return request('GET', '/inventory-logs', {
        query: { warehouseId: params.warehouseId, productId: params.productId }
      }).then(withDirectory(mapList(normalizeLog)));
    },

    /* 单据 */
    getOrders: function (params) {
      params = params || {};
      return request('GET', '/orders', {
        query: { warehouseId: params.warehouseId, status: params.status }
      }).then(withDirectory(mapList(normalizeOrder)));
    },
    createOrder: function (payload) {
      return request('POST', '/orders', { body: payload }).then(withDirectory(normalizeOrder));
    },
    updateOrderStatus: function (orderId, targetStatus, operatorId) {
      return request('PATCH', '/orders/' + encodeURIComponent(orderId) + '/status', {
        body: { targetStatus: targetStatus, operatorId: operatorId }
      }).then(withDirectory(normalizeOrder));
    },
    normalizeOrder: normalizeOrder
  };

  window.SV = window.SV || {};
  window.SV.api = api;
  window.SV.ApiError = ApiError;
})();
