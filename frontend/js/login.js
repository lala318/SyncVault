/**
 * SyncVault 登录页逻辑（login.html）
 */
(function () {
  'use strict';

  var SV = window.SV || {};
  var auth = SV.auth;
  var api = SV.api;
  var $ = function (s) { return document.querySelector(s); };

  var form = $('#loginForm');
  var userInput = $('#loginUsername');
  var pwdInput = $('#loginPassword');
  var rememberInput = $('#loginRemember');
  var submitBtn = $('#loginSubmitBtn');
  var submitText = $('#loginSubmitText');
  var errBox = $('#loginError');
  var banner = $('#loginBanner');
  var pwdToggle = $('#loginPwdToggle');

  // 已登录且非强制切换账号时，直接回跳目标页
  var qs = new URLSearchParams(window.location.search);
  if (auth.isLoggedIn() && qs.get('force') !== '1') {
    window.location.replace(auth.getRedirectTarget());
    return;
  }

  // 顶部状态提示：登录过期 / 主动退出
  if (qs.get('expired') === '1') {
    banner.textContent = '登录状态已过期或已失效，请重新登录。';
    banner.hidden = false;
  } else if (qs.get('loggedOut') === '1') {
    banner.textContent = '你已安全退出登录。';
    banner.hidden = false;
  }

  // 探测后端在线状态，展示当前登录走的模式
  var badge = $('#loginModeBadge');
  var modeText = $('#loginModeText');
  api.ensureMode().then(function (mode) {
    badge.classList.remove('is-real', 'is-mock');
    if (mode === 'mock') {
      badge.classList.add('is-mock');
      modeText.textContent = '演示模式（Mock 登录）';
    } else {
      badge.classList.add('is-real');
      modeText.textContent = '后端服务在线';
    }
  }).catch(function () {
    modeText.textContent = '后端状态未知';
  });

  // 密码显示 / 隐藏切换
  pwdToggle.addEventListener('click', function () {
    var show = pwdInput.type === 'password';
    pwdInput.type = show ? 'text' : 'password';
    pwdToggle.setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
    pwdToggle.innerHTML = SV.icon(show ? 'eyeOff' : 'eye');
    pwdInput.focus();
  });

  // 演示账号卡片快速填充
  function markActiveDemo(username) {
    SV.$$('[data-demo-user]').forEach(function (card) {
      card.classList.toggle('is-active', card.getAttribute('data-demo-user') === username);
    });
  }

  SV.$$('[data-demo-user]').forEach(function (card) {
    card.addEventListener('click', function () {
      var u = card.getAttribute('data-demo-user');
      userInput.value = u;
      pwdInput.value = '123456';
      hideError();
      markActiveDemo(u);
      pwdInput.focus();
    });
  });

  userInput.addEventListener('input', function () {
    markActiveDemo(userInput.value.trim());
    hideError();
  });
  pwdInput.addEventListener('input', hideError);

  function showError(msg) {
    errBox.textContent = msg;
    errBox.hidden = false;
  }

  function hideError() {
    errBox.hidden = true;
    errBox.textContent = '';
  }

  function setBusy(flag) {
    submitBtn.disabled = flag;
    submitText.textContent = flag ? '正在登录…' : '登 录';
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (submitBtn.disabled) return;

    var username = userInput.value.trim();
    var password = pwdInput.value;
    if (!username) {
      showError('请输入登录账号');
      userInput.focus();
      return;
    }
    if (!password) {
      showError('请输入登录密码');
      pwdInput.focus();
      return;
    }

    hideError();
    setBusy(true);

    api.login(username, password).then(function (res) {
      auth.saveSession(res, rememberInput.checked);
      SV.toast.success('登录成功', '欢迎回来，' + ((res.user && (res.user.name || res.user.username)) || username));
      setTimeout(function () {
        window.location.replace(auth.getRedirectTarget());
      }, 280);
    }).catch(function (err) {
      setBusy(false);
      var msg = (err && err.message) || '登录失败，请稍后重试';
      showError(msg);
      pwdInput.focus();
      pwdInput.select();
    });
  });
})();
