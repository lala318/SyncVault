/**
 * SyncVault 仓库作业大屏
 * ------------------------------------------------------------------
 * - 按仓库展示待处理 / 在途 / 今日已完成三列任务泳道
 * - 点击「确认发货 / 确认入库 / 确认签收」流转单据状态
 * - SignalR（或本地 Mock 总线）收到新任务时动态插入卡片并播放提示音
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

  var WH_KEY = 'syncvault_screen_wh';
  var SOUND_KEY = 'syncvault_screen_sound';
  var MAX_DONE = 12;
  var AUTO_REFRESH_MS = 30000;
  var URGENT_MINUTES = 30;

  var state = {
    warehouses: [],
    orders: [],
    warehouseId: null,
    soundOn: true,
    loading: false,
    dismissedAlertSig: '',
    lastAlertBarSig: null
  };

  var recentMutations = {};
  var autoTimer = null;

  /* ==================================================================
   * 基础查询
   * ================================================================== */

  function currentWarehouse() {
    for (var i = 0; i < state.warehouses.length; i++) {
      if (state.warehouses[i].id === state.warehouseId) return state.warehouses[i];
    }
    return null;
  }

  function findOrder(id) {
    for (var i = 0; i < state.orders.length; i++) {
      if (state.orders[i].id === Number(id)) return state.orders[i];
    }
    return null;
  }

  function involves(order, warehouseId) {
    return order.fromWarehouseId === warehouseId || order.toWarehouseId === warehouseId;
  }

  function typeMeta(type) {
    return SV.ORDER_TYPE[type] || { label: type, tone: 'neutral', icon: 'info' };
  }

  function typeLabel(type) {
    return typeMeta(type).label;
  }

  /**
   * 判断当前仓库对该单据可执行的操作
   * 返回 { kind: 'ship' | 'dispatch' | 'receive' | 'complete', targetStatus, label, cls, icon } 或 null
   *   ship=调拨发货(Pending→InTransit)  dispatch=出库确认(Pending→InTransit，之后确认签收转 Completed)
   *   complete=入库确认(Pending→Completed)  receive=调拨签收(InTransit→Completed)
   */
  function taskAction(order) {
    return taskActionFor(order, state.warehouseId);
  }

  // 判断指定仓库（不限于当前大屏所在仓）对该单据是否有可执行操作
  function taskActionFor(order, wid) {
    if (order.status === 'Pending') {
      if (order.orderType === 'Inbound') {
        if (order.toWarehouseId === wid) {
          return { kind: 'complete', targetStatus: 'Completed', label: '确认入库', cls: 'is-receive', icon: 'check' };
        }
        return null;
      }
      if (order.fromWarehouseId === wid) {
        if (order.orderType === 'Outbound') {
          // 出库单走两段式：Pending → InTransit（确认出库发货）→ Completed（确认签收）
          return { kind: 'dispatch', targetStatus: 'InTransit', label: '确认出库', cls: 'is-ship', icon: 'truck' };
        }
        return { kind: 'ship', targetStatus: 'InTransit', label: '确认发货', cls: 'is-ship', icon: 'truck' };
      }
      return null;
    }
    if (order.status === 'InTransit') {
      if (order.orderType === 'Transfer') {
        if (order.toWarehouseId === wid) {
          return { kind: 'receive', targetStatus: 'Completed', label: '确认签收', cls: 'is-receive', icon: 'checkCircle' };
        }
        return null;
      }
      if (order.orderType === 'Outbound') {
        if (order.fromWarehouseId === wid) {
          return { kind: 'receive', targetStatus: 'Completed', label: '确认签收', cls: 'is-receive', icon: 'checkCircle' };
        }
        return null;
      }
    }
    return null;
  }

  function waitReason(order) {
    var wid = state.warehouseId;
    if (order.status === 'Pending') {
      if (order.orderType === 'Transfer' && order.toWarehouseId === wid) {
        return '等待 ' + (order.fromWarehouseName || '发货仓') + ' 发货';
      }
      return '等待处理';
    }
    if (order.status === 'InTransit') {
      if (order.orderType === 'Transfer' && order.fromWarehouseId === wid) {
        return '运输在途 · 等待 ' + (order.toWarehouseName || '收货仓') + ' 签收';
      }
      if (order.orderType === 'Outbound') {
        return '出库在途 · 等待签收确认';
      }
      return '运输在途';
    }
    return '';
  }

  function minutesSince(value) {
    var d = value ? new Date(value) : null;
    if (!d || isNaN(d.getTime())) return 0;
    return Math.max(0, Math.floor((Date.now() - d.getTime()) / 60000));
  }

  /* ==================================================================
   * 卡片渲染
   * ================================================================== */

  function routeHtml(order) {
    var fromLabel, fromName, toLabel, toName, toExternal = false, fromExternal = false;
    if (order.orderType === 'Inbound') {
      fromLabel = '货物来源'; fromName = '外部供货'; fromExternal = true;
      toLabel = '收货仓库'; toName = order.toWarehouseName || '—';
    } else if (order.orderType === 'Outbound') {
      fromLabel = '发货仓库'; fromName = order.fromWarehouseName || '—';
      toLabel = '出库去向'; toName = '外部客户'; toExternal = true;
    } else {
      fromLabel = '发货仓库'; fromName = order.fromWarehouseName || '—';
      toLabel = '收货仓库'; toName = order.toWarehouseName || '—';
    }
    return '<div class="task-route">' +
      '<div class="route-node' + (fromExternal ? ' is-external' : '') + '"><small>' + fromLabel + '</small><b title="' + esc(fromName) + '">' + esc(fromName) + '</b></div>' +
      '<span class="route-arrow">' + icon('arrowRight') + '</span>' +
      '<div class="route-node is-dest' + (toExternal ? ' is-external' : '') + '"><small>' + toLabel + '</small><b title="' + esc(toName) + '">' + esc(toName) + '</b></div>' +
    '</div>';
  }

  function itemsHtml(order) {
    var items = order.items || [];
    if (!items.length) return '';
    var shown = items.slice(0, 3);
    var html = '<ul class="task-items">' + shown.map(function (it) {
      return '<li>' +
        '<span class="name" title="' + esc(it.productName || '') + '">' + esc(it.productName || ('商品 #' + it.productId)) + '</span>' +
        '<span class="qty">× ' + fmt.num(it.quantity) + '<small>' + esc(it.unit || '') + '</small></span>' +
      '</li>';
    }).join('') + '</ul>';
    if (items.length > shown.length) {
      html += '<div class="task-more">另有 ' + (items.length - shown.length) + ' 种商品，共 ' + items.length + ' 项明细</div>';
    }
    return html;
  }

  function timeHtml(order) {
    if (order.status === 'Completed') {
      return '<span class="task-time">' + icon('checkCircle') + '完成于 ' + esc(fmt.time(order.completedAt || order.updatedAt)) + '</span>';
    }
    if (order.status === 'InTransit') {
      return '<span class="task-time">' + icon('truck') + '发货于 ' + esc(fmt.time(order.shippedAt || order.updatedAt)) + '</span>';
    }
    var mins = minutesSince(order.createdAt);
    var urgent = mins >= URGENT_MINUTES;
    return '<span class="task-time' + (urgent ? ' is-urgent' : '') + '">' + icon(urgent ? 'alert' : 'clock') + esc(fmt.elapsed(order.createdAt)) + '</span>';
  }

  function footHtml(order) {
    var action = taskAction(order);
    if (action) {
      return '<button type="button" class="task-btn ' + action.cls + '" data-action="' + action.kind + '" data-id="' + order.id + '">' +
        icon(action.icon) + action.label + '</button>';
    }
    if (order.status === 'Completed') {
      return '<span class="task-done-text">' + icon('checkCircle') + '已完成</span>';
    }
    return '<span class="task-wait"><span class="dot"></span>' + esc(waitReason(order)) + '</span>';
  }

  function buildCardHtml(order) {
    return '<article class="task-card is-type-' + esc(order.orderType) + ' is-status-' + esc(order.status) + '" data-order-id="' + order.id + '">' +
      '<div class="task-card__top">' +
        '<span class="task-type">' + icon(typeMeta(order.orderType).icon) + esc(typeLabel(order.orderType)) + '单</span>' +
        '<span class="task-no" title="' + esc(order.orderNo) + '">' + esc(order.orderNo) + '</span>' +
      '</div>' +
      routeHtml(order) +
      itemsHtml(order) +
      '<div class="task-card__foot">' + timeHtml(order) + footHtml(order) + '</div>' +
    '</article>';
  }

  function emptyHtml(iconName, title, desc) {
    return '<div class="lane-empty">' +
      '<div class="lane-empty__icon">' + icon(iconName) + '</div>' +
      '<div class="lane-empty__title">' + esc(title) + '</div>' +
      (desc ? '<div class="lane-empty__desc">' + esc(desc) + '</div>' : '') +
    '</div>';
  }

  /* ==================================================================
   * 渲染
   * ================================================================== */

  function partition() {
    var wid = state.warehouseId;
    var list = state.orders.filter(function (o) { return involves(o, wid); });

    var pending = list.filter(function (o) { return o.status === 'Pending'; });
    pending.sort(function (a, b) {
      var ra = taskAction(a) ? 0 : 1;
      var rb = taskAction(b) ? 0 : 1;
      if (ra !== rb) return ra - rb; // 本仓可处理的排在前面
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(); // 等待最久的在前
    });

    var transit = list.filter(function (o) { return o.status === 'InTransit'; });
    transit.sort(function (a, b) {
      var ra = taskAction(a) ? 0 : 1;
      var rb = taskAction(b) ? 0 : 1;
      if (ra !== rb) return ra - rb;
      return new Date(b.shippedAt || b.updatedAt).getTime() - new Date(a.shippedAt || a.updatedAt).getTime();
    });

    var done = list.filter(function (o) {
      return o.status === 'Completed' && fmt.isToday(o.completedAt || o.updatedAt);
    });
    done.sort(function (a, b) {
      return new Date(b.completedAt || b.updatedAt).getTime() - new Date(a.completedAt || a.updatedAt).getTime();
    });

    return { pending: pending, transit: transit, done: done };
  }

  function render() {
    var parts = partition();

    $('#lanePending').innerHTML = parts.pending.length
      ? parts.pending.map(buildCardHtml).join('')
      : emptyHtml('inbox', '暂无待处理任务', '新任务下发后会实时出现在这里，并伴随提示音');

    $('#laneTransit').innerHTML = parts.transit.length
      ? parts.transit.map(buildCardHtml).join('')
      : emptyHtml('truck', '暂无在途任务', '确认发货后的单据会进入在途状态，等待签收');

    var doneShown = parts.done.slice(0, MAX_DONE);
    $('#laneDone').innerHTML = doneShown.length
      ? doneShown.map(buildCardHtml).join('')
      : emptyHtml('checkCircle', '今日暂无已完成任务', '完成发货、入库或签收后会显示在这里');

    $('#laneCountPending').textContent = parts.pending.length;
    $('#laneCountTransit').textContent = parts.transit.length;
    $('#laneCountDone').textContent = parts.done.length;

    var actionable = 0;
    parts.pending.concat(parts.transit).forEach(function (o) { if (taskAction(o)) actionable += 1; });
    $('#statPending').textContent = parts.pending.length;
    $('#statActionable').textContent = actionable;
    $('#statTransit').textContent = parts.transit.length;
    $('#statDone').textContent = parts.done.length;
    renderWhAlerts();
  }

  /* ==================================================================
   * 跨仓红点提醒：当其他仓库（如 B 仓）有待处理任务、而当前停在默认仓（如 C 仓）时提醒
   * ================================================================== */

  function otherWarehouseAlerts() {
    var alerts = [];
    state.warehouses.forEach(function (w) {
      if (w.id === state.warehouseId) return;
      var count = 0;
      state.orders.forEach(function (o) {
        // 跨仓红点仅提醒「待处理作业」与「调拨在途待本仓签收」，
        // 排除已发出的在途出库单（正等待外部客户签收，非仓内待办），避免红点误报常亮
        if (o.orderType === 'Outbound' && o.status === 'InTransit') return;
        if (taskActionFor(o, w.id)) count += 1;
      });
      if (count > 0) alerts.push({ warehouse: w, count: count });
    });
    alerts.sort(function (a, b) { return b.count - a.count || a.warehouse.id - b.warehouse.id; });
    return alerts;
  }

  function renderWhAlerts() {
    var alerts = otherWarehouseAlerts();
    var dot = $('#whSelectDot');
    var wrap = $('#screenWhWrap');
    var hasOther = alerts.length > 0;

    if (dot) {
      dot.hidden = !hasOther;
      dot.title = hasOther
        ? '其他仓库有待处理任务：' + alerts.map(function (a) { return a.warehouse.name + '（' + a.count + ' 单）'; }).join('、')
        : '';
    }
    if (wrap) wrap.classList.toggle('has-alert', hasOther);

    // 原生下拉选项无法内嵌 HTML 红点，用文字后缀标注各仓待处理数量
    $$('#screenWhSelect option').forEach(function (opt) {
      var wid = Number(opt.value);
      var w = null;
      for (var i = 0; i < state.warehouses.length; i++) {
        if (state.warehouses[i].id === wid) { w = state.warehouses[i]; break; }
      }
      if (!w) return;
      var hit = alerts.filter(function (a) { return a.warehouse.id === wid; })[0];
      var label = w.name + (hit ? '（待处理 ' + hit.count + ' 单）' : '');
      if (opt.textContent !== label) opt.textContent = label;
    });

    var bar = $('#whAlertBar');
    if (!bar) return;
    if (!hasOther) {
      bar.hidden = true;
      bar.innerHTML = '';
      state.lastAlertBarSig = null;
      return;
    }

    var sig = alerts.map(function (a) { return a.warehouse.id + ':' + a.count; }).join('|');
    if (sig === state.dismissedAlertSig) {
      bar.hidden = true;
      return;
    }

    // 仅在任务变化时重建提醒条 DOM，避免定时刷新打断悬停/点击
    if (state.lastAlertBarSig !== sig) {
      var html = '<span class="wh-alert-bar__dot"></span>' +
        '<span class="wh-alert-bar__label">其他仓库有货物/任务待处理，点击直达：</span>' +
        alerts.map(function (a) {
          return '<button type="button" class="wh-alert-chip" data-wh-id="' + a.warehouse.id + '" title="切换到 ' + esc(a.warehouse.name) + ' 作业大屏">' +
            '<span class="wh-alert-chip__dot"></span>' +
            '<span>' + esc(a.warehouse.name) + '</span>' +
            '<b>' + a.count + '</b><span>单</span>' +
            '<span class="wh-alert-chip__arrow">→</span>' +
          '</button>';
        }).join('') +
        '<button type="button" class="wh-alert-close" id="whAlertCloseBtn" title="暂时收起提醒（下拉框红点仍保留）" aria-label="暂时收起提醒">' + icon('x') + '</button>';
      bar.innerHTML = html;
      state.lastAlertBarSig = sig;
    }
    bar.hidden = false;
  }

  // 仅根据当前 DOM 刷新计数与统计（用于动态插入卡片后，不重排已有卡片）
  function refreshCountsFromDom() {
    var pending = $$('#lanePending .task-card').length;
    var transit = $$('#laneTransit .task-card').length;
    var done = $$('#laneDone .task-card').length;
    var actionable = $$('#lanePending [data-action], #laneTransit [data-action]').length;
    $('#laneCountPending').textContent = pending;
    $('#laneCountTransit').textContent = transit;
    $('#laneCountDone').textContent = done;
    $('#statPending').textContent = pending;
    $('#statActionable').textContent = actionable;
    $('#statTransit').textContent = transit;
    $('#statDone').textContent = done;
  }

  function highlightCard(orderId) {
    var card = document.querySelector('.task-card[data-order-id="' + orderId + '"]');
    if (!card) return;
    card.classList.add('is-updated');
    try { card.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) { /* ignore */ }
    setTimeout(function () { card.classList.remove('is-updated'); }, 1800);
  }

  function setLaneLoading() {
    ['#lanePending', '#laneTransit', '#laneDone'].forEach(function (sel) {
      $(sel).innerHTML = '<div class="lane-empty"><div class="lane-empty__icon">' + icon('refresh') + '</div><div class="lane-empty__title">正在加载任务…</div></div>';
    });
  }

  /* ==================================================================
   * 数据加载
   * ================================================================== */

  function reloadOrders(opts) {
    opts = opts || {};
    if (!state.warehouseId) return Promise.resolve();
    // 拉取全部仓库单据：泳道仅渲染当前仓，其余仓单据用于跨仓红点提醒
    return api.getOrders().then(function (orders) {
      state.orders = orders || [];
      render();
      if (opts.highlightId) highlightCard(opts.highlightId);
    });
  }

  function reloadWithLoading() {
    if (state.loading) return;
    state.loading = true;
    setLaneLoading();
    reloadOrders().catch(function (err) {
      var msg = (err && err.message) || '任务加载失败';
      $('#lanePending').innerHTML = emptyHtml('alert', '任务加载失败', msg);
      $('#laneTransit').innerHTML = emptyHtml('alert', '暂无数据', '');
      $('#laneDone').innerHTML = emptyHtml('alert', '暂无数据', '');
      SV.toast.error('任务加载失败', msg);
    }).then(function () { state.loading = false; });
  }

  /* ==================================================================
   * 任务操作（确认发货 / 入库 / 签收）
   * ================================================================== */

  // 记录本页发起的变更：仅忽略自己触发的同状态实时回声
  function markMutation(orderId, targetStatus) {
    recentMutations[orderId] = { target: targetStatus, at: Date.now() };
    setTimeout(function () { delete recentMutations[orderId]; }, 3500);
  }

  function itemsText(order) {
    return (order.items || []).map(function (it) {
      return esc(it.productName || ('商品 #' + it.productId)) + ' × <b>' + fmt.num(it.quantity) + '</b> ' + esc(it.unit || '');
    }).join('<br>');
  }

  function buildConfirmOpts(action, order) {
    var summaryRows = [
      ['单据编号', '<span class="sv-mono">' + esc(order.orderNo) + '</span>'],
      ['单据类型', esc(typeLabel(order.orderType)) + '单'],
      ['流转仓库', esc(order.fromWarehouseName || '外部') + ' → ' + esc(order.toWarehouseName || '外部')],
      ['商品明细', itemsText(order)]
    ];
    var summary = '<div class="confirm-summary">' + summaryRows.map(function (r) {
      return '<div class="confirm-summary__row"><span>' + r[0] + '</span><b>' + r[1] + '</b></div>';
    }).join('') + '</div>';

    if (action.kind === 'ship') {
      return {
        title: '确认发货',
        subtitle: order.orderNo + ' · ' + typeLabel(order.orderType) + '单',
        icon: 'truck',
        tone: 'primary',
        dark: true,
        confirmText: '确认发货',
        loadingText: '正在发货…',
        html: summary + '<div class="confirm-note">' + icon('alert') +
          '<span>确认发货后「' + esc(order.fromWarehouseName || '发货仓') + '」的库存随之核销，货物转入在途。' +
          (order.orderType === 'Transfer' ? '收货仓签收后完成入库。' : '') + '</span></div>'
      };
    }
    if (action.kind === 'dispatch') {
      return {
        title: '确认出库',
        subtitle: order.orderNo + ' · 出库单',
        icon: 'truck',
        tone: 'primary',
        dark: true,
        confirmText: '确认出库',
        loadingText: '正在出库…',
        html: summary + '<div class="confirm-note">' + icon('alert') +
          '<span>确认出库后将扣减「' + esc(order.fromWarehouseName || '发货仓') + '」的锁定库存并转入<strong>在途任务</strong>；客户签收后点击「确认签收」完成单据。</span></div>'
      };
    }
    if (action.kind === 'complete') {
      return {
        title: '确认入库',
        subtitle: order.orderNo + ' · 入库单',
        icon: 'checkCircle',
        tone: 'success',
        dark: true,
        confirmText: '确认入库',
        loadingText: '正在入库…',
        html: summary + '<div class="confirm-note is-info">' + icon('info') +
          '<span>确认后商品数量将计入「' + esc(order.toWarehouseName || '收货仓') + '」的可用库存，并生成入库流水。</span></div>'
      };
    }
    var isTransfer = order.orderType === 'Transfer';
    return {
      title: '确认签收',
      subtitle: order.orderNo + ' · ' + (isTransfer ? '调拨单' : '出库单'),
      icon: 'checkCircle',
      tone: 'success',
      dark: true,
      confirmText: '确认签收',
      loadingText: '正在签收…',
      html: summary + '<div class="confirm-note is-info">' + icon('info') +
        '<span>' + (isTransfer
          ? '发货仓锁定库存已在发货时核销；签收后将把商品数量计入「' + esc(order.toWarehouseName || '收货仓') + '」的可用库存。'
          : '库存已在出库时核销；确认签收仅标记单据完成，不再变动仓库库存。') + '</span></div>'
    };
  }

  function handleAction(kind, orderId) {
    var order = findOrder(orderId);
    if (!order) return;
    var action = taskAction(order);
    if (!action || action.kind !== kind) return;

    var opts = buildConfirmOpts(action, order);
    opts.onConfirm = function () {
      markMutation(order.id, action.targetStatus);
      return api.updateOrderStatus(order.id, action.targetStatus, OPERATOR.id).then(function () {
        var doneTitle = action.kind === 'ship' ? '发货成功' : (action.kind === 'dispatch' ? '已出库，转入在途' : (action.kind === 'complete' ? '入库成功' : '签收成功'));
        SV.toast.success(doneTitle, order.orderNo + ' 已更新为「' + ((SV.ORDER_STATUS[action.targetStatus] || {}).label || '') + '」');
        return reloadOrders({ highlightId: order.id });
      }, function (err) {
        reloadOrders().catch(function () { /* ignore */ });
        throw err;
      });
    };
    SV.confirm(opts);
  }

  /* ==================================================================
   * 提示音
   * ================================================================== */

  function audioEl() {
    return document.getElementById('notifyAudio');
  }

  function showSoundHint() {
    var hint = $('#soundHint');
    if (hint) hint.hidden = false;
  }

  function hideSoundHint() {
    var hint = $('#soundHint');
    if (hint) hint.hidden = true;
  }

  function updateSoundBtn() {
    var btn = $('#soundBtn');
    if (!btn) return;
    btn.classList.toggle('is-muted', !state.soundOn);
    btn.setAttribute('aria-pressed', state.soundOn ? 'true' : 'false');
    btn.setAttribute('title', state.soundOn ? '提示音已开启（点击静音）' : '提示音已静音（点击开启）');
    btn.innerHTML = icon(state.soundOn ? 'volume' : 'volumeX');
  }

  function initSound() {
    try { state.soundOn = localStorage.getItem(SOUND_KEY) !== '0'; } catch (e) { state.soundOn = true; }
    updateSoundBtn();
    var audio = audioEl();
    if (audio) { try { audio.load(); } catch (e) { /* ignore */ } }

    // 首次用户交互时以静音方式解锁音频播放权限
    var unlock = function () {
      var el = audioEl();
      if (!el) return;
      try {
        el.muted = true;
        var p = el.play();
        if (p && p.then) {
          p.then(function () {
            el.pause();
            el.currentTime = 0;
            el.muted = false;
            hideSoundHint();
          }).catch(function () {
            el.muted = false;
          });
        } else {
          el.pause();
          el.currentTime = 0;
          el.muted = false;
          hideSoundHint();
        }
      } catch (e) {
        el.muted = false;
      }
    };
    document.addEventListener('pointerdown', unlock, { once: true });
    document.addEventListener('keydown', unlock, { once: true });
  }

  function playNotify() {
    if (!state.soundOn) return;
    var el = audioEl();
    if (!el) return;
    try {
      el.muted = false;
      el.currentTime = 0;
      var p = el.play();
      if (p && p.catch) {
        p.catch(function () { showSoundHint(); });
      }
    } catch (e) {
      showSoundHint();
    }
  }

  /* ==================================================================
   * 实时推送
   * ================================================================== */

  function handleNewOrder(order) {
    if (!order || order.id == null) return;

    // 其他仓库的新任务：不在本仓泳道插卡，但立即点亮红点提醒
    if (!involves(order, state.warehouseId)) {
      if (!findOrder(order.id)) {
        state.orders.unshift(order);
        renderWhAlerts();
        var targetWh = order.orderType === 'Inbound' ? order.toWarehouseName : order.fromWarehouseName;
        SV.toast.info('其他仓库有新任务', (targetWh || '其他仓') + ' · ' + order.orderNo + ' 待处理', { duration: 4200 });
      }
      return;
    }

    // 已渲染或已在内存中则跳过，避免重复插入
    if (document.querySelector('.task-card[data-order-id="' + order.id + '"]')) return;
    if (findOrder(order.id)) {
      reloadOrders().catch(function () { /* ignore */ });
      return;
    }

    state.orders.unshift(order);

    if (order.status !== 'Pending') {
      render();
      highlightCard(order.id);
      return;
    }

    var laneBody = $('#lanePending');
    var empty = laneBody.querySelector('.lane-empty');
    if (empty) empty.parentNode.removeChild(empty);

    var tmp = document.createElement('div');
    tmp.innerHTML = buildCardHtml(order);
    var card = tmp.firstElementChild;
    if (!card) return;
    card.classList.add('is-new');
    laneBody.insertBefore(card, laneBody.firstChild);

    var lane = document.querySelector('.lane--pending');
    if (lane) {
      lane.classList.remove('is-flash');
      void lane.offsetWidth;
      lane.classList.add('is-flash');
    }

    refreshCountsFromDom();

    // 播放新任务提示音 + 顶部提示
    playNotify();
    var routeText = order.orderType === 'Inbound'
      ? '→ ' + (order.toWarehouseName || '')
      : order.orderType === 'Outbound'
        ? (order.fromWarehouseName || '') + ' → 外部'
        : (order.fromWarehouseName || '') + ' → ' + (order.toWarehouseName || '');
    SV.toast.success('新任务到达', order.orderNo + ' · ' + typeLabel(order.orderType) + '单 · ' + routeText, { duration: 5200 });

    setTimeout(function () { card.classList.remove('is-new'); }, 4200);
  }

  var recentStatusEvents = {};

  function handleStatusChanged(orderId, newStatus) {
    var pendingMutation = recentMutations[orderId];
    if (pendingMutation && pendingMutation.target === newStatus) return;

    // 订阅全仓分组后，调拨单涉及两仓会收到两次同事件，短时去重避免重复弹窗与双倍请求
    var dedupKey = orderId + ':' + newStatus;
    var now = Date.now();
    if (recentStatusEvents[dedupKey] && (now - recentStatusEvents[dedupKey]) < 1500) return;
    recentStatusEvents[dedupKey] = now;
    setTimeout(function () { delete recentStatusEvents[dedupKey]; }, 2000);

    var order = findOrder(orderId);
    if (order && involves(order, state.warehouseId)) {
      var label = (SV.ORDER_STATUS[newStatus] || {}).label || newStatus;
      SV.toast.info('任务状态更新', order.orderNo + ' 已流转为「' + label + '」');
    }
    reloadOrders({ highlightId: order && involves(order, state.warehouseId) ? orderId : null }).catch(function () { /* ignore */ });
  }

  function joinAllWarehouseGroups() {
    if (!SV.Realtime || !SV.Realtime.joinWarehouseGroup) return Promise.resolve();
    return Promise.all(state.warehouses.map(function (w) {
      return SV.Realtime.joinWarehouseGroup(w.id).catch(function () { /* 单仓加入失败忽略 */ });
    }));
  }

  function bindRealtime() {
    var rt = SV.Realtime;
    if (!rt) return;
    rt.on('ReceiveNewOrder', handleNewOrder);
    rt.on('ReceiveOrderStatusChanged', handleStatusChanged);
    rt.start().then(function () {
      // 订阅所有仓库分组，其他仓新单/状态变更也能实时刷新红点提醒
      return joinAllWarehouseGroups();
    }).catch(function (err) {
      console.warn('[SyncVault] 实时通道启动失败：', err);
    });
  }

  /* ==================================================================
   * 时钟 / 全屏 / 仓库切换
   * ================================================================== */

  function pad2(n) { return String(n).padStart(2, '0'); }

  function updateClock() {
    var now = new Date();
    var weeks = ['日', '一', '二', '三', '四', '五', '六'];
    $('#clockTime').textContent = pad2(now.getHours()) + ':' + pad2(now.getMinutes()) + ':' + pad2(now.getSeconds());
    $('#clockDate').textContent = now.getFullYear() + '年' + (now.getMonth() + 1) + '月' + now.getDate() + '日 星期' + weeks[now.getDay()];
  }

  function updateFullscreenBtn() {
    var btn = $('#fullscreenBtn');
    if (!btn) return;
    var isFull = !!document.fullscreenElement;
    btn.innerHTML = icon(isFull ? 'minimize' : 'maximize');
    btn.setAttribute('title', isFull ? '退出全屏' : '全屏显示');
    btn.setAttribute('aria-label', isFull ? '退出全屏' : '全屏显示');
  }

  function toggleFullscreen() {
    try {
      if (!document.fullscreenElement) {
        var req = document.documentElement.requestFullscreen && document.documentElement.requestFullscreen();
        if (req && req.catch) req.catch(function () { SV.toast.warning('无法进入全屏', '当前浏览器或环境不允许全屏显示'); });
      } else if (document.exitFullscreen) {
        document.exitFullscreen();
      }
    } catch (e) {
      SV.toast.warning('无法切换全屏', '当前浏览器不支持全屏显示');
    }
  }

  function initWarehouseSelect() {
    var sel = $('#screenWhSelect');
    sel.innerHTML = state.warehouses.map(function (w) {
      return '<option value="' + w.id + '">' + esc(w.name) + '</option>';
    }).join('');

    var wanted = null;
    try {
      var q = new URLSearchParams(window.location.search);
      var qid = Number(q.get('warehouseId'));
      if (qid) wanted = qid;
    } catch (e) { /* ignore */ }
    if (!wanted) {
      try {
        var saved = Number(localStorage.getItem(WH_KEY));
        if (saved) wanted = saved;
      } catch (e) { /* ignore */ }
    }
    if (!wanted || !state.warehouses.some(function (w) { return w.id === wanted; })) {
      wanted = state.warehouses.length ? state.warehouses[0].id : null;
    }
    state.warehouseId = wanted;
    if (wanted != null) sel.value = String(wanted);
    updateDocTitle();
  }

  function updateDocTitle() {
    var wh = currentWarehouse();
    document.title = '仓库作业大屏' + (wh ? ' · ' + wh.name : '') + ' · SyncVault';
  }

  function switchWarehouse(id) {
    var wid = Number(id);
    if (!wid || wid === state.warehouseId) return;
    state.warehouseId = wid;
    try { localStorage.setItem(WH_KEY, String(wid)); } catch (e) { /* ignore */ }
    var sel = $('#screenWhSelect');
    if (sel && sel.value !== String(wid)) sel.value = String(wid);
    state.dismissedAlertSig = '';
    renderWhAlerts();
    updateDocTitle();
    if (SV.Realtime && SV.Realtime.joinWarehouseGroup) {
      SV.Realtime.joinWarehouseGroup(wid).catch(function () { /* ignore */ });
    }
    reloadWithLoading();
    var wh = currentWarehouse();
    if (wh) SV.toast.info('已切换仓库', '当前作业大屏：' + wh.name);
  }

  /* ==================================================================
   * 事件绑定与初始化
   * ================================================================== */

  function bindEvents() {
    $('#screenWhSelect').addEventListener('change', function () { switchWarehouse(this.value); });

    // 跨仓红点提醒条：点击仓库胶囊切换大屏仓库，点击 × 暂时收起提醒
    $('#whAlertBar').addEventListener('click', function (e) {
      var closeBtn = e.target.closest('.wh-alert-close');
      if (closeBtn) {
        state.dismissedAlertSig = otherWarehouseAlerts().map(function (a) {
          return a.warehouse.id + ':' + a.count;
        }).join('|');
        $('#whAlertBar').hidden = true;
        return;
      }
      var chip = e.target.closest('.wh-alert-chip');
      if (chip) switchWarehouse(chip.getAttribute('data-wh-id'));
    });

    // 泳道按钮事件委托
    ['#lanePending', '#laneTransit'].forEach(function (sel) {
      $(sel).addEventListener('click', function (e) {
        var btn = e.target.closest('[data-action]');
        if (!btn) return;
        handleAction(btn.getAttribute('data-action'), btn.getAttribute('data-id'));
      });
    });

    // 提示音开关
    $('#soundBtn').addEventListener('click', function () {
      state.soundOn = !state.soundOn;
      try { localStorage.setItem(SOUND_KEY, state.soundOn ? '1' : '0'); } catch (e) { /* ignore */ }
      updateSoundBtn();
      if (state.soundOn) {
        playNotify();
        SV.toast.info('提示音已开启', '新任务到达时将播放提示音', { duration: 2400 });
      } else {
        SV.toast.info('提示音已静音', '新任务到达时不再播放提示音', { duration: 2400 });
      }
    });
    $('#soundHintClose').addEventListener('click', function () { hideSoundHint(); });

    // 全屏
    $('#fullscreenBtn').addEventListener('click', toggleFullscreen);
    document.addEventListener('fullscreenchange', updateFullscreenBtn);

    // 手动刷新
    $('#btnScreenRefresh').addEventListener('click', function () {
      var btn = this;
      if (btn.disabled) return;
      btn.disabled = true;
      btn.classList.add('is-spinning');
      reloadOrders().then(function () {
        SV.toast.success('任务已刷新', '已同步最新的任务状态');
      }).catch(function (err) {
        SV.toast.error('刷新失败', (err && err.message) || '请稍后重试');
      }).then(function () {
        btn.disabled = false;
        btn.classList.remove('is-spinning');
      });
    });

    // 回到页面时刷新一次
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && state.warehouseId) reloadOrders().catch(function () { /* ignore */ });
    });
  }

  function startAutoRefresh() {
    if (autoTimer) clearInterval(autoTimer);
    autoTimer = setInterval(function () {
      if (document.hidden || !state.warehouseId) return;
      reloadOrders().catch(function () { /* 静默刷新失败忽略 */ });
    }, AUTO_REFRESH_MS);
  }

  function init() {
    SV.initTopbar();
    initSound();
    updateClock();
    setInterval(updateClock, 1000);
    updateFullscreenBtn();
    bindEvents();

    setLaneLoading();
    api.getWarehouses().then(function (whs) {
      state.warehouses = whs || [];
      if (!state.warehouses.length) {
        $('#lanePending').innerHTML = emptyHtml('warehouse', '暂无仓库数据', '请先初始化后端仓库数据后刷新页面');
        return null;
      }
      initWarehouseSelect();
      bindRealtime();
      return reloadOrders().then(function () {
        if (SV.Realtime && SV.Realtime.joinWarehouseGroup && state.warehouseId) {
          return SV.Realtime.joinWarehouseGroup(state.warehouseId).catch(function () { /* 分组订阅失败不影响已加载泳道 */ });
        }
      });
    }).catch(function (err) {
      var msg = (err && err.message) || '数据加载失败，请确认后端服务已启动';
      $('#lanePending').innerHTML = emptyHtml('alert', '数据加载失败', msg);
      $('#laneTransit').innerHTML = emptyHtml('alert', '暂无数据', '');
      $('#laneDone').innerHTML = emptyHtml('alert', '暂无数据', '');
      SV.toast.error('数据加载失败', msg);
    }).then(function () {
      startAutoRefresh();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
