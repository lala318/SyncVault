(function () {
  'use strict';

  /* ===================== 配置与常量 ===================== */
  var params = new URLSearchParams(window.location.search);
  var API_BASE = (params.get('api') || 'http://localhost:5000/api').replace(/\/+$/, '');
  var HUB_URL = API_BASE.slice(0, API_BASE.length - (API_BASE.endsWith('/api') ? 4 : 0)) + '/hubs/inventory';
  var AUTH_KEY = 'syncvault_shop_auth_v1';
  var MODE_KEY = 'sv_shop_mode_v1';
  var MOCK_DB_KEY = 'sv_shop_mock_db_v1';

  var STATUS_META = {
    Pending:          { label: '待处理',     cls: 'badge-pending',   step: 1 },
    PartialCompleted: { label: '部分已出库', cls: 'badge-partial',   step: 2 },
    Completed:        { label: '已完成',     cls: 'badge-completed', step: 3 },
    Cancelled:        { label: '已取消',     cls: 'badge-cancelled', step: 0 }
  };
  var SUB_STATUS_META = {
    Pending:   { label: '待处理', cls: 'badge-pending' },
    InTransit: { label: '配送中', cls: 'badge-partial' },
    Completed: { label: '已完成', cls: 'badge-completed' },
    Cancelled: { label: '已取消', cls: 'badge-cancelled' }
  };
  var WAREHOUSES = {
    1: { name: 'A仓', address: '上海市浦东新区' },
    2: { name: 'B仓', address: '苏州市工业园区' },
    3: { name: 'C仓', address: '杭州市余杭区' }
  };

  /* ===================== 全局状态 ===================== */
  var state = {
    mode: params.get('mode') === 'mock' ? 'mock' : (params.get('mode') === 'api' ? 'api' : null), // null = 自动检测中
    modeReady: false,
    view: 'shop',
    user: null,
    token: '',
    categories: [],
    products: [],
    productsLoading: true,
    productError: '',
    filters: { keyword: '', category: '', sort: 'newest', inStockOnly: false },
    cart: { items: [], totalQuantity: 0, totalAmount: 0, hasInvalidItems: false },
    cartOpen: false,
    cartLoading: false,
    orders: [],
    ordersLoading: false,
    ordersLoaded: false,
    ordersStatus: '',
    signalr: null,
    signalrConnected: false
  };

  /* ===================== 工具函数 ===================== */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function fmtMoney(n) {
    var v = Number(n || 0);
    return v.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function fmtTime(s) {
    if (!s) return '';
    var str = String(s);
    return str.replace('T', ' ').slice(0, 19);
  }
  function nowIso() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1, 2) + '-' + pad(d.getDate(), 2) + 'T' +
      pad(d.getHours(), 2) + ':' + pad(d.getMinutes(), 2) + ':' + pad(d.getSeconds(), 2);
  }
  function pad(n, w) { var s = String(n); while (s.length < w) s = '0' + s; return s; }
  function orderNoNow() {
    var d = new Date();
    return 'CO' + d.getFullYear() + pad(d.getMonth() + 1, 2) + pad(d.getDate(), 2) +
      pad(d.getHours(), 2) + pad(d.getMinutes(), 2) + pad(d.getSeconds(), 2) + pad(Math.floor(Math.random() * 900 + 100), 3);
  }
  function toast(msg, type) {
    var el = document.createElement('div');
    el.className = 'toast ' + (type || '');
    var icon = type === 'success' ? '✓' : (type === 'error' ? '✕' : (type === 'warn' ? '!' : 'i'));
    el.innerHTML = '<strong style="flex-shrink:0;">' + icon + '</strong><span>' + esc(msg) + '</span>';
    document.getElementById('toastStack').appendChild(el);
    setTimeout(function () { el.style.opacity = '0'; el.style.transition = 'opacity .25s'; setTimeout(function () { el.remove(); }, 260); }, 3600);
  }

  /* ===================== 会话存取（syncvault_shop_auth_v1） ===================== */
  function saveSession(token, customer) {
    state.token = token || '';
    state.user = customer || null;
    try {
      if (token) localStorage.setItem(AUTH_KEY, JSON.stringify({ token: token, customer: customer, mode: state.mode, savedAt: Date.now() }));
      else localStorage.removeItem(AUTH_KEY);
    } catch (e) {}
  }
  function restoreSession(mode) {
    state.token = '';
    state.user = null;
    try {
      var raw = localStorage.getItem(AUTH_KEY);
      if (!raw) return;
      var obj = JSON.parse(raw);
      if (obj && obj.token && obj.customer && (!obj.mode || obj.mode === mode)) {
        state.token = obj.token;
        state.user = obj.customer;
      }
    } catch (e) {}
  }

  /* ===================== 内联图标（商品封面） ===================== */
  var CATEGORY_STYLE = [
    { match: ['紧固'], bg: 'linear-gradient(135deg,#4f46e5,#7c3aed)', icon: '<path d="M13 2 3 14h7l-1 8 10-12h-7l1-8z"/>' },
    { match: ['密封', '垫'], bg: 'linear-gradient(135deg,#0891b2,#2563eb)', icon: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/>' },
    { match: ['包装'], bg: 'linear-gradient(135deg,#d97706,#ea580c)', icon: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>' },
    { match: ['劳保', '防护'], bg: 'linear-gradient(135deg,#059669,#10b981)', icon: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>' }
  ];
  function styleFor(cat, name) {
    var key = String(cat || '') + String(name || '');
    for (var i = 0; i < CATEGORY_STYLE.length; i++) {
      var st = CATEGORY_STYLE[i];
      for (var j = 0; j < st.match.length; j++) {
        if (key.indexOf(st.match[j]) >= 0) return st;
      }
    }
    return CATEGORY_STYLE[(Math.abs(hashCode(key)) % CATEGORY_STYLE.length)];
  }
  function hashCode(s) { var h = 0; for (var i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0; return h; }
  function coverHtml(item, big) {
    var cat = item.category || '';
    var name = item.name || item.productName || '';
    var st = styleFor(cat, name);
    var url = item.imageUrl;
    var iconSvg = '<svg class="' + (big ? '' : 'cover-svg') + '" ' + (big ? 'style="width:110px;height:110px;color:rgba(255,255,255,.92);"' : '') +
      ' viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' + st.icon + '</svg>';
    if (url) {
      return '<div class="' + (big ? 'detail-cover' : 'p-cover') + '" data-open-detail="' + item.id + '" style="background:' + st.bg + '">' +
        '<img src="' + esc(url) + '" alt="' + esc(name) + '" onerror="this.style.display=\'none\';this.nextElementSibling.style.display=\'flex\';" style="' + (url ? '' : 'display:none;') + '">' +
        '<div style="display:none;align-items:center;justify-content:center;width:100%;height:100%;">' + iconSvg + '</div></div>';
    }
    return '<div class="' + (big ? 'detail-cover' : 'p-cover') + '" data-open-detail="' + item.id + '" style="background:' + st.bg + '">' +
      iconSvg +
      (big ? '' : '<span class="sku-tag">' + esc(item.skuCode || '') + '</span><span class="wh-tag">' + (item.warehouseStockCount != null ? item.warehouseStockCount : 3) + ' 仓可发</span>') +
      '</div>';
  }
  function statusBadge(st, isSub) {
    var meta = (isSub ? SUB_STATUS_META[st] : STATUS_META[st]) || { label: st || '-', cls: 'badge-pending' };
    return '<span class="badge badge-dot ' + meta.cls + '">' + esc(meta.label) + '</span>';
  }

  /* ===================== 通用 HTTP 请求 ===================== */
  function httpRequest(method, path, opts) {
    opts = opts || {};
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, opts.timeout || 8000);
    var headers = { Accept: 'application/json' };
    if (state.token && !opts.noAuth) headers['Authorization'] = 'Bearer ' + state.token;
    var init = { method: method, headers: headers, signal: controller.signal };
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    var qs = '';
    if (opts.query) {
      var parts = [];
      Object.keys(opts.query).forEach(function (k) {
        var v = opts.query[k];
        if (v !== undefined && v !== null && v !== '') parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
      });
      if (parts.length) qs = '?' + parts.join('&');
    }
    return fetch(API_BASE + path + qs, init).then(function (res) {
      clearTimeout(timer);
      return res.text().then(function (text) {
        var payload = null;
        try { payload = text ? JSON.parse(text) : null; } catch (e) {}
        var code = (payload && typeof payload.code === 'number') ? payload.code : res.status;
        var msg = (payload && payload.message) || (res.status === 404 ? '商城接口尚未上线（HTTP 404）' : ('请求失败（HTTP ' + res.status + '）'));
        if (!res.ok || (payload && typeof payload.code === 'number' && payload.code !== 200)) {
          var err = new Error(msg);
          err.status = code;
          err.httpStatus = res.status;
          throw err;
        }
        return payload ? payload.data : null;
      });
    }).catch(function (err) {
      clearTimeout(timer);
      if (err.name === 'AbortError') { var e = new Error('请求超时，请稍后重试'); e.isNetwork = true; throw e; }
      if (err instanceof TypeError) { err.isNetwork = true; }
      throw err;
    });
  }

  /* ===================== Mock 演示引擎（完整模拟契约） ===================== */
  var Mock = {
    load: function () {
      try {
        var raw = localStorage.getItem(MOCK_DB_KEY);
        if (raw) return JSON.parse(raw);
      } catch (e) {}
      return this.seed();
    },
    save: function (db) {
      try { localStorage.setItem(MOCK_DB_KEY, JSON.stringify(db)); } catch (e) {}
    },
    seed: function () {
      var db = {
        seqCustomer: 2,
        seqOrder: 10,
        seqSub: 26,
        customers: [
          { id: 1, username: 'buyer01', password: '123456', name: '陈小明', phone: '13800138000', defaultAddress: '上海市浦东新区张江路1号', tv: 1, createdAt: '2026-12-28T09:30:00' }
        ],
        products: [
          { id: 1, skuCode: 'SKU001', name: 'M6螺丝', unit: '盒', price: 18.50, category: '紧固件', description: '304不锈钢标准M6螺丝，100颗/盒，防锈耐腐蚀，工业级紧固标准件。', imageUrl: null, isOnSale: true, createdAt: '2026-12-01T08:00:00', stocks: { 1: 60, 2: 300, 3: 150 }, locked: { 1: 0, 2: 0, 3: 0 } },
          { id: 2, skuCode: 'SKU002', name: 'M8螺母', unit: '盒', price: 12.80, category: '紧固件', description: '高强度碳钢镀锌M8六角螺母，500颗/盒，与M8螺栓标准匹配。', imageUrl: null, isOnSale: true, createdAt: '2026-12-02T08:00:00', stocks: { 1: 200, 2: 25, 3: 100 }, locked: { 1: 0, 2: 0, 3: 0 } },
          { id: 3, skuCode: 'SKU003', name: '垫片', unit: '包', price: 6.50, category: '密封垫件', description: '不锈钢金属平垫圈组合包，规格齐全，防松防震，100片/包。', imageUrl: null, isOnSale: true, createdAt: '2026-12-03T08:00:00', stocks: { 1: 120, 2: 80, 3: 60 }, locked: { 1: 0, 2: 0, 3: 0 } },
          { id: 4, skuCode: 'SKU004', name: '工业胶带', unit: '卷', price: 8.90, category: '包装耗材', description: '高粘透明封箱胶带，宽4.8cm×100米长，耐拉伸不易断，仓库打包必备。', imageUrl: null, isOnSale: true, createdAt: '2026-12-04T08:00:00', stocks: { 1: 300, 2: 90, 3: 400 }, locked: { 1: 0, 2: 0, 3: 0 } },
          { id: 5, skuCode: 'SKU005', name: '防护手套', unit: '双', price: 4.50, category: '劳保防护', description: '丁腈浸胶耐磨劳保手套，防滑透气掌面，搬运装配防护通用。', imageUrl: null, isOnSale: true, createdAt: '2026-12-05T08:00:00', stocks: { 1: 150, 2: 200, 3: 30 }, locked: { 1: 0, 2: 0, 3: 0 } },
          { id: 6, skuCode: 'SKU006', name: '包装纸箱', unit: '个', price: 2.80, category: '包装耗材', description: '五层加厚瓦楞纸箱，40×30×30cm 标准邮政箱，抗压防潮。', imageUrl: null, isOnSale: true, createdAt: '2026-12-06T08:00:00', stocks: { 1: 800, 2: 500, 3: 1000 }, locked: { 1: 0, 2: 0, 3: 0 } }
        ],
        carts: { 1: [{ productId: 1, quantity: 2 }] },
        orders: []
      };
      this.save(db);
      return db;
    },
    publicCustomer: function (c) {
      return { id: c.id, username: c.username, name: c.name, phone: c.phone, defaultAddress: c.defaultAddress, createdAt: c.createdAt };
    },
    makeToken: function (c) { return 'mock-shop-' + c.id + '-' + c.tv + '-' + Math.random().toString(36).slice(2, 10); },
    authCustomer: function (db, opts) {
      opts = opts || {};
      var m = /^mock-shop-(\d+)-(\d+)-/.exec(state.token || '');
      if (!m) fail(401, '请先登录客户账号');
      var cid = Number(m[1]), tv = Number(m[2]);
      var c = null;
      for (var i = 0; i < db.customers.length; i++) if (db.customers[i].id === cid) c = db.customers[i];
      if (!c || c.tv !== tv) fail(401, '登录状态已失效，请重新登录');
      return c;
    },
    totalAvail: function (p) { return Number(p.stocks[1] || 0) + Number(p.stocks[2] || 0) + Number(p.stocks[3] || 0); },
    whCount: function (p) {
      var n = 0; for (var w = 1; w <= 3; w++) if ((p.stocks[w] || 0) > 0) n++;
      return n;
    },
    toShopProduct: function (p, withWh) {
      var total = Mock.totalAvail(p);
      var dto = {
        id: p.id, skuCode: p.skuCode, name: p.name, unit: p.unit, price: p.price,
        category: p.category, description: p.description, imageUrl: p.imageUrl,
        totalAvailableQty: total, warehouseStockCount: Mock.whCount(p), inStock: total > 0, createdAt: p.createdAt
      };
      if (withWh) {
        dto.warehouseStocks = [1, 2, 3].map(function (wid) {
          return { warehouseId: wid, warehouseName: WAREHOUSES[wid].name, availableQty: p.stocks[wid] || 0 };
        });
      }
      return dto;
    },
    findProduct: function (db, pid) {
      for (var i = 0; i < db.products.length; i++) if (db.products[i].id === Number(pid)) return db.products[i];
      return null;
    },
    getCartDto: function (db, cid) {
      var list = db.carts[cid] || [];
      var items = [];
      var totalQty = 0, totalAmt = 0, hasInvalid = false;
      list.forEach(function (entry) {
        var p = Mock.findProduct(db, entry.productId);
        if (!p) return;
        var stock = Mock.totalAvail(p);
        var isAvail = !!p.isOnSale && stock >= entry.quantity && entry.quantity > 0;
        var subtotal = Math.round(p.price * entry.quantity * 100) / 100;
        if (!isAvail) hasInvalid = true;
        totalQty += entry.quantity;
        totalAmt = Math.round((totalAmt + subtotal) * 100) / 100;
        items.push({
          productId: p.id, skuCode: p.skuCode, productName: p.name, unit: p.unit, imageUrl: p.imageUrl,
          unitPrice: p.price, quantity: entry.quantity, subtotal: subtotal, totalAvailableQty: stock,
          isOnSale: p.isOnSale, isAvailable: isAvail, category: p.category
        });
      });
      return { items: items, totalQuantity: totalQty, totalAmount: totalAmt, hasInvalidItems: hasInvalid };
    },
    deriveOrder: function (o) {
      var subs = o.fulfillmentOrders || [];
      var allP = true, allC = true, allX = true, hasP = false, hasC = false;
      subs.forEach(function (s) {
        if (s.status !== 'Pending') allP = false;
        if (s.status !== 'Completed') allC = false;
        if (s.status !== 'Cancelled') allX = false;
        if (s.status === 'Pending' || s.status === 'InTransit') hasP = true;
        if (s.status === 'Completed') hasC = true;
      });
      if (allP && subs.length) { o.status = 'Pending'; o.canCancel = true; }
      else if (allC && subs.length) { o.status = 'Completed'; o.canCancel = false; }
      else if (allX && subs.length) { o.status = 'Cancelled'; o.canCancel = false; }
      else if (hasC && (hasP || true)) { o.status = 'PartialCompleted'; o.canCancel = false; }
      else { o.status = 'Pending'; o.canCancel = false; }
      o.updatedAt = nowIso();
      return o;
    },
    validatePwd: function (username, password) {
      if (typeof password !== 'string' || password.length < 6 || password.length > 64) fail(400, '密码长度需为 6–64 位');
      if (/\s/.test(password)) fail(400, '密码不能包含空白字符');
      if (!/\d/.test(password)) fail(400, '密码至少需要包含一个数字');
      if (password.toLowerCase() === String(username).toLowerCase()) fail(400, '密码不能与账号相同');
    },
    // 单事务模拟：校验 → 单仓优先 / 跨仓拆分 → 锁库
    createOrder: function (db, c, body) {
      var rawItems = [];
      if (body.fromCart !== false) {
        var cartItems = (db.carts[c.id] || []).slice();
        if (!cartItems.length) fail(400, '购物车为空，无法提交订单');
        rawItems = cartItems.map(function (x) { return { productId: x.productId, quantity: x.quantity }; });
      } else {
        rawItems = Array.isArray(body.items) ? body.items : [];
      }
      if (!rawItems.length) fail(400, '订单商品明细不能为空');

      // 合并相同商品
      var merged = {};
      rawItems.forEach(function (it) {
        var q = Number(it.quantity);
        if (!Number.isInteger(q) || q < 1) fail(400, '商品购买数量必须为不小于 1 的整数');
        var pid = Number(it.productId);
        merged[pid] = (merged[pid] || 0) + q;
      });
      var items = Object.keys(merged).map(function (k) {
        var pid = Number(k), qty = merged[pid];
        var p = Mock.findProduct(db, pid);
        if (!p) fail(400, '商品 #' + pid + ' 不存在');
        if (!p.isOnSale) fail(400, '商品「' + p.name + '」已下架，不可购买');
        var total = Mock.totalAvail(p);
        if (qty > total) fail(400, '商品「' + p.name + '」库存不足（全网可售 ' + total + '，需购买 ' + qty + '）');
        return { product: p, productId: pid, quantity: qty };
      });

      var receiverName = String(body.receiverName || '').trim();
      var receiverPhone = String(body.receiverPhone || '').trim();
      var shippingAddress = String(body.shippingAddress || '').trim();
      if (!receiverName) fail(400, '请填写收货人姓名');
      if (!receiverPhone) fail(400, '请填写收货手机号');
      if (!shippingAddress) fail(400, '请填写收货地址');

      // 1) 单仓优先：可整单满足的仓中，所涉商品可用库存之和最高者（并列取 WarehouseId 小者）
      var singleWh = null, bestScore = -1;
      [1, 2, 3].forEach(function (wid) {
        var can = true, score = 0;
        items.forEach(function (it) {
          var s = it.product.stocks[wid] || 0;
          if (s < it.quantity) can = false;
          score += s;
        });
        if (can && score > bestScore) { singleWh = wid; bestScore = score; }
      });

      // 计算分配 alloc: { wid: { pid: qty } }
      var alloc = { 1: {}, 2: {}, 3: {} };
      if (singleWh !== null) {
        items.forEach(function (it) { alloc[singleWh][it.productId] = it.quantity; });
      } else {
        items.forEach(function (it) {
          var remain = it.quantity;
          var order = [1, 2, 3].sort(function (a, b) {
            var sa = it.product.stocks[a] || 0, sb = it.product.stocks[b] || 0;
            return sb !== sa ? sb - sa : a - b;
          });
          order.forEach(function (wid) {
            if (remain <= 0) return;
            var take = Math.min(it.product.stocks[wid] || 0, remain);
            if (take > 0) { alloc[wid][it.productId] = (alloc[wid][it.productId] || 0) + take; remain -= take; }
          });
        });
      }

      // 锁库
      var fulfillmentOrders = [];
      var orderId = ++db.seqOrder;
      var no = orderNoNow();
      [1, 2, 3].forEach(function (wid) {
        var keys = Object.keys(alloc[wid]);
        if (!keys.length) return;
        var subItems = keys.map(function (k) {
          var pid = Number(k), q = alloc[wid][k];
          var p = Mock.findProduct(db, pid);
          p.stocks[wid] = (p.stocks[wid] || 0) - q;
          p.locked[wid] = (p.locked[wid] || 0) + q;
          return { productId: p.id, skuCode: p.skuCode, productName: p.name, unit: p.unit, quantity: q, unitPrice: p.price };
        });
        fulfillmentOrders.push({
          orderId: ++db.seqSub,
          orderNo: 'OUT' + no.slice(2) + '-' + (fulfillmentOrders.length + 1),
          warehouseId: wid,
          warehouseName: WAREHOUSES[wid].name,
          status: 'Pending',
          updatedAt: nowIso(),
          items: subItems
        });
      });

      var orderItems = items.map(function (it) {
        return {
          productId: it.product.id, skuCode: it.product.skuCode, productName: it.product.name, unit: it.product.unit,
          unitPrice: it.product.price, quantity: it.quantity, subtotal: Math.round(it.product.price * it.quantity * 100) / 100
        };
      });
      var totalAmt = orderItems.reduce(function (s, x) { return s + x.subtotal; }, 0);
      var order = {
        id: orderId,
        orderNo: no,
        customerId: c.id,
        customerName: c.name,
        status: 'Pending',
        totalAmount: Math.round(totalAmt * 100) / 100,
        receiverName: receiverName,
        receiverPhone: receiverPhone,
        shippingAddress: shippingAddress,
        remark: String(body.remark || '').trim(),
        canCancel: true,
        createdAt: nowIso(),
        updatedAt: nowIso(),
        items: orderItems,
        fulfillmentOrders: fulfillmentOrders
      };
      db.orders.unshift(order);
      if (body.fromCart !== false) db.carts[c.id] = [];
      return JSON.parse(JSON.stringify(order));
    },
    releaseSubStock: function (db, sub) {
      sub.items.forEach(function (it) {
        var p = Mock.findProduct(db, it.productId);
        if (!p) return;
        p.locked[sub.warehouseId] = Math.max(0, (p.locked[sub.warehouseId] || 0) - it.quantity);
        p.stocks[sub.warehouseId] = (p.stocks[sub.warehouseId] || 0) + it.quantity;
      });
    },
    completeSubStock: function (db, sub) {
      sub.items.forEach(function (it) {
        var p = Mock.findProduct(db, it.productId);
        if (!p) return;
        p.locked[sub.warehouseId] = Math.max(0, (p.locked[sub.warehouseId] || 0) - it.quantity);
      });
    },
    handle: function (method, path, opts) {
      opts = opts || {};
      var body = opts.body || {};
      var query = opts.query || {};
      return new Promise(function (resolve, reject) {
        setTimeout(function () {
          try {
            var db = Mock.load();
            var result = null;
            function m(pathTmpl) { return path === pathTmpl; }
            var matchWhItem = /^\/shop\/cart\/items\/(\d+)$/.exec(path);

            if (method === 'POST' && m('/shop/auth/login')) {
              var uname = String(body.username || '').trim();
              var c = null;
              for (var i = 0; i < db.customers.length; i++) {
                if (db.customers[i].username.toLowerCase() === uname.toLowerCase()) c = db.customers[i];
              }
              if (!c || c.password !== String(body.password || '')) fail(401, '用户名或密码错误');
              result = { token: Mock.makeToken(c), tokenType: 'Bearer', expiresAt: new Date(Date.now() + 12 * 3600 * 1000).toISOString(), customer: Mock.publicCustomer(c) };
            } else if (method === 'POST' && m('/shop/auth/register')) {
              var ru = String(body.username || '').trim();
              if (!/^[A-Za-z0-9_.-]{3,32}$/.test(ru)) fail(400, '账号需为 3–32 位字母、数字或 . _ -');
              for (var j = 0; j < db.customers.length; j++) {
                if (db.customers[j].username.toLowerCase() === ru.toLowerCase()) fail(400, '该账号已被注册');
              }
              Mock.validatePwd(ru, body.password);
              var nm = String(body.name || '').trim();
              if (!nm) fail(400, '请填写您的姓名');
              var nc = {
                id: db.seqCustomer++, username: ru, password: String(body.password), name: nm,
                phone: String(body.phone || '').trim(), defaultAddress: String(body.defaultAddress || '').trim(),
                tv: 1, createdAt: nowIso()
              };
              db.customers.push(nc);
              db.carts[nc.id] = [];
              result = { token: Mock.makeToken(nc), tokenType: 'Bearer', expiresAt: new Date(Date.now() + 12 * 3600 * 1000).toISOString(), customer: Mock.publicCustomer(nc) };
            } else if (method === 'GET' && m('/shop/auth/me')) {
              result = Mock.publicCustomer(Mock.authCustomer(db));
            } else if (method === 'PUT' && m('/shop/auth/profile')) {
              var pc = Mock.authCustomer(db);
              var pn = String(body.name || '').trim();
              if (!pn) fail(400, '姓名不能为空');
              pc.name = pn; pc.phone = String(body.phone || '').trim(); pc.defaultAddress = String(body.defaultAddress || '').trim();
              result = Mock.publicCustomer(pc);
            } else if (method === 'PUT' && m('/shop/auth/password')) {
              var cc = Mock.authCustomer(db);
              if (cc.password !== String(body.oldPassword || '')) fail(400, '原密码不正确');
              Mock.validatePwd(cc.username, body.newPassword);
              cc.password = String(body.newPassword);
              cc.tv += 1;
              result = { token: Mock.makeToken(cc), tokenType: 'Bearer', customer: Mock.publicCustomer(cc) };
            } else if (method === 'GET' && m('/shop/categories')) {
              var cats = {};
              db.products.forEach(function (p) { if (p.isOnSale && p.category) cats[p.category] = true; });
              result = Object.keys(cats);
            } else if (method === 'GET' && m('/shop/products')) {
              var kw = String(query.keyword || '').trim().toLowerCase();
              var cat = query.category || '';
              var list = db.products.filter(function (p) { return !!p.isOnSale; });
              if (kw) list = list.filter(function (p) { return p.name.toLowerCase().indexOf(kw) >= 0 || p.skuCode.toLowerCase().indexOf(kw) >= 0 || (p.description || '').toLowerCase().indexOf(kw) >= 0; });
              if (cat) list = list.filter(function (p) { return p.category === cat; });
              if (String(query.inStockOnly) === 'true') list = list.filter(function (p) { return Mock.totalAvail(p) > 0; });
              var s = query.sort || 'newest';
              if (s === 'price_asc') list.sort(function (a, b) { return a.price - b.price; });
              else if (s === 'price_desc') list.sort(function (a, b) { return b.price - a.price; });
              else if (s === 'stock_desc') list.sort(function (a, b) { return Mock.totalAvail(b) - Mock.totalAvail(a); });
              else list.sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')) || b.id - a.id; });
              result = list.map(function (p) { return Mock.toShopProduct(p, false); });
            } else {
              var mProd = /^\/shop\/products\/(\d+)$/.exec(path);
              if (method === 'GET' && mProd) {
                var dp = Mock.findProduct(db, Number(mProd[1]));
                if (!dp || !dp.isOnSale) fail(404, '商品不存在或已下架');
                result = Mock.toShopProduct(dp, true);
              } else if (method === 'GET' && m('/shop/cart')) {
                result = Mock.getCartDto(db, Mock.authCustomer(db).id);
              } else if (method === 'POST' && m('/shop/cart/items')) {
                var ac = Mock.authCustomer(db);
                var addPid = Number(body.productId), addQ = Number(body.quantity || 1);
                if (!Number.isInteger(addQ) || addQ < 1) fail(400, '加购数量须不小于 1');
                var ap = Mock.findProduct(db, addPid);
                if (!ap || !ap.isOnSale) fail(400, '商品不存在或已下架');
                var cartList = db.carts[ac.id] || (db.carts[ac.id] = []);
                var foundEntry = null;
                cartList.forEach(function (e) { if (e.productId === addPid) foundEntry = e; });
                var newQty = (foundEntry ? foundEntry.quantity : 0) + addQ;
                if (newQty > Mock.totalAvail(ap)) fail(400, '全网可售库存不足（当前可售 ' + Mock.totalAvail(ap) + ' ' + ap.unit + '）');
                if (foundEntry) foundEntry.quantity = newQty; else cartList.push({ productId: addPid, quantity: newQty });
                result = Mock.getCartDto(db, ac.id);
              } else if (method === 'PUT' && matchWhItem) {
                var uc = Mock.authCustomer(db);
                var upid = Number(matchWhItem[1]), uq = Number(body.quantity);
                if (!Number.isInteger(uq) || uq < 1) fail(400, '数量须为不小于 1 的整数');
                var up = Mock.findProduct(db, upid);
                if (!up || !up.isOnSale) fail(400, '商品已下架，请移除该商品');
                if (uq > Mock.totalAvail(up)) fail(400, '超过全网可售库存（最多可购 ' + Mock.totalAvail(up) + ' ' + up.unit + '）');
                var ul = db.carts[uc.id] || [];
                var hit = false;
                ul.forEach(function (e) { if (e.productId === upid) { e.quantity = uq; hit = true; } });
                if (!hit) fail(404, '购物车中无该商品');
                result = Mock.getCartDto(db, uc.id);
              } else if (method === 'DELETE' && matchWhItem) {
                var dc = Mock.authCustomer(db), dpid = Number(matchWhItem[1]);
                db.carts[dc.id] = (db.carts[dc.id] || []).filter(function (e) { return e.productId !== dpid; });
                result = Mock.getCartDto(db, dc.id);
              } else if (method === 'DELETE' && m('/shop/cart')) {
                var clc = Mock.authCustomer(db);
                db.carts[clc.id] = [];
                result = Mock.getCartDto(db, clc.id);
              } else if (method === 'POST' && m('/shop/orders')) {
                result = Mock.createOrder(db, Mock.authCustomer(db), body);
              } else if (method === 'GET' && m('/shop/orders')) {
                var oc = Mock.authCustomer(db);
                var olist = db.orders.filter(function (o) { return o.customerId === oc.id; });
                if (query.status) olist = olist.filter(function (o) { return o.status === query.status; });
                result = JSON.parse(JSON.stringify(olist));
              } else {
                var mOrd = /^\/shop\/orders\/(\d+)(\/cancel)?$/.exec(path);
                var mOrdSubSign = /^\/shop\/orders\/(\d+)\/sub-orders\/(\d+)\/confirm-receipt$/.exec(path);
                var mOrdSignAll = /^\/shop\/orders\/(\d+)\/confirm-receipt$/.exec(path);
                if (mOrd && method === 'GET' && !mOrd[2]) {
                  var gc = Mock.authCustomer(db);
                  var go = null;
                  db.orders.forEach(function (o) { if (o.id === Number(mOrd[1]) && o.customerId === gc.id) go = o; });
                  if (!go) fail(404, '订单不存在');
                  result = JSON.parse(JSON.stringify(go));
                } else if (mOrd && method === 'POST' && mOrd[2]) {
                  var xc = Mock.authCustomer(db);
                  var xo = null;
                  db.orders.forEach(function (o) { if (o.id === Number(mOrd[1]) && o.customerId === xc.id) xo = o; });
                  if (!xo) fail(404, '订单不存在');
                  if (!xo.canCancel || xo.fulfillmentOrders.some(function (s) { return s.status !== 'Pending'; })) {
                    fail(400, '仅当所有子出库单均为待处理状态时才能取消订单');
                  }
                  xo.fulfillmentOrders.forEach(function (s) {
                    s.status = 'Cancelled'; s.updatedAt = nowIso();
                    Mock.releaseSubStock(db, s);
                  });
                  Mock.deriveOrder(xo);
                  result = JSON.parse(JSON.stringify(xo));
                } else if (mOrdSubSign && method === 'POST') {
                  // 客户确认签收指定在途子出库单
                  var ssc = Mock.authCustomer(db);
                  var sso = null;
                  db.orders.forEach(function (o) { if (o.id === Number(mOrdSubSign[1]) && o.customerId === ssc.id) sso = o; });
                  if (!sso) fail(404, '订单不存在');
                  var targetSub = null;
                  sso.fulfillmentOrders.forEach(function (s) { if (s.orderId === Number(mOrdSubSign[2])) targetSub = s; });
                  if (!targetSub) fail(404, '子出库单不存在或不属于该订单');
                  if (targetSub.status !== 'InTransit') fail(400, '仅「配送中（在途）」状态的子出库单可以确认签收');
                  targetSub.status = 'Completed';
                  targetSub.updatedAt = nowIso();
                  Mock.deriveOrder(sso);
                  result = JSON.parse(JSON.stringify(sso));
                } else if (mOrdSignAll && method === 'POST') {
                  // 客户确认签收主订单下全部在途子出库单
                  var sac = Mock.authCustomer(db);
                  var sao = null;
                  db.orders.forEach(function (o) { if (o.id === Number(mOrdSignAll[1]) && o.customerId === sac.id) sao = o; });
                  if (!sao) fail(404, '订单不存在');
                  var inTransitSubs = sao.fulfillmentOrders.filter(function (s) { return s.status === 'InTransit'; });
                  if (!inTransitSubs.length) fail(400, '当前订单没有处于「配送中（在途）」状态的子出库单，无法确认签收');
                  inTransitSubs.forEach(function (s) { s.status = 'Completed'; s.updatedAt = nowIso(); });
                  Mock.deriveOrder(sao);
                  result = JSON.parse(JSON.stringify(sao));
                } else if (method === 'POST' && /^\/shop\/demo\/sub-status$/.test(path)) {
                  // 演示专用：模拟后台仓库流转子单状态（确认出库 → InTransit；取消 → Cancelled）
                  var sc = Mock.authCustomer(db);
                  var so = null;
                  db.orders.forEach(function (o) { if (o.id === Number(body.orderId) && o.customerId === sc.id) so = o; });
                  if (!so) fail(404, '订单不存在');
                  so.fulfillmentOrders.forEach(function (s) {
                    if (s.orderId === Number(body.subOrderId) && s.status === 'Pending') {
                      if (body.status === 'InTransit' || body.status === 'Completed') { s.status = 'InTransit'; Mock.completeSubStock(db, s); }
                      else if (body.status === 'Cancelled') { s.status = 'Cancelled'; Mock.releaseSubStock(db, s); }
                      s.updatedAt = nowIso();
                    }
                  });
                  Mock.deriveOrder(so);
                  result = JSON.parse(JSON.stringify(so));
                } else {
                  fail(404, 'Mock 未实现该接口');
                }
              }
            }
            if (result !== undefined) Mock.save(db);
            resolve(JSON.parse(JSON.stringify(result)));
          } catch (err) { reject(err); }
        }, 140);
      });
    }
  };
  function fail(code, msg) { var e = new Error(msg); e.status = code; throw e; }

  /* ===================== 统一业务请求入口 ===================== */
  function request(method, path, opts) {
    opts = opts || {};
    if (state.mode === 'mock') {
      return Mock.handle(method, path, opts).catch(function (err) {
        if (err.status === 401 && path.indexOf('/shop/auth/login') !== 0 && path.indexOf('/shop/auth/register') !== 0) {
          handleUnauthorized(err.message);
        }
        throw err;
      });
    }
    return httpRequest(method, path, opts).catch(function (err) {
      if (err.status === 401 && path.indexOf('/shop/auth/login') !== 0 && path.indexOf('/shop/auth/register') !== 0 && !opts.skipAuthHandler) {
        handleUnauthorized('登录已过期，请重新登录客户账号');
      } else if (err.status === 403 && path.indexOf('/shop/') === 0 && state.token) {
        // 员工 Token 调客户接口被隔离拦截
        handleUnauthorized('员工账号无权访问客户商城接口，已退出当前会话，请使用客户账号登录');
      }
      throw err;
    });
  }
  function handleUnauthorized(msg) {
    saveSession('', null);
    renderUserArea();
    updateCartBadge(0);
    state.cart = { items: [], totalQuantity: 0, totalAmount: 0, hasInvalidItems: false };
    closeCart();
    if (state.view === 'orders') renderOrders();
    toast(msg || '登录已失效，请重新登录', 'warn');
    openAuthModal('login');
  }

  /* ===================== 模式检测与切换 ===================== */
  function initMode(forced) {
    if (forced === 'mock') { switchMode('mock', true); return Promise.resolve(); }
    if (forced === 'api') { switchMode('api', true); return connectRealBackend().then(function () {}); }
    // 自动模式：探测 /shop/categories 是否可用（404 说明后端未实现商城接口）
    updateModePill('loading', '正在检测后端...');
    return httpRequest('GET', '/shop/categories', { noAuth: true, timeout: 4000 })
      .then(function () { switchMode('api', true); })
      .catch(function () { switchMode('mock', true); });
  }
  function switchMode(mode, persist) {
    disconnectSignalR();
    state.mode = mode;
    state.modeReady = true;
    if (persist) { try { localStorage.setItem(MODE_KEY, mode); } catch (e) {} }
    restoreSession(mode);
    updateModePill(mode);
    renderUserArea();
    loadCatalog().then(function () {
      loadCartSilently();
      if (state.user && mode === 'api') connectSignalR();
      if (state.user) refreshPendingOrderCount();
    });
  }
  function updateModePill(mode, text) {
    var pill = document.getElementById('modePill');
    var txt = document.getElementById('modePillText');
    var rh = document.getElementById('realtimeHint');
    if (mode === 'loading') { pill.classList.remove('live'); txt.textContent = text || '检测中...'; rh.classList.add('hidden'); return; }
    if (mode === 'api') {
      pill.classList.add('live');
      txt.textContent = '真实后端已连接（点击切演示）';
      rh.classList.remove('hidden');
    } else {
      pill.classList.remove('live');
      txt.textContent = '演示数据模式（点击连真实后端）';
      rh.classList.add('hidden');
    }
  }
  function connectRealBackend() {
    state.mode = 'api';
    restoreSession('api');
    updateModePill('api');
    return Promise.resolve();
  }

  /* ===================== 顶栏用户区 ===================== */
  function renderUserArea() {
    var box = document.getElementById('userArea');
    if (!state.user) {
      box.innerHTML = '<button class="login-btn" id="openLoginBtn" type="button">登录 / 注册</button>';
      document.getElementById('openLoginBtn').onclick = function () { openAuthModal('login'); };
      return;
    }
    var initial = String(state.user.name || state.user.username || '客').slice(0, 1);
    box.innerHTML =
      '<button class="user-chip" id="userChipBtn" type="button">' +
        '<span class="avatar">' + esc(initial) + '</span><span>' + esc(state.user.name || state.user.username) + '</span>' +
        '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="m6 9 6 6 6-6"/></svg>' +
      '</button>' +
      '<div class="dropdown hidden" id="userDropdown">' +
        '<div class="dropdown-head"><strong>' + esc(state.user.name) + '</strong><small>客户账号：' + esc(state.user.username) + '</small></div>' +
        '<button class="dropdown-item" data-uact="profile" type="button">👤 个人资料与默认地址</button>' +
        '<button class="dropdown-item" data-uact="password" type="button">🔒 修改登录密码</button>' +
        '<button class="dropdown-item" data-uact="orders" type="button">📦 我的订单</button>' +
        '<button class="dropdown-item danger" data-uact="logout" type="button">↩ 退出登录</button>' +
      '</div>';
    var chip = document.getElementById('userChipBtn');
    var dd = document.getElementById('userDropdown');
    chip.onclick = function (e) { e.stopPropagation(); dd.classList.toggle('hidden'); };
    document.addEventListener('click', function hideDd(e) {
      if (!dd.contains(e.target) && e.target !== chip) { dd.classList.add('hidden'); }
    });
    dd.querySelectorAll('[data-uact]').forEach(function (btn) {
      btn.onclick = function () {
        var act = btn.getAttribute('data-uact');
        dd.classList.add('hidden');
        if (act === 'profile') openProfileModal();
        else if (act === 'password') openPasswordModal();
        else if (act === 'orders') switchView('orders');
        else if (act === 'logout') logout();
      };
    });
  }
  function logout() {
    disconnectSignalR();
    saveSession('', null);
    renderUserArea();
    updateCartBadge(0);
    state.cart = { items: [], totalQuantity: 0, totalAmount: 0, hasInvalidItems: false };
    closeCart();
    state.orders = []; state.ordersLoaded = false;
    document.getElementById('navOrderCount').classList.add('hidden');
    if (state.view === 'orders') renderOrders();
    toast('已退出登录', 'success');
  }

  /* ===================== 目录加载与渲染 ===================== */
  function loadCatalog() {
    state.productsLoading = true;
    state.productError = '';
    renderProducts();
    return Promise.all([
      request('GET', '/shop/categories', { noAuth: true }).catch(function () { return []; }),
      request('GET', '/shop/products', {
        noAuth: true,
        query: { keyword: state.filters.keyword, category: state.filters.category, sort: state.filters.sort, inStockOnly: state.filters.inStockOnly ? 'true' : '' }
      })
    ]).then(function (res) {
      state.categories = res[0] || [];
      state.products = res[1] || [];
      state.productsLoading = false;
      renderCategories();
      renderProducts();
      var totalStockNote = state.products.filter(function (p) { return p.inStock; }).length;
      document.getElementById('statSku').textContent = state.products.length;
      var whSet = {};
      state.products.forEach(function (p) { if ((p.warehouseStockCount || 0) > 0) whSet[p.warehouseStockCount] = true; });
      document.getElementById('statWh').textContent = Object.keys(whSet).length ? 3 : 3;
      void totalStockNote;
    }).catch(function (err) {
      state.productsLoading = false;
      state.productError = err.message || '商品加载失败';
      renderProducts();
    });
  }

  function renderCategories() {
    var row = document.getElementById('categoryRow');
    var html = '<span class="cat-label">分类</span><button class="cat-pill' + (!state.filters.category ? ' active' : '') + '" data-cat="" type="button">全部</button>';
    state.categories.forEach(function (c) {
      html += '<button class="cat-pill' + (state.filters.category === c ? ' active' : '') + '" data-cat="' + esc(c) + '" type="button">' + esc(c) + '</button>';
    });
    row.innerHTML = html;
    row.querySelectorAll('[data-cat]').forEach(function (b) {
      b.onclick = function () {
        state.filters.category = b.getAttribute('data-cat');
        renderCategories();
        loadCatalog();
      };
    });
  }

  function renderProducts() {
    var area = document.getElementById('productArea');
    var hint = document.getElementById('resultHint');
    if (state.productsLoading) {
      hint.textContent = '正在加载商品...';
      area.innerHTML = '<div class="skel-grid"><div class="skel-card"></div><div class="skel-card"></div><div class="skel-card"></div><div class="skel-card"></div></div>';
      return;
    }
    if (state.productError) {
      hint.textContent = '加载失败';
      area.innerHTML = '<div class="empty-state"><h3>商品加载失败</h3><p>' + esc(state.productError) + '</p><button class="btn btn-primary" id="retryProdBtn" type="button">重新加载</button></div>';
      document.getElementById('retryProdBtn').onclick = loadCatalog;
      return;
    }
    hint.textContent = '共找到 ' + state.products.length + ' 件在售商品';
    if (!state.products.length) {
      area.innerHTML = '<div class="empty-state"><h3>没有找到符合条件的商品</h3><p>试试清空关键词或切换其它分类看看</p><button class="btn btn-ghost" id="resetFilterBtn" type="button">重置筛选条件</button></div>';
      document.getElementById('resetFilterBtn').onclick = function () {
        state.filters = { keyword: '', category: '', sort: 'newest', inStockOnly: false };
        document.getElementById('searchInput').value = '';
        document.getElementById('sortSelect').value = 'newest';
        document.getElementById('inStockOnly').checked = false;
        renderCategories(); loadCatalog();
      };
      return;
    }
    var html = '<div class="product-grid">';
    state.products.forEach(function (p) {
      var stockCls = !p.inStock ? 'stock-none' : (p.totalAvailableQty < 80 ? 'stock-low' : 'stock-ok');
      var stockTxt = !p.inStock ? '暂时缺货' : (p.totalAvailableQty < 80 ? '库存紧张' : '现货充足');
      html +=
        '<div class="p-card">' +
          coverHtml(p, false) +
          '<div class="p-body">' +
            '<div class="p-cat">' + esc(p.category || '精选好物') + '</div>' +
            '<h3 class="p-title" data-open-detail="' + p.id + '">' + esc(p.name) + '</h3>' +
            '<p class="p-desc">' + esc(p.description || ('SKU：' + p.skuCode)) + '</p>' +
            '<div class="p-price-row"><div class="price"><small>¥</small>' + fmtMoney(p.price) + '<span class="unit">/' + esc(p.unit || '件') + '</span></div></div>' +
            '<div class="stock-line"><span class="' + stockCls + '">' + stockTxt + '</span><span>全网可售 ' + p.totalAvailableQty + ' ' + esc(p.unit || '') + '</span></div>' +
            '<div class="p-actions">' +
              '<button class="btn btn-outline-brand" data-add-cart="' + p.id + '" ' + (!p.inStock ? 'disabled' : '') + ' type="button">加入购物车</button>' +
              '<button class="btn btn-accent" data-buy-now="' + p.id + '" ' + (!p.inStock ? 'disabled' : '') + ' type="button">立即购买</button>' +
            '</div>' +
          '</div>' +
        '</div>';
    });
    html += '</div>';
    area.innerHTML = html;
    area.querySelectorAll('[data-open-detail]').forEach(function (el) {
      el.onclick = function () { openProductDetail(Number(el.getAttribute('data-open-detail'))); };
    });
    area.querySelectorAll('[data-add-cart]').forEach(function (b) {
      b.onclick = function () { addToCart(Number(b.getAttribute('data-add-cart')), 1); };
    });
    area.querySelectorAll('[data-buy-now]').forEach(function (b) {
      b.onclick = function () { quickBuyNow(Number(b.getAttribute('data-buy-now'))); };
    });
  }

  /* ===================== 视图切换 ===================== */
  function switchView(v) {
    state.view = v;
    document.getElementById('viewShop').classList.toggle('hidden', v !== 'shop');
    document.getElementById('viewOrders').classList.toggle('hidden', v !== 'orders');
    document.getElementById('navShop').classList.toggle('active', v === 'shop');
    document.getElementById('navOrders').classList.toggle('active', v === 'orders');
    if (v === 'orders') loadOrders();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ===================== 弹窗通用 ===================== */
  function openModal(html, opts) {
    opts = opts || {};
    var root = document.getElementById('modalRoot');
    root.innerHTML = '<div class="modal-wrap" id="activeModalWrap"><div class="modal ' + (opts.large ? 'modal-lg' : '') + '" role="dialog" aria-modal="true">' + html + '</div></div>';
    if (!opts.lockBackdrop) {
      document.getElementById('activeModalWrap').addEventListener('mousedown', function (e) {
        if (e.target === this) closeModal();
      });
    }
  }
  function closeModal() { document.getElementById('modalRoot').innerHTML = ''; }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (document.getElementById('modalRoot').innerHTML) closeModal();
      else if (state.cartOpen) closeCart();
    }
  });
  function confirmDialog(title, content, okText) {
    return new Promise(function (resolve) {
      openModal(
        '<div class="modal-head"><h3>' + esc(title) + '</h3><button class="close-x" id="cfClose" type="button">✕</button></div>' +
        '<div class="modal-body"><p style="margin:0;color:var(--text-2);line-height:1.7;">' + content + '</p></div>' +
        '<div class="modal-foot"><button class="btn btn-ghost" id="cfNo" type="button">再想想</button><button class="btn btn-danger" id="cfYes" type="button">' + esc(okText || '确认') + '</button></div>'
      );
      document.getElementById('cfNo').onclick = function () { closeModal(); resolve(false); };
      document.getElementById('cfClose').onclick = function () { closeModal(); resolve(false); };
      document.getElementById('cfYes').onclick = function () { closeModal(); resolve(true); };
    });
  }

  /* ===================== 登录 / 注册 ===================== */
  function openAuthModal(tab, noticeMsg) {
    var isLogin = tab !== 'register';
    openModal(
      '<div class="modal-head"><h3>' + (isLogin ? '客户登录' : '注册新账号') + '</h3><button class="close-x" data-close type="button">✕</button></div>' +
      '<div class="modal-body">' +
        '<div class="auth-tabs">' +
          '<button class="auth-tab' + (isLogin ? ' active' : '') + '" id="tabLoginBtn" type="button">账号登录</button>' +
          '<button class="auth-tab' + (!isLogin ? ' active' : '') + '" id="tabRegBtn" type="button">客户注册</button>' +
        '</div>' +
        (noticeMsg ? '<div class="alert-bar alert-info" style="margin-bottom:14px;">' + esc(noticeMsg) + '</div>' : '') +
        '<div class="form-err hidden" id="authErr"></div>' +
        '<form id="authForm" novalidate>' +
          '<div class="form-row"><label class="form-label">客户账号<span class="req">*</span></label><input class="input" id="authUsername" placeholder="3–32 位字母、数字或 . _ -" autocomplete="username"></div>' +
          '<div class="form-row"><label class="form-label">登录密码<span class="req">*</span></label>' +
            '<div class="input-wrap"><input class="input" type="password" id="authPassword" placeholder="' + (isLogin ? '请输入登录密码' : '6–64 位，含数字且不能与账号相同') + '" autocomplete="' + (isLogin ? 'current-password' : 'new-password') + '" style="padding-right:56px;"><button class="pwd-toggle" data-pwd-eye type="button">显示</button></div>' +
          '</div>' +
          (isLogin ? '' :
            '<div class="form-row"><label class="form-label">您的姓名<span class="req">*</span></label><input class="input" id="authName" placeholder="如：陈小明"></div>' +
            '<div class="form-grid-2">' +
              '<div class="form-row"><label class="form-label">联系电话</label><input class="input" id="authPhone" placeholder="选填"></div>' +
              '<div class="form-row"><label class="form-label">默认收货地址</label><input class="input" id="authAddr" placeholder="选填，下单自动填入"></div>' +
            '</div>'
          ) +
          '<button class="btn btn-primary btn-block" id="authSubmitBtn" type="submit" style="padding:11px;margin-top:4px;">' + (isLogin ? '登 录' : '注册并登录') + '</button>' +
        '</form>' +
        '<div class="demo-card">' +
          '<div><strong>演示账号：</strong>buyer01 / 123456（含预置购物车）</div>' +
          '<button class="btn btn-sm btn-outline-brand" id="fillDemoBtn" type="button">一键填入</button>' +
        '</div>' +
      '</div>'
    );
    openModalBindCommon();
    document.getElementById('tabLoginBtn').onclick = function () { openAuthModal('login'); };
    document.getElementById('tabRegBtn').onclick = function () { openAuthModal('register'); };
    document.getElementById('fillDemoBtn').onclick = function () {
      if (!isLogin) { openAuthModal('login'); setTimeout(function () { var b = document.getElementById('fillDemoBtn'); if (b) b.click(); }, 30); return; }
      document.getElementById('authUsername').value = 'buyer01';
      document.getElementById('authPassword').value = '123456';
      document.getElementById('authUsername').focus();
    };
    document.getElementById('authForm').onsubmit = function (e) {
      e.preventDefault();
      var errBox = document.getElementById('authErr');
      errBox.classList.add('hidden');
      var username = document.getElementById('authUsername').value.trim();
      var password = document.getElementById('authPassword').value;
      function showErr(m) { errBox.textContent = m; errBox.classList.remove('hidden'); }
      if (!username || !password) { showErr('请输入账号和密码'); return; }
      var body = { username: username, password: password };
      var url = '/shop/auth/login';
      if (!isLogin) {
        if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) { showErr('账号需为 3–32 位字母、数字或 . _ -'); return; }
        if (password.length < 6 || password.length > 64 || /\s/.test(password) || !/\d/.test(password) || password.toLowerCase() === username.toLowerCase()) {
          showErr('密码需为 6–64 位、不含空白、包含数字且不能与账号相同'); return;
        }
        var name = document.getElementById('authName').value.trim();
        if (!name) { showErr('请填写您的姓名'); return; }
        body.name = name;
        body.phone = document.getElementById('authPhone').value.trim();
        body.defaultAddress = document.getElementById('authAddr').value.trim();
        url = '/shop/auth/register';
      }
      var btn = document.getElementById('authSubmitBtn');
      btn.disabled = true; btn.textContent = '正在提交...';
      request('POST', url, { body: body, noAuth: true, skipAuthHandler: true })
        .then(function (data) {
          saveSession(data.token, data.customer);
          closeModal();
          renderUserArea();
          toast('欢迎，' + (data.customer.name || data.customer.username) + '！', 'success');
          loadCartSilently();
          refreshPendingOrderCount();
          if (state.mode === 'api') connectSignalR();
          if (state.view === 'orders') loadOrders();
        })
        .catch(function (err) {
          btn.disabled = false; btn.textContent = isLogin ? '登 录' : '注册并登录';
          showErr(err.message || '登录失败');
        });
    };
  }
  function openModalBindCommon() {
    var m = document.getElementById('modalRoot');
    m.querySelectorAll('[data-close]').forEach(function (b) { b.onclick = closeModal; });
    m.querySelectorAll('[data-pwd-eye]').forEach(function (b) {
      b.onclick = function () {
        var inp = b.parentNode.querySelector('input');
        inp.type = inp.type === 'password' ? 'text' : 'password';
        b.textContent = inp.type === 'password' ? '显示' : '隐藏';
      };
    });
  }

  /* ===================== 资料与密码弹窗 ===================== */
  function openProfileModal() {
    var u = state.user || {};
    openModal(
      '<div class="modal-head"><h3>个人资料与默认地址</h3><button class="close-x" data-close type="button">✕</button></div>' +
      '<div class="modal-body">' +
        '<div class="form-err hidden" id="profErr"></div>' +
        '<form id="profForm">' +
          '<div class="form-row"><label class="form-label">客户账号</label><input class="input" value="' + esc(u.username) + '" disabled style="background:#f8fafc;color:var(--text-3);"><div class="form-tip">账号注册后不可修改</div></div>' +
          '<div class="form-row"><label class="form-label">收货姓名<span class="req">*</span></label><input class="input" id="profName" value="' + esc(u.name || '') + '"></div>' +
          '<div class="form-row"><label class="form-label">联系电话</label><input class="input" id="profPhone" value="' + esc(u.phone || '') + '" placeholder="收货联系手机号"></div>' +
          '<div class="form-row"><label class="form-label">默认收货地址</label><textarea class="textarea" id="profAddr" rows="2" placeholder="结算时将自动填入该地址">' + esc(u.defaultAddress || '') + '</textarea></div>' +
          '<button class="btn btn-primary btn-block" id="profSaveBtn" type="submit">保存资料</button>' +
        '</form>' +
      '</div>'
    );
    openModalBindCommon();
    document.getElementById('profForm').onsubmit = function (e) {
      e.preventDefault();
      var btn = document.getElementById('profSaveBtn');
      var errBox = document.getElementById('profErr');
      errBox.classList.add('hidden');
      btn.disabled = true; btn.textContent = '保存中...';
      request('PUT', '/shop/auth/profile', { body: {
        name: document.getElementById('profName').value.trim(),
        phone: document.getElementById('profPhone').value.trim(),
        defaultAddress: document.getElementById('profAddr').value.trim()
      } }).then(function (customer) {
        state.user = customer;
        saveSession(state.token, customer);
        renderUserArea();
        closeModal();
        toast('个人资料已更新', 'success');
      }).catch(function (err) {
        btn.disabled = false; btn.textContent = '保存资料';
        errBox.textContent = err.message; errBox.classList.remove('hidden');
      });
    };
  }

  function openPasswordModal() {
    openModal(
      '<div class="modal-head"><h3>修改登录密码</h3><button class="close-x" data-close type="button">✕</button></div>' +
      '<div class="modal-body">' +
        '<div class="alert-bar alert-info">修改密码成功后，其他设备上的旧登录状态将全部失效，本页面将自动换新令牌保持登录。</div>' +
        '<div class="form-err hidden" id="pwdErr"></div>' +
        '<form id="pwdForm">' +
          '<div class="form-row"><label class="form-label">当前密码<span class="req">*</span></label><input type="password" class="input" id="oldPwd" autocomplete="current-password"></div>' +
          '<div class="form-row"><label class="form-label">新密码<span class="req">*</span></label><input type="password" class="input" id="newPwd" placeholder="6–64 位，含数字，不与账号相同" autocomplete="new-password"></div>' +
          '<div class="form-row"><label class="form-label">确认新密码<span class="req">*</span></label><input type="password" class="input" id="newPwd2" autocomplete="new-password"></div>' +
          '<button class="btn btn-primary btn-block" id="pwdSaveBtn" type="submit">确认修改</button>' +
        '</form>' +
      '</div>'
    );
    openModalBindCommon();
    document.getElementById('pwdForm').onsubmit = function (e) {
      e.preventDefault();
      var o = document.getElementById('oldPwd').value, n1 = document.getElementById('newPwd').value, n2 = document.getElementById('newPwd2').value;
      var errBox = document.getElementById('pwdErr');
      function showErr(m) { errBox.textContent = m; errBox.classList.remove('hidden'); }
      if (!o || !n1) { showErr('请填写当前密码和新密码'); return; }
      if (n1 !== n2) { showErr('两次输入的新密码不一致'); return; }
      if (n1.length < 6 || n1.length > 64 || /\s/.test(n1) || !/\d/.test(n1) || n1.toLowerCase() === String(state.user.username).toLowerCase()) {
        showErr('新密码需 6–64 位、不含空白、含数字且不能与账号相同'); return;
      }
      var btn = document.getElementById('pwdSaveBtn');
      btn.disabled = true; btn.textContent = '提交中...';
      request('PUT', '/shop/auth/password', { body: { oldPassword: o, newPassword: n1 } })
        .then(function (data) {
          saveSession(data.token, data.customer || state.user);
          closeModal();
          toast('密码已修改，登录状态已安全更新', 'success');
          if (state.mode === 'api') { disconnectSignalR(); connectSignalR(); }
        })
        .catch(function (err) {
          btn.disabled = false; btn.textContent = '确认修改';
          showErr(err.message || '修改失败');
        });
    };
  }

  /* ===================== 商品详情 ===================== */
  function openProductDetail(id) {
    openModal('<div class="modal-body" style="text-align:center;padding:40px;color:var(--text-3);">正在加载商品详情...</div>');
    request('GET', '/shop/products/' + id, { noAuth: true }).then(function (p) {
      var maxStock = Math.max.apply(null, (p.warehouseStocks || []).map(function (w) { return w.availableQty || 0; }).concat([1]));
      var whHtml = (p.warehouseStocks || []).map(function (w) {
        return '<div class="wh-stock-row">' +
          '<div style="width:64px;font-weight:600;">' + esc(w.warehouseName) + '</div>' +
          '<div class="wh-stock-bar"><div style="width:' + Math.round((w.availableQty / maxStock) * 100) + '%;"></div></div>' +
          '<div class="wh-stock-qty">' + w.availableQty + ' ' + esc(p.unit) + '</div>' +
        '</div>';
      }).join('');
      openModal(
        '<div class="modal-head"><h3>商品详情</h3><button class="close-x" data-close type="button">✕</button></div>' +
        '<div class="modal-body">' +
          '<div class="detail-cover" style="background:' + styleFor(p.category, p.name).bg + '">' +
            (p.imageUrl ? '<img src="' + esc(p.imageUrl) + '" alt="">' : '<svg width="100" height="100" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" style="color:rgba(255,255,255,.92);">' + styleFor(p.category, p.name).icon + '</svg>') +
          '</div>' +
          '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;">' +
            '<div><div class="p-cat">' + esc(p.category || '精选好物') + ' · ' + esc(p.skuCode) + '</div><h3 style="margin:0 0 6px;font-size:21px;">' + esc(p.name) + '</h3></div>' +
            '<div class="price"><small>¥</small>' + fmtMoney(p.price) + '<span class="unit">/' + esc(p.unit) + '</span></div>' +
          '</div>' +
          '<p style="color:var(--text-2);font-size:13.5px;margin:8px 0 18px;">' + esc(p.description || '暂无商品简介') + '</p>' +
          '<div class="sub-title">各仓实时可售库存分布（单仓不足时自动跨仓拆单）</div>' +
          (whHtml || '<p style="color:var(--text-3);font-size:13px;">暂无可售库存</p>') +
          '<div style="display:flex;align-items:center;justify-content:space-between;margin-top:18px;padding:12px 14px;background:#f8fafc;border-radius:11px;">' +
            '<div style="font-size:13px;color:var(--text-2);">购买数量（<span style="color:var(--success);font-weight:600;">全网可售 ' + p.totalAvailableQty + ' ' + esc(p.unit) + '</span>）</div>' +
            '<div class="qty-stepper"><button type="button" id="dtMinus">−</button><input id="dtQty" value="1" inputmode="numeric"><button type="button" id="dtPlus">＋</button></div>' +
          '</div>' +
        '</div>' +
        '<div class="modal-foot" style="justify-content:space-between;align-items:center;">' +
          '<div style="font-size:13px;color:var(--text-2);">小计：<strong style="color:var(--price);font-size:20px;" id="dtSubtotal">¥' + fmtMoney(p.price) + '</strong></div>' +
          '<div style="display:flex;gap:10px;">' +
            '<button class="btn btn-outline-brand" id="dtAddCart" ' + (!p.inStock ? 'disabled' : '') + ' type="button">加入购物车</button>' +
            '<button class="btn btn-accent" id="dtBuyNow" ' + (!p.inStock ? 'disabled' : '') + ' type="button">立即购买</button>' +
          '</div>' +
        '</div>'
      );
      openModalBindCommon();
      var qtyInp = document.getElementById('dtQty');
      function getQ() { var q = parseInt(qtyInp.value, 10); return Number.isFinite(q) && q >= 1 ? q : 1; }
      function syncQ() { qtyInp.value = getQ(); document.getElementById('dtSubtotal').textContent = '¥' + fmtMoney(p.price * getQ()); }
      document.getElementById('dtMinus').onclick = function () { qtyInp.value = Math.max(1, getQ() - 1); syncQ(); };
      document.getElementById('dtPlus').onclick = function () { qtyInp.value = getQ() + 1; syncQ(); };
      qtyInp.onchange = syncQ;
      document.getElementById('dtAddCart').onclick = function () {
        addToCart(p.id, getQ()).then(function (ok) { if (ok) closeModal(); });
      };
      document.getElementById('dtBuyNow').onclick = function () {
        var q = getQ();
        openCheckoutModal(false, [{ productId: p.id, quantity: q }]);
      };
    }).catch(function (err) {
      closeModal();
      toast(err.message || '商品详情加载失败', 'error');
    });
  }

  /* ===================== 购物车 ===================== */
  function requireCustomer(actionHint) {
    if (state.user && state.token) return true;
    openAuthModal('login', actionHint || '请先登录客户账号后再继续操作');
    return false;
  }
  function addToCart(productId, quantity) {
    if (!requireCustomer('登录后即可将商品加入购物车')) return Promise.resolve(false);
    return request('POST', '/shop/cart/items', { body: { productId: productId, quantity: quantity || 1 } })
      .then(function (cart) {
        state.cart = cart;
        updateCartBadge(cart.totalQuantity);
        if (state.cartOpen) renderCart();
        toast('已加入购物车', 'success');
        return true;
      })
      .catch(function (err) { toast(err.message || '加入购物车失败', 'error'); return false; });
  }
  function quickBuyNow(productId) {
    // 打开详情或直接弹购买确认？直接弹出结算前确认数量的小弹窗，支持立即购买模式 fromCart:false
    openProductDetailForBuy(productId);
  }
  function openProductDetailForBuy(productId) {
    // 与详情页共用数据，直接弹结算（默认数量 1，结算页支持调整明细数量）
    request('GET', '/shop/products/' + productId, { noAuth: true }).then(function (p) {
      openCheckoutModal(false, [{ productId: p.id, quantity: 1, _product: p }]);
    }).catch(function (err) { toast(err.message || '商品查询失败', 'error'); });
  }

  function loadCartSilently() {
    if (!state.token || !state.user) { updateCartBadge(0); return; }
    request('GET', '/shop/cart').then(function (cart) {
      state.cart = cart;
      updateCartBadge(cart.totalQuantity);
      if (state.cartOpen) renderCart();
    }).catch(function () { updateCartBadge(0); });
  }
  function updateCartBadge(qty) {
    var b = document.getElementById('cartBadge');
    b.textContent = qty > 99 ? '99+' : String(qty || 0);
    b.classList.toggle('hidden', !qty);
  }
  function openCart() {
    if (!requireCustomer('登录后可查看和管理您的购物车')) return;
    state.cartOpen = true;
    document.getElementById('cartOverlay').classList.remove('hidden');
    document.getElementById('cartDrawer').classList.add('open');
    renderCart();
    state.cartLoading = true;
    loadCartSilently();
  }
  function closeCart() {
    state.cartOpen = false;
    document.getElementById('cartOverlay').classList.add('hidden');
    document.getElementById('cartDrawer').classList.remove('open');
  }
  function renderCart() {
    var body = document.getElementById('cartBody');
    var foot = document.getElementById('cartFoot');
    var cart = state.cart;
    if (!cart.items.length) {
      body.innerHTML = '<div style="text-align:center;padding:60px 10px;color:var(--text-3);">' +
        '<div style="font-size:40px;margin-bottom:12px;">🛒</div><p style="margin:0 0 18px;">购物车还是空的，去挑选一些现货好物吧</p>' +
        '<button class="btn btn-primary" id="cartGoShop" type="button">去逛逛</button></div>';
      foot.innerHTML = '';
      document.getElementById('cartGoShop').onclick = function () { closeCart(); switchView('shop'); };
      return;
    }
    var html = '';
    if (cart.hasInvalidItems) {
      html += '<div class="alert-bar alert-warn">购物车中存在库存不足或已下架的商品（红色提示项），请调整数量或移除后再结算。</div>';
    }
    cart.items.forEach(function (it) {
      var st = styleFor(it.category || '', it.productName);
      html +=
        '<div class="cart-item">' +
          '<div class="ci-thumb" style="background:' + st.bg + '">' +
            (it.imageUrl ? '<img src="' + esc(it.imageUrl) + '">' : '<svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">' + st.icon + '</svg>') +
          '</div>' +
          '<div class="ci-main">' +
            '<div class="ci-name"><span>' + esc(it.productName) + '</span><button class="ci-del" data-cart-del="' + it.productId + '" type="button">删除</button></div>' +
            '<div class="ci-meta">' + esc(it.skuCode) + ' · 单价 ¥' + fmtMoney(it.unitPrice) + '/' + esc(it.unit) + ' · 全网可售 ' + it.totalAvailableQty + '</div>' +
            '<div class="ci-row">' +
              '<div class="qty-stepper">' +
                '<button data-cart-minus="' + it.productId + '" ' + (it.quantity <= 1 ? 'disabled' : '') + ' type="button">−</button>' +
                '<input data-cart-qty="' + it.productId + '" value="' + it.quantity + '" inputmode="numeric">' +
                '<button data-cart-plus="' + it.productId + '" ' + (it.quantity >= it.totalAvailableQty ? 'disabled' : '') + ' type="button">＋</button>' +
              '</div>' +
              '<div class="ci-price">¥' + fmtMoney(it.subtotal) + '</div>' +
            '</div>' +
            (!it.isOnSale ? '<div class="ci-warn">该商品已下架，无法购买</div>' : (!it.isAvailable ? '<div class="ci-warn">超出全网可售库存（最多可购 ' + it.totalAvailableQty + ' ' + esc(it.unit) + '）</div>' : '')) +
          '</div>' +
        '</div>';
    });
    body.innerHTML = html;
    body.querySelectorAll('[data-cart-minus]').forEach(function (b) {
      b.onclick = function () { changeCartQty(Number(b.getAttribute('data-cart-minus')), -1); };
    });
    body.querySelectorAll('[data-cart-plus]').forEach(function (b) {
      b.onclick = function () { changeCartQty(Number(b.getAttribute('data-cart-plus')), 1); };
    });
    body.querySelectorAll('[data-cart-qty]').forEach(function (inp) {
      inp.onchange = function () {
        var pid = Number(inp.getAttribute('data-cart-qty'));
        var val = parseInt(inp.value, 10);
        if (!Number.isFinite(val) || val < 1) { renderCart(); return; }
        updateCartItemQty(pid, val);
      };
    });
    body.querySelectorAll('[data-cart-del]').forEach(function (b) {
      b.onclick = function () {
        request('DELETE', '/shop/cart/items/' + b.getAttribute('data-cart-del')).then(function (c) {
          state.cart = c; updateCartBadge(c.totalQuantity); renderCart();
        }).catch(function (err) { toast(err.message, 'error'); });
      };
    });

    foot.innerHTML =
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">' +
        '<span style="font-size:12.5px;color:var(--text-3);">共 ' + cart.totalQuantity + ' 件商品</span>' +
        '<button class="ci-del" id="clearCartBtn" type="button">清空购物车</button>' +
      '</div>' +
      '<div class="total-line"><span>合计（不含运费）</span><strong>¥' + fmtMoney(cart.totalAmount) + '</strong></div>' +
      '<button class="btn btn-accent btn-block" id="checkoutBtn" style="padding:13px;font-size:15px;" ' + (cart.hasInvalidItems || !cart.items.length ? 'disabled' : '') + ' type="button">去结算</button>';
    document.getElementById('clearCartBtn').onclick = function () {
      confirmDialog('清空购物车', '确定要移除购物车中的全部商品吗？', '清空').then(function (ok) {
        if (!ok) return;
        request('DELETE', '/shop/cart').then(function (c) { state.cart = c; updateCartBadge(0); renderCart(); }).catch(function (err) { toast(err.message, 'error'); });
      });
    };
    document.getElementById('checkoutBtn').onclick = function () { openCheckoutModal(true); };
  }
  function changeCartQty(pid, delta) {
    var item = state.cart.items.filter(function (x) { return x.productId === pid; })[0];
    if (!item) return;
    var next = item.quantity + delta;
    if (next < 1) return;
    updateCartItemQty(pid, next);
  }
  function updateCartItemQty(pid, qty) {
    request('PUT', '/shop/cart/items/' + pid, { body: { quantity: qty } })
      .then(function (c) { state.cart = c; updateCartBadge(c.totalQuantity); renderCart(); })
      .catch(function (err) { toast(err.message || '修改数量失败', 'error'); renderCart(); });
  }

  /* ===================== 结算与下单 ===================== */
  function openCheckoutModal(fromCart, buyNowItems) {
    if (!requireCustomer('登录客户账号后即可提交订单')) return;
    closeCart();
    var u = state.user || {};
    var checkoutItems = buyNowItems || null; // 立即购买模式可编辑数量

    function render() {
      var itemHtml = '';
      var sum = 0;
      if (fromCart) {
        state.cart.items.forEach(function (it) {
          sum += it.subtotal;
          itemHtml += '<div style="display:flex;justify-content:space-between;padding:6px 0;font-size:13px;border-bottom:1px solid #f1f5f9;">' +
            '<span>' + esc(it.productName) + ' <span style="color:var(--text-3);">× ' + it.quantity + ' ' + esc(it.unit) + '</span></span><strong>¥' + fmtMoney(it.subtotal) + '</strong></div>';
        });
      } else {
        itemHtml = '<div id="buyNowItemsBox">' + buyNowItemsHtml() + '</div>';
        sum = calcBuyNowSum();
      }
      openModal(
        '<div class="modal-head"><h3>确认订单信息</h3><button class="close-x" data-close type="button">✕</button></div>' +
        '<div class="modal-body">' +
          '<div class="alert-bar alert-info" style="margin-bottom:16px;">智能拆单规则：单仓可整单满足则整仓发货；库存不足时系统自动按各仓库存拆分出库，实时锁定库存。</div>' +
          '<div class="form-err hidden" id="coErr"></div>' +
          '<div class="form-grid-2">' +
            '<div class="form-row"><label class="form-label">收货人姓名<span class="req">*</span></label><input class="input" id="coReceiver" value="' + esc(u.name || '') + '" placeholder="收货人姓名"></div>' +
            '<div class="form-row"><label class="form-label">收货手机号<span class="req">*</span></label><input class="input" id="coPhone" value="' + esc(u.phone || '') + '" placeholder="11 位手机号码"></div>' +
          '</div>' +
          '<div class="form-row"><label class="form-label">收货地址<span class="req">*</span></label><input class="input" id="coAddress" value="' + esc(u.defaultAddress || '') + '" placeholder="省市区 + 详细街道门牌"></div>' +
          '<div class="form-row"><label class="form-label">订单备注</label><input class="input" id="coRemark" placeholder="选填，如：工作日白天配送"></div>' +
          '<div style="margin-top:8px;">' +
            '<div class="sub-title">商品明细（' + (fromCart ? '购物车结算' : '立即购买') + '）</div>' +
            itemHtml +
          '</div>' +
        '</div>' +
        '<div class="modal-foot" style="justify-content:space-between;align-items:center;">' +
          '<div style="font-size:13px;color:var(--text-2);">应付总额：<strong style="color:var(--price);font-size:23px;" id="coTotal">¥' + fmtMoney(sum) + '</strong></div>' +
          '<div style="display:flex;gap:10px;"><button class="btn btn-ghost" data-close type="button">取消</button><button class="btn btn-accent" id="submitOrderBtn" style="padding:9px 24px;" type="button">提交订单</button></div>' +
        '</div>',
        { large: true }
      );
      openModalBindCommon();
      if (!fromCart) bindBuyNowEditors();
      document.getElementById('submitOrderBtn').onclick = submitOrder;
    }

    function buyNowItemsHtml() {
      return checkoutItems.map(function (it, idx) {
        var p = it._product || state.products.filter(function (x) { return x.id === it.productId; })[0] || { name: '商品 #' + it.productId, price: 0, unit: '件', totalAvailableQty: 999999 };
        it._product = p;
        var sub = Math.round(p.price * it.quantity * 100) / 100;
        return '<div style="display:flex;justify-content:space-between;align-items:center;padding:9px 0;border-bottom:1px solid #f1f5f9;gap:12px;">' +
          '<div style="font-size:13px;"><strong>' + esc(p.name) + '</strong> <span style="color:var(--text-3);font-size:12px;">¥' + fmtMoney(p.price) + '/' + esc(p.unit) + ' · 可售 ' + p.totalAvailableQty + '</span></div>' +
          '<div style="display:flex;align-items:center;gap:12px;">' +
            '<div class="qty-stepper"><button type="button" data-bn-minus="' + idx + '" ' + (it.quantity <= 1 ? 'disabled' : '') + '>−</button><input value="' + it.quantity + '" data-bn-qty="' + idx + '"><button type="button" data-bn-plus="' + idx + '">＋</button></div>' +
            '<strong style="color:var(--price);min-width:86px;text-align:right;">¥' + fmtMoney(sub) + '</strong>' +
          '</div>' +
        '</div>';
      }).join('');
    }
    function calcBuyNowSum() {
      return Math.round(checkoutItems.reduce(function (s, it) { return s + it.quantity * (it._product ? it._product.price : 0); }, 0) * 100) / 100;
    }
    function bindBuyNowEditors() {
      var box = document.getElementById('buyNowItemsBox');
      if (!box) return;
      box.innerHTML = buyNowItemsHtml();
      box.querySelectorAll('[data-bn-minus]').forEach(function (b) {
        b.onclick = function () { var i = Number(b.getAttribute('data-bn-minus')); checkoutItems[i].quantity = Math.max(1, checkoutItems[i].quantity - 1); document.getElementById('coTotal').textContent = '¥' + fmtMoney(calcBuyNowSum()); bindBuyNowEditors(); };
      });
      box.querySelectorAll('[data-bn-plus]').forEach(function (b) {
        b.onclick = function () { var i = Number(b.getAttribute('data-bn-plus')); checkoutItems[i].quantity += 1; document.getElementById('coTotal').textContent = '¥' + fmtMoney(calcBuyNowSum()); bindBuyNowEditors(); };
      });
      box.querySelectorAll('[data-bn-qty]').forEach(function (inp) {
        inp.onchange = function () {
          var i = Number(inp.getAttribute('data-bn-qty'));
          var q = parseInt(inp.value, 10);
          checkoutItems[i].quantity = (Number.isFinite(q) && q >= 1) ? q : 1;
          document.getElementById('coTotal').textContent = '¥' + fmtMoney(calcBuyNowSum());
          bindBuyNowEditors();
        };
      });
    }

    function submitOrder() {
      var body = {
        fromCart: fromCart,
        receiverName: document.getElementById('coReceiver').value.trim(),
        receiverPhone: document.getElementById('coPhone').value.trim(),
        shippingAddress: document.getElementById('coAddress').value.trim(),
        remark: document.getElementById('coRemark').value.trim()
      };
      var errBox = document.getElementById('coErr');
      errBox.classList.add('hidden');
      if (!body.receiverName || !body.receiverPhone || !body.shippingAddress) {
        errBox.textContent = '请完整填写收货人、手机号和收货地址'; errBox.classList.remove('hidden'); return;
      }
      if (!fromCart) body.items = checkoutItems.map(function (x) { return { productId: x.productId, quantity: x.quantity }; });

      var btn = document.getElementById('submitOrderBtn');
      btn.disabled = true; btn.textContent = '正在拆单锁库...';
      request('POST', '/shop/orders', { body: body })
        .then(function (order) {
          loadCartSilently();
          loadCatalog();
          state.ordersLoaded = false;
          refreshPendingOrderCount();
          showOrderCreatedSuccess(order);
        })
        .catch(function (err) {
          btn.disabled = false; btn.textContent = '提交订单';
          errBox.textContent = err.message || '提交失败，请稍后重试';
          errBox.classList.remove('hidden');
          // 库存不足等业务错误时同步刷新本地商品库存
          loadCatalog();
        });
    }
    render();
  }

  function showOrderCreatedSuccess(order) {
    var whCount = order.fulfillmentOrders.length;
    var title = whCount > 1 ? '下单成功，已智能拆分为 ' + whCount + ' 个仓库发货' : '下单成功，由「' + (whCount ? order.fulfillmentOrders[0].warehouseName : '云仓') + '」整仓发货';
    var subHtml = order.fulfillmentOrders.map(function (s) {
      var itemsStr = s.items.map(function (it) { return esc(it.productName) + ' × ' + it.quantity + ' ' + esc(it.unit); }).join('、');
      return '<div class="split-result-card"><h4><span>🚚 ' + esc(s.warehouseName) + '</span>' + statusBadge(s.status, true) + '</h4>' +
        '<div style="font-size:12px;color:var(--text-3);margin-bottom:6px;">出库单号：' + esc(s.orderNo) + '</div>' +
        '<div style="font-size:13px;color:var(--text-2);">' + itemsStr + '</div></div>';
    }).join('');
    openModal(
      '<div class="modal-head" style="background:#f0fdf4;border-bottom-color:#dcfce7;"><h3 style="color:#15803d;">✓ 订单提交成功</h3><button class="close-x" data-close type="button">✕</button></div>' +
      '<div class="modal-body">' +
        '<div style="text-align:center;margin-bottom:18px;">' +
          '<div style="font-size:13px;color:var(--text-3);">客户主订单号</div>' +
          '<div style="font-size:17px;font-weight:800;letter-spacing:.5px;margin:3px 0;">' + esc(order.orderNo) + '</div>' +
          '<div style="font-size:13px;font-weight:600;color:var(--brand);margin-top:6px;">' + esc(title) + '</div>' +
        '</div>' + subHtml +
        '<div style="display:flex;justify-content:space-between;align-items:center;padding:12px 14px;background:#f8fafc;border-radius:10px;font-size:13.5px;">' +
          '<span>收货信息：<strong>' + esc(order.receiverName) + ' ' + esc(order.receiverPhone) + '</strong></span>' +
          '<span>实付合计：<strong style="color:var(--price);font-size:19px;">¥' + fmtMoney(order.totalAmount) + '</strong></span>' +
        '</div>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn btn-ghost" data-close type="button">继续购物</button><button class="btn btn-primary" id="goOrderViewBtn" type="button">查看我的订单</button></div>',
      { large: true }
    );
    openModalBindCommon();
    document.getElementById('goOrderViewBtn').onclick = function () { closeModal(); switchView('orders'); };
  }

  /* ===================== 我的订单 ===================== */
  function refreshPendingOrderCount() {
    if (!state.user || !state.token) { document.getElementById('navOrderCount').classList.add('hidden'); return; }
    request('GET', '/shop/orders', { query: { status: 'Pending' } }).then(function (list) {
      var b = document.getElementById('navOrderCount');
      b.textContent = list.length;
      b.classList.toggle('hidden', !list.length);
    }).catch(function () {});
  }

  function loadOrders() {
    if (!state.user || !state.token) {
      document.getElementById('orderArea').innerHTML =
        '<div class="empty-state"><h3>登录后查看我的订单</h3><p>订单拆单与仓库出库进度将实时展示在这里</p>' +
        '<div style="display:flex;gap:10px;justify-content:center;"><button class="btn btn-primary" id="ordLoginBtn" type="button">客户登录</button><button class="btn btn-ghost" id="ordGoShopBtn" type="button">去商城逛逛</button></div></div>';
      document.getElementById('ordLoginBtn').onclick = function () { openAuthModal('login'); };
      document.getElementById('ordGoShopBtn').onclick = function () { switchView('shop'); };
      return;
    }
    state.ordersLoading = true;
    document.getElementById('orderArea').innerHTML = '<div class="empty-state"><p style="margin:0;">正在加载订单数据...</p></div>';
    request('GET', '/shop/orders', { query: { status: state.ordersStatus } }).then(function (list) {
      state.orders = list || [];
      state.ordersLoaded = true;
      state.ordersLoading = false;
      renderOrders();
    }).catch(function (err) {
      state.ordersLoading = false;
      document.getElementById('orderArea').innerHTML = '<div class="empty-state"><h3>订单加载失败</h3><p>' + esc(err.message) + '</p><button class="btn btn-primary" id="ordRetryBtn" type="button">重试</button></div>';
      var rb = document.getElementById('ordRetryBtn');
      if (rb) rb.onclick = loadOrders;
    });
  }

  function renderOrders() {
    var area = document.getElementById('orderArea');
    var tabs = document.getElementById('orderStatusTabs');
    tabs.querySelectorAll('.order-tab').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-status') === state.ordersStatus);
      b.onclick = function () { state.ordersStatus = b.getAttribute('data-status'); loadOrders(); };
    });
    if (!state.user || !state.token) { loadOrders(); return; }
    if (state.ordersLoading && !state.orders.length) {
      area.innerHTML = '<div class="empty-state"><p style="margin:0;">正在加载订单数据...</p></div>';
      return;
    }
    if (!state.orders.length) {
      area.innerHTML = '<div class="empty-state"><h3>暂无相关订单</h3><p>去商城挑选商品，体验自动跨仓拆单发货</p><button class="btn btn-primary" id="emptyGoShop" type="button">去下单</button></div>';
      document.getElementById('emptyGoShop').onclick = function () { switchView('shop'); };
      return;
    }
    area.innerHTML = state.orders.map(function (o) {
      var itemRows = o.items.map(function (it) {
        return '<tr><td><strong>' + esc(it.productName) + '</strong><div style="color:var(--text-3);font-size:11.5px;">' + esc(it.skuCode) + '</div></td>' +
          '<td>¥' + fmtMoney(it.unitPrice) + '</td><td>' + it.quantity + ' ' + esc(it.unit) + '</td><td><strong>¥' + fmtMoney(it.subtotal) + '</strong></td></tr>';
      }).join('');
      var inTransitCount = o.fulfillmentOrders.filter(function (s) { return s.status === 'InTransit'; }).length;
      var subCards = o.fulfillmentOrders.map(function (s) {
        var itemsTxt = s.items.map(function (it) { return esc(it.productName) + ' × ' + it.quantity + esc(it.unit); }).join('<br>');
        var demoBtns = '';
        if (state.mode === 'mock' && s.status === 'Pending') {
          demoBtns = '<div style="display:flex;gap:6px;margin-top:8px;">' +
            '<button class="btn btn-sm btn-outline-brand" data-demo-sub="InTransit" data-oid="' + o.id + '" data-sid="' + s.orderId + '" type="button">模拟出库</button>' +
            '<button class="btn btn-sm btn-ghost" data-demo-sub="Cancelled" data-oid="' + o.id + '" data-sid="' + s.orderId + '" type="button">模拟取消子单</button></div>';
        }
        var signBtnHtml = '';
        if (s.status === 'InTransit') {
          signBtnHtml = '<div style="margin-top:9px;display:flex;align-items:center;justify-content:space-between;gap:8px;">' +
            '<span style="font-size:12px;color:var(--brand,#2563eb);">包裹运输中，收货后可签收</span>' +
            '<button class="btn btn-sm btn-primary" data-sign-sub="' + s.orderId + '" data-sign-oid="' + o.id + '" data-sign-wh="' + esc(s.warehouseName) + '" type="button">确认签收</button></div>';
        }
        return '<div class="sub-card">' +
          '<div class="sub-card-head"><span class="sub-wh">📍 ' + esc(s.warehouseName) + '</span>' + statusBadge(s.status, true) + '</div>' +
          '<div class="sub-no">出库单：' + esc(s.orderNo) + '</div>' +
          '<div class="sub-items">' + itemsTxt + '</div>' +
          '<div class="sub-foot"><span>更新：' + esc(fmtTime(s.updatedAt)) + '</span></div>' + signBtnHtml + demoBtns +
        '</div>';
      }).join('');

      var meta = STATUS_META[o.status] || { label: o.status, step: 1 };
      var progHtml = '';
      if (o.status !== 'Cancelled') {
        progHtml = '<div class="order-progress">' +
          '<div class="prog-step ' + (meta.step >= 1 ? 'done' : '') + '" data-idx="1">待处理</div>' +
          '<div class="prog-step ' + (meta.step >= 2 ? 'done' : '') + '" data-idx="2">部分已出库</div>' +
          '<div class="prog-step ' + (meta.step >= 3 ? 'done' : '') + '" data-idx="3">已完成</div>' +
        '</div>';
      }
      var cancelBtn = o.canCancel
        ? '<button class="btn btn-danger-soft" data-cancel-order="' + o.id + '" type="button">取消订单</button>'
        : '';
      var signAllBtn = inTransitCount > 1
        ? '<button class="btn btn-primary" data-sign-all="' + o.id + '" type="button">一键签收全部在途（' + inTransitCount + ' 张）</button>'
        : '';
      return '<div class="order-card">' +
        '<div class="oc-head"><div class="oc-head-left"><span class="oc-no">主订单号：' + esc(o.orderNo) + '</span><span class="oc-time">下单时间：' + esc(fmtTime(o.createdAt)) + '</span></div>' + statusBadge(o.status, false) + '</div>' +
        '<div class="oc-body">' +
          progHtml +
          '<div class="oc-addr"><span>👤 收货人：<strong>' + esc(o.receiverName) + '</strong>　' + esc(o.receiverPhone) + '</span><span>📍 地址：' + esc(o.shippingAddress) + '</span>' + (o.remark ? '<span>💬 备注：' + esc(o.remark) + '</span>' : '') + '</div>' +
          '<table class="oc-table"><thead><tr><th>商品</th><th>单价</th><th>数量</th><th>小计</th></tr></thead><tbody>' + itemRows + '</tbody></table>' +
          '<p class="sub-title">履约子出库单（共 ' + o.fulfillmentOrders.length + ' 张，由 ' + (o.fulfillmentOrders.length > 1 ? '跨仓拆分' : '单仓直发') + ' 生成）</p>' +
          '<div class="sub-grid">' + subCards + '</div>' +
        '</div>' +
        '<div class="oc-foot">' +
          '<div class="oc-amount">订单实付<strong>¥' + fmtMoney(o.totalAmount) + '</strong></div>' +
          '<div style="display:flex;align-items:center;gap:12px;">' +
            (state.mode === 'mock' ? '<span style="font-size:12px;color:var(--text-3);">演示模式：点「模拟出库」进入配送中，再点「确认签收」完成订单</span>' : '') +
            cancelBtn + signAllBtn +
          '</div>' +
        '</div>' +
      '</div>';
    }).join('');

    area.querySelectorAll('[data-cancel-order]').forEach(function (b) {
      b.onclick = function () {
        var oid = Number(b.getAttribute('data-cancel-order'));
        confirmDialog('确认取消订单', '取消后系统将释放所有仓库为该订单锁定的库存，且不可恢复。确认取消该订单吗？', '确认取消').then(function (ok) {
          if (!ok) return;
          markSelfOrderMutation(oid);
          request('POST', '/shop/orders/' + oid + '/cancel')
            .then(function () { toast('订单已取消，锁定库存已释放', 'success'); loadOrders(); refreshPendingOrderCount(); loadCatalog(); })
            .catch(function (err) { toast(err.message || '取消失败', 'error'); loadOrders(); });
        });
      };
    });
    area.querySelectorAll('[data-sign-sub]').forEach(function (b) {
      b.onclick = function () {
        var oid = Number(b.getAttribute('data-sign-oid'));
        var sid = Number(b.getAttribute('data-sign-sub'));
        var whName = b.getAttribute('data-sign-wh') || '发货仓';
        confirmDialog('确认签收', '请确认您已收到「' + esc(whName) + '」发出的该子订单货物。签收后子出库单将由「配送中」变为「已完成」，且不可撤销。', '确认签收').then(function (ok) {
          if (!ok) return;
          b.disabled = true;
          markSelfOrderMutation(oid);
          request('POST', '/shop/orders/' + oid + '/sub-orders/' + sid + '/confirm-receipt')
            .then(function (updated) {
              var msg = (updated && updated.status === 'Completed')
                ? '签收成功，订单已全部完成'
                : '签收成功，子出库单已完成';
              toast(msg, 'success');
              loadOrders(); refreshPendingOrderCount();
            })
            .catch(function (err) { b.disabled = false; toast(err.message || '签收失败', 'error'); loadOrders(); });
        });
      };
    });
    area.querySelectorAll('[data-sign-all]').forEach(function (b) {
      b.onclick = function () {
        var oid = Number(b.getAttribute('data-sign-all'));
        confirmDialog('确认签收全部在途货物', '确认已收到该订单所有运输中的包裹吗？签收后全部在途子出库单将变为「已完成」。', '全部签收').then(function (ok) {
          if (!ok) return;
          b.disabled = true;
          markSelfOrderMutation(oid);
          request('POST', '/shop/orders/' + oid + '/confirm-receipt')
            .then(function (updated) {
              var msg = (updated && updated.status === 'Completed')
                ? '签收成功，订单已全部完成'
                : '在途包裹已全部签收，其余子单待仓库出库';
              toast(msg, 'success');
              loadOrders(); refreshPendingOrderCount();
            })
            .catch(function (err) { b.disabled = false; toast(err.message || '签收失败', 'error'); loadOrders(); });
        });
      };
    });
    area.querySelectorAll('[data-demo-sub]').forEach(function (b) {
      b.onclick = function () {
        var oid = Number(b.getAttribute('data-oid')), sid = Number(b.getAttribute('data-sid')), st = b.getAttribute('data-demo-sub');
        request('POST', '/shop/demo/sub-status', { body: { orderId: oid, subOrderId: sid, status: st } })
          .then(function () {
            loadOrders(); refreshPendingOrderCount();
            if (st === 'Cancelled') loadCatalog();
            toast(st === 'InTransit' ? '模拟出库成功，子单已进入配送中' : '子出库单状态已模拟流转', 'success');
          })
          .catch(function (err) { toast(err.message, 'error'); });
      };
    });
  }

  /* ===================== SignalR 客户实时推送 ===================== */
  var recentSelfOrderMutations = {};
  function markSelfOrderMutation(orderId) {
    recentSelfOrderMutations[orderId] = Date.now();
    setTimeout(function () { delete recentSelfOrderMutations[orderId]; }, 3500);
  }
  function isRecentSelfMutation(orderId) {
    var ts = recentSelfOrderMutations[orderId];
    return ts && (Date.now() - ts) < 3500;
  }

  function connectSignalR() {
    if (state.mode !== 'api' || !state.token || !window.signalR) {
      document.getElementById('realtimeState').textContent = window.signalR ? '未连接' : '客户端库未加载';
      return;
    }
    disconnectSignalR();
    var conn = new window.signalR.HubConnectionBuilder()
      .withUrl(HUB_URL, { accessTokenFactory: function () { return state.token; } })
      .withAutomaticReconnect([0, 2000, 5000, 10000, 30000])
      .build();
    state.signalr = conn;
    function joinGroup() {
      conn.invoke('JoinCustomerGroup').then(function () {
        state.signalrConnected = true;
        document.getElementById('realtimeState').textContent = '已连接';
      }).catch(function (err) {
        document.getElementById('realtimeState').textContent = '未加入客户组';
        console.warn('[Shop] JoinCustomerGroup failed:', err);
      });
    }
    conn.on('ReceiveCustomerOrderStatusChanged', function (payload) {
      if (payload && isRecentSelfMutation(payload.customerOrderId)) return;
      toast('订单 ' + (payload.customerOrderNo || '') + ' 状态更新：' + ((STATUS_META[payload.status] || {}).label || payload.status), 'success');
      if (state.view === 'orders' && state.user) loadOrders();
      refreshPendingOrderCount();
    });
    conn.onreconnecting(function () { state.signalrConnected = false; document.getElementById('realtimeState').textContent = '重连中...'; });
    conn.onreconnected(function () { joinGroup(); });
    conn.onclose(function () { state.signalrConnected = false; document.getElementById('realtimeState').textContent = '已断开'; });
    conn.start().then(joinGroup).catch(function (err) {
      document.getElementById('realtimeState').textContent = '连接失败';
      console.warn('[Shop] SignalR connect failed:', err);
    });
  }
  function disconnectSignalR() {
    if (state.signalr) {
      try { state.signalr.stop(); } catch (e) {}
      state.signalr = null;
    }
    state.signalrConnected = false;
    document.getElementById('realtimeState').textContent = '未连接';
  }

  /* ===================== 全局事件绑定 ===================== */
  function bindGlobal() {
    document.getElementById('logoHome').onclick = function () { switchView('shop'); };
    document.getElementById('navShop').onclick = function () { switchView('shop'); };
    document.getElementById('navOrders').onclick = function () { switchView('orders'); };
    document.getElementById('openCartBtn').onclick = openCart;
    document.getElementById('closeCartBtn').onclick = closeCart;
    document.getElementById('cartOverlay').onclick = closeCart;
    document.getElementById('refreshOrdersBtn').onclick = function () { loadOrders(); toast('订单进度已刷新', 'success'); };

    var searchTimer = null;
    var searchInput = document.getElementById('searchInput');
    searchInput.addEventListener('input', function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () {
        state.filters.keyword = searchInput.value.trim();
        loadCatalog();
      }, 320);
    });
    searchInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        clearTimeout(searchTimer);
        state.filters.keyword = searchInput.value.trim();
        if (state.view !== 'shop') switchView('shop');
        loadCatalog();
      }
    });
    document.getElementById('searchBtn').onclick = function () {
      clearTimeout(searchTimer);
      state.filters.keyword = searchInput.value.trim();
      if (state.view !== 'shop') switchView('shop');
      loadCatalog();
    };
    document.getElementById('sortSelect').onchange = function () { state.filters.sort = this.value; loadCatalog(); };
    document.getElementById('inStockOnly').onchange = function () { state.filters.inStockOnly = this.checked; loadCatalog(); };

    document.getElementById('modePill').onclick = function () {
      var next = state.mode === 'mock' ? 'api' : 'mock';
      if (next === 'mock') {
        switchMode('mock', true);
        toast('已切换到演示数据模式（本地模拟下单与拆单）', 'success');
      } else {
        toast('正在尝试连接真实后端 ' + API_BASE + ' ...', 'info');
        httpRequest('GET', '/shop/categories', { noAuth: true, timeout: 4500 }).then(function () {
          switchMode('api', true);
          toast('已连接到真实后端接口', 'success');
        }).catch(function () {
          toast('后端商城接口尚未就绪，继续使用演示模式', 'warn');
        });
      }
    };
  }

  /* ===================== 启动 ===================== */
  bindGlobal();
  renderUserArea();
  initMode(state.mode);
})();
