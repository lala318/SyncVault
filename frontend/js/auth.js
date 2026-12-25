/**
 * SyncVault 登录会话与路由守卫（auth.js）
 * ------------------------------------------------------------------
 * - 登录成功后保存 { token, expiresAt, user } 到 localStorage（记住我）或 sessionStorage
 * - 自动把登录用户同步到 SV_CONFIG.operator（供制单人、顶栏头像/姓名显示）
 * - 非公开页面未登录时立即跳转 login.html，并携带 ?redirect= 回跳地址
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'syncvault_auth_v1';
  var SV = (window.SV = window.SV || {});
  var cfg = window.SV_CONFIG || (window.SV_CONFIG = {});

  function readRaw() {
    try {
      return sessionStorage.getItem(STORAGE_KEY) || localStorage.getItem(STORAGE_KEY);
    } catch (e) {
      return null;
    }
  }

  function writeRaw(value, remember) {
    try {
      localStorage.removeItem(STORAGE_KEY);
      sessionStorage.removeItem(STORAGE_KEY);
      if (value) {
        if (remember) localStorage.setItem(STORAGE_KEY, value);
        else sessionStorage.setItem(STORAGE_KEY, value);
      }
    } catch (e) { /* ignore */ }
  }

  function normalizeExpires(value) {
    if (!value) return null;
    var t = new Date(value).getTime();
    return isNaN(t) ? null : t;
  }

  function getSession() {
    var raw = readRaw();
    if (!raw) return null;
    try {
      var s = JSON.parse(raw);
      if (!s || !s.token) return null;
      var exp = normalizeExpires(s.expiresAt);
      if (exp && exp < Date.now() + 15000) {
        clearSession();
        return null;
      }
      return s;
    } catch (e) {
      return null;
    }
  }

  function syncOperator(s) {
    var u = s && s.user;
    if (!u) return;
    cfg.operator = {
      id: u.id,
      name: u.name || u.username || '操作员',
      role: u.roleLabel || u.role || '操作员'
    };
  }

  function saveSession(data, remember) {
    var s = {
      token: data.token,
      expiresAt: data.expiresAt || null,
      user: data.user || {}
    };
    writeRaw(JSON.stringify(s), remember !== false);
    syncOperator(s);
    return s;
  }

  function clearSession() {
    writeRaw(null, false);
  }

  function getToken() {
    var s = getSession();
    return s ? s.token : '';
  }

  function getUser() {
    var s = getSession();
    return s ? s.user : null;
  }

  function getRole() {
    var u = getUser();
    return (u && u.role) || '';
  }

  function isAdmin() {
    return getRole() === 'Admin';
  }

  // 改密成功后原地替换 Token 与用户信息，保留原本的「记住我」存储介质（localStorage / sessionStorage）
  function updateSession(data) {
    var old = getSession() || {};
    var remember = false;
    try { remember = !!localStorage.getItem(STORAGE_KEY); } catch (e) { /* ignore */ }
    var s = {
      token: (data && data.token) || old.token || '',
      expiresAt: (data && data.expiresAt) || old.expiresAt || null,
      user: (data && data.user) || old.user || {}
    };
    writeRaw(JSON.stringify(s), remember);
    syncOperator(s);
    return s;
  }

  function updateUser(user) {
    var old = getSession();
    if (!old) return null;
    return updateSession({ user: user || {} });
  }

  function currentMockParam() {
    try {
      var m = new URLSearchParams(window.location.search).get('mock');
      return m === '1' || m === '0' ? m : '';
    } catch (e) { return ''; }
  }

  function currentPageWithQuery() {
    var page = (window.location.pathname.split('/').pop() || 'index.html');
    if (page === 'login.html') page = 'index.html';
    var qs = new URLSearchParams(window.location.search || '');
    ['expired', 'loggedOut', 'force', 'redirect'].forEach(function (k) { qs.delete(k); });
    var s = qs.toString();
    return page + (s ? '?' + s : '');
  }

  function buildLoginUrl(params) {
    params = params || {};
    var qs = new URLSearchParams();
    if (params.expired) qs.set('expired', '1');
    if (params.loggedOut) qs.set('loggedOut', '1');
    if (params.redirect) qs.set('redirect', params.redirect);
    var m = currentMockParam();
    if (m) qs.set('mock', m);
    var s = qs.toString();
    return 'login.html' + (s ? '?' + s : '');
  }

  function isSafeRedirect(target) {
    if (!target || typeof target !== 'string') return false;
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return false; // 禁止 javascript: / http: 等协议
    var clean = target.replace(/\\/g, '/').replace(/^\/+/, '');
    if (clean.indexOf('//') === 0) return false;
    return /^[A-Za-z0-9_\-]+\.html(\?[A-Za-z0-9_=&%.+-]*)?$/.test(clean) && clean.indexOf('login.html') !== 0;
  }

  function getRedirectTarget() {
    var target = 'index.html';
    try {
      var r = new URLSearchParams(window.location.search).get('redirect');
      if (r && isSafeRedirect(r)) target = r.replace(/^\/+/, '');
    } catch (e) { /* ignore */ }
    // 保留地址栏中的 mock 参数，方便演示模式测试
    var m = currentMockParam();
    if (m && target.indexOf('mock=') === -1) {
      target += (target.indexOf('?') === -1 ? '?' : '&') + 'mock=' + m;
    }
    return target;
  }

  var redirecting = false;
  function redirectToLogin(opts) {
    if (redirecting) return;
    redirecting = true;
    opts = opts || {};
    opts.redirect = opts.redirect || currentPageWithQuery();
    window.location.replace(buildLoginUrl(opts));
  }

  function logout(opts) {
    clearSession();
    redirectToLogin({ loggedOut: true });
  }

  function handleUnauthorized() {
    clearSession();
    redirectToLogin({ expired: true });
  }

  var isPublicPage = window.SV_AUTH_PUBLIC === true ||
    (window.location.pathname.split('/').pop() || '') === 'login.html';

  // 立即同步当前操作员并执行页面守卫
  syncOperator(getSession());
  if (!isPublicPage && !getToken()) {
    redirectToLogin();
  }

  SV.auth = {
    STORAGE_KEY: STORAGE_KEY,
    saveSession: saveSession,
    clearSession: clearSession,
    getSession: getSession,
    getToken: getToken,
    getUser: getUser,
    getRole: getRole,
    isAdmin: isAdmin,
    updateSession: updateSession,
    updateUser: updateUser,
    isLoggedIn: function () { return !!getToken(); },
    logout: logout,
    handleUnauthorized: handleUnauthorized,
    redirectToLogin: redirectToLogin,
    getRedirectTarget: getRedirectTarget
  };
})();
