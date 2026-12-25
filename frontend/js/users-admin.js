/**
 * 账号管理模块（仅仓储主管 Admin 可用，挂载于 index.html 的「账号管理」页签）
 * ------------------------------------------------------------------
 * - 所有接口均调用后端 /api/users（后端强制 [Authorize(Roles = "Admin")]）
 * - UI 层的显隐与禁用只是体验优化，越权操作即使绕过前端也会被服务端 403 拒绝
 */
(function () {
  'use strict';

  var $ = function (sel) { return document.querySelector(sel); };
  var esc = function (s) { return SV.esc(String(s == null ? '' : s)); };

  var ROLE_META = {
    Admin: { label: '仓储主管', tone: 'tone-violet', scope: '全部业务权限、仓库增删改、账号管理' },
    Operator: { label: '调度专员', tone: 'tone-info', scope: '单据流转、商品增改、库存查询（不可管仓库/账号）' },
    Screen: { label: '仓库作业员', tone: 'tone-success', scope: '大屏与库存/单据查看及作业（写权限受限）' }
  };

  var state = {
    initialized: false,
    users: [],
    loading: false,
    keyword: '',
    role: '',
    status: '',
    editingId: null,
    resetTarget: null
  };

  function myId() {
    var u = SV.auth && SV.auth.getUser ? SV.auth.getUser() : null;
    return u && u.id != null ? Number(u.id) : -1;
  }

  function isAdmin() {
    return !!(SV.auth && SV.auth.isAdmin && SV.auth.isAdmin());
  }

  function fmtTime(value) {
    if (!value) return '—';
    var d = new Date(value);
    if (isNaN(d.getTime())) return String(value).slice(0, 16).replace('T', ' ');
    var p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function genPassword() {
    var n = Math.floor(100000 + Math.random() * 900000);
    return 'Sv' + n + (Math.random() < 0.5 ? 'a' : 'A');
  }

  function validatePwd(pwd, username) {
    if (!pwd || pwd.length < 6 || pwd.length > 64) return '密码长度须为 6–64 位';
    if (/\s/.test(pwd)) return '密码不能包含空格或换行等空白字符';
    if (!/\d/.test(pwd)) return '密码须至少包含一个数字';
    if (username && pwd.toLowerCase() === String(username).toLowerCase()) return '密码不能与登录账号相同';
    return '';
  }

  function showFormError(id, msg) {
    var box = $(id);
    if (!box) return;
    box.textContent = msg || '';
    box.hidden = !msg;
  }

  function emptyHtml(iconName, title, desc) {
    return '<div class="sv-empty" style="padding:44px 16px;text-align:center;color:var(--sv-text-3);">' +
      '<div style="font-size:15px;font-weight:600;color:var(--sv-text);margin-bottom:6px;">' + esc(title) + '</div>' +
      '<div style="font-size:13px;">' + esc(desc || '') + '</div></div>';
  }

  function filteredUsers() {
    var kw = state.keyword.trim().toLowerCase();
    return state.users.filter(function (u) {
      if (state.role && u.role !== state.role) return false;
      if (state.status === '1' && !u.isActive) return false;
      if (state.status === '0' && u.isActive) return false;
      if (kw) {
        var hay = (String(u.username || '') + ' ' + String(u.name || '')).toLowerCase();
        if (hay.indexOf(kw) === -1) return false;
      }
      return true;
    });
  }

  function roleBadge(u) {
    var m = ROLE_META[u.role] || { label: u.roleLabel || u.role, tone: 'tone-neutral' };
    return '<span class="sv-badge ' + m.tone + '">' + esc(m.label) + '</span> <span class="sv-sub">' + esc(u.role) + '</span>';
  }

  function render() {
    var wrap = $('#usersTableWrap');
    if (!wrap) return;
    var cnt = $('#userCountText');
    var total = state.users.length;

    if (state.loading && !state.users.length) {
      wrap.innerHTML = '<div style="padding:36px;text-align:center;color:var(--sv-text-3);">正在加载账号列表…</div>';
      return;
    }

    var rows = filteredUsers();
    if (cnt) cnt.textContent = '共 ' + total + ' 个账号' + (rows.length !== total ? '，筛选出 ' + rows.length + ' 个' : '');
    var navCnt = $('#navCountUsers');
    if (navCnt) navCnt.textContent = total;

    if (!rows.length) {
      wrap.innerHTML = emptyHtml('search', '没有匹配的账号', state.users.length ? '换个关键字或调整角色 / 状态筛选条件试试。' : '点击右上角「新建账号」创建第一个系统账号。');
      return;
    }

    var selfId = myId();
    var html = '<div class="sv-table-wrap"><table class="sv-table user-table"><thead><tr>' +
      '<th>姓名 / 登录账号</th><th>角色</th><th>权限范围</th><th>状态</th><th>创建时间</th><th class="is-right">操作</th>' +
      '</tr></thead><tbody>';

    rows.forEach(function (u) {
      var isSelf = Number(u.id) === selfId;
      var m = ROLE_META[u.role] || { scope: '' };
      var activeBadge = u.isActive
        ? '<span class="sv-badge tone-success"><span class="dot"></span>已启用</span>'
        : '<span class="sv-badge tone-neutral">已停用</span>';

      var toggleBtn = isSelf
        ? '<button type="button" class="sv-btn is-ghost is-sm" disabled title="不能停用自己的账号">停用</button>'
        : (u.isActive
          ? '<button type="button" class="sv-btn is-ghost is-sm" data-uact="toggle-active" data-id="' + u.id + '" title="停用后该账号立即下线并禁止登录">停用</button>'
          : '<button type="button" class="sv-btn is-soft is-sm" data-uact="toggle-active" data-id="' + u.id + '" title="恢复该账号登录与接口访问权限">启用</button>');

      var resetBtn = isSelf
        ? '<button type="button" class="sv-btn is-ghost is-sm" disabled title="本人改密请使用右上角「修改密码」">重置密码</button>'
        : '<button type="button" class="sv-btn is-ghost is-sm" data-uact="reset-pwd" data-id="' + u.id + '">重置密码</button>';

      html += '<tr>' +
        '<td><div class="user-cell">' +
          '<span class="u-avatar' + (isSelf ? ' is-me' : '') + '">' + esc(String(u.name || u.username || '?').slice(0, 1)) + '</span>' +
          '<div><div class="u-name">' + esc(u.name) +
            (isSelf ? ' <span class="sv-badge tone-primary">我</span>' : '') + '</div>' +
          '<div class="sv-sub">@' + esc(u.username) + ' · ID ' + u.id + '</div></div>' +
        '</div></td>' +
        '<td>' + roleBadge(u) + '</td>' +
        '<td><span style="font-size:12.5px;color:var(--sv-text-2);">' + esc(m.scope) + '</span></td>' +
        '<td>' + activeBadge + '</td>' +
        '<td><span class="sv-num" style="font-size:12.5px;">' + esc(fmtTime(u.createdAt)) + '</span></td>' +
        '<td class="is-right"><div class="user-ops">' +
          '<button type="button" class="sv-btn is-soft is-sm" data-uact="edit" data-id="' + u.id + '">编辑</button>' +
          resetBtn + toggleBtn +
        '</div></td>' +
        '</tr>';
    });

    wrap.innerHTML = html + '</tbody></table></div>';
  }

  function load() {
    if (!isAdmin()) return Promise.resolve();
    state.loading = true;
    render();
    return SV.api.getUsers().then(function (list) {
      state.users = Array.isArray(list) ? list : [];
      state.loading = false;
      render();
    }).catch(function (err) {
      state.loading = false;
      render();
      if ($('#usersTableWrap')) {
        $('#usersTableWrap').innerHTML = emptyHtml('alert', '账号列表加载失败', (err && err.message) || '请稍后重试');
      }
      if (err && Number(err.code) !== 401) SV.toast.error('加载失败', (err && err.message) || '请稍后重试');
    });
  }

  /* ---------------- 新建 / 编辑账号弹窗 ---------------- */

  function openCreate() {
    if (!isAdmin()) return;
    state.editingId = null;
    $('#userModalTitle').textContent = '新建账号';
    $('#userModalSub').textContent = '创建后账号即可登录系统，权限由所选角色严格限定';
    $('#umUsername').value = '';
    $('#umUsername').disabled = false;
    $('#umName').value = '';
    $('#umPassword').value = genPassword();
    $('#umPasswordField').hidden = false;
    $('#umStatusField').hidden = true;
    $('#umRole').disabled = false;
    $('#umRole').value = 'Operator';
    $('#umIsActive').value = '1';
    $('#umIsActive').disabled = false;
    $('#umSubmitBtn').innerHTML = SV.icon('check') + '创建账号';
    showFormError('#umFormError', '');
    SV.Modal.open($('#userModal'));
  }

  function openEdit(id) {
    if (!isAdmin()) return;
    var u = null;
    state.users.forEach(function (x) { if (Number(x.id) === Number(id)) u = x; });
    if (!u) return;
    state.editingId = u.id;
    var isSelf = Number(u.id) === myId();
    $('#userModalTitle').textContent = '编辑账号';
    $('#userModalSub').textContent = isSelf
      ? '本人账号：仅可修改姓名；角色与启停状态不能自行变更'
      : ('账号 @' + u.username + ' · 调整角色或状态后其旧登录凭证将立即失效');
    $('#umUsername').value = u.username;
    $('#umUsername').disabled = true;
    $('#umName').value = u.name;
    $('#umPasswordField').hidden = true;
    $('#umStatusField').hidden = false;
    $('#umRole').value = u.role;
    $('#umRole').disabled = isSelf;
    $('#umIsActive').value = u.isActive ? '1' : '0';
    $('#umIsActive').disabled = isSelf;
    $('#umSubmitBtn').innerHTML = SV.icon('check') + '保存修改';
    showFormError('#umFormError', '');
    SV.Modal.open($('#userModal'));
  }

  function submitUserForm() {
    var modal = $('#userModal');
    if (!isAdmin() || modal.__busy) return;

    var name = String($('#umName').value || '').trim();
    var role = $('#umRole').value;
    var isActive = $('#umIsActive').value === '1';

    if (!name || name.length > 50) return showFormError('#umFormError', '姓名不能为空且长度不能超过 50 个字符');

    if (state.editingId == null) {
      var username = String($('#umUsername').value || '').trim();
      var pwd = $('#umPassword').value || '';
      if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) return showFormError('#umFormError', '登录账号须为 3–32 位字母、数字或 . _ - 组合');
      var pwdErr = validatePwd(pwd, username);
      if (pwdErr) return showFormError('#umFormError', pwdErr);
      showFormError('#umFormError', '');
      setModalBusy(modal, true);
      SV.api.createUser({ username: username, password: pwd, name: name, role: role }).then(function () {
        SV.Modal.close(modal);
        SV.toast.success('账号已创建', '@' + username + '（' + name + '）现在可以登录系统');
        if (SV.api.refreshUserDirectory) SV.api.refreshUserDirectory();
        load();
      }).catch(function (err) {
        showFormError('#umFormError', (err && err.message) || '创建失败');
      }).then(function () { setModalBusy(modal, false); });
    } else {
      showFormError('#umFormError', '');
      setModalBusy(modal, true);
      SV.api.updateUser(state.editingId, { name: name, role: role, isActive: isActive }).then(function (updated) {
        SV.Modal.close(modal);
        SV.toast.success('账号已保存', '@' + updated.username + ' 的资料与权限已更新');
        if (Number(updated.id) === myId() && SV.auth.updateUser) {
          SV.auth.updateUser(updated);
          SV.initTopbar();
        }
        if (SV.api.refreshUserDirectory) SV.api.refreshUserDirectory();
        load();
      }).catch(function (err) {
        showFormError('#umFormError', (err && err.message) || '保存失败');
      }).then(function () { setModalBusy(modal, false); });
    }
  }

  function setModalBusy(modal, busy) {
    modal.__busy = busy;
    var btn = modal.querySelector('#umSubmitBtn, #rpSubmitBtn');
    if (btn) btn.disabled = busy;
  }

  /* ---------------- 重置密码弹窗 ---------------- */

  function openResetPwd(id) {
    if (!isAdmin()) return;
    var u = null;
    state.users.forEach(function (x) { if (Number(x.id) === Number(id)) u = x; });
    if (!u || Number(u.id) === myId()) return;
    state.resetTarget = u;
    $('#rpTargetSub').textContent = '账号：@' + u.username + ' · 姓名：' + u.name;
    $('#rpNewPwd').value = genPassword();
    showFormError('#rpFormError', '');
    SV.Modal.open($('#resetPwdModal'));
  }

  function submitResetPwd() {
    var modal = $('#resetPwdModal');
    if (!isAdmin() || modal.__busy || !state.resetTarget) return;
    var pwd = $('#rpNewPwd').value || '';
    var err = validatePwd(pwd, state.resetTarget.username);
    if (err) return showFormError('#rpFormError', err);
    showFormError('#rpFormError', '');
    setModalBusy(modal, true);
    var target = state.resetTarget;
    SV.api.resetUserPassword(target.id, pwd).then(function () {
      SV.Modal.close(modal);
      SV.toast.success('密码已重置', '@' + target.username + ' 的旧登录已全部失效，新密码为：' + pwd, { duration: 8000 });
    }).catch(function (err) {
      showFormError('#rpFormError', (err && err.message) || '重置失败');
    }).then(function () { setModalBusy(modal, false); });
  }

  /* ---------------- 启停账号 ---------------- */

  function toggleActive(id) {
    if (!isAdmin()) return;
    var u = null;
    state.users.forEach(function (x) { if (Number(x.id) === Number(id)) u = x; });
    if (!u || Number(u.id) === myId()) return;
    var nextActive = !u.isActive;
    SV.confirm({
      title: nextActive ? '启用该账号？' : '停用该账号？',
      subtitle: '@' + u.username + '（' + u.name + '）',
      html: nextActive
        ? '启用后该账号将恢复登录与接口访问权限（权限角色：' + (ROLE_META[u.role] ? ROLE_META[u.role].label : u.role) + '）。'
        : '停用后该账号<strong>立即无法登录</strong>，且所有已签发的 Token 立即失效（正在操作的页面下一次请求即被踢回登录页）。历史单据与流水记录仍会保留。',
      tone: nextActive ? 'success' : 'warn',
      icon: nextActive ? 'checkCircle' : 'shield',
      confirmText: nextActive ? '确认启用' : '确认停用'
    }).then(function (ok) {
      if (!ok) return;
      return SV.api.updateUser(u.id, { name: u.name, role: u.role, isActive: nextActive }).then(function () {
        SV.toast.success(nextActive ? '账号已启用' : '账号已停用', '@' + u.username + (nextActive ? ' 已恢复访问' : ' 已被立即下线'));
        load();
      }).catch(function (err) {
        SV.toast.error('操作失败', (err && err.message) || '请稍后重试');
      });
    });
  }

  function bindEvents() {
    $('#btnCreateUser').addEventListener('click', openCreate);
    $('#btnRefreshUsers').addEventListener('click', load);
    $('#userSearch').addEventListener('input', SV.debounce(function () {
      state.keyword = this.value || '';
      render();
    }, 150));
    $('#userRoleFilter').addEventListener('change', function () { state.role = this.value; render(); });
    $('#userStatusFilter').addEventListener('change', function () { state.status = this.value; render(); });

    $('#usersTableWrap').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-uact]');
      if (!btn || btn.disabled) return;
      var action = btn.getAttribute('data-uact');
      var id = Number(btn.getAttribute('data-id'));
      if (action === 'edit') openEdit(id);
      else if (action === 'reset-pwd') openResetPwd(id);
      else if (action === 'toggle-active') toggleActive(id);
    });

    $('#umGenPwd').addEventListener('click', function () {
      var inp = $('#umPassword');
      inp.value = genPassword();
      inp.focus();
      inp.select();
    });
    $('#rpGenPwd').addEventListener('click', function () {
      var inp = $('#rpNewPwd');
      inp.value = genPassword();
      inp.focus();
      inp.select();
    });

    SV.Modal.bind($('#userModal'));
    SV.Modal.bind($('#resetPwdModal'));
    $('#userForm').addEventListener('submit', function (e) { e.preventDefault(); submitUserForm(); });
    $('#umSubmitBtn').addEventListener('click', submitUserForm);
    $('#rpForm').addEventListener('submit', function (e) { e.preventDefault(); submitResetPwd(); });
    $('#rpSubmitBtn').addEventListener('click', submitResetPwd);
  }

  SV.UsersAdmin = {
    init: function () {
      if (state.initialized || !isAdmin()) return false;
      state.initialized = true;
      bindEvents();
      load();
      return true;
    },
    render: function () {
      if (!isAdmin()) return;
      render();
      if (!state.users.length && !state.loading) load();
    },
    count: function () { return state.users.length; },
    reload: load
  };
  // 与 admin.js 约定挂载点名称兼容
  window.SVUsersAdmin = SV.UsersAdmin;
})();
