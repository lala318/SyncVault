/**
 * SyncVault 前端全局配置
 * 接口契约见 docs/API.md
 */
window.SV_CONFIG = {
  // 后端 Web API 基地址（开发阶段按实际端口调整）
  apiBase: 'http://localhost:5000/api',

  // SignalR Hub 地址
  hubUrl: 'http://localhost:5000/hubs/inventory',

  // 当前操作员（POST /orders、PATCH /orders/{id}/status 需要 operatorId）
  operator: { id: 1, name: '潘子衡', role: '仓储主管' },

  // 数据模式：
  //   'auto'   自动探测：后端在线走真实接口；探测不到时自动切换为浏览器本地演示数据（Mock）
  //   'always' 始终使用本地演示数据
  //   'never'  始终使用真实后端（探测失败也直接报错）
  // 也可在地址栏用 ?mock=1 / ?mock=0 临时强制切换
  mock: 'auto',

  // 真实接口请求超时（毫秒）
  requestTimeout: 8000,

  // 自动探测后端是否在线的超时（毫秒）
  probeTimeout: 1800
};
