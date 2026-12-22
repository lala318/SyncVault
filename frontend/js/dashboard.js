/**
 * SyncVault 库存监控看板
 * ------------------------------------------------------------------
 * - KPI 指标卡：库存总量 / 可用库存 / 在途锁定 / 低库存预警
 * - CSS Grid 仓库库存水位条（绿 / 黄 / 红三档状态）
 * - ECharts：各仓库存概览、各仓可用库存占比、商品库存 TOP 8
 * - 低库存预警清单 + SignalR 实时刷新
 */
(function () {
  'use strict';

  var SV = window.SV;
  var api = SV.api;
  var esc = SV.esc;
  var fmt = SV.fmt;
  var icon = SV.icon;
  var $ = SV.$;

  var GREEN_RATIO = 0.7;   // 水位 >= 70% 充足
  var YELLOW_RATIO = 0.4;  // 水位 >= 40% 关注，否则告急
  var TARGET_MULTIPLIER = 3; // 目标库存 = 安全库存 × 3
  var AUTO_REFRESH_MS = 30000;

  var PALETTE = ['#4f8cff', '#38bdf8', '#a78bfa', '#34d399', '#fbbf24', '#fb7185', '#2dd4bf', '#f472b6'];
  var BRAND_BAR = function () {
    return new window.echarts.graphic.LinearGradient(0, 0, 0, 1, [
      { offset: 0, color: '#7aa8ff' },
      { offset: 1, color: '#4f8cff' }
    ]);
  };

  var state = {
    warehouses: [],
    products: [],
    inventories: [],
    loaded: false,
    loading: false,
    charts: {},
    chartsReady: false
  };

  /* ==================================================================
   * 数据辅助
   * ================================================================== */

  function productOf(id) {
    for (var i = 0; i < state.products.length; i++) {
      if (state.products[i].id === Number(id)) return state.products[i];
    }
    return null;
  }

  function safetyOf(row) {
    if (row.safetyStock != null && row.safetyStock !== '') return Number(row.safetyStock) || 0;
    var p = productOf(row.productId);
    return p ? Number(p.safetyStock) || 0 : 0;
  }

  function isWarnRow(row) {
    if (row.isWarning != null) return !!row.isWarning;
    return (Number(row.availableQty) || 0) < safetyOf(row);
  }

  function unitOf(row) {
    if (row.unit) return row.unit;
    var p = productOf(row.productId);
    return p ? (p.unit || '') : '';
  }

  function warehouseStats() {
    return state.warehouses.map(function (w) {
      var rows = state.inventories.filter(function (r) { return r.warehouseId === w.id; });
      var available = 0, locked = 0, autoTarget = 0, warn = 0;
      rows.forEach(function (r) {
        available += Number(r.availableQty) || 0;
        locked += Number(r.lockedQty) || 0;
        autoTarget += safetyOf(r) * TARGET_MULTIPLIER;
        if (isWarnRow(r)) warn += 1;
      });
      var customTarget = w.targetStock != null && Number(w.targetStock) > 0 ? Number(w.targetStock) : null;
      var target = customTarget != null ? customTarget : autoTarget;
      var ratio = target > 0 ? available / target : (available > 0 ? 1 : 0);
      var level = ratio >= GREEN_RATIO ? 'green' : (ratio >= YELLOW_RATIO ? 'yellow' : 'red');
      return {
        warehouse: w,
        rows: rows,
        available: available,
        locked: locked,
        target: target,
        isCustomTarget: customTarget != null,
        warn: warn,
        ratio: ratio,
        level: level
      };
    });
  }

  function levelMeta(level) {
    if (level === 'green') return { label: '充足', hint: '库存水位健康' };
    if (level === 'yellow') return { label: '关注', hint: '水位偏低，建议关注' };
    return { label: '告急', hint: '水位严重不足，请尽快补货' };
  }

  /* ==================================================================
   * KPI
   * ================================================================== */

  function renderKpis() {
    var totalAvailable = 0, totalLocked = 0;
    state.inventories.forEach(function (r) {
      totalAvailable += Number(r.availableQty) || 0;
      totalLocked += Number(r.lockedQty) || 0;
    });
    var total = totalAvailable + totalLocked;

    var warnRows = state.inventories.filter(isWarnRow);
    var warnProducts = {};
    warnRows.forEach(function (r) { warnProducts[r.productId] = true; });
    var warnProductCount = Object.keys(warnProducts).length;

    SV.animateNumber($('#kpiTotal'), total);
    SV.animateNumber($('#kpiAvailable'), totalAvailable);
    SV.animateNumber($('#kpiLocked'), totalLocked);
    SV.animateNumber($('#kpiWarn'), warnRows.length);

    var availPct = total > 0 ? Math.round((totalAvailable / total) * 100) : 0;
    var lockPct = total > 0 ? Math.round((totalLocked / total) * 100) : 0;

    $('#kpiTotalSub').textContent = '可用 ' + fmt.num(totalAvailable) + ' · 锁定 ' + fmt.num(totalLocked);
    $('#kpiAvailableSub').textContent = total > 0 ? '占库存总量 ' + availPct + '%，可立即发货' : '可立即发货的库存';
    $('#kpiLockedSub').textContent = total > 0 ? '占库存总量 ' + lockPct + '%，待签收核销' : '已发货、待签收核销';
    $('#kpiWarnSub').textContent = warnRows.length
      ? '涉及 ' + warnProductCount + ' 个商品，点击下方清单查看明细'
      : '全部仓库商品库存充足';
    $('#kpiWarnCard').classList.toggle('is-danger', warnRows.length > 0);
  }

  /* ==================================================================
   * 仓库库存水位（CSS Grid）
   * ================================================================== */

  function renderLevels() {
    var grid = $('#levelGrid');
    if (!state.warehouses.length) {
      grid.innerHTML = '<div class="sv-empty" style="grid-column:1/-1;">' +
        '<div class="sv-empty__icon">' + icon('warehouse') + '</div>' +
        '<div class="sv-empty__title">暂无仓库数据</div>' +
        '<div class="sv-empty__desc">请先确认后端仓库与库存数据已初始化</div>' +
        '</div>';
      return;
    }

    var stats = warehouseStats();
    grid.innerHTML = stats.map(function (s) {
      var w = s.warehouse;
      var meta = levelMeta(s.level);
      var pct = Math.round(s.ratio * 100);
      var barWidth = Math.max(2, Math.min(100, s.ratio * 100));
      var tickYellow = Math.round(YELLOW_RATIO * 100);
      var tickGreen = Math.round(GREEN_RATIO * 100);
      return '<article class="level-card is-' + s.level + '" title="' + esc(w.name + ' · ' + meta.hint) + '">' +
        '<div class="level-card__head">' +
          '<span class="level-card__icon">' + icon('warehouse') + '</span>' +
          '<div class="level-card__title">' +
            '<strong>' + esc(w.name) + '</strong>' +
            '<small>' + esc(w.code || ('WH-' + w.id)) + ' · 负责人 ' + esc(w.manager || '—') + '</small>' +
          '</div>' +
          '<span class="level-badge"><span class="dot"></span>' + meta.label + '</span>' +
        '</div>' +
        '<div class="level-main">' +
          '<div class="level-pct"><span>' + pct + '</span><small>%</small></div>' +
          '<div class="level-bar-wrap">' +
            '<div class="level-bar" role="img" aria-label="' + esc(w.name) + ' 库存水位 ' + pct + '%，' + meta.label + '">' +
              '<span class="level-bar__fill" style="width:' + barWidth.toFixed(1) + '%;"></span>' +
              '<span class="level-bar__tick" style="left:' + tickYellow + '%;"></span>' +
              '<span class="level-bar__tick" style="left:' + tickGreen + '%;"></span>' +
            '</div>' +
            '<div class="level-scale"><span>0</span><span>目标库存 ' + fmt.num(s.target) + (s.isCustomTarget ? '（自定义）' : '（自动）') + '</span><span>100%</span></div>' +
          '</div>' +
        '</div>' +
        '<div class="level-stats">' +
          '<div><span>可用库存</span><b>' + fmt.num(s.available) + '</b></div>' +
          '<div><span>在途锁定</span><b>' + fmt.num(s.locked) + '</b></div>' +
          '<div><span>预警 SKU</span><b class="' + (s.warn ? 'is-danger' : '') + '">' + s.warn + '</b></div>' +
        '</div>' +
      '</article>';
    }).join('');
  }

  /* ==================================================================
   * 低库存预警清单
   * ================================================================== */

  function renderWarnings() {
    var list = $('#warningList');
    var countEl = $('#warnCount');
    var rows = state.inventories.filter(isWarnRow).map(function (r) {
      var safety = safetyOf(r);
      var current = Number(r.availableQty) || 0;
      return {
        row: r,
        safety: safety,
        current: current,
        gap: Math.max(0, safety - current),
        ratio: safety > 0 ? current / safety : 0
      };
    });
    rows.sort(function (a, b) { return a.ratio - b.ratio || b.gap - a.gap; });

    countEl.textContent = rows.length + ' 项';
    countEl.classList.toggle('is-ok', rows.length === 0);

    if (!rows.length) {
      list.innerHTML = '<div class="warn-empty">' +
        '<div class="warn-empty__icon">' + icon('shield') + '</div>' +
        '<div class="warn-empty__title">库存状态良好</div>' +
        '<div class="warn-empty__desc">所有仓库商品的可用库存均不低于安全库存警戒线</div>' +
        '</div>';
      return;
    }

    list.innerHTML = rows.map(function (item) {
      var r = item.row;
      var unit = unitOf(r);
      var pct = Math.max(4, Math.min(100, item.ratio * 100));
      var p = productOf(r.productId);
      return '<div class="warn-row">' +
        '<div class="warn-row__top">' +
          '<div class="warn-row__name">' +
            '<strong title="' + esc(r.productName || '') + '">' + esc(r.productName || ('商品 #' + r.productId)) + '</strong>' +
            '<span class="warn-row__wh">' + esc(r.warehouseName || '') + (p && p.skuCode ? ' · ' + esc(p.skuCode) : (r.skuCode ? ' · ' + esc(r.skuCode) : '')) + '</span>' +
          '</div>' +
          '<div class="warn-row__nums"><b>' + fmt.num(item.current) + '</b><span> / ' + fmt.num(item.safety) + ' ' + esc(unit) + '</span></div>' +
        '</div>' +
        '<div class="warn-row__bar"><span style="width:' + pct.toFixed(1) + '%;"></span></div>' +
        '<div class="warn-row__foot">' +
          '<span>可用 ' + fmt.num(item.current) + ' ' + esc(unit) + '</span>' +
          '<span>安全库存 ' + fmt.num(item.safety) + ' ' + esc(unit) + '</span>' +
          '<span class="warn-row__gap">缺口 ' + fmt.num(item.gap) + ' ' + esc(unit) + '</span>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  /* ==================================================================
   * ECharts 图表
   * ================================================================== */

  var AXIS_COLOR = '#6d7f9f';
  var SPLIT_COLOR = 'rgba(148, 163, 184, 0.14)';
  var TEXT_COLOR = '#a3b3d1';

  function ensureChart(id) {
    if (!window.echarts) return null;
    var el = document.getElementById(id);
    if (!el) return null;
    if (!state.charts[id]) {
      state.charts[id] = window.echarts.init(el);
    }
    return state.charts[id];
  }

  function baseTooltip(extra) {
    return Object.assign({
      confine: true,
      backgroundColor: 'rgba(12, 22, 46, 0.94)',
      borderWidth: 1,
      borderColor: 'rgba(255, 255, 255, 0.12)',
      padding: [9, 13],
      textStyle: { color: '#f1f5fd', fontSize: 12 },
      extraCssText: 'border-radius:12px;box-shadow:0 16px 36px -12px rgba(12,22,46,.5);backdrop-filter:blur(6px);'
    }, extra || {});
  }

  function renderCharts() {
    if (!window.echarts) {
      ['chartWarehouse', 'chartShare', 'chartProducts'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.innerHTML = '<div class="chart-fallback">' + icon('alert') + '<span>图表库（ECharts）加载失败，请检查 vendor/echarts/echarts.min.js</span></div>';
      });
      return;
    }

    var stats = warehouseStats();
    var names = stats.map(function (s) { return s.warehouse.name; });
    var availData = stats.map(function (s) { return s.available; });
    var lockedData = stats.map(function (s) { return s.locked; });

    /* ---- 图 1：各仓库存概览（堆叠柱状图） ---- */
    var chart1 = ensureChart('chartWarehouse');
    if (chart1) {
      chart1.setOption({
        color: ['#2f6bff', '#f59e0b'],
        animationDuration: 650,
        tooltip: baseTooltip({
          trigger: 'axis',
          axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(47,107,255,0.06)' } },
          formatter: function (params) {
            if (!params || !params.length) return '';
            var total = 0;
            var rows = params.map(function (p) {
              total += Number(p.value) || 0;
              return p.marker + p.seriesName + '：<b>' + fmt.num(p.value) + '</b>';
            });
            return '<div style="font-weight:700;margin-bottom:4px;">' + esc(params[0].axisValue) + '</div>' +
              rows.join('<br>') + '<br><span style="opacity:.7;">合计：</span><b>' + fmt.num(total) + '</b>';
          }
        }),
        legend: {
          top: 2,
          right: 4,
          icon: 'roundRect',
          itemWidth: 10,
          itemHeight: 10,
          itemGap: 16,
          textStyle: { color: TEXT_COLOR, fontSize: 12 }
        },
        grid: { left: 6, right: 14, top: 42, bottom: 4, containLabel: true },
        xAxis: {
          type: 'category',
          data: names,
          axisTick: { show: false },
          axisLine: { lineStyle: { color: '#dfe5f0' } },
          axisLabel: { color: TEXT_COLOR, fontSize: 12, interval: 0, margin: 12 }
        },
        yAxis: {
          type: 'value',
          splitLine: { lineStyle: { color: SPLIT_COLOR, type: 'dashed' } },
          axisLabel: { color: AXIS_COLOR, fontSize: 11 }
        },
        series: [
          {
            name: '可用库存',
            type: 'bar',
            stack: 'stock',
            barMaxWidth: 34,
            data: availData,
            itemStyle: { color: BRAND_BAR(), borderRadius: [0, 0, 6, 6] },
            emphasis: { focus: 'series' }
          },
          {
            name: '在途锁定',
            type: 'bar',
            stack: 'stock',
            barMaxWidth: 34,
            data: lockedData,
            itemStyle: {
              color: new window.echarts.graphic.LinearGradient(0, 0, 0, 1, [
                { offset: 0, color: '#fde68a' },
                { offset: 1, color: '#fbbf24' }
              ]),
              borderRadius: [6, 6, 0, 0]
            },
            emphasis: { focus: 'series' }
          }
        ]
      }, true);
    }

    /* ---- 图 2：各仓可用库存占比（环形图） ---- */
    var chart2 = ensureChart('chartShare');
    if (chart2) {
      var shareData = stats.filter(function (s) { return s.available > 0; }).map(function (s) {
        return { name: s.warehouse.name, value: s.available };
      });
      var totalShare = shareData.reduce(function (sum, d) { return sum + d.value; }, 0);
      chart2.setOption({
        color: PALETTE,
        animationDuration: 650,
        title: shareData.length ? undefined : {
          text: '暂无可用库存数据',
          left: 'center',
          top: 'middle',
          textStyle: { color: AXIS_COLOR, fontSize: 13, fontWeight: 500 }
        },
        tooltip: baseTooltip({
          trigger: 'item',
          formatter: function (p) {
            return p.marker + esc(p.name) + '<br>可用库存 <b>' + fmt.num(p.value) + '</b>（' + p.percent + '%）';
          }
        }),
        legend: {
          bottom: 2,
          left: 'center',
          icon: 'circle',
          itemWidth: 8,
          itemHeight: 8,
          itemGap: 14,
          textStyle: { color: TEXT_COLOR, fontSize: 12 }
        },
        series: [{
          name: '可用库存',
          type: 'pie',
          radius: ['50%', '72%'],
          center: ['50%', '43%'],
          avoidLabelOverlap: true,
          itemStyle: {
            borderColor: '#0e1729',
            borderWidth: 3,
            borderRadius: 8,
            shadowBlur: 14,
            shadowColor: 'rgba(0, 0, 0, 0.45)',
            shadowOffsetY: 4
          },
          label: { show: false },
          labelLine: { show: false },
          emphasis: {
            scale: true,
            scaleSize: 5,
            label: {
              show: true,
              formatter: function (p) {
                return '{name|' + p.name + '}\n{val|' + p.percent + '%}';
              },
              rich: {
                name: { color: TEXT_COLOR, fontSize: 12, fontWeight: 600, lineHeight: 20 },
                val: { color: '#e9effc', fontSize: 18, fontWeight: 800, lineHeight: 24 }
              }
            }
          },
          data: shareData
        }],
        graphic: shareData.length && totalShare > 0 ? [{
          type: 'text',
          left: 'center',
          top: '38%',
          style: {
            text: fmt.num(totalShare),
            fill: '#e9effc',
            fontSize: 22,
            fontWeight: 800,
            fontFamily: 'JetBrains Mono, Consolas, monospace',
            textAlign: 'center'
          }
        }, {
          type: 'text',
          left: 'center',
          top: '47%',
          style: {
            text: '可用合计',
            fill: '#6d7f9f',
            fontSize: 11,
            fontWeight: 600,
            textAlign: 'center'
          }
        }] : []
      }, true);
    }

    /* ---- 图 3：商品库存 TOP 8（横向条形图） ---- */
    var chart3 = ensureChart('chartProducts');
    if (chart3) {
      var agg = {};
      state.inventories.forEach(function (r) {
        var id = r.productId;
        if (!agg[id]) {
          var p = productOf(id);
          agg[id] = {
            productId: id,
            name: r.productName || (p && p.name) || ('商品 #' + id),
            unit: unitOf(r),
            value: 0,
            safety: safetyOf(r),
            skuCode: (p && p.skuCode) || r.skuCode || ''
          };
        }
        agg[id].value += Number(r.availableQty) || 0;
      });
      var top = Object.keys(agg).map(function (k) { return agg[k]; })
        .sort(function (a, b) { return b.value - a.value; })
        .slice(0, 8)
        .reverse();
      var maxVal = top.reduce(function (m, d) { return Math.max(m, d.value); }, 0);

      chart3.setOption({
        animationDuration: 650,
        tooltip: baseTooltip({
          trigger: 'axis',
          axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(47,107,255,0.06)' } },
          formatter: function (params) {
            if (!params || !params.length) return '';
            var p = params[0];
            var d = top[p.dataIndex];
            if (!d) return '';
            return '<div style="font-weight:700;margin-bottom:4px;">' + esc(d.name) + '</div>' +
              (d.skuCode ? '<span style="opacity:.7;">SKU：</span>' + esc(d.skuCode) + '<br>' : '') +
              '<span style="opacity:.7;">可用合计：</span><b>' + fmt.num(d.value) + '</b> ' + esc(d.unit) + '<br>' +
              '<span style="opacity:.7;">单仓安全库存：</span>' + fmt.num(d.safety) + ' ' + esc(d.unit);
          }
        }),
        grid: { left: 6, right: 44, top: 8, bottom: 4, containLabel: true },
        xAxis: {
          type: 'value',
          max: maxVal > 0 ? Math.ceil(maxVal * 1.12) : null,
          splitLine: { lineStyle: { color: SPLIT_COLOR, type: 'dashed' } },
          axisLabel: { color: AXIS_COLOR, fontSize: 11 }
        },
        yAxis: {
          type: 'category',
          data: top.map(function (d) { return d.name; }),
          axisTick: { show: false },
          axisLine: { show: false },
          axisLabel: {
            color: '#33415c',
            fontSize: 12,
            fontWeight: 600,
            width: 118,
            overflow: 'truncate'
          }
        },
        series: [{
          name: '可用库存',
          type: 'bar',
          barWidth: 14,
          data: top.map(function (d) { return d.value; }),
          showBackground: true,
          backgroundStyle: { color: 'rgba(148,163,184,0.1)', borderRadius: [0, 7, 7, 0] },
          itemStyle: {
            borderRadius: [0, 7, 7, 0],
            shadowBlur: 10,
            shadowColor: 'rgba(0, 0, 0, 0.4)',
            shadowOffsetY: 3,
            color: new window.echarts.graphic.LinearGradient(0, 0, 1, 0, [
              { offset: 0, color: '#38bdf8' },
              { offset: 1, color: '#4f8cff' }
            ])
          },
          label: {
            show: true,
            position: 'right',
            color: TEXT_COLOR,
            fontSize: 11,
            fontWeight: 700,
            formatter: function (p) { return fmt.num(p.value); }
          }
        }]
      }, true);
    }

    state.chartsReady = true;
  }

  function resizeCharts() {
    Object.keys(state.charts).forEach(function (id) {
      var chart = state.charts[id];
      if (chart && !chart.isDisposed()) chart.resize();
    });
  }

  /* ==================================================================
   * 加载与刷新
   * ================================================================== */

  function setSkeleton() {
    var grid = $('#levelGrid');
    if (grid) {
      grid.innerHTML = '<div class="sv-skeleton level-skeleton"></div><div class="sv-skeleton level-skeleton"></div><div class="sv-skeleton level-skeleton"></div>';
    }
    var list = $('#warningList');
    if (list) {
      list.innerHTML = '<div class="sv-skeleton" style="height:74px;margin-top:4px;"></div><div class="sv-skeleton" style="height:74px;"></div><div class="sv-skeleton" style="height:74px;"></div>';
    }
  }

  function renderAll() {
    renderKpis();
    renderLevels();
    renderWarnings();
    renderCharts();
    var now = new Date();
    $('#dashUpdated').textContent = '数据更新于 ' + now.toTimeString().slice(0, 8);
  }

  function loadAll(opts) {
    opts = opts || {};
    if (!state.loaded && !opts.silent) setSkeleton();
    return Promise.all([
      api.getWarehouses(),
      api.getProducts(),
      api.getInventories()
    ]).then(function (res) {
      state.warehouses = res[0] || [];
      state.products = res[1] || [];
      state.inventories = res[2] || [];
      state.loaded = true;
      renderAll();
      joinAllGroups();
      return res;
    });
  }

  function joinAllGroups() {
    var rt = SV.Realtime;
    if (!rt || !rt.joinWarehouseGroup) return;
    state.warehouses.forEach(function (w) {
      rt.joinWarehouseGroup(w.id).catch(function () { /* ignore */ });
    });
    // 低库存告警只推送给管理组
    if (rt.joinManagerGroup) rt.joinManagerGroup().catch(function () { /* ignore */ });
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

  /* ==================================================================
   * 实时推送
   * ================================================================== */

  function bindRealtime() {
    var rt = SV.Realtime;
    if (!rt) return;

    var scheduleReload = SV.debounce(function () {
      loadAll({ silent: true }).catch(function () { /* 静默刷新失败忽略 */ });
    }, 350);

    rt.on('ReceiveLowStockAlert', function (alertDto) {
      if (!alertDto) return;
      SV.toast.error(
        '低库存红灯预警',
        alertDto.warehouseName + ' 的「' + alertDto.productName + '」当前可用 ' +
          fmt.num(alertDto.currentQty) + '，低于安全库存 ' + fmt.num(alertDto.safetyStock),
        { duration: 6000 }
      );
      scheduleReload();
    });
    rt.on('ReceiveNewOrder', scheduleReload);
    rt.on('ReceiveOrderStatusChanged', scheduleReload);

    rt.start().then(function () {
      joinAllGroups();
    }).catch(function (err) {
      console.warn('[SyncVault] 实时通道启动失败：', err);
    });
  }

  /* ==================================================================
   * 初始化
   * ================================================================== */

  function init() {
    SV.initTopbar();

    $('#dashRefresh').addEventListener('click', function () {
      var btn = this;
      if (btn.disabled) return;
      setBtnLoading(btn, true, '刷新中…');
      loadAll().then(function () {
        SV.toast.success('数据已刷新', '已同步最新的库存水位与预警信息');
      }).catch(function (err) {
        SV.toast.error('刷新失败', (err && err.message) || '请稍后重试');
      }).then(function () {
        setBtnLoading(btn, false);
      });
    });

    window.addEventListener('resize', SV.debounce(resizeCharts, 150));

    loadAll().catch(function (err) {
      var msg = (err && err.message) || '数据加载失败，请确认后端服务已启动';
      $('#levelGrid').innerHTML = '<div class="sv-empty" style="grid-column:1/-1;">' +
        '<div class="sv-empty__icon">' + icon('alert') + '</div>' +
        '<div class="sv-empty__title">数据加载失败</div>' +
        '<div class="sv-empty__desc">' + esc(msg) + '</div>' +
        '</div>';
      $('#warningList').innerHTML = '';
      SV.toast.error('数据加载失败', msg);
    });

    bindRealtime();

    setInterval(function () {
      if (document.hidden || !state.loaded) return;
      loadAll({ silent: true }).catch(function () { /* ignore */ });
    }, AUTO_REFRESH_MS);

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && state.loaded) {
        loadAll({ silent: true }).catch(function () { /* ignore */ });
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
