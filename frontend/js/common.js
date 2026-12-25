/**
 * SyncVault 公共前端工具：图标、格式化、Toast、Modal、确认框、顶栏初始化
 */
(function () {
  'use strict';

  var SV = (window.SV = window.SV || {});

  /* ----------------------------- 基础工具 ----------------------------- */

  function esc(value) {
    if (value === null || value === undefined) return '';
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function debounce(fn, wait) {
    var timer = null;
    return function () {
      var ctx = this;
      var args = arguments;
      clearTimeout(timer);
      timer = setTimeout(function () { fn.apply(ctx, args); }, wait);
    };
  }

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  /* ----------------------------- 图标（Lucide 风格线性图标） ----------------------------- */

  var ICONS = {
    box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
    warehouse: '<path d="M3 21V9l9-5 9 5v12"/><path d="M7 21v-7h10v7"/><path d="M7 17.5h10"/><path d="M3 21h18"/>',
    orders: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="M12 11h4"/><path d="M12 16h4"/><path d="M8 11h.01"/><path d="M8 16h.01"/>',
    chart: '<path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
    monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    checkCircle: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
    truck: '<path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/>',
    arrowRight: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    arrowDown: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
    arrowUp: '<path d="M12 21V9"/><path d="m7 14 5-5 5 5"/><path d="M5 3h14"/>',
    transfer: '<path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/>',
    alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>',
    volumeX: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" x2="16" y1="9" y2="15"/><line x1="16" x2="22" y1="9" y2="15"/>',
    maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
    minimize: '<path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/>',
    trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
    user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
    swap: '<path d="m17 2 4 4-4 4"/><path d="M3 6h18"/><path d="m7 22-4-4 4-4"/><path d="M21 18H3"/>',
    inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
    activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    layers: '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
    shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>',
    lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    key: '<path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/><circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/>',
    eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" x2="22" y1="2" y2="22"/>'
  };

  function icon(name, cls) {
    var body = ICONS[name] || ICONS.info;
    return '<svg class="sv-icon' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + '</svg>';
  }

  // 把静态 HTML 里的 <i data-icon="xxx"></i> 占位符替换为 SVG 图标
  function hydrateIcons(root) {
    $$('[data-icon]', root || document).forEach(function (el) {
      var tmp = document.createElement('span');
      tmp.innerHTML = icon(el.getAttribute('data-icon'), el.getAttribute('data-icon-class') || '');
      if (tmp.firstChild) el.parentNode.replaceChild(tmp.firstChild, el);
    });
  }

  /* ----------------------------- 格式化 ----------------------------- */

  function pad2(n) { return String(n).padStart(2, '0'); }

  function toDate(value) {
    if (value === null || value === undefined || value === '') return null;
    if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
    if (typeof value === 'number') {
      var dn = new Date(value);
      return isNaN(dn.getTime()) ? null : dn;
    }
    var d = new Date(value);
    if (isNaN(d.getTime()) && typeof value === 'string') {
      d = new Date(value.replace(' ', 'T'));
    }
    return isNaN(d.getTime()) ? null : d;
  }

  var fmt = {
    num: function (n) {
      var v = Number(n);
      if (!isFinite(v)) return '0';
      return v.toLocaleString('zh-CN');
    },
    time: function (value) {
      var d = toDate(value);
      if (!d) return '—';
      return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    },
    timeShort: function (value) {
      var d = toDate(value);
      if (!d) return '—';
      return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    },
    full: function (value) {
      var d = toDate(value);
      if (!d) return '—';
      return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
    },
    relative: function (value) {
      var d = toDate(value);
      if (!d) return '—';
      var diff = Date.now() - d.getTime();
      if (diff < 0) diff = 0;
      var mins = Math.floor(diff / 60000);
      if (mins < 1) return '刚刚';
      if (mins < 60) return mins + ' 分钟前';
      var hours = Math.floor(mins / 60);
      if (hours < 24) return hours + ' 小时前';
      if (hours < 48) return '昨天 ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
      return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    },
    // 作业大屏：任务已等待时长
    elapsed: function (value) {
      var d = toDate(value);
      if (!d) return '';
      var diff = Date.now() - d.getTime();
      if (diff < 60000) return '刚刚创建';
      var mins = Math.floor(diff / 60000);
      if (mins < 60) return '已等待 ' + mins + ' 分钟';
      var hours = Math.floor(mins / 60);
      if (hours < 24) return '已等待 ' + hours + ' 小时 ' + (mins % 60) + ' 分';
      return '已等待 ' + Math.floor(hours / 24) + ' 天';
    },
    isToday: function (value) {
      var d = toDate(value);
      if (!d) return false;
      var now = new Date();
      return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    }
  };

  /* ----------------------------- 业务枚举元数据 ----------------------------- */

  var ORDER_STATUS = {
    Pending: { label: '待处理', tone: 'warning', icon: 'clock' },
    InTransit: { label: '在途', tone: 'info', icon: 'truck' },
    Completed: { label: '已完成', tone: 'success', icon: 'checkCircle' },
    Cancelled: { label: '已取消', tone: 'neutral', icon: 'info' }
  };

  var ORDER_TYPE = {
    Inbound: { label: '入库', tone: 'info', icon: 'arrowDown', desc: '外部货品验收入库' },
    Outbound: { label: '出库', tone: 'warning', icon: 'arrowUp', desc: '拣货发货出库' },
    Transfer: { label: '调拨', tone: 'violet', icon: 'transfer', desc: '跨仓调拨补货' }
  };

  var LOG_TYPE = {
    Inbound: { label: '入库', tone: 'success' },
    Outbound: { label: '出库', tone: 'danger' },
    TransferOut: { label: '调拨出库', tone: 'violet' },
    TransferIn: { label: '调拨入库', tone: 'info' },
    // 真实后端流水类型（docs/API.md：Lock | Unlock | Deduct | Receive）
    Lock: { label: '锁定库存', tone: 'warning' },
    Unlock: { label: '释放锁定', tone: 'neutral' },
    Deduct: { label: '出库扣减', tone: 'danger' },
    Receive: { label: '入库/签收', tone: 'success' }
  };

  /* ----------------------------- Toast ----------------------------- */

  function ensureToastBox() {
    var box = document.querySelector('.sv-toasts');
    if (!box) {
      box = document.createElement('div');
      box.className = 'sv-toasts';
      document.body.appendChild(box);
    }
    return box;
  }

  var TOAST_META = {
    success: { icon: 'checkCircle', tone: 'success' },
    error: { icon: 'alert', tone: 'danger' },
    warning: { icon: 'alert', tone: 'warning' },
    info: { icon: 'info', tone: 'primary' }
  };

  function toast(opts) {
    if (typeof opts === 'string') opts = { title: opts };
    opts = opts || {};
    var type = opts.type || 'info';
    var meta = TOAST_META[type] || TOAST_META.info;
    var box = ensureToastBox();
    var el = document.createElement('div');
    el.className = 'sv-toast tone-' + meta.tone;
    el.setAttribute('role', 'status');
    el.innerHTML =
      '<div class="sv-toast__icon">' + icon(meta.icon) + '</div>' +
      '<div class="sv-toast__body">' +
        (opts.title ? '<div class="sv-toast__title">' + esc(opts.title) + '</div>' : '') +
        (opts.message ? '<div class="sv-toast__msg">' + esc(opts.message) + '</div>' : '') +
      '</div>' +
      '<button type="button" class="sv-toast__close" aria-label="关闭">' + icon('x') + '</button>';
    box.appendChild(el);

    var timer = null;
    var remove = function () {
      if (!el.parentNode) return;
      clearTimeout(timer);
      el.classList.add('is-leaving');
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 220);
    };
    el.querySelector('.sv-toast__close').addEventListener('click', remove);
    var duration = opts.duration != null ? opts.duration : (type === 'error' ? 6000 : 4200);
    if (duration > 0) {
      timer = setTimeout(remove, duration);
      el.addEventListener('mouseenter', function () { clearTimeout(timer); });
      el.addEventListener('mouseleave', function () { timer = setTimeout(remove, 1600); });
    }
    return el;
  }

  toast.success = function (title, message, opts) { return toast(Object.assign({ type: 'success', title: title, message: message }, opts || {})); };
  toast.error = function (title, message, opts) { return toast(Object.assign({ type: 'error', title: title, message: message }, opts || {})); };
  toast.warning = function (title, message, opts) { return toast(Object.assign({ type: 'warning', title: title, message: message }, opts || {})); };
  toast.info = function (title, message, opts) { return toast(Object.assign({ type: 'info', title: title, message: message }, opts || {})); };

  /* ----------------------------- Modal ----------------------------- */

  function syncBodyLock() {
    var anyOpen = !!document.querySelector('.sv-modal.is-open');
    document.body.classList.toggle('sv-modal-open', anyOpen);
  }

  var Modal = {
    open: function (el) {
      if (!el) return;
      if (el.__keyHandler) document.removeEventListener('keydown', el.__keyHandler);
      el.__keyHandler = function (e) {
        if (e.key === 'Escape' && !el.__busy) Modal.close(el);
      };
      document.addEventListener('keydown', el.__keyHandler);
      el.__prevFocus = document.activeElement;
      el.classList.add('is-open');
      el.setAttribute('aria-hidden', 'false');
      document.body.classList.add('sv-modal-open');
      setTimeout(function () {
        if (!el.classList.contains('is-open')) return;
        var target = el.querySelector('[data-autofocus]') ||
          el.querySelector('input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])');
        if (target) { try { target.focus({ preventScroll: true }); } catch (e) { target.focus(); } }
      }, 90);
    },
    close: function (el) {
      if (!el) return;
      if (el.__keyHandler) {
        document.removeEventListener('keydown', el.__keyHandler);
        el.__keyHandler = null;
      }
      var wasOpen = el.classList.contains('is-open');
      el.classList.remove('is-open');
      el.setAttribute('aria-hidden', 'true');
      syncBodyLock();
      if (wasOpen && el.__prevFocus && typeof el.__prevFocus.focus === 'function') {
        try { el.__prevFocus.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
      }
      if (wasOpen && typeof el.__onClose === 'function') el.__onClose();
    },
    bind: function (el, opts) {
      if (!el) return;
      opts = opts || {};
      el.__onClose = opts.onClose || null;
      el.setAttribute('aria-hidden', 'true');
      el.addEventListener('click', function (e) {
        var closer = e.target.closest('[data-modal-close]');
        if (closer && !el.__busy) Modal.close(el);
      });
    }
  };

  /* ----------------------------- 确认对话框 ----------------------------- */

  /**
   * SV.confirm({ title, subtitle, html, confirmText, cancelText, tone, icon, dark, loadingText, onConfirm })
   * 返回 Promise<boolean>；若传入 onConfirm（可返回 Promise），按钮会展示加载态，
   * 失败时在弹窗内展示错误信息并保持打开，成功后再关闭并 resolve(true)。
   */
  function confirm(opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var tone = opts.tone || 'primary';
      var btnCls = { primary: 'is-primary', danger: 'is-danger', warn: 'is-warn', success: 'is-success' }[tone] || 'is-primary';
      var el = document.createElement('div');
      el.className = 'sv-modal sv-confirm' + (opts.dark ? ' is-dark' : '');
      el.innerHTML =
        '<div class="sv-modal__backdrop" data-cf="cancel"></div>' +
        '<div class="sv-modal__panel is-sm" role="alertdialog" aria-modal="true" aria-label="' + esc(opts.title || '确认操作') + '">' +
          '<div class="sv-modal__head">' +
            '<div class="confirm-icon tone-' + tone + '">' + icon(opts.icon || 'alert') + '</div>' +
            '<div class="confirm-text">' +
              '<div class="sv-modal__title">' + esc(opts.title || '请确认操作') + '</div>' +
              (opts.subtitle ? '<div class="sv-modal__sub">' + esc(opts.subtitle) + '</div>' : '') +
            '</div>' +
          '</div>' +
          '<div class="sv-modal__body">' +
            (opts.html ? '<div class="confirm-body">' + opts.html + '</div>' : '') +
            '<div class="confirm-error" hidden></div>' +
          '</div>' +
          '<div class="sv-modal__foot">' +
            '<button type="button" class="sv-btn is-cancel" data-cf="cancel">' + esc(opts.cancelText || '取消') + '</button>' +
            '<button type="button" class="sv-btn ' + btnCls + '" data-cf="ok">' + esc(opts.confirmText || '确认') + '</button>' +
          '</div>' +
        '</div>';
      document.body.appendChild(el);
      document.body.classList.add('sv-modal-open');
      requestAnimationFrame(function () { el.classList.add('is-open'); });

      var okBtn = el.querySelector('[data-cf="ok"]');
      var cancelBtn = el.querySelector('[data-cf="cancel"].sv-btn');
      var errBox = el.querySelector('.confirm-error');
      var busy = false;
      var closed = false;

      function finish(result) {
        if (closed) return;
        closed = true;
        document.removeEventListener('keydown', onKey);
        el.classList.remove('is-open');
        setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); syncBodyLock(); }, 240);
        resolve(result);
      }

      function setBusy(flag) {
        busy = flag;
        okBtn.disabled = flag;
        if (cancelBtn) cancelBtn.disabled = flag;
        if (flag) {
          okBtn.innerHTML = '<span class="sv-spinner"></span>' + esc(opts.loadingText || '处理中…');
        } else {
          okBtn.textContent = opts.confirmText || '确认';
        }
      }

      function handleOk() {
        if (busy) return;
        errBox.hidden = true;
        if (typeof opts.onConfirm === 'function') {
          setBusy(true);
          var ret;
          try {
            ret = opts.onConfirm();
          } catch (err) {
            setBusy(false);
            errBox.textContent = (err && err.message) || '操作失败，请重试';
            errBox.hidden = false;
            return;
          }
          Promise.resolve(ret).then(function () {
            finish(true);
          }, function (err) {
            setBusy(false);
            errBox.textContent = (err && err.message) || '操作失败，请重试';
            errBox.hidden = false;
          });
        } else {
          finish(true);
        }
      }

      function onKey(e) {
        if (e.key === 'Escape' && !busy) finish(false);
      }

      el.addEventListener('click', function (e) {
        var t = e.target.closest('[data-cf]');
        if (!t) return;
        if (t.getAttribute('data-cf') === 'cancel') {
          if (!busy) finish(false);
        } else if (t.getAttribute('data-cf') === 'ok') {
          handleOk();
        }
      });
      document.addEventListener('keydown', onKey);
      setTimeout(function () { try { okBtn.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }, 90);
    });
  }

  /* ----------------------------- 数字滚动动画 ----------------------------- */

  function animateNumber(el, target, opts) {
    if (!el) return;
    opts = opts || {};
    var to = Number(target);
    if (!isFinite(to)) { el.textContent = '—'; return; }
    var format = opts.format || fmt.num;
    var duration = opts.duration != null ? opts.duration : 650;
    var from = Number(el.getAttribute('data-value') || 0);
    el.setAttribute('data-value', String(to));
    if (from === to || duration <= 0 || typeof requestAnimationFrame === 'undefined') {
      el.textContent = format(to);
      return;
    }
    var start = null;
    function step(ts) {
      if (start === null) start = ts;
      var p = Math.min(1, (ts - start) / duration);
      var eased = 1 - Math.pow(1 - p, 3);
      el.textContent = format(Math.round(from + (to - from) * eased));
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  /* ----------------------------- 顶栏初始化 ----------------------------- */

  // 校验密码格式（与后端策略一致：6-64 位、无空白、至少含一个数字、不能与账号相同）
  function validatePasswordRule(pwd, username) {
    if (!pwd || pwd.length < 6 || pwd.length > 64) return '密码长度须为 6–64 位';
    if (/\s/.test(pwd)) return '密码不能包含空格或换行等空白字符';
    if (!/\d/.test(pwd)) return '密码须至少包含一个数字';
    if (username && pwd.toLowerCase() === String(username).toLowerCase()) return '密码不能与登录账号相同';
    return '';
  }

  function openPasswordModal() {
    var modal = document.getElementById('svPasswordModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.className = 'sv-modal';
      modal.id = 'svPasswordModal';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      modal.innerHTML =
        '<div class="sv-modal__backdrop" data-modal-close></div>' +
        '<div class="sv-modal__panel is-sm">' +
          '<div class="sv-modal__head">' +
            '<div><div class="sv-modal__title">修改密码</div><div class="sv-modal__sub">修改成功后，其它已登录会话将立即下线</div></div>' +
            '<button type="button" class="sv-modal__close" data-modal-close aria-label="关闭">' + icon('x') + '</button>' +
          '</div>' +
          '<div class="sv-modal__body">' +
            '<form id="svPasswordForm" novalidate autocomplete="off">' +
              '<div class="form-grid">' +
                '<div class="sv-field span-2"><label for="svOldPwd">原密码<span class="req">*</span></label>' +
                  '<input type="password" class="sv-input" id="svOldPwd" autocomplete="current-password" placeholder="请输入当前登录密码" data-autofocus></div>' +
                '<div class="sv-field span-2"><label for="svNewPwd">新密码<span class="req">*</span></label>' +
                  '<input type="password" class="sv-input" id="svNewPwd" autocomplete="new-password" maxlength="64" placeholder="6–64 位，须包含数字，不能与账号相同"></div>' +
                '<div class="sv-field span-2"><label for="svConfirmPwd">确认新密码<span class="req">*</span></label>' +
                  '<input type="password" class="sv-input" id="svConfirmPwd" autocomplete="new-password" maxlength="64" placeholder="再次输入新密码"></div>' +
              '</div>' +
              '<div class="form-error" id="svPasswordError" hidden></div>' +
            '</form>' +
          '</div>' +
          '<div class="sv-modal__foot">' +
            '<button type="button" class="sv-btn" data-modal-close>取消</button>' +
            '<button type="button" class="sv-btn is-primary" id="svPasswordSubmit">' + icon('check') + '确认修改</button>' +
          '</div>' +
        '</div>';
      document.body.appendChild(modal);
      Modal.bind(modal);
      var submitBtn = modal.querySelector('#svPasswordSubmit');
      var form = modal.querySelector('#svPasswordForm');
      form.addEventListener('submit', function (e) { e.preventDefault(); doSubmit(); });
      submitBtn.addEventListener('click', doSubmit);

      function showErr(msg) {
        var box = modal.querySelector('#svPasswordError');
        box.textContent = msg || '';
        box.hidden = !msg;
      }
      function doSubmit() {
        if (modal.__busy) return;
        var oldPwd = modal.querySelector('#svOldPwd').value;
        var newPwd = modal.querySelector('#svNewPwd').value;
        var confirmPwd = modal.querySelector('#svConfirmPwd').value;
        var me = SV.auth && SV.auth.getUser ? SV.auth.getUser() : null;
        if (!oldPwd) return showErr('请输入原密码');
        var ruleErr = validatePasswordRule(newPwd, me && me.username);
        if (ruleErr) return showErr(ruleErr);
        if (newPwd !== confirmPwd) return showErr('两次输入的新密码不一致');
        if (newPwd === oldPwd) return showErr('新密码不能与原密码相同');
        showErr('');
        modal.__busy = true;
        submitBtn.disabled = true;
        submitBtn.textContent = '提交中…';
        SV.api.changePassword(oldPwd, newPwd).then(function (res) {
          if (SV.auth && SV.auth.updateSession) SV.auth.updateSession(res);
          Modal.close(modal);
          modal.querySelector('#svOldPwd').value = '';
          modal.querySelector('#svNewPwd').value = '';
          modal.querySelector('#svConfirmPwd').value = '';
          initTopbar();
          toast.success('密码修改成功', '其它设备上的登录已失效，当前会话已自动更新凭证');
        }).catch(function (err) {
          showErr((err && err.message) || '密码修改失败，请稍后重试');
        }).then(function () {
          modal.__busy = false;
          submitBtn.disabled = false;
          submitBtn.innerHTML = icon('check') + '确认修改';
        });
      }
    }
    modal.querySelector('#svPasswordError').hidden = true;
    Modal.open(modal);
  }

  function initTopbar() {
    var cfg = window.SV_CONFIG || {};
    var user = SV.auth && SV.auth.getUser ? SV.auth.getUser() : null;
    var op = user
      ? { id: user.id, name: user.name || user.username, role: user.roleLabel || user.role || '' }
      : (cfg.operator || {});
    $$('[data-operator-name]').forEach(function (el) { el.textContent = op.name || '操作员'; });
    $$('[data-operator-role]').forEach(function (el) { el.textContent = op.role || ''; });
    $$('[data-operator-username]').forEach(function (el) { el.textContent = user ? ('@' + user.username) : ''; });
    $$('[data-operator-avatar]').forEach(function (el) { el.textContent = String(op.name || '操').slice(0, 1); });

    // 用户菜单下拉（点击头像展开，点击外部或 Esc 关闭）
    $$('[data-user-menu]').forEach(function (menu) {
      if (menu.__bound) return;
      menu.__bound = true;
      var btn = menu.querySelector('[data-user-menu-btn]');
      var panel = menu.querySelector('[data-user-dropdown]');
      if (!btn || !panel) return;
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        panel.hidden = !panel.hidden;
        btn.setAttribute('aria-expanded', panel.hidden ? 'false' : 'true');
      });
      panel.addEventListener('click', function (e) { e.stopPropagation(); });
    });

    // 退出登录（全局只绑定一次）
    if (!document.__svLogoutBound) {
      document.__svLogoutBound = true;
      document.addEventListener('click', function () {
        $$('[data-user-dropdown]').forEach(function (p) { p.hidden = true; });
        $$('[data-user-menu-btn]').forEach(function (b) { b.setAttribute('aria-expanded', 'false'); });
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') {
          $$('[data-user-dropdown]').forEach(function (p) { p.hidden = true; });
        }
      });
    }

    $$('[data-action="logout"]').forEach(function (btn) {
      if (btn.__logoutBound) return;
      btn.__logoutBound = true;
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        if (!SV.auth) return;
        var go = function () { SV.auth.logout(); };
        if (typeof SV.confirm === 'function') {
          SV.confirm({
            title: '退出登录',
            subtitle: '退出后需重新登录才能访问系统',
            icon: 'logout',
            tone: 'primary',
            confirmText: '确认退出'
          }).then(function (ok) { if (ok) go(); });
        } else {
          go();
        }
      });
    });

    // 仅 Admin 可见的入口（UI 隐藏只是体验层，服务端接口仍强制校验 Admin 角色）
    var isAdmin = !!(user && user.role === 'Admin');
    $$('[data-admin-only]').forEach(function (el) { el.hidden = !isAdmin; });

    $$('[data-action="change-password"]').forEach(function (btn) {
      if (btn.__pwdBound) return;
      btn.__pwdBound = true;
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        $$('[data-user-dropdown]').forEach(function (p) { p.hidden = true; });
        openPasswordModal();
      });
    });

    $$('[data-action="goto-users"]').forEach(function (btn) {
      if (btn.__gotoUsersBound) return;
      btn.__gotoUsersBound = true;
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        $$('[data-user-dropdown]').forEach(function (p) { p.hidden = true; });
        var page = (window.location.pathname.split('/').pop() || '');
        if (page === 'index.html' && typeof window.SVAdminSwitchView === 'function') {
          window.SVAdminSwitchView('users');
        } else {
          var qs = new URLSearchParams(window.location.search);
          qs.set('view', 'users');
          window.location.href = 'index.html?' + qs.toString();
        }
      });
    });

    var pills = $$('[data-realtime-status]');
    if (pills.length && SV.Realtime && SV.Realtime.onState) {
      SV.Realtime.onState(function (state, label, title) {
        pills.forEach(function (pill) {
          pill.setAttribute('data-state', state);
          var txt = pill.querySelector('.txt');
          if (txt) txt.textContent = label;
          if (title) pill.setAttribute('title', title);
        });
      });
    }
  }

  SV.esc = esc;
  SV.debounce = debounce;
  SV.$ = $;
  SV.$$ = $$;
  SV.icon = icon;
  SV.hydrateIcons = hydrateIcons;
  SV.fmt = fmt;
  SV.ORDER_STATUS = ORDER_STATUS;
  SV.ORDER_TYPE = ORDER_TYPE;
  SV.LOG_TYPE = LOG_TYPE;
  SV.toast = toast;
  SV.Modal = Modal;
  SV.confirm = confirm;
  SV.animateNumber = animateNumber;
  SV.initTopbar = initTopbar;
  SV.openPasswordModal = openPasswordModal;

  // 脚本位于 body 末尾，此时静态图标占位符可直接水合
  hydrateIcons(document);
})();
