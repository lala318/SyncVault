/**
 * SyncVault 实时推送统一封装（SignalR）
 * ------------------------------------------------------------------
 * 契约（docs/API.md）：
 *   连接地址：http://localhost:5000/hubs/inventory
 *   前端调用：JoinWarehouseGroup(warehouseId)
 *             JoinManagerGroup()（补充约定：管理后台/看板接收低库存告警）
 *   后端推送：ReceiveNewOrder(orderDto)
 *             ReceiveOrderStatusChanged(orderId, newStatus)
 *             ReceiveLowStockAlert(alertDto)
 *
 * 演示模式下（未检测到后端）自动改用浏览器本地事件总线模拟推送，
 * 多标签页之间通过 BroadcastChannel / storage 事件同步，页面代码无需区分。
 */
(function () {
  'use strict';

  var SV = (window.SV = window.SV || {});
  var cfg = window.SV_CONFIG || {};
  var MOCK_EVENT_KEY = 'syncvault_mock_event';

  var handlers = {};        // event -> [handler]
  var hubBound = {};        // 已绑定到 HubConnection 的事件
  var adapter = null;       // 'hub' | 'mock'
  var connection = null;
  var state = 'idle';
  var startPromise = null;
  var stateListeners = [];
  var joinedGroups = {};
  var managerJoined = false; // 是否已加入管理组（接收 ReceiveLowStockAlert）
  var mockStarted = false;
  var mockChannel = null;
  var mockSeen = {};
  var mockSeenQueue = [];

  var STATE_LABEL = {
    idle: '连接中…',
    connecting: '连接中…',
    connected: '实时已连接',
    mock: '演示模式 · Mock',
    reconnecting: '重连中…',
    disconnected: '实时未连接'
  };

  var STATE_TITLE = {
    idle: '正在初始化实时通道',
    connecting: '正在连接 SignalR 实时推送服务',
    connected: 'SignalR 实时推送已连接',
    mock: '未检测到后端服务，当前使用浏览器本地演示数据（Mock），多标签页之间仍可实时联动',
    reconnecting: '与实时服务的连接中断，正在自动重连…',
    disconnected: '实时推送未连接，请检查后端服务或刷新页面重试'
  };

  /* ----------------------------- 状态管理 ----------------------------- */

  function setState(next) {
    state = next;
    var label = STATE_LABEL[next] || next;
    var title = STATE_TITLE[next] || '';
    stateListeners.slice().forEach(function (fn) {
      try { fn(next, label, title); } catch (e) { /* ignore */ }
    });
  }

  function onState(fn) {
    stateListeners.push(fn);
    try { fn(state, STATE_LABEL[state] || state, STATE_TITLE[state] || ''); } catch (e) { /* ignore */ }
    return function () {
      stateListeners = stateListeners.filter(function (f) { return f !== fn; });
    };
  }

  /* ----------------------------- 事件分发 ----------------------------- */

  function dispatch(event, args) {
    var list = handlers[event];
    if (!list || !list.length) return;
    list.slice().forEach(function (fn) {
      try {
        fn.apply(null, args || []);
      } catch (err) {
        console.error('[SyncVault] 实时事件处理异常：' + event, err);
      }
    });
  }

  function on(event, fn) {
    if (typeof fn !== 'function') return;
    (handlers[event] = handlers[event] || []).push(fn);
    if (adapter === 'hub' && connection && !hubBound[event]) bindHubEvent(event);
  }

  function off(event, fn) {
    if (!handlers[event]) return;
    handlers[event] = handlers[event].filter(function (f) { return f !== fn; });
  }

  function bindHubEvent(event) {
    if (!connection || hubBound[event]) return;
    hubBound[event] = true;
    connection.on(event, function () {
      var args = Array.prototype.slice.call(arguments);
      // 后端推送的单据 DTO 与 REST 返回一致，补齐前端展示字段
      if (event === 'ReceiveNewOrder' && SV.api && SV.api.normalizeOrder) {
        args[0] = SV.api.normalizeOrder(args[0]);
      }
      dispatch(event, args);
    });
  }

  /* ----------------------------- Mock 适配器 ----------------------------- */

  function deliverMock(msg) {
    if (!msg || !msg.event) return;
    var key = msg.id || (msg.event + ':' + msg.at);
    if (mockSeen[key]) return;
    mockSeen[key] = true;
    mockSeenQueue.push(key);
    if (mockSeenQueue.length > 300) {
      delete mockSeen[mockSeenQueue.shift()];
    }
    // 按仓库分组过滤（无 warehouseIds 的事件为全局广播，例如低库存预警）
    var whs = msg.warehouseIds;
    if (whs && whs.length) {
      var hit = whs.some(function (id) { return !!joinedGroups[Number(id)]; });
      if (!hit) return;
    }
    dispatch(msg.event, msg.args || []);
  }

  function onMockStorage(e) {
    if (e.key !== MOCK_EVENT_KEY || !e.newValue) return;
    try { deliverMock(JSON.parse(e.newValue)); } catch (err) { /* ignore */ }
  }

  function onMockLocal(e) {
    deliverMock(e.detail);
  }

  function onMockChannel(e) {
    deliverMock(e.data);
  }

  function startMock() {
    if (mockStarted) return;
    mockStarted = true;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        mockChannel = new BroadcastChannel('syncvault-mock-bus');
        mockChannel.addEventListener('message', onMockChannel);
      }
    } catch (e) { mockChannel = null; }
    window.addEventListener('storage', onMockStorage);
    window.addEventListener('sv:mock-event', onMockLocal);
  }

  /* ----------------------------- SignalR 适配器 ----------------------------- */

  function startHub() {
    if (!window.signalR) {
      return Promise.reject(new Error('SignalR 客户端脚本未加载（vendor/signalr/signalr.min.js）'));
    }
    connection = new window.signalR.HubConnectionBuilder()
      .withUrl(cfg.hubUrl || 'http://localhost:5000/hubs/inventory', {
        accessTokenFactory: function () {
          return (window.SV && SV.auth && SV.auth.getToken()) || '';
        }
      })
      .withAutomaticReconnect([0, 2000, 5000, 10000, 30000])
      .configureLogging(window.signalR.LogLevel ? window.signalR.LogLevel.Warning : 3)
      .build();

    connection.onreconnecting(function () { setState('reconnecting'); });
    connection.onreconnected(function () {
      setState('connected');
      Object.keys(joinedGroups).forEach(function (id) {
        connection.invoke('JoinWarehouseGroup', Number(id)).catch(function (err) {
          console.warn('[SyncVault] 重连后重新加入仓库分组失败：', err);
        });
      });
      if (managerJoined) {
        connection.invoke('JoinManagerGroup').catch(function (err) {
          console.warn('[SyncVault] 重连后重新加入管理组失败：', err);
        });
      }
    });
    connection.onclose(function () { setState('disconnected'); });

    return connection.start().then(function () {
      Object.keys(handlers).forEach(function (name) { bindHubEvent(name); });
      // 连接建立前已登记的仓库分组，在此补发一次加入请求
      Object.keys(joinedGroups).forEach(function (id) {
        connection.invoke('JoinWarehouseGroup', Number(id)).catch(function (err) {
          console.warn('[SyncVault] 加入仓库分组失败：', err);
        });
      });
      if (managerJoined) {
        connection.invoke('JoinManagerGroup').catch(function (err) {
          console.warn('[SyncVault] 加入管理组失败：', err);
        });
      }
      setState('connected');
    });
  }

  /* ----------------------------- 对外 API ----------------------------- */

  function start() {
    if (startPromise) return startPromise;
    startPromise = (function () {
      setState('connecting');
      return SV.api.ensureMode().catch(function () { return 'mock'; }).then(function (mode) {
        if (mode === 'mock') {
          adapter = 'mock';
          startMock();
          setState('mock');
          return 'mock';
        }
        adapter = 'hub';
        return startHub().then(function () { return 'hub'; }).catch(function (err) {
          setState('disconnected');
          startPromise = null;
          throw err;
        });
      });
    })();
    return startPromise;
  }

  function joinWarehouseGroup(warehouseId) {
    var id = Number(warehouseId);
    if (!id) return Promise.resolve();
    joinedGroups[id] = true;
    if (adapter === 'hub' && connection) {
      var connectedState = (window.signalR.HubConnectionState && window.signalR.HubConnectionState.Connected) || 'Connected';
      // 仅在连接已就绪时立即调用；连接中/重连中由 start/onreconnected 按 joinedGroups 自动补加
      if (connection.state !== connectedState) return Promise.resolve();
      return connection.invoke('JoinWarehouseGroup', id).catch(function (err) {
        console.warn('[SyncVault] 加入仓库分组失败：', err);
        throw err;
      });
    }
    return Promise.resolve();
  }

  // 管理后台 / 看板调用：加入管理组后才能收到 ReceiveLowStockAlert（见 docs/API.md 第三节）
  function joinManagerGroup() {
    managerJoined = true;
    if (adapter === 'hub' && connection) {
      return connection.invoke('JoinManagerGroup').catch(function (err) {
        console.warn('[SyncVault] 加入管理组失败：', err);
        throw err;
      });
    }
    return Promise.resolve();
  }

  function stop() {
    if (adapter === 'hub' && connection) {
      return connection.stop().then(function () { connection = null; adapter = null; startPromise = null; setState('idle'); });
    }
    if (mockStarted) {
      mockStarted = false;
      try { if (mockChannel) mockChannel.close(); } catch (e) { /* ignore */ }
      mockChannel = null;
      window.removeEventListener('storage', onMockStorage);
      window.removeEventListener('sv:mock-event', onMockLocal);
    }
    adapter = null;
    startPromise = null;
    setState('idle');
    return Promise.resolve();
  }

  SV.Realtime = {
    start: start,
    stop: stop,
    on: on,
    off: off,
    onState: onState,
    joinWarehouseGroup: joinWarehouseGroup,
    joinManagerGroup: joinManagerGroup,
    getState: function () { return state; },
    getAdapter: function () { return adapter; }
  };
})();
