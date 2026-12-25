/**
 * SyncVault 本地演示后端（Mock）
 * ------------------------------------------------------------------
 * 当后端服务（http://localhost:5000）不可用时，api.js 会自动切换到本模块，
 * 在浏览器本地模拟 docs/API.md 中约定的全部接口与 SignalR 推送事件，
 * 数据持久化在 localStorage，便于前端独立开发与演示。
 *
 * 接口行为严格对齐契约：
 *   - 统一返回 data（api.js 负责包装 { code, message, data } 语义）
 *   - Pending -> InTransit：扣减发货仓可用库存，计入在途锁定
 *   - InTransit -> Completed：核销在途锁定，调拨/入库增加收货仓可用库存
 *   - 库存跌破安全线时推送 ReceiveLowStockAlert
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'syncvault_mock_db_v1';
  var EVENT_KEY = 'syncvault_mock_event';
  var DB_VERSION = 1;
  var TAB_ID = 'tab-' + Math.random().toString(36).slice(2, 9);
  var channel = null;
  try {
    if (typeof BroadcastChannel !== 'undefined') channel = new BroadcastChannel('syncvault-mock-bus');
  } catch (e) {
    channel = null;
  }

  var OPERATORS = [
    { id: 1, name: '潘子衡', role: '仓储主管' },
    { id: 2, name: '李娜', role: '调度专员' }
  ];

  // Mock 演示模式账号（与后端 docs/init.sql 种子账号一致，密码均为 123456）
  var MOCK_USERS = [
    { id: 1, username: 'admin', password: '123456', name: '潘子衡', role: 'Admin', roleLabel: '仓储主管' },
    { id: 2, username: 'lina', password: '123456', name: '李娜', role: 'Operator', roleLabel: '调度专员' },
    { id: 3, username: 'screen', password: '123456', name: '王强', role: 'Screen', roleLabel: '仓库作业员' }
  ];

  function publicUser(u) {
    var labelMap = { Admin: '仓储主管', Operator: '调度专员', Screen: '仓库作业员' };
    return {
      id: u.id,
      username: u.username,
      name: u.name,
      role: u.role,
      roleLabel: labelMap[u.role] || u.roleLabel || u.role,
      isActive: u.isActive !== false,
      createdAt: u.createdAt || null
    };
  }

  function mockValidatePwd(pwd, username) {
    if (!pwd || pwd.length < 6 || pwd.length > 64) fail(400, '密码长度须为 6–64 位');
    if (/\s/.test(pwd)) fail(400, '密码不能包含空格或换行等空白字符');
    if (!/\d/.test(pwd)) fail(400, '密码须至少包含一个数字');
    if (username && pwd.toLowerCase() === String(username).toLowerCase()) fail(400, '密码不能与登录账号相同');
  }

  var TYPE_PREFIX = { Inbound: 'IN', Outbound: 'OUT', Transfer: 'TR' };
  var TYPE_LABEL = { Inbound: '入库', Outbound: '出库', Transfer: '调拨' };
  var STATUS_LABEL = { Pending: '待处理', InTransit: '在途', Completed: '已完成', Cancelled: '已取消' };

  var WAREHOUSES = [
    { id: 1, code: 'WH-SH', name: '上海中心仓', location: '上海市青浦区华新镇物流园 B3 库', manager: '陈志远', phone: '021-5550-1001' },
    { id: 2, code: 'WH-SZ', name: '深圳华南仓', location: '深圳市龙岗区平湖物流基地 2 号库', manager: '林晓彤', phone: '0755-5550-2002' },
    { id: 3, code: 'WH-CD', name: '成都西南仓', location: '成都市双流区空港物流园 A6 库', manager: '赵明', phone: '028-5550-3003' }
  ];

  var PRODUCTS = [
    { id: 1, skuCode: 'SKU001', name: 'M6×20 不锈钢螺丝', unit: '盒', safetyStock: 50 },
    { id: 2, skuCode: 'SKU002', name: 'M8×30 镀锌螺栓', unit: '盒', safetyStock: 40 },
    { id: 3, skuCode: 'SKU003', name: '工业级尼龙扎带', unit: '包', safetyStock: 80 },
    { id: 4, skuCode: 'SKU004', name: '600×400 塑料周转箱', unit: '个', safetyStock: 30 },
    { id: 5, skuCode: 'SKU005', name: '50mm 封箱胶带', unit: '卷', safetyStock: 100 },
    { id: 6, skuCode: 'SKU006', name: '1200×1000 川字托盘', unit: '个', safetyStock: 25 },
    { id: 7, skuCode: 'SKU007', name: '气泡膜缓冲卷', unit: '卷', safetyStock: 60 },
    { id: 8, skuCode: 'SKU008', name: '热敏标签纸 100×150', unit: '卷', safetyStock: 45 },
    { id: 9, skuCode: 'SKU009', name: 'LED 工矿灯 100W', unit: '盏', safetyStock: 20 },
    { id: 10, skuCode: 'SKU010', name: '防潮干燥剂 50g', unit: '包', safetyStock: 120 }
  ];

  // 种子单据应用之前的初始可用库存（按商品 id 1..10 排列）
  var INITIAL_STOCK = {
    1: [230, 104, 247, 58, 330, 36, 110, 88, 27, 260],
    2: [38, 52, 111, 28, 140, 31, 40, 62, 29, 190],
    3: [9, 12, 35, 22, 60, 8, 52, 18, 6, 45]
  };

  /* ----------------------------- 基础工具 ----------------------------- */

  function iso(ts) {
    return new Date(ts).toISOString();
  }

  function delay(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  function fail(code, message) {
    var err = new Error(message);
    err.code = code;
    err.isApiError = true;
    throw err;
  }

  function makeOrderNo(type, id, ts) {
    var d = new Date(ts || Date.now());
    var ymd = '' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
    return (TYPE_PREFIX[type] || 'ORD') + '-' + ymd + '-' + String(id).padStart(3, '0');
  }

  function invRow(db, warehouseId, productId) {
    for (var i = 0; i < db.inventories.length; i++) {
      var row = db.inventories[i];
      if (row.warehouseId === warehouseId && row.productId === productId) return row;
    }
    return null;
  }

  /* ----------------------------- 种子数据 ----------------------------- */

  function buildSeed() {
    var now = Date.now();
    var MIN = 60000;
    var HOUR = 3600000;
    var DAY = 86400000;

    var db = {
      version: DB_VERSION,
      seededAt: iso(now),
      warehouses: WAREHOUSES.map(function (w) { return Object.assign({}, w); }),
      products: PRODUCTS.map(function (p) { return Object.assign({ createdAt: iso(now - 30 * DAY) }, p); }),
      inventories: [],
      orders: [],
      logs: [],
      seq: { product: PRODUCTS.length, order: 0, log: 0 }
    };

    db.warehouses.forEach(function (w) {
      var arr = INITIAL_STOCK[w.id] || [];
      db.products.forEach(function (p, idx) {
        db.inventories.push({
          warehouseId: w.id,
          productId: p.id,
          availableQty: arr[idx] || 0,
          lockedQty: 0
        });
      });
    });

    function addLog(ts, whId, prodId, changeType, changeQty, afterQty, order, operatorId, remark) {
      db.seq.log += 1;
      db.logs.push({
        id: db.seq.log,
        createdAt: iso(ts),
        warehouseId: whId,
        productId: prodId,
        changeType: changeType,
        changeQty: changeQty,
        afterQty: afterQty,
        orderId: order.id,
        orderNo: order.orderNo,
        orderType: order.orderType,
        operatorId: operatorId,
        remark: remark || ''
      });
    }

    function seedOrder(spec) {
      var created = now - spec.createdAgo;
      var shipped = spec.shippedAgo != null ? now - spec.shippedAgo : null;
      var completed = spec.completedAgo != null ? now - spec.completedAgo : null;
      db.seq.order += 1;
      var id = db.seq.order;
      var order = {
        id: id,
        orderNo: makeOrderNo(spec.type, id, created),
        orderType: spec.type,
        status: spec.status,
        fromWarehouseId: spec.from != null ? spec.from : null,
        toWarehouseId: spec.to != null ? spec.to : null,
        operatorId: spec.operatorId || 1,
        remark: spec.remark || '',
        items: spec.items.map(function (it) { return { productId: it[0], quantity: it[1] }; }),
        createdAt: iso(created),
        updatedAt: iso(completed != null ? completed : shipped != null ? shipped : created),
        shippedAt: shipped != null ? iso(shipped) : null,
        completedAt: completed != null ? iso(completed) : null
      };
      db.orders.push(order);

      var fromWh = db.warehouses.filter(function (w) { return w.id === order.fromWarehouseId; })[0];
      var toWh = db.warehouses.filter(function (w) { return w.id === order.toWarehouseId; })[0];

      function doShip() {
        order.items.forEach(function (it) {
          var row = invRow(db, order.fromWarehouseId, it.productId);
          row.availableQty -= it.quantity;
          row.lockedQty += it.quantity;
          addLog(
            shipped, row.warehouseId, it.productId,
            order.orderType === 'Outbound' ? 'Outbound' : 'TransferOut',
            -it.quantity, row.availableQty, order, order.operatorId,
            order.orderType === 'Outbound'
              ? '出库单 ' + order.orderNo + ' 发货出库'
              : '调拨单 ' + order.orderNo + ' 发出至 ' + toWh.name
          );
        });
      }

      function doReceive() {
        order.items.forEach(function (it) {
          var row = invRow(db, order.toWarehouseId, it.productId);
          row.availableQty += it.quantity;
          var isInbound = order.orderType === 'Inbound';
          addLog(
            completed, row.warehouseId, it.productId,
            isInbound ? 'Inbound' : 'TransferIn',
            it.quantity, row.availableQty, order, order.operatorId,
            isInbound
              ? '入库单 ' + order.orderNo + ' 验收入库'
              : '调拨单 ' + order.orderNo + ' 自 ' + fromWh.name + ' 调入'
          );
        });
      }

      function doFinishOutbound() {
        order.items.forEach(function (it) {
          var row = invRow(db, order.fromWarehouseId, it.productId);
          if (row) row.lockedQty = Math.max(0, row.lockedQty - it.quantity);
        });
      }

      if (order.orderType === 'Inbound') {
        if (order.status === 'Completed') doReceive();
      } else {
        if (order.status === 'InTransit' || order.status === 'Completed') doShip();
        if (order.status === 'Completed') {
          doFinishOutbound();
          if (order.orderType === 'Transfer') doReceive();
        }
      }
      return order;
    }

    // —— 历史已完成单据（同时生成流水）——
    seedOrder({ type: 'Inbound', to: 2, items: [[10, 50]], operatorId: 2, status: 'Completed', createdAgo: 3 * DAY, completedAgo: 3 * DAY - 25 * MIN });
    seedOrder({ type: 'Inbound', to: 3, items: [[10, 100]], operatorId: 1, status: 'Completed', createdAgo: 2 * DAY, completedAgo: 2 * DAY - 35 * MIN });
    seedOrder({ type: 'Transfer', from: 1, to: 2, items: [[4, 10]], operatorId: 1, status: 'Completed', createdAgo: 26 * HOUR, shippedAgo: 26 * HOUR - 20 * MIN, completedAgo: 26 * HOUR - 70 * MIN });
    seedOrder({ type: 'Outbound', from: 2, items: [[9, 5]], operatorId: 2, status: 'Completed', createdAgo: 23 * HOUR, shippedAgo: 23 * HOUR - 15 * MIN, completedAgo: 23 * HOUR - 55 * MIN });
    seedOrder({ type: 'Outbound', from: 1, items: [[5, 20]], operatorId: 1, status: 'Completed', createdAgo: 180 * MIN, shippedAgo: 172 * MIN, completedAgo: 135 * MIN });
    seedOrder({ type: 'Transfer', from: 2, to: 1, items: [[8, 25]], operatorId: 2, status: 'Completed', createdAgo: 90 * MIN, shippedAgo: 80 * MIN, completedAgo: 55 * MIN });
    // —— 在途单据 ——
    seedOrder({ type: 'Transfer', from: 1, to: 3, items: [[3, 40]], operatorId: 1, status: 'InTransit', createdAgo: 55 * MIN, shippedAgo: 18 * MIN });
    seedOrder({ type: 'Outbound', from: 3, items: [[7, 12]], operatorId: 2, status: 'InTransit', createdAgo: 40 * MIN, shippedAgo: 10 * MIN });
    // —— 待处理单据 ——
    seedOrder({ type: 'Inbound', to: 1, items: [[1, 100], [5, 80]], operatorId: 1, status: 'Pending', createdAgo: 14 * MIN });
    seedOrder({ type: 'Outbound', from: 2, items: [[3, 30]], operatorId: 2, status: 'Pending', createdAgo: 9 * MIN });
    seedOrder({ type: 'Transfer', from: 1, to: 2, items: [[2, 20], [7, 15]], operatorId: 1, status: 'Pending', createdAgo: 4 * MIN });
    seedOrder({ type: 'Transfer', from: 2, to: 3, items: [[10, 40]], operatorId: 2, status: 'Pending', createdAgo: 2 * MIN });

    return db;
  }

  /* ----------------------------- 持久化 ----------------------------- */

  function saveDb(db) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
    } catch (e) {
      /* 隐私模式 / 存储已满时忽略，数据仍保留在当前调用内 */
    }
  }

  function loadDb() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var db = JSON.parse(raw);
        if (db && db.version === DB_VERSION && Array.isArray(db.orders)) return db;
      }
    } catch (e) {
      /* 数据损坏则重新播种 */
    }
    var fresh = buildSeed();
    saveDb(fresh);
    return fresh;
  }

  /* ----------------------------- 事件广播（模拟 SignalR） ----------------------------- */

  function emit(event, args, warehouseIds) {
    var msg = {
      id: 'evt-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
      event: event,
      args: args || [],
      warehouseIds: warehouseIds && warehouseIds.length ? warehouseIds : null,
      at: Date.now(),
      source: TAB_ID
    };
    try {
      if (channel) channel.postMessage(msg);
    } catch (e) { /* ignore */ }
    try {
      localStorage.setItem(EVENT_KEY, JSON.stringify(msg));
    } catch (e) { /* ignore */ }
    try {
      window.dispatchEvent(new CustomEvent('sv:mock-event', { detail: msg }));
    } catch (e) { /* ignore */ }
  }

  /* ----------------------------- 出参组装 ----------------------------- */

  function operatorOf(id) {
    for (var i = 0; i < OPERATORS.length; i++) {
      if (OPERATORS[i].id === id) return OPERATORS[i];
    }
    return { id: id, name: '操作员' + id, role: '' };
  }

  function enrichOrder(db, o) {
    var fromWh = db.warehouses.filter(function (w) { return w.id === o.fromWarehouseId; })[0];
    var toWh = db.warehouses.filter(function (w) { return w.id === o.toWarehouseId; })[0];
    var op = operatorOf(o.operatorId);
    return {
      id: o.id,
      orderNo: o.orderNo,
      orderType: o.orderType,
      status: o.status,
      fromWarehouseId: o.fromWarehouseId != null ? o.fromWarehouseId : null,
      fromWarehouseName: fromWh ? fromWh.name : null,
      toWarehouseId: o.toWarehouseId != null ? o.toWarehouseId : null,
      toWarehouseName: toWh ? toWh.name : null,
      operatorId: o.operatorId,
      operatorName: op.name,
      remark: o.remark || '',
      createdAt: o.createdAt,
      updatedAt: o.updatedAt,
      shippedAt: o.shippedAt || null,
      completedAt: o.completedAt || null,
      items: o.items.map(function (it) {
        var p = db.products.filter(function (x) { return x.id === it.productId; })[0] || {};
        return {
          productId: it.productId,
          productName: p.name || '商品 #' + it.productId,
          skuCode: p.skuCode || '',
          unit: p.unit || '',
          quantity: it.quantity
        };
      })
    };
  }

  function enrichInventory(db, inv) {
    var p = db.products.filter(function (x) { return x.id === inv.productId; })[0] || {};
    var w = db.warehouses.filter(function (x) { return x.id === inv.warehouseId; })[0] || {};
    var safety = p.safetyStock != null ? p.safetyStock : 0;
    return {
      id: inv.warehouseId + '-' + inv.productId,
      warehouseId: inv.warehouseId,
      warehouseName: w.name || '',
      productId: inv.productId,
      productName: p.name || '商品 #' + inv.productId,
      skuCode: p.skuCode || '',
      unit: p.unit || '',
      safetyStock: safety,
      availableQty: inv.availableQty,
      lockedQty: inv.lockedQty,
      totalQty: inv.availableQty + inv.lockedQty,
      isWarning: inv.availableQty < safety
    };
  }

  function enrichLog(db, l) {
    var p = db.products.filter(function (x) { return x.id === l.productId; })[0] || {};
    var w = db.warehouses.filter(function (x) { return x.id === l.warehouseId; })[0] || {};
    var op = operatorOf(l.operatorId);
    return {
      id: l.id,
      createdAt: l.createdAt,
      warehouseId: l.warehouseId,
      warehouseName: w.name || '',
      productId: l.productId,
      productName: p.name || '商品 #' + l.productId,
      skuCode: p.skuCode || '',
      unit: p.unit || '',
      changeType: l.changeType,
      changeQty: l.changeQty,
      afterQty: l.afterQty,
      orderId: l.orderId,
      orderNo: l.orderNo,
      orderType: l.orderType,
      operatorId: l.operatorId,
      operatorName: op.name,
      remark: l.remark || ''
    };
  }

  function pushLog(db, ts, whId, prodId, changeType, changeQty, afterQty, order, operatorId, remark) {
    db.seq.log += 1;
    db.logs.push({
      id: db.seq.log,
      createdAt: iso(ts),
      warehouseId: whId,
      productId: prodId,
      changeType: changeType,
      changeQty: changeQty,
      afterQty: afterQty,
      orderId: order.id,
      orderNo: order.orderNo,
      orderType: order.orderType,
      operatorId: operatorId,
      remark: remark || ''
    });
  }

  /* ----------------------------- 接口处理 ----------------------------- */

  async function handle(method, path, ctx) {
    var query = (ctx && ctx.query) || {};
    var body = (ctx && ctx.body) || {};

    // 模拟网络延迟，让加载态更接近真实环境
    await delay(80 + Math.floor(Math.random() * 140));

    var db = loadDb();
    var result;

    /* ---------- 登录认证与账号管理（Mock，与后端权限规则一致） ---------- */
    if (!Array.isArray(db.users) || !db.users.length) {
      db.users = MOCK_USERS.map(function (u) {
        return Object.assign({}, u, { isActive: true, tokenVersion: 0, createdAt: new Date().toISOString() });
      });
      saveDb(db);
    }

    function tokenToUser(token) {
      var m = String(token || '').match(/^mock-token-(\d+)-(\d+)$/);
      if (!m) return null;
      var found = null;
      db.users.forEach(function (u) { if (Number(u.id) === Number(m[1])) found = u; });
      if (!found || found.isActive === false || Number(found.tokenVersion || 0) !== Number(m[2])) return null;
      return found;
    }

    var ctxUser = ctx.token ? tokenToUser(ctx.token) : null;
    if (ctx.token && !ctxUser) fail(401, '登录凭证已失效或账号已停用，请重新登录');

    function requireLoginUser() {
      if (ctxUser) return ctxUser;
      var opId = (window.SV_CONFIG && window.SV_CONFIG.operator && window.SV_CONFIG.operator.id) || 1;
      for (var i = 0; i < db.users.length; i++) if (Number(db.users[i].id) === Number(opId)) return db.users[i];
      return db.users[0];
    }

    function requireMockAdmin() {
      var me = requireLoginUser();
      if (me.role !== 'Admin') fail(403, '当前账号角色无权执行此操作');
      return me;
    }

    function requireMockRoles(roles, msg) {
      var me = requireLoginUser();
      if (roles.indexOf(me.role) === -1) fail(403, msg || '当前账号角色无权执行此操作');
      return me;
    }

    function makeTokenPayload(u) {
      return {
        token: 'mock-token-' + u.id + '-' + (u.tokenVersion || 0),
        tokenType: 'Bearer',
        expiresAt: new Date(Date.now() + 12 * 3600 * 1000).toISOString(),
        user: publicUser(u)
      };
    }

    if (method === 'POST' && path === '/auth/login') {
      var uname = String(body.username || '').trim();
      var foundUser = null;
      for (var ui = 0; ui < db.users.length; ui++) {
        if (db.users[ui].username.toLowerCase() === uname.toLowerCase()) { foundUser = db.users[ui]; break; }
      }
      if (!foundUser || foundUser.password !== String(body.password || '')) {
        fail(401, '用户名或密码错误');
      }
      if (foundUser.isActive === false) fail(403, '账号已被停用，请联系管理员');
      return makeTokenPayload(foundUser);
    }

    if (method === 'GET' && path === '/auth/me') {
      return publicUser(requireLoginUser());
    }

    if (method === 'PUT' && path === '/auth/password') {
      var mePwd = requireLoginUser();
      if (String(body.oldPassword || '') !== mePwd.password) fail(400, '原密码不正确');
      mockValidatePwd(String(body.newPassword || ''), mePwd.username);
      if (body.newPassword === mePwd.password) fail(400, '新密码不能与原密码相同');
      mePwd.password = String(body.newPassword);
      mePwd.tokenVersion = (mePwd.tokenVersion || 0) + 1;
      saveDb(db);
      return makeTokenPayload(mePwd);
    }

    if (method === 'GET' && path === '/users/directory') {
      return db.users.map(function (u) { return { id: u.id, name: u.name }; });
    }

    if (method === 'GET' && path === '/users') {
      requireMockAdmin();
      var listU = db.users.map(publicUser);
      if (query.role) listU = listU.filter(function (u) { return u.role === query.role; });
      if (query.isActive !== undefined && query.isActive !== '') {
        var wantActive = String(query.isActive) === 'true' || String(query.isActive) === '1';
        listU = listU.filter(function (u) { return u.isActive === wantActive; });
      }
      if (query.keyword) {
        var kwU = String(query.keyword).toLowerCase();
        listU = listU.filter(function (u) { return (u.username + ' ' + u.name).toLowerCase().indexOf(kwU) !== -1; });
      }
      return listU;
    }

    if (method === 'POST' && path === '/users') {
      requireMockAdmin();
      var nuName = String(body.username || '').trim();
      if (!/^[A-Za-z0-9_.-]{3,32}$/.test(nuName)) fail(400, '登录账号须为 3–32 位字母、数字或 . _ - 组合');
      var dispName = String(body.name || '').trim();
      if (!dispName || dispName.length > 50) fail(400, '姓名不能为空且长度不能超过 50 个字符');
      var roleU = String(body.role || 'Operator');
      if (['Admin', 'Operator', 'Screen'].indexOf(roleU) === -1) fail(400, '角色必须是 Admin、Operator 或 Screen');
      mockValidatePwd(String(body.password || ''), nuName);
      if (db.users.some(function (u) { return u.username.toLowerCase() === nuName.toLowerCase(); })) {
        fail(409, '登录账号已存在：' + nuName);
      }
      var newU = {
        id: db.users.reduce(function (m, u) { return Math.max(m, Number(u.id) || 0); }, 0) + 1,
        username: nuName, password: String(body.password), name: dispName, role: roleU,
        isActive: true, tokenVersion: 0, createdAt: new Date().toISOString()
      };
      db.users.push(newU);
      saveDb(db);
      return publicUser(newU);
    }

    var userMatch = path.match(/^\/users\/(\d+)(\/password)?$/);
    if (userMatch) {
      var adminMe = requireMockAdmin();
      var targetId = Number(userMatch[1]);
      var targetU = null;
      db.users.forEach(function (u) { if (Number(u.id) === targetId) targetU = u; });
      if (!targetU) fail(404, '账号不存在');

      if (userMatch[2] && method === 'PUT') {
        if (targetId === Number(adminMe.id)) fail(400, '修改本人密码请使用「修改密码」并验证原密码，不能使用重置密码');
        mockValidatePwd(String(body.newPassword || ''), targetU.username);
        targetU.password = String(body.newPassword);
        targetU.tokenVersion = (targetU.tokenVersion || 0) + 1;
        saveDb(db);
        return { id: targetId, message: '密码已重置' };
      }

      if (!userMatch[2] && method === 'PUT') {
        var uName2 = String(body.name || '').trim();
        var role2 = String(body.role || '');
        var active2 = body.isActive !== undefined && body.isActive !== null ? !!body.isActive : targetU.isActive !== false;
        if (!uName2 || uName2.length > 50) fail(400, '姓名不能为空且长度不能超过 50 个字符');
        if (['Admin', 'Operator', 'Screen'].indexOf(role2) === -1) fail(400, '非法角色');
        if (targetId === Number(adminMe.id)) {
          if (role2 !== targetU.role) fail(403, '不能修改自己的角色权限，请由其他管理员操作');
          if (active2 !== (targetU.isActive !== false)) fail(403, '不能停用自己的账号');
        }
        if (targetU.role === 'Admin' && targetU.isActive !== false && (role2 !== 'Admin' || !active2)) {
          var otherAdmins = db.users.filter(function (u) { return u.id !== targetId && u.role === 'Admin' && u.isActive !== false; }).length;
          if (otherAdmins === 0) fail(409, '系统至少需要保留一名启用状态的仓储主管（Admin）账号');
        }
        var permChg = role2 !== targetU.role || active2 !== (targetU.isActive !== false);
        targetU.name = uName2;
        targetU.role = role2;
        targetU.isActive = active2;
        if (permChg) targetU.tokenVersion = (targetU.tokenVersion || 0) + 1;
        saveDb(db);
        return publicUser(targetU);
      }
    }

    /* ---------- 仓库 ---------- */
    if (method === 'GET' && path === '/warehouses') {
      return db.warehouses.map(function (w) { return Object.assign({}, w); });
    }

    // 仓库校验：名称必填且不重复；targetStock 留空=自动计算，否则为正整数
    function parseWarehouseBody(selfId) {
      var wName = String(body.name || '').trim();
      if (!wName) fail(400, '仓库名称不能为空');
      if (db.warehouses.some(function (w) { return w.name === wName && w.id !== selfId; })) {
        fail(400, '仓库名称已存在：' + wName);
      }
      var ts = body.targetStock;
      var target = null;
      if (ts !== null && ts !== undefined && ts !== '') {
        target = Number(ts);
        if (!isFinite(target) || target < 1 || Math.floor(target) !== target) {
          fail(400, '目标库存必须为正整数（留空表示自动计算）');
        }
      }
      var addr = String(body.address || '').trim();
      return { name: wName, location: addr || null, address: addr || null, targetStock: target };
    }

    if (method === 'POST' && path === '/warehouses') {
      requireMockAdmin();
      var wf = parseWarehouseBody(null);
      var newWh = Object.assign({ id: db.warehouses.reduce(function (m, w) { return Math.max(m, w.id); }, 0) + 1 }, wf);
      db.warehouses.push(newWh);
      db.products.forEach(function (p) {
        db.inventories.push({ warehouseId: newWh.id, productId: p.id, availableQty: 0, lockedQty: 0 });
      });
      saveDb(db);
      return Object.assign({}, newWh);
    }

    var whMatch = path.match(/^\/warehouses\/(\d+)$/);
    if (whMatch && (method === 'PUT' || method === 'DELETE')) {
      requireMockAdmin();
      var whId = Number(whMatch[1]);
      var whObj = db.warehouses.filter(function (w) { return w.id === whId; })[0];
      if (!whObj) fail(404, '仓库不存在：' + whId);
      if (method === 'PUT') {
        Object.assign(whObj, parseWarehouseBody(whId));
        saveDb(db);
        return Object.assign({}, whObj);
      }
      var relOrders = db.orders.filter(function (o) { return o.fromWarehouseId === whId || o.toWarehouseId === whId; }).length;
      if (relOrders > 0) fail(400, '「' + whObj.name + '」已有 ' + relOrders + ' 张关联单据，为保证账目可追溯，无法删除');
      if (db.logs.some(function (l) { return l.warehouseId === whId; })) fail(400, '「' + whObj.name + '」已有库存流水记录，为保证账目可追溯，无法删除');
      var remain = 0;
      db.inventories.forEach(function (i) { if (i.warehouseId === whId) remain += (i.availableQty || 0) + (i.lockedQty || 0); });
      if (remain > 0) fail(400, '「' + whObj.name + '」仍有库存 ' + remain + '（含锁定），请先清空后再删除');
      db.inventories = db.inventories.filter(function (i) { return i.warehouseId !== whId; });
      db.warehouses = db.warehouses.filter(function (w) { return w.id !== whId; });
      saveDb(db);
      return { id: whId };
    }

    /* ---------- 商品 ---------- */
    if (method === 'GET' && path === '/products') {
      var kw = String(query.keyword || '').trim().toLowerCase();
      var products = db.products.slice().sort(function (a, b) { return a.id - b.id; });
      if (kw) {
        products = products.filter(function (p) {
          return p.skuCode.toLowerCase().indexOf(kw) >= 0 || p.name.toLowerCase().indexOf(kw) >= 0;
        });
      }
      return products.map(function (p) { return Object.assign({}, p); });
    }

    if (method === 'POST' && path === '/products') {
      requireMockRoles(['Admin', 'Operator']);
      var skuCode = String(body.skuCode || '').trim();
      var name = String(body.name || '').trim();
      var unit = String(body.unit || '').trim() || '件';
      var safetyStock = Number(body.safetyStock);
      if (!skuCode) fail(400, 'SKU 编码不能为空');
      if (!name) fail(400, '商品名称不能为空');
      if (db.products.some(function (p) { return p.skuCode.toLowerCase() === skuCode.toLowerCase(); })) {
        fail(400, 'SKU 编码「' + skuCode + '」已存在，请更换后重试');
      }
      if (!isFinite(safetyStock) || safetyStock < 0 || Math.floor(safetyStock) !== safetyStock) {
        fail(400, '安全库存必须为不小于 0 的整数');
      }
      var newProduct = {
        id: ++db.seq.product,
        skuCode: skuCode,
        name: name,
        unit: unit,
        safetyStock: safetyStock,
        createdAt: iso(Date.now())
      };
      db.products.push(newProduct);
      db.warehouses.forEach(function (w) {
        db.inventories.push({ warehouseId: w.id, productId: newProduct.id, availableQty: 0, lockedQty: 0 });
      });
      saveDb(db);
      return Object.assign({}, newProduct);
    }

    var prodMatch = path.match(/^\/products\/(\d+)$/);
    if (method === 'PUT' && prodMatch) {
      requireMockRoles(['Admin', 'Operator']);
      var pid0 = Number(prodMatch[1]);
      var prod0 = db.products.filter(function (p) { return p.id === pid0; })[0];
      if (!prod0) fail(404, '商品不存在：' + pid0);
      var u = {
        skuCode: String(body.skuCode || '').trim(),
        name: String(body.name || '').trim(),
        unit: String(body.unit || '').trim(),
        safetyStock: Number(body.safetyStock)
      };
      if (!u.skuCode) fail(400, 'SKU 编码不能为空');
      if (!u.name) fail(400, '商品名称不能为空');
      if (!u.unit) fail(400, '计量单位不能为空');
      if (db.products.some(function (p) { return p.id !== pid0 && p.skuCode.toLowerCase() === u.skuCode.toLowerCase(); })) {
        fail(400, 'SKU 编码「' + u.skuCode + '」已存在，请更换后重试');
      }
      if (!isFinite(u.safetyStock) || u.safetyStock < 0 || Math.floor(u.safetyStock) !== u.safetyStock) {
        fail(400, '安全库存必须为不小于 0 的整数');
      }
      Object.assign(prod0, u);
      saveDb(db);
      return Object.assign({}, prod0);
    }

    /* ---------- 实时库存 ---------- */
    if (method === 'GET' && path === '/inventories') {
      var whFilter = query.warehouseId != null && query.warehouseId !== '' ? Number(query.warehouseId) : null;
      var invList = db.inventories.filter(function (i) {
        return whFilter == null || i.warehouseId === whFilter;
      });
      return invList
        .map(function (i) { return enrichInventory(db, i); })
        .sort(function (a, b) { return a.warehouseId - b.warehouseId || a.productId - b.productId; });
    }

    /* ---------- 库存流水 ---------- */
    if (method === 'GET' && path === '/inventory-logs') {
      var lw = query.warehouseId != null && query.warehouseId !== '' ? Number(query.warehouseId) : null;
      var lp = query.productId != null && query.productId !== '' ? Number(query.productId) : null;
      var logs = db.logs.filter(function (l) {
        if (lw != null && l.warehouseId !== lw) return false;
        if (lp != null && l.productId !== lp) return false;
        return true;
      });
      logs.sort(function (a, b) {
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() || b.id - a.id;
      });
      return logs.map(function (l) { return enrichLog(db, l); });
    }

    /* ---------- 单据列表 ---------- */
    if (method === 'GET' && path === '/orders') {
      var ow = query.warehouseId != null && query.warehouseId !== '' ? Number(query.warehouseId) : null;
      var os = query.status ? String(query.status) : null;
      var orders = db.orders.filter(function (o) {
        if (ow != null && o.fromWarehouseId !== ow && o.toWarehouseId !== ow) return false;
        if (os && o.status !== os) return false;
        return true;
      });
      orders.sort(function (a, b) {
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() || b.id - a.id;
      });
      return orders.map(function (o) { return enrichOrder(db, o); });
    }

    /* ---------- 创建单据 ---------- */
    if (method === 'POST' && path === '/orders') {
      requireMockRoles(['Admin', 'Operator'], '仓库作业员（Screen）无权创建单据');
      var orderType = String(body.orderType || '');
      if (!TYPE_PREFIX[orderType]) fail(400, '单据类型无效，应为 Inbound / Outbound / Transfer');

      var fromId = orderType !== 'Inbound' ? Number(body.fromWarehouseId) : null;
      var toId = orderType !== 'Outbound' ? Number(body.toWarehouseId) : null;
      var fromWh = fromId != null ? db.warehouses.filter(function (w) { return w.id === fromId; })[0] : null;
      var toWh = toId != null ? db.warehouses.filter(function (w) { return w.id === toId; })[0] : null;

      if (orderType !== 'Inbound' && !fromWh) fail(400, '请选择有效的发货仓库');
      if (orderType !== 'Outbound' && !toWh) fail(400, '请选择有效的收货仓库');
      if (orderType === 'Transfer' && fromId === toId) fail(400, '调拨单的发货仓库与收货仓库不能相同');
      if (!Array.isArray(body.items) || body.items.length === 0) fail(400, '请至少添加一条商品明细');

      var seen = {};
      var items = [];
      for (var i = 0; i < body.items.length; i++) {
        var raw = body.items[i] || {};
        var pid = Number(raw.productId);
        var qty = Number(raw.quantity);
        var prod = db.products.filter(function (p) { return p.id === pid; })[0];
        if (!prod) fail(400, '商品明细中存在无效的商品，请重新选择');
        if (!isFinite(qty) || Math.floor(qty) !== qty || qty <= 0) {
          fail(400, '「' + prod.name + '」的数量必须为正整数');
        }
        if (seen[pid]) fail(400, '商品「' + prod.name + '」重复，请合并为一行');
        seen[pid] = true;
        items.push({ productId: pid, quantity: qty });
      }

      if (orderType !== 'Inbound') {
        for (var j = 0; j < items.length; j++) {
          var row = invRow(db, fromId, items[j].productId);
          var avail = row ? row.availableQty : 0;
          if (avail < items[j].quantity) {
            var pInfo = db.products.filter(function (p) { return p.id === items[j].productId; })[0];
            fail(400, '库存不足：' + fromWh.name + ' 的「' + pInfo.name + '」可用 ' + avail + ' ' + pInfo.unit + '，需要 ' + items[j].quantity + ' ' + pInfo.unit);
          }
        }
      }

      var now = Date.now();
      var opId = Number(body.operatorId) || (window.SV_CONFIG && window.SV_CONFIG.operator && window.SV_CONFIG.operator.id) || 1;
      var orderId = ++db.seq.order;
      var order = {
        id: orderId,
        orderNo: makeOrderNo(orderType, orderId, now),
        orderType: orderType,
        status: 'Pending',
        fromWarehouseId: fromId,
        toWarehouseId: toId,
        operatorId: opId,
        remark: '',
        items: items,
        createdAt: iso(now),
        updatedAt: iso(now),
        shippedAt: null,
        completedAt: null
      };
      db.orders.push(order);
      saveDb(db);

      var createdDto = enrichOrder(db, order);
      emit('ReceiveNewOrder', [createdDto], [fromId, toId].filter(function (x) { return x != null; }));
      return createdDto;
    }

    /* ---------- 单据状态流转 ---------- */
    var statusMatch = path.match(/^\/orders\/(\d+)\/status$/);
    if (method === 'PATCH' && statusMatch) {
      var oid = Number(statusMatch[1]);
      var target = String(body.targetStatus || '');
      var found = db.orders.filter(function (o) { return o.id === oid; })[0];
      if (!found) fail(400, '单据 #' + oid + ' 不存在');
      if (found.status === target) fail(400, '单据已处于「' + (STATUS_LABEL[found.status] || found.status) + '」状态');

      var oFromWh = db.warehouses.filter(function (w) { return w.id === found.fromWarehouseId; })[0];
      var oToWh = db.warehouses.filter(function (w) { return w.id === found.toWarehouseId; })[0];
      var oOpId = Number(body.operatorId) || found.operatorId || 1;
      var ts = Date.now();
      var alerts = [];

      function checkAlert(whId, productId) {
        var r = invRow(db, whId, productId);
        var pr = db.products.filter(function (p) { return p.id === productId; })[0];
        var wh = db.warehouses.filter(function (w) { return w.id === whId; })[0];
        if (r && pr && wh && r.availableQty < pr.safetyStock) {
          alerts.push({
            warehouseName: wh.name,
            productName: pr.name,
            currentQty: r.availableQty,
            safetyStock: pr.safetyStock
          });
        }
      }

      if (target === 'Cancelled') {
        requireMockRoles(['Admin', 'Operator'], '仓库作业员（Screen）无权取消单据');
        // 契约：仅 Pending 可取消（Mock 在创建时不锁库存，故取消无需释放）
        if (found.status !== 'Pending') fail(400, '不允许的状态流转：仅「待处理」的单据可以取消');
        found.status = 'Cancelled';
        found.updatedAt = iso(ts);
        saveDb(db);
        var cancelledDto = enrichOrder(db, found);
        emit('ReceiveOrderStatusChanged', [found.id, 'Cancelled'],
          [found.fromWarehouseId, found.toWarehouseId].filter(function (x) { return x != null; }));
        return cancelledDto;
      }

      if (target === 'InTransit') {
        if (found.status !== 'Pending') fail(400, '单据当前状态为「' + (STATUS_LABEL[found.status] || found.status) + '」，无法发货');
        if (found.orderType === 'Inbound') fail(400, '入库单无需发货，请直接确认入库');
        if (!oFromWh) fail(400, '单据缺少发货仓库，无法发货');

        found.items.forEach(function (it) {
          var r = invRow(db, found.fromWarehouseId, it.productId);
          var pr = db.products.filter(function (p) { return p.id === it.productId; })[0];
          var avail = r ? r.availableQty : 0;
          if (avail < it.quantity) {
            fail(400, '库存不足：' + oFromWh.name + ' 的「' + pr.name + '」可用 ' + avail + ' ' + pr.unit + '，无法发货（需要 ' + it.quantity + ' ' + pr.unit + '）');
          }
        });

        found.items.forEach(function (it) {
          var r = invRow(db, found.fromWarehouseId, it.productId);
          r.availableQty -= it.quantity;
          r.lockedQty += it.quantity;
          pushLog(
            db, ts, found.fromWarehouseId, it.productId,
            found.orderType === 'Outbound' ? 'Outbound' : 'TransferOut',
            -it.quantity, r.availableQty, found, oOpId,
            found.orderType === 'Outbound'
              ? '出库单 ' + found.orderNo + ' 发货出库'
              : '调拨单 ' + found.orderNo + ' 发出至 ' + oToWh.name
          );
          checkAlert(found.fromWarehouseId, it.productId);
        });

        found.status = 'InTransit';
        found.shippedAt = iso(ts);
        found.updatedAt = iso(ts);
      } else if (target === 'Completed') {
        if (found.status === 'Pending' && found.orderType === 'Inbound') {
          if (!oToWh) fail(400, '单据缺少收货仓库，无法入库');
          found.items.forEach(function (it) {
            var r = invRow(db, found.toWarehouseId, it.productId);
            r.availableQty += it.quantity;
            pushLog(db, ts, found.toWarehouseId, it.productId, 'Inbound', it.quantity, r.availableQty, found, oOpId, '入库单 ' + found.orderNo + ' 验收入库');
          });
        } else if (found.status === 'InTransit' && found.orderType !== 'Inbound') {
          found.items.forEach(function (it) {
            var src = invRow(db, found.fromWarehouseId, it.productId);
            if (src) src.lockedQty = Math.max(0, src.lockedQty - it.quantity);
            if (found.orderType === 'Transfer') {
              var dst = invRow(db, found.toWarehouseId, it.productId);
              dst.availableQty += it.quantity;
              pushLog(db, ts, found.toWarehouseId, it.productId, 'TransferIn', it.quantity, dst.availableQty, found, oOpId, '调拨单 ' + found.orderNo + ' 自 ' + oFromWh.name + ' 调入');
            }
          });
        } else if (found.status === 'Pending' && found.orderType === 'Outbound') {
          // 契约：出库单 Pending → Completed（无在途环节），直接扣减发货仓库存
          if (!oFromWh) fail(400, '单据缺少发货仓库，无法出库');
          found.items.forEach(function (it) {
            var r = invRow(db, found.fromWarehouseId, it.productId);
            var pr = db.products.filter(function (p) { return p.id === it.productId; })[0];
            var avail = r ? r.availableQty : 0;
            if (avail < it.quantity) {
              fail(400, '库存不足：' + oFromWh.name + ' 的「' + pr.name + '」可用 ' + avail + ' ' + pr.unit + '，无法出库（需要 ' + it.quantity + ' ' + pr.unit + '）');
            }
          });
          found.items.forEach(function (it) {
            var r = invRow(db, found.fromWarehouseId, it.productId);
            r.availableQty -= it.quantity;
            pushLog(db, ts, found.fromWarehouseId, it.productId, 'Outbound', -it.quantity, r.availableQty, found, oOpId, '出库单 ' + found.orderNo + ' 出库');
            checkAlert(found.fromWarehouseId, it.productId);
          });
        } else if (found.status === 'Pending') {
          fail(400, '单据尚未发货，不能直接签收');
        } else {
          fail(400, '单据当前状态为「' + (STATUS_LABEL[found.status] || found.status) + '」，无法执行该操作');
        }

        found.status = 'Completed';
        found.completedAt = iso(ts);
        found.updatedAt = iso(ts);
      } else {
        fail(400, '不支持的目标状态，仅支持 InTransit / Completed');
      }

      saveDb(db);
      var updatedDto = enrichOrder(db, found);
      var notifyWhs = [found.fromWarehouseId, found.toWarehouseId].filter(function (x) { return x != null; });
      emit('ReceiveOrderStatusChanged', [found.id, found.status], notifyWhs);
      alerts.forEach(function (a) { emit('ReceiveLowStockAlert', [a], null); });
      return updatedDto;
    }

    fail(400, '未找到接口：' + method + ' ' + path);
    return result;
  }

  function reset() {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (e) { /* ignore */ }
    return loadDb();
  }

  window.SV = window.SV || {};
  window.SV.mock = {
    handle: handle,
    reset: reset,
    STORAGE_KEY: STORAGE_KEY,
    OPERATORS: OPERATORS,
    MOCK_USERS: MOCK_USERS.map(publicUser),
    TYPE_LABEL: TYPE_LABEL
  };
})();
