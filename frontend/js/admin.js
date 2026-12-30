/**
 * SyncVault 管理后台
 * ------------------------------------------------------------------
 * 视图：单据中心 / 商品管理 / 仓库管理 / 库存流水
 * 功能：新建入库、出库、调拨单；新增商品；仓库库存明细；
 *       SignalR 实时刷新与低库存红灯预警
 */
(function () {
  'use strict';

  var SV = window.SV;
  var api = SV.api;
  var esc = SV.esc;
  var fmt = SV.fmt;
  var icon = SV.icon;
  var $ = SV.$;
  var $$ = SV.$$;

  var cfg = window.SV_CONFIG || {};
  var OPERATOR = cfg.operator || { id: 1, name: '潘子衡' };

  var ORDER_PAGE_SIZE = 8;
  var LOG_PAGE_SIZE = 12;
  var ALERT_KEY = 'syncvault_alerts_v1';
  var ALERT_MAX = 30;

  var VIEWS = {
    orders: { title: '单据中心', subtitle: '管理入库、出库与跨仓调拨单据，实时跟踪流转状态' },
    products: { title: '商品管理', subtitle: '维护商品 SKU 档案与安全库存警戒线，查看各仓可用库存' },
    warehouses: { title: '仓库管理', subtitle: '查看各仓基础信息与实时库存概况' },
    logs: { title: '库存流水', subtitle: '遵循“结果表 + 流水表”分离设计，每一笔库存变动均有据可查' },
    users: { title: '账号管理', subtitle: '管理系统登录账号与角色权限（仅仓储主管 Admin 可见与操作）' }
  };

  function isAdminUser() {
    if (window.SV && SV.auth && SV.auth.isAdmin) return SV.auth.isAdmin();
    var u = window.SV && SV.auth && SV.auth.getUser ? SV.auth.getUser() : null;
    return !!(u && u.role === 'Admin');
  }

  function currentRole() {
    if (window.SV && SV.auth && SV.auth.getRole) return SV.auth.getRole();
    var u = window.SV && SV.auth && SV.auth.getUser ? SV.auth.getUser() : null;
    return (u && u.role) || '';
  }

  function canManageProducts() {
    var r = currentRole();
    return r === 'Admin' || r === 'Operator';
  }

  function canManageOrders() {
    var r = currentRole();
    return r === 'Admin' || r === 'Operator';
  }

  function applyRoleVisibility() {
    var admin = isAdminUser();
    var ops = canManageProducts();
    var newOrderBtn = $('#btnNewOrder');
    if (newOrderBtn) newOrderBtn.hidden = !ops;
    var newProdBtn = $('#btnNewProduct');
    if (newProdBtn) newProdBtn.hidden = !ops;
    var newWhBtn = $('#btnNewWarehouse');
    if (newWhBtn) newWhBtn.hidden = !admin;
    var usersBtn = document.querySelector('#adminNav [data-view="users"]');
    if (usersBtn) usersBtn.hidden = !admin;
    $$('[data-admin-only]').forEach(function (el) { el.hidden = !admin; });
  }

  var state = {
    view: 'orders',
    loaded: false,
    mode: 'real',
    orders: [],
    products: [],
    warehouses: [],
    inventories: [],
    logs: [],
    alerts: [],
    // 单据筛选
    orderStatus: 'all',
    orderWarehouseId: '',
    orderPage: 1,
    // 商品筛选
    productKeyword: '',
    // 流水筛选
    logWarehouseId: '',
    logProductId: '',
    logPage: 1,
    // 表单
    orderForm: { type: 'Inbound', items: [] },
    editingProductId: null,
    editingWarehouseId: null,
    submitting: false
  };

  // 本页发起的变更，短时间内忽略自己触发的实时事件，避免重复提示
  var recentMutations = {};
  var alertPanelOpen = false;

  /* ==================================================================
   * 通用小工具
   * ================================================================== */

  function warehouseById(id) {
    for (var i = 0; i < state.warehouses.length; i++) {
      if (state.warehouses[i].id === Number(id)) return state.warehouses[i];
    }
    return null;
  }

  function productById(id) {
    for (var i = 0; i < state.products.length; i++) {
      if (state.products[i].id === Number(id)) return state.products[i];
    }
    return null;
  }

  function inventoryOf(warehouseId, productId) {
    for (var i = 0; i < state.inventories.length; i++) {
      var row = state.inventories[i];
      if (row.warehouseId === Number(warehouseId) && row.productId === Number(productId)) return row;
    }
    return null;
  }

  function availableOf(warehouseId, productId) {
    var row = inventoryOf(warehouseId, productId);
    return row ? row.availableQty : 0;
  }

  function shortWhName(name) {
    var s = String(name || '');
    return s.length > 2 ? s.slice(0, 2) : s;
  }

  function statusBadge(status) {
    var meta = SV.ORDER_STATUS[status] || { label: status, tone: 'neutral', icon: 'info' };
    return '<span class="sv-badge tone-' + meta.tone + '">' + icon(meta.icon) + esc(meta.label) + '</span>';
  }

  function typeBadge(type) {
    var meta = SV.ORDER_TYPE[type] || { label: type, tone: 'neutral', icon: 'info' };
    return '<span class="sv-badge tone-' + meta.tone + '">' + icon(meta.icon) + esc(meta.label) + '</span>';
  }

  function emptyHtml(iconName, title, desc) {
    return '<div class="sv-empty">' +
      '<div class="sv-empty__icon">' + icon(iconName) + '</div>' +
      '<div class="sv-empty__title">' + esc(title) + '</div>' +
      (desc ? '<div class="sv-empty__desc">' + esc(desc) + '</div>' : '') +
      '</div>';
  }

  function loadingRows(cols, rows) {
    var html = '<div style="padding:18px 16px;display:flex;flex-direction:column;gap:12px;">';
    for (var i = 0; i < (rows || 5); i++) {
      html += '<div class="sv-skeleton" style="height:22px;width:' + (70 + (i % 3) * 10) + '%;"></div>';
    }
    return html + '</div>';
  }

  function setBtnLoading(btn, loading, label) {
    if (!btn) return;
    if (loading) {
      if (!btn.__html) btn.__html = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = '<span class="sv-spinner"></span>' + esc(label || '处理中…');
    } else {
      btn.disabled = false;
      if (btn.__html) { btn.innerHTML = btn.__html; btn.__html = ''; }
    }
  }

  function routeHtml(order) {
    var arrow = icon('arrowRight');
    if (order.orderType === 'Inbound') {
      return '<span class="route-cell"><span class="ext">外部</span>' + arrow + esc(order.toWarehouseName || '—') + '</span>';
    }
    if (order.orderType === 'Outbound') {
      return '<span class="route-cell">' + esc(order.fromWarehouseName || '—') + arrow + '<span class="ext">外部</span></span>';
    }
    return '<span class="route-cell">' + esc(order.fromWarehouseName || '—') + arrow + esc(order.toWarehouseName || '—') + '</span>';
  }

  function itemsSummary(order) {
    var items = order.items || [];
    if (!items.length) return '<span class="sv-muted">—</span>';
    var first = items[0];
    var totalQty = 0;
    items.forEach(function (it) { totalQty += Number(it.quantity) || 0; });
    return '<div class="items-cell" title="' + esc(items.map(function (it) {
      return (it.productName || ('商品#' + it.productId)) + ' × ' + it.quantity + (it.unit || '');
    }).join('\n')) + '">' +
      '<div class="items-cell__main">' + esc(first.productName || ('商品 #' + first.productId)) + ' × ' + fmt.num(first.quantity) + '</div>' +
      '<div class="items-cell__more">共 ' + items.length + ' 种商品 · 合计 ' + fmt.num(totalQty) + '</div>' +
      '</div>';
  }

  function itemsTextList(order) {
    return (order.items || []).map(function (it) {
      return esc(it.productName || ('商品 #' + it.productId)) + ' × <b>' + fmt.num(it.quantity) + '</b> ' + esc(it.unit || '');
    }).join('<br>');
  }

  function confirmSummary(rows) {
    return '<div class="confirm-summary">' + rows.map(function (r) {
      return '<div class="confirm-summary__row"><span>' + esc(r[0]) + '</span><b>' + r[1] + '</b></div>';
    }).join('') + '</div>';
  }

  /* ==================================================================
   * 数据加载
   * ================================================================== */

  function loadAll(opts) {
    opts = opts || {};
    if (!opts.silent) {
      $('#ordersTableWrap').innerHTML = loadingRows(7, 5);
      $('#productsTableWrap').innerHTML = loadingRows(5, 5);
      $('#warehousesTableWrap').innerHTML = loadingRows(6, 3);
      $('#logsTableWrap').innerHTML = loadingRows(7, 6);
    }
    return Promise.all([
      api.getOrders(),
      api.getProducts(),
      api.getWarehouses(),
      api.getInventories(),
      api.getInventoryLogs()
    ]).then(function (res) {
      state.orders = res[0] || [];
      state.products = res[1] || [];
      state.warehouses = res[2] || [];
      state.inventories = res[3] || [];
      state.logs = res[4] || [];
      state.loaded = true;
      renderAll();
      joinAllGroups();
      return res;
    });
  }

  // 管理端需要感知全部仓库的单据流转，加入所有仓库分组
  function joinAllGroups() {
    var rt = SV.Realtime;
    if (!rt || !rt.joinWarehouseGroup) return;
    state.warehouses.forEach(function (w) {
      rt.joinWarehouseGroup(w.id).catch(function () { /* ignore */ });
    });
    // 低库存告警只推送给管理组
    if (rt.joinManagerGroup) rt.joinManagerGroup().catch(function () { /* ignore */ });
  }

  // 实时事件触发的静默刷新（合并短时间内的多次事件）
  var scheduleSilentReload = SV.debounce(function () {
    Promise.all([api.getOrders(), api.getInventories(), api.getInventoryLogs()]).then(function (res) {
      state.orders = res[0] || [];
      state.inventories = res[1] || [];
      state.logs = res[2] || [];
      renderStats();
      renderNavCounts();
      renderCurrentView();
      if (state.orderForm && $('#orderModal').classList.contains('is-open')) updateItemMeta();
    }).catch(function () { /* 静默刷新失败不打扰用户 */ });
  }, 220);

  /* ==================================================================
   * 视图切换与顶栏
   * ================================================================== */

  function switchView(view) {
    if (!VIEWS[view]) view = 'orders';
    if (view === 'users' && !isAdminUser()) {
      view = 'orders';
      if (SV.toast) SV.toast.warning('无权访问', '账号管理仅仓储主管（Admin）可用');
    }
    state.view = view;
    $$('#adminNav .admin-nav-item').forEach(function (btn) {
      btn.classList.toggle('is-active', btn.getAttribute('data-view') === view);
    });
    $$('.view-panel').forEach(function (panel) {
      panel.hidden = panel.getAttribute('data-view-panel') !== view;
    });
    $('#viewTitle').textContent = VIEWS[view].title;
    $('#viewSubtitle').textContent = VIEWS[view].subtitle;
    renderCurrentView();
  }

  function renderCurrentView() {
    if (state.view === 'orders') renderOrders();
    else if (state.view === 'products') renderProducts();
    else if (state.view === 'warehouses') renderWarehouses();
    else if (state.view === 'logs') renderLogs();
    else if (state.view === 'users' && isAdminUser() && window.SVUsersAdmin) window.SVUsersAdmin.render();
  }

  function renderAll() {
    renderNavCounts();
    renderStats();
    renderCurrentView();
    renderAlertCenter();
    $('#headUpdated').textContent = '更新于 ' + new Date().toTimeString().slice(0, 8);
  }

  function renderNavCounts() {
    $('#navCountOrders').textContent = state.orders.length;
    $('#navCountProducts').textContent = state.products.length;
    $('#navCountWarehouses').textContent = state.warehouses.length;
    $('#navCountLogs').textContent = state.logs.length;
    if (window.SVUsersAdmin) $('#navCountUsers').textContent = window.SVUsersAdmin.count();
  }

  function warningRows() {
    return state.inventories.filter(function (row) { return row.isWarning; });
  }

  function renderStats() {
    var pending = 0, transit = 0, doneToday = 0;
    state.orders.forEach(function (o) {
      if (o.status === 'Pending') pending += 1;
      else if (o.status === 'InTransit') transit += 1;
      else if (o.status === 'Completed' && fmt.isToday(o.completedAt || o.updatedAt)) doneToday += 1;
    });
    var warnProducts = {};
    warningRows().forEach(function (row) { warnProducts[row.productId] = true; });

    SV.animateNumber($('#statPending'), pending);
    SV.animateNumber($('#statTransit'), transit);
    SV.animateNumber($('#statDoneToday'), doneToday);
    SV.animateNumber($('#statWarnings'), Object.keys(warnProducts).length);
  }

  /* ==================================================================
   * 单据中心
   * ================================================================== */

  function filteredOrders() {
    return state.orders.filter(function (o) {
      if (state.orderStatus !== 'all' && o.status !== state.orderStatus) return false;
      if (state.orderWarehouseId !== '') {
        var wid = Number(state.orderWarehouseId);
        if (o.fromWarehouseId !== wid && o.toWarehouseId !== wid) return false;
      }
      return true;
    });
  }

  function actionCell(order) {
    if (order.status === 'Completed') {
      return '<span class="order-done-text">' + icon('checkCircle') + (order.orderType === 'Inbound' ? '已入库' : (order.orderType === 'Outbound' ? '已出库' : '已签收')) + '</span>';
    }
    if (order.status === 'Pending') {
      var primaryBtn;
      if (order.orderType === 'Inbound') {
        primaryBtn = '<button type="button" class="sv-btn is-success is-sm" data-action="complete" data-id="' + order.id + '">' + icon('check') + '确认入库</button>';
      } else if (order.orderType === 'Outbound') {
        primaryBtn = '<button type="button" class="sv-btn is-primary is-sm" data-action="dispatch" data-id="' + order.id + '">' + icon('truck') + '确认出库</button>';
      } else {
        primaryBtn = '<button type="button" class="sv-btn is-primary is-sm" data-action="ship" data-id="' + order.id + '">' + icon('truck') + '确认发货</button>';
      }
      var cancelBtn = canManageOrders()
        ? '<button type="button" class="sv-btn is-ghost is-sm" data-action="cancel" data-id="' + order.id + '" title="取消单据">' + icon('x') + '取消</button>'
        : '';
      return '<div style="display:inline-flex;gap:6px;align-items:center;justify-content:flex-end;">' + primaryBtn + cancelBtn + '</div>';
    }
    if (order.status === 'InTransit') {
      return '<button type="button" class="sv-btn is-success is-sm" data-action="receive" data-id="' + order.id + '">' + icon('checkCircle') + '确认签收</button>';
    }
    return '<span class="sv-muted">—</span>';
  }

  function renderOrders() {
    var wrap = $('#ordersTableWrap');
    var pager = $('#ordersPager');
    if (!wrap) return;

    // 状态分段计数
    var counts = { all: state.orders.length, Pending: 0, InTransit: 0, Completed: 0, Cancelled: 0 };
    state.orders.forEach(function (o) { if (counts[o.status] != null) counts[o.status] += 1; });
    $$('#orderStatusSeg button').forEach(function (btn) {
      var key = btn.getAttribute('data-status');
      btn.classList.toggle('is-active', key === state.orderStatus);
      var cnt = btn.querySelector('[data-cnt]');
      if (cnt && counts[key] != null) cnt.textContent = counts[key];
    });

    // 仓库筛选下拉（保留当前选择）
    var whSel = $('#orderWarehouseFilter');
    var whOptions = '<option value="">全部仓库</option>' + state.warehouses.map(function (w) {
      return '<option value="' + w.id + '">' + esc(w.name) + '</option>';
    }).join('');
    if (whSel.__html !== whOptions) {
      whSel.innerHTML = whOptions;
      whSel.__html = whOptions;
    }
    whSel.value = state.orderWarehouseId === '' ? '' : String(state.orderWarehouseId);

    var list = filteredOrders();
    var totalPages = Math.max(1, Math.ceil(list.length / ORDER_PAGE_SIZE));
    if (state.orderPage > totalPages) state.orderPage = totalPages;
    if (state.orderPage < 1) state.orderPage = 1;
    var pageRows = list.slice((state.orderPage - 1) * ORDER_PAGE_SIZE, state.orderPage * ORDER_PAGE_SIZE);

    if (!state.orders.length) {
      wrap.innerHTML = emptyHtml('inbox', '还没有任何单据', '点击右上角「新建单据」创建第一张入库、出库或调拨单，提交后会实时推送至对应仓库的作业大屏。');
      pager.innerHTML = '';
      return;
    }
    if (!list.length) {
      wrap.innerHTML = emptyHtml('search', '没有符合条件的单据', '试试切换状态筛选或仓库筛选条件。');
      pager.innerHTML = '';
      return;
    }

    var html = '<div class="sv-table-wrap"><table class="sv-table"><thead><tr>' +
      '<th>单据编号</th><th>类型</th><th>状态</th><th>流转仓库</th><th>商品明细</th><th>创建时间</th><th class="is-right">操作</th>' +
      '</tr></thead><tbody>';
    pageRows.forEach(function (o) {
      html += '<tr>' +
        '<td><div class="order-no">' + esc(o.orderNo) + '</div><div class="sv-sub">' + esc(o.operatorName || '操作员') + ' 制单</div></td>' +
        '<td>' + typeBadge(o.orderType) + '</td>' +
        '<td>' + statusBadge(o.status) + '</td>' +
        '<td>' + routeHtml(o) + '</td>' +
        '<td>' + itemsSummary(o) + '</td>' +
        '<td><div class="sv-num" title="' + esc(fmt.full(o.createdAt)) + '">' + esc(fmt.time(o.createdAt)) + '</div><div class="sv-sub">' + esc(fmt.relative(o.createdAt)) + '</div></td>' +
        '<td class="is-right"><div class="order-action-cell">' + actionCell(o) + '</div></td>' +
        '</tr>';
    });
    html += '</tbody></table></div>';
    wrap.innerHTML = html;

    pager.innerHTML = pagerHtml(list.length, state.orderPage, totalPages, ORDER_PAGE_SIZE, '条单据');
  }

  function pagerHtml(total, page, totalPages, size, unit) {
    var from = total ? (page - 1) * size + 1 : 0;
    var to = Math.min(total, page * size);
    return '<div class="sv-pager">' +
      '<div class="sv-pager__info">共 ' + total + ' ' + unit + ' · 当前显示第 ' + from + '–' + to + ' 条</div>' +
      '<div class="sv-pager__btns">' +
        '<button type="button" class="sv-btn is-sm" data-page="prev"' + (page <= 1 ? ' disabled' : '') + '>' + icon('arrowRight', 'flip-x') + '上一页</button>' +
        '<span class="sv-pager__page">' + page + ' / ' + totalPages + '</span>' +
        '<button type="button" class="sv-btn is-sm" data-page="next"' + (page >= totalPages ? ' disabled' : '') + '>下一页' + icon('arrowRight') + '</button>' +
      '</div>' +
    '</div>';
  }

  // 上一页按钮里的图标翻转一下
  var styleFix = document.createElement('style');
  styleFix.textContent = '.sv-icon.flip-x{transform:scaleX(-1);}';
  document.head.appendChild(styleFix);

  function findOrder(id) {
    for (var i = 0; i < state.orders.length; i++) {
      if (state.orders[i].id === Number(id)) return state.orders[i];
    }
    return null;
  }

  // 记录本页发起的变更：仅用于忽略自己触发的同状态实时回声，其他端/其他状态变更照常响应
  function markMutation(orderId, targetStatus) {
    recentMutations[orderId] = { target: targetStatus, at: Date.now() };
    setTimeout(function () { delete recentMutations[orderId]; }, 3500);
  }

  function handleOrderAction(action, id) {
    var order = findOrder(id);
    if (!order) return;
    var targetStatus, opts;

    if (action === 'ship') {
      targetStatus = 'InTransit';
      opts = {
        title: '确认发货',
        subtitle: order.orderNo + ' · ' + (SV.ORDER_TYPE[order.orderType] || {}).label + '单',
        icon: 'truck',
        tone: 'primary',
        confirmText: '确认发货',
        loadingText: '正在发货…',
        html: confirmSummary([
          ['发出仓库', esc(order.fromWarehouseName || '—')],
          [order.orderType === 'Transfer' ? '目的仓库' : '出库去向', order.orderType === 'Transfer' ? esc(order.toWarehouseName || '—') : '外部客户'],
          ['商品明细', itemsTextList(order)]
        ]) + '<div class="confirm-note">' + icon('alert') + '<span>确认发货后发出仓的库存随之核销，货物转入在途；收货方签收后计入其可用库存。</span></div>'
      };
    } else if (action === 'dispatch') {
      targetStatus = 'InTransit';
      opts = {
        title: '确认出库',
        subtitle: order.orderNo + ' · 出库单',
        icon: 'truck',
        tone: 'primary',
        confirmText: '确认出库',
        loadingText: '正在出库…',
        html: confirmSummary([
          ['发出仓库', esc(order.fromWarehouseName || '—')],
          ['出库去向', '外部客户'],
          ['商品明细', itemsTextList(order)]
        ]) + '<div class="confirm-note">' + icon('alert') + '<span>确认出库后将核销发出仓的锁定库存，货物转入<strong>在途</strong>；客户签收后再点击「确认签收」完成订单。</span></div>'
      };
    } else if (action === 'complete') {
      targetStatus = 'Completed';
      opts = {
        title: '确认入库',
        subtitle: order.orderNo + ' · 入库单',
        icon: 'checkCircle',
        tone: 'success',
        confirmText: '确认入库',
        loadingText: '正在入库…',
        html: confirmSummary([
          ['收货仓库', esc(order.toWarehouseName || '—')],
          ['商品明细', itemsTextList(order)]
        ]) + '<div class="confirm-note is-info">' + icon('info') + '<span>确认后商品数量将计入收货仓库的可用库存，并生成入库流水。</span></div>'
      };
    } else if (action === 'receive') {
      targetStatus = 'Completed';
      var isTransfer = order.orderType === 'Transfer';
      opts = {
        title: '确认签收',
        subtitle: order.orderNo + ' · ' + (isTransfer ? '调拨单' : '出库单'),
        icon: 'checkCircle',
        tone: 'success',
        confirmText: '确认签收',
        loadingText: '正在签收…',
        html: confirmSummary([
          ['发货仓库', esc(order.fromWarehouseName || '—')],
          [isTransfer ? '收货仓库' : '出库去向', isTransfer ? esc(order.toWarehouseName || '—') : '外部客户'],
          ['商品明细', itemsTextList(order)]
        ]) + '<div class="confirm-note is-info">' + icon('info') +
          '<span>' + (isTransfer
            ? '发货仓锁定库存已在发货时核销；签收后将把商品数量计入收货仓的可用库存。'
            : '库存已在出库时核销；确认签收仅标记单据完成，不再变动仓库库存。') + '</span></div>'
      };
    } else if (action === 'cancel') {
      targetStatus = 'Cancelled';
      var hasLock = order.orderType !== 'Inbound';
      opts = {
        title: '取消单据',
        subtitle: order.orderNo + ' · ' + ((SV.ORDER_TYPE[order.orderType] || {}).label || '') + '单',
        icon: 'alert',
        tone: 'danger',
        confirmText: '确认取消',
        loadingText: '正在取消…',
        html: confirmSummary([
          ['流转仓库', order.orderType === 'Inbound'
            ? '外部 → ' + esc(order.toWarehouseName || '—')
            : (order.orderType === 'Outbound'
              ? esc(order.fromWarehouseName || '—') + ' → 外部客户'
              : esc(order.fromWarehouseName || '—') + ' → ' + esc(order.toWarehouseName || '—'))],
          ['商品明细', itemsTextList(order)]
        ]) + '<div class="confirm-note">' + icon('alert') + '<span>' +
          (hasLock
            ? '取消后单据将标记为「已取消」，并释放发出仓已锁定的库存（返回可用库存）。此操作不可撤销。'
            : '取消后单据将标记为「已取消」，不会影响仓库库存。此操作不可撤销。') +
          '</span></div>'
      };
    } else {
      return;
    }

    opts.onConfirm = function () {
      markMutation(order.id, targetStatus);
      return api.updateOrderStatus(order.id, targetStatus, OPERATOR.id).then(function (updated) {
        SV.toast.success(
          action === 'ship' ? '发货成功' : (action === 'dispatch' ? '出库成功' : (action === 'complete' ? '入库成功' : (action === 'cancel' ? '已取消单据' : '签收成功'))),
          order.orderNo + ' 已更新为「' + (SV.ORDER_STATUS[targetStatus] || {}).label + '」'
        );
        return refreshAfterMutation();
      }, function (err) {
        // 失败时刷新一次，保证界面与后端一致
        refreshAfterMutation();
        throw err;
      });
    };

    SV.confirm(opts);
  }

  function refreshAfterMutation() {
    return Promise.all([api.getOrders(), api.getInventories(), api.getInventoryLogs()]).then(function (res) {
      state.orders = res[0] || [];
      state.inventories = res[1] || [];
      state.logs = res[2] || [];
      renderNavCounts();
      renderStats();
      renderCurrentView();
      $('#headUpdated').textContent = '更新于 ' + new Date().toTimeString().slice(0, 8);
    });
  }

  /* ==================================================================
   * 商品管理
   * ================================================================== */

  function renderProducts() {
    var wrap = $('#productsTableWrap');
    if (!wrap) return;
    var kw = state.productKeyword.trim().toLowerCase();
    var list = state.products.filter(function (p) {
      if (!kw) return true;
      return String(p.skuCode || '').toLowerCase().indexOf(kw) >= 0 ||
        String(p.name || '').toLowerCase().indexOf(kw) >= 0;
    });
    $('#productCount').textContent = kw
      ? '找到 ' + list.length + ' / ' + state.products.length + ' 个 SKU'
      : '共 ' + state.products.length + ' 个 SKU';

    if (!state.products.length) {
      wrap.innerHTML = emptyHtml('box', '还没有商品档案', '点击「新增商品」录入第一个 SKU，系统会自动为全部仓库建立库存档案。');
      return;
    }
    if (!list.length) {
      wrap.innerHTML = emptyHtml('search', '没有匹配的商品', '换个 SKU 编码或商品名称关键字试试。');
      return;
    }

    var html = '<div class="sv-table-wrap"><table class="sv-table"><thead><tr>' +
      '<th>商品</th><th>计量单位</th><th class="is-right">安全库存</th><th>各仓可用库存</th><th class="is-right">操作</th>' +
      '</tr></thead><tbody>';
    list.forEach(function (p) {
      var chips = state.warehouses.map(function (w) {
        var row = inventoryOf(w.id, p.id);
        var avail = row ? row.availableQty : 0;
        var warn = avail < Number(p.safetyStock || 0);
        return '<span class="stock-chip' + (warn ? ' is-warn' : '') + '" title="' + esc(w.name) + ' 可用库存' + (warn ? '（低于安全库存）' : '') + '">' +
          esc(shortWhName(w.name)) + ' <b>' + fmt.num(avail) + '</b></span>';
      }).join('');
      var warnCount = state.warehouses.filter(function (w) {
        return availableOf(w.id, p.id) < Number(p.safetyStock || 0);
      }).length;
      html += '<tr>' +
        '<td><div class="product-cell"><span class="cell-icon tone-primary">' + icon('box') + '</span><div>' +
          '<div class="product-cell__name">' + esc(p.name) + '</div>' +
          '<div class="product-cell__sub"><span class="sv-mono">' + esc(p.skuCode) + '</span> · ID ' + p.id + '</div>' +
        '</div></div></td>' +
        '<td>' + esc(p.unit || '—') + '</td>' +
        '<td class="is-right"><span class="sv-num" style="font-weight:700;">' + fmt.num(p.safetyStock) + '</span> <span class="sv-muted">' + esc(p.unit || '') + '</span></td>' +
        '<td><div class="stock-chips">' + chips +
          (warnCount ? '<span class="stock-chip is-warn">' + icon('alert') + ' ' + warnCount + ' 仓预警</span>' : '') +
        '</div></td>' +
        '<td class="is-right"><div style="display:inline-flex;gap:6px;align-items:center;justify-content:flex-end;">' +
          (canManageProducts()
            ? '<button type="button" class="sv-btn is-soft is-sm" data-action="edit-product" data-id="' + p.id + '">' + icon('edit') + '编辑</button>'
            : '') +
          '<button type="button" class="sv-btn is-ghost is-sm" data-action="view-logs" data-id="' + p.id + '">' + icon('history') + '查看流水</button>' +
        '</div></td>' +
        '</tr>';
    });
    html += '</tbody></table></div>';
    wrap.innerHTML = html;
  }

  /* ==================================================================
   * 仓库管理
   * ================================================================== */

  function renderWarehouses() {
    var wrap = $('#warehousesTableWrap');
    if (!wrap) return;
    $('#warehouseCount').textContent = '共 ' + state.warehouses.length + ' 个仓库';
    if (!state.warehouses.length) {
      wrap.innerHTML = emptyHtml('warehouse', '还没有仓库', '点击「新建仓库」添加第一个仓库。');
      return;
    }
    var html = '<div class="sv-table-wrap"><table class="sv-table"><thead><tr>' +
      '<th>仓库</th><th>仓库地址</th><th>库存概况</th><th class="is-right">操作</th>' +
      '</tr></thead><tbody>';
    state.warehouses.forEach(function (w) {
      var rows = state.inventories.filter(function (r) { return r.warehouseId === w.id; });
      var totalAvail = 0, totalLocked = 0, warnCount = 0;
      rows.forEach(function (r) {
        totalAvail += Number(r.availableQty) || 0;
        totalLocked += Number(r.lockedQty) || 0;
        if (r.isWarning) warnCount += 1;
      });
      var hasTarget = w.targetStock != null && Number(w.targetStock) > 0;
      html += '<tr>' +
        '<td><div class="wh-cell"><span class="cell-icon tone-info">' + icon('warehouse') + '</span><div>' +
          '<div class="wh-cell__name">' + esc(w.name) + '</div>' +
          '<div class="wh-cell__code">' + esc(w.code || ('WH-' + w.id)) + '</div>' +
        '</div></div></td>' +
        '<td><div style="display:flex;align-items:flex-start;gap:6px;max-width:340px;"><span class="sv-muted" style="margin-top:2px;">' + icon('pin') + '</span><span>' + esc(w.address || w.location || '—') + '</span></div></td>' +
        '<td><div class="stock-chips">' +
          '<span class="stock-chip">SKU <b>' + rows.length + '</b></span>' +
          '<span class="stock-chip">可用 <b>' + fmt.num(totalAvail) + '</b></span>' +
          '<span class="stock-chip">锁定 <b>' + fmt.num(totalLocked) + '</b></span>' +
          '<span class="stock-chip" title="' + (hasTarget ? '自定义目标库存' : '按各商品安全库存×3 自动计算') + '">目标 <b>' + (hasTarget ? fmt.num(w.targetStock) : '自动') + '</b></span>' +
          (warnCount ? '<span class="stock-chip is-warn">' + icon('alert') + ' 预警 <b>' + warnCount + '</b> 项</span>' : '') +
        '</div></td>' +
        '<td class="is-right"><div style="display:inline-flex;gap:6px;align-items:center;justify-content:flex-end;">' +
          '<button type="button" class="sv-btn is-soft is-sm" data-action="view-stock" data-id="' + w.id + '">' + icon('layers') + '查看库存</button>' +
          (isAdminUser()
            ? '<button type="button" class="sv-btn is-ghost is-sm" data-action="edit-warehouse" data-id="' + w.id + '">' + icon('edit') + '编辑</button>'
            : '') +
        '</div></td>' +
        '</tr>';
    });
    html += '</tbody></table></div>';
    wrap.innerHTML = html;
  }

  function openWarehouseStock(warehouseId) {
    var wh = warehouseById(warehouseId);
    if (!wh) return;
    var modal = $('#whStockModal');
    $('#whStockTitle').textContent = wh.name + ' · 实时库存';
    var subParts = [];
    if (wh.address || wh.location) subParts.push(wh.address || wh.location);
    subParts.push(wh.targetStock != null && Number(wh.targetStock) > 0
      ? '目标库存 ' + fmt.num(wh.targetStock) + '（自定义）'
      : '目标库存：按安全库存 × 3 自动计算');
    $('#whStockSubtitle').textContent = subParts.join(' · ');
    $('#whStockSummary').innerHTML = '';
    $('#whStockTable').innerHTML = loadingRows(6, 6);
    SV.Modal.open(modal);

    api.getInventories(wh.id).then(function (rows) {
      rows = rows || [];
      var totalAvail = 0, totalLocked = 0, warnCount = 0;
      rows.forEach(function (r) {
        totalAvail += Number(r.availableQty) || 0;
        totalLocked += Number(r.lockedQty) || 0;
        if (r.isWarning) warnCount += 1;
      });
      $('#whStockSummary').innerHTML =
        '<div class="mini-stat"><div class="mini-stat__k">SKU 数量</div><div class="mini-stat__v">' + rows.length + '</div></div>' +
        '<div class="mini-stat"><div class="mini-stat__k">可用库存合计</div><div class="mini-stat__v">' + fmt.num(totalAvail) + '</div></div>' +
        '<div class="mini-stat"><div class="mini-stat__k">在途锁定合计</div><div class="mini-stat__v">' + fmt.num(totalLocked) + '</div></div>' +
        '<div class="mini-stat"><div class="mini-stat__k">低库存预警</div><div class="mini-stat__v' + (warnCount ? ' is-danger' : '') + '">' + warnCount + ' 项</div></div>';

      if (!rows.length) {
        $('#whStockTable').innerHTML = emptyHtml('box', '该仓库暂无库存记录', '');
        return;
      }
      var html = '<table class="sv-table"><thead><tr>' +
        '<th>商品</th><th class="is-right">可用库存</th><th class="is-right">在途锁定</th><th class="is-right">安全库存</th><th class="is-center">状态</th>' +
        '</tr></thead><tbody>';
      rows.forEach(function (r) {
        html += '<tr>' +
          '<td><div class="product-cell"><span class="cell-icon ' + (r.isWarning ? 'tone-danger' : 'tone-primary') + '">' + icon('box') + '</span><div>' +
            '<div class="product-cell__name">' + esc(r.productName) + '</div>' +
            '<div class="product-cell__sub"><span class="sv-mono">' + esc(r.skuCode || '') + '</span> · 单位：' + esc(r.unit || '—') + '</div>' +
          '</div></div></td>' +
          '<td class="is-right"><span class="sv-num" style="font-weight:700;' + (r.isWarning ? 'color:#c23338;' : '') + '">' + fmt.num(r.availableQty) + '</span> <span class="sv-muted">' + esc(r.unit || '') + '</span></td>' +
          '<td class="is-right sv-num">' + fmt.num(r.lockedQty) + '</td>' +
          '<td class="is-right sv-num">' + fmt.num(r.safetyStock) + '</td>' +
          '<td class="is-center">' + (r.isWarning
            ? '<span class="sv-badge tone-danger">' + icon('alert') + '低库存</span>'
            : '<span class="sv-badge tone-success">' + icon('checkCircle') + '正常</span>') + '</td>' +
          '</tr>';
      });
      html += '</tbody></table>';
      $('#whStockTable').innerHTML = html;
    }).catch(function (err) {
      $('#whStockTable').innerHTML = emptyHtml('alert', '库存加载失败', (err && err.message) || '请稍后重试');
    });
  }

  /* ==================================================================
   * 库存流水
   * ================================================================== */

  function filteredLogs() {
    return state.logs.filter(function (l) {
      if (state.logWarehouseId !== '' && l.warehouseId !== Number(state.logWarehouseId)) return false;
      if (state.logProductId !== '' && l.productId !== Number(state.logProductId)) return false;
      return true;
    });
  }

  function renderLogs() {
    var wrap = $('#logsTableWrap');
    var pager = $('#logsPager');
    if (!wrap) return;

    var whSel = $('#logWarehouseFilter');
    var whOptions = '<option value="">全部仓库</option>' + state.warehouses.map(function (w) {
      return '<option value="' + w.id + '">' + esc(w.name) + '</option>';
    }).join('');
    if (whSel.__html !== whOptions) {
      whSel.innerHTML = whOptions;
      whSel.__html = whOptions;
    }
    whSel.value = state.logWarehouseId === '' ? '' : String(state.logWarehouseId);

    var prodSel = $('#logProductFilter');
    var prodOptions = '<option value="">全部商品</option>' + state.products.map(function (p) {
      return '<option value="' + p.id + '">' + esc(p.name) + '</option>';
    }).join('');
    if (prodSel.__html !== prodOptions) {
      prodSel.innerHTML = prodOptions;
      prodSel.__html = prodOptions;
    }
    prodSel.value = state.logProductId === '' ? '' : String(state.logProductId);

    var list = filteredLogs();
    $('#logCount').textContent = '共 ' + list.length + ' 条流水';
    var totalPages = Math.max(1, Math.ceil(list.length / LOG_PAGE_SIZE));
    if (state.logPage > totalPages) state.logPage = totalPages;
    if (state.logPage < 1) state.logPage = 1;
    var rows = list.slice((state.logPage - 1) * LOG_PAGE_SIZE, state.logPage * LOG_PAGE_SIZE);

    if (!state.logs.length) {
      wrap.innerHTML = emptyHtml('history', '还没有库存流水', '当单据发货、签收或入库后，每一笔库存变动都会记录在这里。');
      pager.innerHTML = '';
      return;
    }
    if (!list.length) {
      wrap.innerHTML = emptyHtml('search', '没有符合条件的流水', '试试重置筛选条件。');
      pager.innerHTML = '';
      return;
    }

    var html = '<div class="sv-table-wrap"><table class="sv-table"><thead><tr>' +
      '<th>发生时间</th><th>仓库</th><th>商品</th><th>变动类型</th><th class="is-right">变动数量</th><th class="is-right">变动后可用</th><th>关联单据</th><th>操作人</th>' +
      '</tr></thead><tbody>';
    rows.forEach(function (l) {
      var meta = SV.LOG_TYPE[l.changeType] || { label: l.changeType, tone: 'neutral' };
      var qty = Number(l.changeQty) || 0;
      var sign = qty > 0 ? '+' : '';
      html += '<tr>' +
        '<td><div class="sv-num">' + esc(fmt.time(l.createdAt)) + '</div><div class="sv-sub">' + esc(fmt.relative(l.createdAt)) + '</div></td>' +
        '<td><span style="font-weight:600;">' + esc(l.warehouseName || '—') + '</span></td>' +
        '<td><div style="font-weight:600;">' + esc(l.productName || '—') + '</div><div class="sv-sub sv-mono">' + esc(l.skuCode || '') + '</div></td>' +
        '<td><span class="sv-badge tone-' + meta.tone + '">' + esc(meta.label) + '</span></td>' +
        '<td class="is-right"><span class="qty-change ' + (qty >= 0 ? 'is-plus' : 'is-minus') + '">' + sign + fmt.num(qty) + '</span> <span class="sv-muted">' + esc(l.unit || '') + '</span></td>' +
        '<td class="is-right"><span class="sv-num" style="font-weight:700;">' + fmt.num(l.afterQty) + '</span></td>' +
        '<td><div class="sv-mono" style="font-size:12.5px;">' + esc(l.orderNo || '—') + '</div><div class="sv-sub" title="' + esc(l.remark || '') + '" style="max-width:240px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + esc(l.remark || '') + '</div></td>' +
        '<td>' + esc(l.operatorName || '—') + '</td>' +
        '</tr>';
    });
    html += '</tbody></table></div>';
    wrap.innerHTML = html;
    pager.innerHTML = pagerHtml(list.length, state.logPage, totalPages, LOG_PAGE_SIZE, '条流水');
  }

  /* ==================================================================
   * 新建单据弹窗
   * ================================================================== */

  function currentOrderType() {
    var checked = document.querySelector('#orderTypePicker input[name="orderType"]:checked');
    return checked ? checked.value : 'Inbound';
  }

  function applyOrderTypeUI() {
    var type = currentOrderType();
    state.orderForm.type = type;
    var fromField = $('#fromField');
    var toField = $('#toField');
    var route = $('#routeFields');

    if (type === 'Inbound') {
      fromField.hidden = true;
      toField.hidden = false;
      $('#toLabel').innerHTML = '收货仓库<span class="req">*</span>';
      route.classList.add('is-single');
    } else if (type === 'Outbound') {
      fromField.hidden = false;
      toField.hidden = true;
      $('#fromLabel').innerHTML = '发货仓库<span class="req">*</span>';
      route.classList.add('is-single');
    } else {
      fromField.hidden = false;
      toField.hidden = false;
      $('#fromLabel').innerHTML = '发货仓库<span class="req">*</span>';
      $('#toLabel').innerHTML = '收货仓库<span class="req">*</span>';
      route.classList.remove('is-single');
    }
    // 调拨单默认避免同仓
    if (type === 'Transfer' && $('#orderFromWh').value === $('#orderToWh').value) {
      var alt = state.warehouses.filter(function (w) { return String(w.id) !== $('#orderFromWh').value; })[0];
      if (alt) $('#orderToWh').value = String(alt.id);
    }
    updateItemMeta();
  }

  function fillWarehouseSelects() {
    var opts = state.warehouses.map(function (w) {
      return '<option value="' + w.id + '">' + esc(w.name) + '</option>';
    }).join('');
    var from = $('#orderFromWh');
    var to = $('#orderToWh');
    from.innerHTML = opts;
    to.innerHTML = opts;
    if (state.warehouses.length > 1) {
      from.value = String(state.warehouses[0].id);
      to.value = String(state.warehouses[1].id);
    } else if (state.warehouses.length === 1) {
      from.value = to.value = String(state.warehouses[0].id);
    }
  }

  function productOptionsHtml(selectedId, disabledIds) {
    return '<option value="">请选择商品…</option>' + state.products.map(function (p) {
      var dis = disabledIds && disabledIds[p.id] && p.id !== selectedId;
      return '<option value="' + p.id + '"' + (dis ? ' disabled' : '') + '>' +
        esc(p.skuCode) + ' · ' + esc(p.name) + '（' + esc(p.unit || '件') + '）</option>';
    }).join('');
  }

  function refreshProductOptions() {
    var rows = $$('#itemsEditor .item-row');
    var selected = rows.map(function (row) {
      var sel = row.querySelector('[data-field="product"]');
      return sel ? sel.value : '';
    });
    rows.forEach(function (row, idx) {
      var sel = row.querySelector('[data-field="product"]');
      var used = {};
      selected.forEach(function (v, j) { if (j !== idx && v) used[v] = true; });
      var current = sel.value;
      sel.innerHTML = productOptionsHtml(current, used);
      sel.value = current;
    });
    var addBtn = $('#addItemBtn');
    addBtn.disabled = state.orderForm.items.length >= state.products.length;
    addBtn.style.opacity = addBtn.disabled ? '0.5' : '';
    addBtn.style.cursor = addBtn.disabled ? 'not-allowed' : '';
  }

  function createItemRow(productId, qty) {
    var row = document.createElement('div');
    row.className = 'item-row';
    row.innerHTML =
      '<div class="item-product">' +
        '<select class="sv-select" data-field="product" aria-label="选择商品"></select>' +
        '<div class="item-meta" data-meta></div>' +
      '</div>' +
      '<div class="qty-wrap">' +
        '<input class="sv-input" type="number" min="1" step="1" inputmode="numeric" data-field="qty" placeholder="数量" aria-label="数量">' +
        '<span class="unit" data-unit></span>' +
      '</div>' +
      '<button type="button" class="item-remove" data-remove title="移除该商品" aria-label="移除该商品">' + icon('trash') + '</button>';
    var sel = row.querySelector('[data-field="product"]');
    var qtyInput = row.querySelector('[data-field="qty"]');
    sel.innerHTML = productOptionsHtml(productId, {});
    sel.value = productId ? String(productId) : '';
    qtyInput.value = qty != null ? qty : '';
    $('#itemsEditor').appendChild(row);
    return row;
  }

  function addItemRow() {
    if (state.orderForm.items.length >= state.products.length) return;
    var used = {};
    $$('#itemsEditor .item-row [data-field="product"]').forEach(function (sel) {
      if (sel.value) used[sel.value] = true;
    });
    var next = state.products.filter(function (p) { return !used[String(p.id)]; })[0];
    createItemRow(next ? next.id : '', '');
    syncItemRows();
    var rows = $$('#itemsEditor .item-row');
    var last = rows[rows.length - 1];
    if (last) {
      var q = last.querySelector('[data-field="qty"]');
      if (q) { try { q.focus(); } catch (e) { /* ignore */ } }
    }
  }

  function removeItemRow(row) {
    var rows = $$('#itemsEditor .item-row');
    if (rows.length <= 1) return;
    row.parentNode.removeChild(row);
    syncItemRows();
  }

  // 从 DOM 同步商品明细到 state，并刷新单位 / 库存提示
  function syncItemRows() {
    var rows = $$('#itemsEditor .item-row');
    var items = [];
    rows.forEach(function (row) {
      var sel = row.querySelector('[data-field="product"]');
      var qtyInput = row.querySelector('[data-field="qty"]');
      items.push({ productId: sel.value, quantity: qtyInput.value });
    });
    state.orderForm.items = items;
    refreshProductOptions();
    updateItemMeta();
  }

  function updateItemMeta() {
    var type = currentOrderType();
    var fromId = $('#orderFromWh').value;
    var hint = '';
    if (type === 'Outbound') hint = '确认发货时扣减发货仓可用库存';
    else if (type === 'Transfer') hint = '确认发货时扣减发货仓可用库存，签收后计入收货仓';
    else hint = '确认入库时增加收货仓可用库存';
    $('#itemsHint').textContent = hint;

    $$('#itemsEditor .item-row').forEach(function (row) {
      var sel = row.querySelector('[data-field="product"]');
      var qtyInput = row.querySelector('[data-field="qty"]');
      var meta = row.querySelector('[data-meta]');
      var unitEl = row.querySelector('[data-unit]');
      var removeBtn = row.querySelector('[data-remove]');
      var p = productById(sel.value);
      var qty = Number(qtyInput.value);

      removeBtn.disabled = state.orderForm.items.length <= 1;
      meta.className = 'item-meta';

      if (!p) {
        unitEl.textContent = '';
        meta.textContent = '请选择要流转的商品';
        return;
      }
      unitEl.textContent = p.unit || '件';

      if (type === 'Inbound') {
        meta.textContent = '安全库存 ' + fmt.num(p.safetyStock) + ' ' + (p.unit || '件') + ' · 入库后增加收货仓可用库存';
        return;
      }
      var avail = availableOf(fromId, p.id);
      var wh = warehouseById(fromId);
      var base = (wh ? wh.name : '发货仓') + ' 可用 ' + fmt.num(avail) + ' ' + (p.unit || '件');
      if (isFinite(qty) && qty > 0 && qty > avail) {
        meta.className = 'item-meta is-warn';
        meta.textContent = base + '，库存不足（还差 ' + fmt.num(qty - avail) + ' ' + (p.unit || '件') + '）';
      } else if (isFinite(qty) && qty > 0) {
        meta.className = 'item-meta is-ok';
        meta.textContent = base + '，发货后剩余 ' + fmt.num(avail - qty) + ' ' + (p.unit || '件');
      } else {
        meta.textContent = base + ' · 安全库存 ' + fmt.num(p.safetyStock) + ' ' + (p.unit || '件');
      }
    });
  }

  function showOrderError(msg) {
    var box = $('#orderFormError');
    if (!msg) { box.hidden = true; box.innerHTML = ''; return; }
    box.innerHTML = icon('alert') + '<span>' + esc(msg) + '</span>';
    box.hidden = false;
  }

  function openOrderModal() {
    if (!state.products.length) {
      SV.toast.warning('暂无商品档案', '请先在「商品管理」中新增商品 SKU，再创建单据。');
      switchView('products');
      return;
    }
    if (!state.warehouses.length) {
      SV.toast.warning('暂无仓库数据', '请先确认仓库基础数据已初始化。');
      return;
    }
    var form = $('#orderForm');
    form.reset();
    state.orderForm = { type: 'Inbound', items: [] };
    showOrderError('');
    fillWarehouseSelects();

    var inbound = document.querySelector('#orderTypePicker input[value="Inbound"]');
    if (inbound) inbound.checked = true;
    applyOrderTypeUI();

    $('#itemsEditor').innerHTML = '';
    createItemRow(state.products[0].id, '');
    syncItemRows();
    $('#operatorIdText').textContent = OPERATOR.id;
    SV.Modal.open($('#orderModal'));
    setTimeout(function () {
      var firstQty = $('#itemsEditor .item-row [data-field="qty"]');
      if (firstQty) { try { firstQty.focus(); } catch (e) { /* ignore */ } }
    }, 120);
  }

  function collectOrderPayload() {
    var type = currentOrderType();
    var fromId = Number($('#orderFromWh').value);
    var toId = Number($('#orderToWh').value);
    var payload = {
      orderType: type,
      fromWarehouseId: type === 'Inbound' ? null : fromId,
      toWarehouseId: type === 'Outbound' ? null : toId,
      operatorId: OPERATOR.id,
      items: []
    };

    if (type !== 'Inbound' && !warehouseById(fromId)) return { error: '请选择有效的发货仓库' };
    if (type !== 'Outbound' && !warehouseById(toId)) return { error: '请选择有效的收货仓库' };
    if (type === 'Transfer' && fromId === toId) return { error: '调拨单的发货仓库与收货仓库不能相同' };

    var rows = $$('#itemsEditor .item-row');
    if (!rows.length) return { error: '请至少添加一条商品明细' };

    var seen = {};
    var shortage = null;
    for (var i = 0; i < rows.length; i++) {
      var sel = rows[i].querySelector('[data-field="product"]');
      var qtyInput = rows[i].querySelector('[data-field="qty"]');
      var p = productById(sel.value);
      if (!p) return { error: '第 ' + (i + 1) + ' 行尚未选择商品' };
      if (seen[p.id]) return { error: '商品「' + p.name + '」重复，请合并为一行' };
      seen[p.id] = true;
      var qty = Number(qtyInput.value);
      if (!qtyInput.value || !isFinite(qty) || Math.floor(qty) !== qty || qty <= 0) {
        return { error: '「' + p.name + '」的数量必须为正整数' };
      }
      if (type !== 'Inbound' && !shortage) {
        var avail = availableOf(fromId, p.id);
        if (avail < qty) {
          shortage = '库存不足：' + (warehouseById(fromId) || {}).name + ' 的「' + p.name + '」可用 ' +
            fmt.num(avail) + ' ' + (p.unit || '件') + '，需要 ' + fmt.num(qty) + ' ' + (p.unit || '件');
        }
      }
      payload.items.push({ productId: p.id, quantity: qty });
    }
    if (shortage) return { error: shortage };
    return { payload: payload };
  }

  function submitOrder() {
    if (state.submitting) return;
    var res = collectOrderPayload();
    if (res.error) {
      showOrderError(res.error);
      return;
    }
    showOrderError('');
    state.submitting = true;
    var btn = $('#orderSubmitBtn');
    setBtnLoading(btn, true, '正在提交…');

    api.createOrder(res.payload).then(function (order) {
      SV.Modal.close($('#orderModal'));
      var typeMeta = SV.ORDER_TYPE[order.orderType] || {};
      SV.toast.success('单据创建成功', order.orderNo + ' · ' + (typeMeta.label || order.orderType) + '单已生成，并实时推送至对应仓库作业大屏');
      return refreshAfterMutation();
    }).catch(function (err) {
      showOrderError((err && err.message) || '提交失败，请稍后重试');
    }).then(function () {
      state.submitting = false;
      setBtnLoading(btn, false);
    });
  }

  /* ==================================================================
   * 新增商品弹窗
   * ================================================================== */

  function showProductError(msg) {
    var box = $('#productFormError');
    if (!msg) { box.hidden = true; box.innerHTML = ''; return; }
    box.innerHTML = icon('alert') + '<span>' + esc(msg) + '</span>';
    box.hidden = false;
  }

  function openProductModal(product) {
    $('#productForm').reset();
    showProductError('');
    if (product) {
      state.editingProductId = product.id;
      $('#productModalTitle').textContent = '编辑商品 SKU';
      $('#productModalSub').textContent = '修改商品信息与安全库存预警线，变更将立即影响库存预警判定';
      $('#pSku').value = product.skuCode || '';
      $('#pName').value = product.name || '';
      $('#pUnit').value = product.unit || '';
      $('#pSafety').value = product.safetyStock != null ? product.safetyStock : 0;
    } else {
      state.editingProductId = null;
      $('#productModalTitle').textContent = '新增商品 SKU';
      $('#productModalSub').textContent = '新商品将自动在全部仓库建立库存档案（初始可用库存为 0）';
    }
    SV.Modal.open($('#productModal'));
  }

  function submitProduct() {
    var editingId = state.editingProductId;
    var sku = $('#pSku').value.trim();
    var name = $('#pName').value.trim();
    var unit = $('#pUnit').value.trim();
    var safetyRaw = $('#pSafety').value.trim();

    if (!sku) { showProductError('请填写 SKU 编码'); $('#pSku').focus(); return; }
    if (!name) { showProductError('请填写商品名称'); $('#pName').focus(); return; }
    if (!unit) { showProductError('请填写计量单位'); $('#pUnit').focus(); return; }
    var safety = Number(safetyRaw);
    if (safetyRaw === '' || !isFinite(safety) || safety < 0 || Math.floor(safety) !== safety) {
      showProductError('安全库存必须为不小于 0 的整数');
      $('#pSafety').focus();
      return;
    }
    if (state.products.some(function (p) { return p.id !== editingId && String(p.skuCode).toLowerCase() === sku.toLowerCase(); })) {
      showProductError('SKU 编码「' + sku + '」已存在，请更换后重试');
      $('#pSku').focus();
      return;
    }
    showProductError('');
    var btn = $('#productSubmitBtn');
    setBtnLoading(btn, true, '保存中…');

    var payload = { skuCode: sku, name: name, unit: unit, safetyStock: safety };
    var req = editingId != null ? api.updateProduct(editingId, payload) : api.createProduct(payload);

    req.then(function (p) {
      SV.Modal.close($('#productModal'));
      SV.toast.success(
        editingId != null ? '商品已更新' : '商品已创建',
        editingId != null
          ? p.skuCode + ' · ' + p.name + '（安全库存 ' + p.safetyStock + '）'
          : p.skuCode + ' · ' + p.name + '，已为全部仓库建立库存档案'
      );
      return Promise.all([api.getProducts(), api.getInventories(), api.getOrders()]).then(function (res) {
        state.products = res[0] || [];
        state.inventories = res[1] || [];
        state.orders = res[2] || [];
        renderAll();
      });
    }).catch(function (err) {
      showProductError((err && err.message) || '保存失败，请稍后重试');
    }).then(function () {
      setBtnLoading(btn, false);
    });
  }

  /* ==================================================================
   * 新建 / 编辑 / 删除仓库弹窗
   * ================================================================== */

  function showWarehouseError(msg) {
    var box = $('#warehouseFormError');
    if (!msg) { box.hidden = true; box.innerHTML = ''; return; }
    box.innerHTML = icon('alert') + '<span>' + esc(msg) + '</span>';
    box.hidden = false;
  }

  function openWarehouseModal(wh) {
    $('#warehouseForm').reset();
    showWarehouseError('');
    var delBtn = $('#warehouseDeleteBtn');
    if (wh) {
      state.editingWarehouseId = wh.id;
      $('#warehouseModalTitle').textContent = '编辑仓库';
      $('#warehouseModalSub').textContent = '修改仓库名称、地址及监控看板的目标库存基准';
      $('#wName').value = wh.name || '';
      $('#wAddress').value = wh.address || wh.location || '';
      $('#wTargetStock').value = wh.targetStock != null && Number(wh.targetStock) > 0 ? wh.targetStock : '';
      if (delBtn) delBtn.hidden = false;
    } else {
      state.editingWarehouseId = null;
      $('#warehouseModalTitle').textContent = '新建仓库';
      $('#warehouseModalSub').textContent = '创建后可在单据中选择该仓库，并在监控看板查看水位';
      if (delBtn) delBtn.hidden = true;
    }
    SV.Modal.open($('#warehouseModal'));
  }

  function submitWarehouse() {
    var editingId = state.editingWarehouseId;
    var name = $('#wName').value.trim();
    var address = $('#wAddress').value.trim();
    var targetRaw = $('#wTargetStock').value.trim();

    if (!name) { showWarehouseError('请填写仓库名称'); $('#wName').focus(); return; }
    if (state.warehouses.some(function (w) { return w.id !== editingId && String(w.name) === name; })) {
      showWarehouseError('仓库名称「' + name + '」已存在，请更换后重试');
      $('#wName').focus();
      return;
    }
    var targetStock = null;
    if (targetRaw !== '') {
      var t = Number(targetRaw);
      if (!isFinite(t) || t < 1 || Math.floor(t) !== t) {
        showWarehouseError('目标库存必须为正整数（留空表示自动计算）');
        $('#wTargetStock').focus();
        return;
      }
      targetStock = t;
    }
    showWarehouseError('');
    var btn = $('#warehouseSubmitBtn');
    setBtnLoading(btn, true, '保存中…');

    var payload = { name: name, address: address || null, targetStock: targetStock };
    var req = editingId != null ? api.updateWarehouse(editingId, payload) : api.createWarehouse(payload);

    req.then(function (w) {
      SV.Modal.close($('#warehouseModal'));
      SV.toast.success(
        editingId != null ? '仓库已更新' : '仓库已创建',
        w.name + (w.targetStock != null ? ' · 目标库存 ' + fmt.num(w.targetStock) : ' · 目标库存自动计算')
      );
      return Promise.all([api.getWarehouses(), api.getInventories(), api.getOrders()]).then(function (res) {
        state.warehouses = res[0] || [];
        state.inventories = res[1] || [];
        state.orders = res[2] || [];
        renderAll();
        joinAllGroups();
      });
    }).catch(function (err) {
      showWarehouseError((err && err.message) || '保存失败，请稍后重试');
    }).then(function () {
      setBtnLoading(btn, false);
    });
  }

  function confirmDeleteWarehouse(warehouseId) {
    var wh = warehouseById(warehouseId);
    if (!wh) return;
    SV.confirm({
      title: '删除仓库',
      subtitle: wh.name + ' · ' + (wh.code || ('WH-' + wh.id)),
      icon: 'trash',
      tone: 'danger',
      confirmText: '确认删除',
      loadingText: '正在删除…',
      html: confirmSummary([
        ['仓库名称', esc(wh.name)],
        ['仓库地址', esc(wh.address || wh.location || '—')]
      ]) + '<div class="confirm-note">' + icon('alert') +
        '<span>仅允许删除无任何关联单据、无流水且库存全为 0 的仓库，以保证账目可追溯。</span></div>',
      onConfirm: function () {
        return api.deleteWarehouse(wh.id).then(function () {
          if (String(state.orderWarehouseId) === String(wh.id)) state.orderWarehouseId = '';
          if (String(state.logWarehouseId) === String(wh.id)) state.logWarehouseId = '';
          SV.Modal.close($('#warehouseModal'));
          SV.toast.success('仓库已删除', '已删除「' + wh.name + '」');
          return Promise.all([api.getWarehouses(), api.getInventories()]).then(function (res) {
            state.warehouses = res[0] || [];
            state.inventories = res[1] || [];
            renderAll();
          });
        });
      }
    });
  }

  /* ==================================================================
   * 低库存预警中心
   * ================================================================== */

  function loadAlerts() {
    try {
      var raw = sessionStorage.getItem(ALERT_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      state.alerts = Array.isArray(arr) ? arr.slice(0, ALERT_MAX) : [];
    } catch (e) {
      state.alerts = [];
    }
  }

  function saveAlerts() {
    try { sessionStorage.setItem(ALERT_KEY, JSON.stringify(state.alerts.slice(0, ALERT_MAX))); } catch (e) { /* ignore */ }
  }

  function renderAlertCenter() {
    var badge = $('#alertBadge');
    var list = $('#alertList');
    var count = state.alerts.length;
    badge.hidden = count === 0;
    badge.textContent = count > 99 ? '99+' : String(count);

    if (!count) {
      list.innerHTML = '<div class="sv-empty" style="padding:28px 16px;">' +
        '<div class="sv-empty__icon">' + icon('shield') + '</div>' +
        '<div class="sv-empty__title">暂无低库存预警</div>' +
        '<div class="sv-empty__desc">各仓可用库存均高于安全库存警戒线</div>' +
        '</div>';
      return;
    }
    list.innerHTML = state.alerts.map(function (a) {
      return '<div class="alert-item">' +
        '<div class="alert-item__icon">' + icon('alert') + '</div>' +
        '<div class="alert-item__body">' +
          '<div class="alert-item__title">' + esc(a.warehouseName) + ' · ' + esc(a.productName) + ' 库存不足</div>' +
          '<div class="alert-item__desc">当前可用 <b>' + fmt.num(a.currentQty) + '</b>' + esc(a.unit || '') + '，低于安全库存 ' + fmt.num(a.safetyStock) + esc(a.unit || '') + '</div>' +
          '<div class="alert-item__time">' + esc(fmt.relative(a.at)) + '</div>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  function pushAlert(alertDto) {
    var item = {
      warehouseName: alertDto.warehouseName || '未知仓库',
      productName: alertDto.productName || '未知商品',
      currentQty: Number(alertDto.currentQty) || 0,
      safetyStock: Number(alertDto.safetyStock) || 0,
      unit: alertDto.unit || '',
      at: Date.now()
    };
    // 同一仓库 + 商品只保留最新一条
    state.alerts = state.alerts.filter(function (a) {
      return !(a.warehouseName === item.warehouseName && a.productName === item.productName);
    });
    state.alerts.unshift(item);
    if (state.alerts.length > ALERT_MAX) state.alerts.length = ALERT_MAX;
    saveAlerts();
    renderAlertCenter();
  }

  function setAlertPanel(open) {
    alertPanelOpen = open;
    $('#alertPanel').hidden = !open;
  }

  /* ==================================================================
   * 实时事件（SignalR / Mock 总线）
   * ================================================================== */

  function bindRealtime() {
    var rt = SV.Realtime;
    if (!rt) return;

    rt.on('ReceiveNewOrder', function (order) {
      if (!order || order.id == null) return;
      var exists = !!findOrder(order.id);
      if (!exists) {
        var selfCreated = state.submitting; // 本页刚提交的单据：成功提示由提交逻辑统一给出
        state.orders.unshift(order);
        if (!selfCreated) {
          var typeMeta = SV.ORDER_TYPE[order.orderType] || {};
          SV.toast.info('收到新单据', order.orderNo + ' · ' + (typeMeta.label || order.orderType) + '单已下发，作业大屏已同步');
        }
        renderStats();
        renderNavCounts();
        if (state.view === 'orders') renderOrders();
        scheduleSilentReload();
      }
    });

    rt.on('ReceiveOrderStatusChanged', function (orderId, newStatus) {
      var pendingMutation = recentMutations[orderId];
      if (pendingMutation && pendingMutation.target === newStatus) return;
      var order = findOrder(orderId);
      var label = (SV.ORDER_STATUS[newStatus] || {}).label || newStatus;
      if (order) {
        order.status = newStatus;
        order.updatedAt = new Date().toISOString();
        if (newStatus === 'Completed') order.completedAt = order.updatedAt;
        if (newStatus === 'InTransit') order.shippedAt = order.updatedAt;
        SV.toast.info('单据状态更新', order.orderNo + ' 已流转为「' + label + '」');
        renderStats();
        renderCurrentView();
      }
      scheduleSilentReload();
    });

    rt.on('ReceiveLowStockAlert', function (alertDto) {
      if (!alertDto) return;
      // 补充单位信息（若后端未下发）
      if (!alertDto.unit) {
        var prod = state.products.filter(function (p) { return p.name === alertDto.productName; })[0];
        if (prod) alertDto.unit = prod.unit || '';
      }
      pushAlert(alertDto);
      SV.toast.error(
        '低库存红灯预警',
        alertDto.warehouseName + ' 的「' + alertDto.productName + '」当前可用 ' +
          fmt.num(alertDto.currentQty) + (alertDto.unit || '') + '，低于安全库存 ' + fmt.num(alertDto.safetyStock) + (alertDto.unit || ''),
        { duration: 6500 }
      );
      scheduleSilentReload();
    });

    rt.start().then(function () {
      joinAllGroups();
    }).catch(function (err) {
      console.warn('[SyncVault] 实时通道启动失败：', err);
    });
  }

  /* ==================================================================
   * 事件绑定与初始化
   * ================================================================== */

  function bindEvents() {
    // 左侧导航
    $('#adminNav').addEventListener('click', function (e) {
      var btn = e.target.closest('.admin-nav-item');
      if (btn) switchView(btn.getAttribute('data-view'));
    });

    // 刷新
    $('#btnRefresh').addEventListener('click', function () {
      var btn = this;
      setBtnLoading(btn, true, '刷新中…');
      loadAll({ silent: false }).then(function () {
        SV.toast.success('数据已刷新', '已同步最新的单据、库存与流水数据');
      }).catch(function (err) {
        SV.toast.error('刷新失败', (err && err.message) || '请稍后重试');
      }).then(function () {
        setBtnLoading(btn, false);
      });
    });

    // 单据：状态筛选
    $('#orderStatusSeg').addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-status]');
      if (!btn) return;
      state.orderStatus = btn.getAttribute('data-status');
      state.orderPage = 1;
      renderOrders();
    });
    // 单据：仓库筛选
    $('#orderWarehouseFilter').addEventListener('change', function () {
      state.orderWarehouseId = this.value;
      state.orderPage = 1;
      renderOrders();
    });
    // 单据：操作按钮（确认发货 / 签收 / 入库）
    $('#ordersTableWrap').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-action]');
      if (!btn) return;
      handleOrderAction(btn.getAttribute('data-action'), btn.getAttribute('data-id'));
    });
    // 单据分页
    $('#ordersPager').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-page]');
      if (!btn || btn.disabled) return;
      state.orderPage += btn.getAttribute('data-page') === 'next' ? 1 : -1;
      renderOrders();
      var panel = document.querySelector('[data-view-panel="orders"]');
      if (panel && panel.scrollIntoView) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    // 商品：搜索
    $('#productSearch').addEventListener('input', SV.debounce(function () {
      state.productKeyword = this.value || '';
      renderProducts();
    }, 160));
    // 商品：编辑 / 查看流水
    $('#productsTableWrap').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-action]');
      if (!btn) return;
      var act = btn.getAttribute('data-action');
      var id = btn.getAttribute('data-id');
      if (act === 'edit-product') {
        var prod = productById(id);
        if (prod) openProductModal(prod);
      } else if (act === 'view-logs') {
        state.logWarehouseId = '';
        state.logProductId = id;
        state.logPage = 1;
        switchView('logs');
      }
    });

    // 仓库：新建 / 查看库存 / 编辑（删除按钮在编辑弹窗内）
    $('#btnNewWarehouse').addEventListener('click', function () { openWarehouseModal(null); });
    $('#warehousesTableWrap').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-action]');
      if (!btn) return;
      var act = btn.getAttribute('data-action');
      var id = btn.getAttribute('data-id');
      if (act === 'view-stock') openWarehouseStock(id);
      else if (act === 'edit-warehouse') {
        var wh = warehouseById(id);
        if (wh) openWarehouseModal(wh);
      }
    });

    // 流水：筛选与分页
    $('#logWarehouseFilter').addEventListener('change', function () {
      state.logWarehouseId = this.value;
      state.logPage = 1;
      renderLogs();
    });
    $('#logProductFilter').addEventListener('change', function () {
      state.logProductId = this.value;
      state.logPage = 1;
      renderLogs();
    });
    $('#btnLogReset').addEventListener('click', function () {
      state.logWarehouseId = '';
      state.logProductId = '';
      state.logPage = 1;
      renderLogs();
    });
    $('#logsPager').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-page]');
      if (!btn || btn.disabled) return;
      state.logPage += btn.getAttribute('data-page') === 'next' ? 1 : -1;
      renderLogs();
    });

    // 新建单据弹窗
    $('#btnNewOrder').addEventListener('click', openOrderModal);
    $('#orderTypePicker').addEventListener('change', function () {
      showOrderError('');
      applyOrderTypeUI();
      syncItemRows();
    });
    $('#orderFromWh').addEventListener('change', function () {
      showOrderError('');
      updateItemMeta();
    });
    $('#orderToWh').addEventListener('change', function () { showOrderError(''); });
    $('#swapWhBtn').addEventListener('click', function () {
      var from = $('#orderFromWh');
      var to = $('#orderToWh');
      var tmp = from.value;
      from.value = to.value;
      to.value = tmp;
      showOrderError('');
      updateItemMeta();
    });
    $('#addItemBtn').addEventListener('click', function () {
      showOrderError('');
      addItemRow();
    });
    $('#itemsEditor').addEventListener('change', function (e) {
      if (e.target.matches('[data-field="product"]')) {
        showOrderError('');
        syncItemRows();
      }
    });
    $('#itemsEditor').addEventListener('input', function (e) {
      if (e.target.matches('[data-field="qty"]')) {
        showOrderError('');
        updateItemMeta();
      }
    });
    $('#itemsEditor').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-remove]');
      if (!btn || btn.disabled) return;
      var row = btn.closest('.item-row');
      if (row) { showOrderError(''); removeItemRow(row); }
    });
    $('#orderSubmitBtn').addEventListener('click', submitOrder);
    $('#orderForm').addEventListener('submit', function (e) { e.preventDefault(); submitOrder(); });

    // 新增/编辑商品弹窗
    $('#btnNewProduct').addEventListener('click', function () { openProductModal(null); });
    $('#productSubmitBtn').addEventListener('click', submitProduct);
    $('#productForm').addEventListener('submit', function (e) { e.preventDefault(); submitProduct(); });
    ['#pSku', '#pName', '#pUnit', '#pSafety'].forEach(function (sel) {
      $(sel).addEventListener('input', function () { showProductError(''); });
    });

    // 新建/编辑仓库弹窗
    $('#warehouseSubmitBtn').addEventListener('click', submitWarehouse);
    $('#warehouseDeleteBtn').addEventListener('click', function () {
      if (state.editingWarehouseId != null) confirmDeleteWarehouse(state.editingWarehouseId);
    });
    $('#warehouseForm').addEventListener('submit', function (e) { e.preventDefault(); submitWarehouse(); });
    ['#wName', '#wAddress', '#wTargetStock'].forEach(function (sel) {
      $(sel).addEventListener('input', function () { showWarehouseError(''); });
    });

    // 深色数字微调器（替代浏览器原生浅色上下箭头）
    document.addEventListener('click', function (e) {
      var btn = e.target.closest('.sv-stepper__btn');
      if (!btn) return;
      var wrap = btn.closest('.sv-stepper');
      var input = wrap && wrap.querySelector('input[type="number"]');
      if (!input || input.disabled) return;
      var step = Number(input.getAttribute('step')) || 1;
      var hasMin = input.getAttribute('min') !== null && input.getAttribute('min') !== '';
      var min = hasMin ? Number(input.getAttribute('min')) : -Infinity;
      var hasMax = input.getAttribute('max') !== null && input.getAttribute('max') !== '';
      var max = hasMax ? Number(input.getAttribute('max')) : Infinity;
      var raw = input.value.trim();
      var next;
      if (raw === '') {
        next = btn.getAttribute('data-step') === 'up' ? (hasMin ? min : 1) : (hasMin ? min : 0);
      } else {
        var cur = Number(raw);
        if (!isFinite(cur)) cur = hasMin ? min : 0;
        next = btn.getAttribute('data-step') === 'up' ? cur + step : cur - step;
      }
      if (next < min) next = min;
      if (next > max) next = max;
      input.value = String(next);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    });

    // 预警面板
    $('#alertBell').addEventListener('click', function (e) {
      e.stopPropagation();
      setAlertPanel(!alertPanelOpen);
    });
    $('#alertPanel').addEventListener('click', function (e) { e.stopPropagation(); });
    document.addEventListener('click', function () {
      if (alertPanelOpen) setAlertPanel(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && alertPanelOpen) setAlertPanel(false);
    });
    $('#alertClear').addEventListener('click', function () {
      state.alerts = [];
      saveAlerts();
      renderAlertCenter();
    });

    // 重置演示数据（仅 Mock 模式显示）
    $('#mockResetBtn').addEventListener('click', function () {
      SV.confirm({
        title: '重置演示数据',
        subtitle: '仅影响当前浏览器的本地演示数据（localStorage）',
        icon: 'refresh',
        tone: 'warn',
        confirmText: '确认重置',
        html: '<div class="confirm-body">将清空你在演示模式下创建的单据、商品与库存流水，并恢复到初始演示数据。此操作不可撤销。</div>'
      }).then(function (ok) {
        if (!ok) return;
        if (SV.mock && SV.mock.reset) SV.mock.reset();
        state.orderPage = 1;
        state.logPage = 1;
        state.orderStatus = 'all';
        state.orderWarehouseId = '';
        state.logWarehouseId = '';
        state.logProductId = '';
        state.alerts = [];
        saveAlerts();
        loadAll().then(function () {
          SV.toast.success('已重置演示数据', '所有演示数据已恢复到初始状态');
        });
      });
    });

    // 弹窗关闭时清理错误提示
    $('#orderModal').addEventListener('transitionend', function () {
      if (!this.classList.contains('is-open')) showOrderError('');
    });
  }

  function init() {
    SV.initTopbar();
    applyRoleVisibility();
    window.SVAdminSwitchView = switchView;
    if (isAdminUser() && window.SVUsersAdmin) window.SVUsersAdmin.init();
    // 后台拉取最新个人资料：若角色或姓名在服务端被调整，前端菜单与身份展示即时对齐
    api.getMe({ skipAuthRedirect: false }).then(function (u) {
      if (!u || !window.SV || !SV.auth) return;
      SV.auth.updateUser(u);
      OPERATOR.id = u.id;
      $('#operatorIdText').textContent = OPERATOR.id;
      SV.initTopbar();
      applyRoleVisibility();
      if (u.role === 'Admin' && window.SVUsersAdmin) window.SVUsersAdmin.init();
      if (u.role !== 'Admin' && state.view === 'users') switchView('orders');
      else renderCurrentView();
    }).catch(function () { /* 401 已由 api.js 处理跳转 */ });

    // 支持 ?view=users 等直达链接（非 Admin 请求 users 会被 switchView 拦截）
    try {
      var initView = new URLSearchParams(window.location.search).get('view');
      if (initView && VIEWS[initView]) switchView(initView);
    } catch (e) { /* ignore */ }

    $('#operatorIdText').textContent = OPERATOR.id;
    loadAlerts();
    SV.Modal.bind($('#orderModal'));
    SV.Modal.bind($('#productModal'));
    SV.Modal.bind($('#warehouseModal'));
    SV.Modal.bind($('#whStockModal'));
    bindEvents();
    renderAlertCenter();

    api.ensureMode().then(function (mode) {
      state.mode = mode;
      if (mode === 'mock') $('#mockResetBtn').hidden = false;
    });

    loadAll().catch(function (err) {
      var msg = (err && err.message) || '数据加载失败，请确认后端服务已启动';
      ['#ordersTableWrap', '#productsTableWrap', '#warehousesTableWrap', '#logsTableWrap'].forEach(function (sel) {
        $(sel).innerHTML = emptyHtml('alert', '数据加载失败', msg);
      });
      SV.toast.error('数据加载失败', msg);
    });

    bindRealtime();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
