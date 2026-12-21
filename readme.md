# SyncVault — 多仓实时库存与智能调度系统

**SyncVault** 是一款面向中小型仓储与供应链场景的轻量级多仓协同管理平台（WMS）。系统通过 **“管理后台 + 仓库作业大屏 + 库存监控看板”** 三端实时联动，解决传统仓储管理中账目易出错、跨仓调度滞后及断货预警不及时等痛点。

---

## 核心特性

* **高并发防超卖**：基于 SQL Server 事务与乐观锁（`RowVersion`）机制，确保多端并发出入库时账实一致，杜绝负库存。
* **多屏实时同步**：依托 ASP.NET Core SignalR 按仓库分组推送，新任务下发瞬间直达对应仓库大屏并触发提示音。
* **跨仓智能调拨**：支持完整单据状态流转（`Pending` 待处理 → `InTransit` 在途 → `Completed` 已签收），自动维护可用库存与锁定库存。
* **低库存红灯预警**：商品库存跌破安全警戒线时，系统自动向管理端推送实时告警，辅助及时补货。
* **全链路流水追溯**：遵循“结果表 + 流水表”分离设计，每一笔库存变动均有据可查。

---

## 技术栈

| 端 | 核心技术 |
| :--- | :--- |
| **后端** | C#、ASP.NET Core Web API、SignalR、Swagger |
| **数据库** | Microsoft SQL Server（事务控制、并发锁、多表关联） |
| **前端** | 原生 HTML5 / CSS3 / JavaScript (ES6+ Fetch API)、Bootstrap 5.3.3、ECharts 5.5.1、`@microsoft/signalr` 8.0.7 |

> 前端引用的第三方库均已下载到 `frontend/vendor/`，离线环境也能直接运行，不依赖外网 CDN。

---

## 开发进度

| 模块 | 状态 | 说明 |
| :--- | :---: | :--- |
| 前端三端页面 | ✅ 已完成 | 管理后台、仓库作业大屏、库存监控看板 |
| 前端数据层与实时通信 | ✅ 已完成 | 原生 `fetch()` 对接 REST 接口 + SignalR 监听推送 + 本地 Mock 演示后端 |
| 前端端到端自测 | ✅ 已通过 | 无头浏览器跑通「建单 → 大屏接单 → 发货 → 签收 → 看板刷新 → 低库存预警」全链路，30 项断言全部通过，三页控制台无报错 |
| 后端 Web API / SignalR Hub | ✅ 已完成 | 8 个 REST 接口 + `InventoryHub`，事务 + `RowVersion` 乐观锁防超卖，统一响应与全局异常处理（待联调） |
| 数据库脚本 `docs/init.sql` | ✅ 已完成 | 建库建表脚本（可重复执行）与初始测试数据 |

---

## 项目目录结构

```text
SyncVault/
├── docs/                        # 共享文档与数据库脚本
│   ├── API.md                   # 前后端接口契约文档
│   └── init.sql                 # SQL Server 建表脚本与初始测试数据
├── backend/                     # 后端项目目录 (ASP.NET Core Web API)
│   └── SyncVault.Api/
├── frontend/                    # 前端项目目录 (原生 Web)
│   ├── index.html               # 管理后台（单据中心 / 商品管理 / 仓库管理 / 库存流水）
│   ├── screen.html              # 仓库作业大屏（实时接收拣货 / 调拨任务）
│   ├── dashboard.html           # 库存水位与数据可视化看板
│   ├── css/
│   │   ├── common.css           # 设计变量与公共组件样式（顶栏、按钮、表单、表格、弹窗、Toast）
│   │   ├── admin.css            # 管理后台专属样式
│   │   ├── screen.css           # 作业大屏深色高对比主题
│   │   └── dashboard.css        # 监控看板与水位卡片样式
│   ├── js/
│   │   ├── config.js            # 全局配置（接口地址、操作员、Mock 模式、超时）
│   │   ├── mock.js              # 本地演示后端（模拟 REST 接口 + 实时事件 + 数据持久化）
│   │   ├── api.js               # 统一封装后端 HTTP 请求（fetch / 超时 / 统一响应解包）
│   │   ├── signalr-client.js    # 统一封装 SignalR 实时推送（自动重连 + Mock 适配器）
│   │   ├── common.js            # 公共工具（图标、Toast、Modal、确认框、格式化、数字动画）
│   │   ├── admin.js             # 管理后台页面逻辑
│   │   ├── screen.js            # 仓库作业大屏页面逻辑
│   │   └── dashboard.js         # 库存监控看板页面逻辑
│   ├── assets/
│   │   └── notify.wav           # 新任务提示音（双音上行提示）
│   └── vendor/                  # 本地化的第三方库
│       ├── bootstrap/           # Bootstrap 5.3.3
│       ├── echarts/             # ECharts 5.5.1
│       └── signalr/             # @microsoft/signalr 8.0.7
├── .gitignore
└── readme.md
```

---

## 前端功能说明

### 1. 管理后台（`frontend/index.html`）

顶栏提供「管理后台 / 作业大屏 / 监控看板」三端入口，右侧为实时通道状态、低库存预警铃铛与当前操作员；左侧导航含四个视图并显示数量角标。

**单据中心**

* 统计卡：待处理单据、在途单据、今日已完成、低库存预警（商品数）。
* 筛选与分页：状态分段（全部 / 待处理 / 在途 / 已完成，带实时计数）、按仓库筛选（发货仓或收货仓命中即可），单据列表每页 8 条。
* 行内操作：待处理入库单「确认入库」；待处理出库 / 调拨单「确认发货」；在途单据「确认签收」。操作前弹出确认框，列明商品数量与库存影响（如发货将扣减可用库存并计入在途锁定）。
* 已完成单据显示「已入库 / 已签收」状态文本。

**新建单据弹窗**

* 单据类型三选一：入库单 / 出库单 / 调拨单；切换类型时自动调整仓库字段的标签、显隐与校验规则。
* 流转仓库：入库单只需收货仓、出库单只需发货仓、调拨单需发货仓 + 收货仓，并支持一键交换。
* 商品明细：可增删多行，每行选择商品与数量；实时提示所选发货仓的可用库存及发货后余量；阻止重复商品、超过可用库存、非正整数数量等非法输入。
* 提交成功后刷新列表并关闭弹窗，单据经实时通道推送至对应仓库的作业大屏。

**商品管理**

* 按 SKU 编码或商品名称搜索。
* 表格展示每个商品在各仓的可用库存标签，低于安全库存的标签标红；提供「查看流水」入口（带商品筛选跳转到库存流水）。
* 「新增商品」弹窗：校验 SKU 唯一性、计量单位与安全库存；新商品自动在全部仓库建立库存档案（初始可用库存为 0）。

**仓库管理**

* 表格展示仓库编码、地址、负责人与库存概况（SKU 数、可用库存、在途锁定、预警项数）。
* 「查看库存」弹窗：展示该仓 SKU 数、可用合计、在途锁定合计、预警项数，以及逐商品的可用库存 / 在途锁定 / 安全库存 / 状态明细。

**库存流水**

* 支持按仓库、商品筛选与重置，分页每页 12 条。
* 展示变动时间、仓库、商品、变动类型（入库 / 出库 / 调拨发出 / 调拨接收等）、正负变动数量、变动后可用库存、关联单据与操作人。

**低库存预警**

* 右上角铃铛接收 `ReceiveLowStockAlert` 推送，更新角标与预警面板，并弹出 Toast；面板可逐条或一键清空。
* 演示模式下左侧栏提供「重置演示数据」，可恢复初始单据、商品与流水。

### 2. 仓库作业大屏（`frontend/screen.html`）

* **深色高对比主题**：面向仓库大屏 / 电视展示，卡片流按「待处理任务 / 在途任务 / 今日已完成」三列泳道排列（今日已完成仅展示最近 12 条）。
* **仓库切换**：顶部选择当前仓库后调用 `JoinWarehouseGroup(warehouseId)` 订阅该仓推送；卡片只对当前仓展示可执行按钮，其余显示「等待 X 仓发货」「运输在途 · 等待 X 仓签收」等提示。
* **任务卡片**：展示单据类型、单号、流转路径、商品明细、等待时长（待处理任务等待达到 30 分钟标红）以及「确认发货 / 确认入库 / 确认签收」按钮；点击后弹出确认框说明库存影响。
* **新任务提醒**：收到 `ReceiveNewOrder` 时把新卡片动态插入对应泳道（带高亮与泳道闪烁动画），并播放 `assets/notify.wav` 提示音。若浏览器限制自动播放，会显示横幅提示点击页面任意位置解锁；右上角可静音（偏好写入 `localStorage`）。
* **辅助功能**：实时时钟、全屏切换、手动刷新、每 30 秒自动刷新，以及三端页面跳转入口。

### 3. 库存监控看板（`frontend/dashboard.html`）

* **KPI 卡片**：库存总量、可用库存、在途锁定、低库存预警（涉及商品数）。
* **仓库库存水位（CSS Grid）**：`grid-template-columns: repeat(auto-fit, minmax(290px, 1fr))` 自适应排列水位卡；水位 = 各仓可用库存 ÷ 目标库存（安全库存 × 3）：
  * ≥ 70%：绿色「充足」
  * 40% – 70%：黄色「关注」
  * < 40%：红色「告急」
  水位条上标出 40% 与 70% 刻度线，卡片内同时显示可用库存、在途锁定、安全库存与目标库存。
* **ECharts 统计图**：
  * 各仓库存概览：可用库存 + 在途锁定堆叠柱状图；
  * 各仓可用库存占比：环形图；
  * 商品库存 TOP 8：横向条形图。
* **低库存预警清单**：列出可用库存低于安全库存的仓库商品，随推送实时更新。
* **实时刷新**：监听 `ReceiveNewOrder` / `ReceiveOrderStatusChanged` / `ReceiveLowStockAlert` 后自动重新拉取数据；窗口尺寸变化时图表自适应重绘。

### 4. 数据层与实时通信

* **`js/config.js`**：集中配置 `apiBase`（默认 `http://localhost:5000/api`）、`hubUrl`（默认 `http://localhost:5000/hubs/inventory`）、当前操作员与 `mock` 模式。
* **`js/api.js`**：基于原生 `fetch()` 封装 `docs/API.md` 约定的 8 个接口——`GET /warehouses`、`GET /products`、`POST /products`、`GET /inventories`、`GET /inventory-logs`、`GET /orders`、`POST /orders`、`PATCH /orders/{id}/status`；统一解包 `{ code, message, data }` 响应，处理超时与错误提示。
* **`js/signalr-client.js`**：封装 `@microsoft/signalr`，连接 `/hubs/inventory`，监听 `ReceiveNewOrder`、`ReceiveOrderStatusChanged`、`ReceiveLowStockAlert`；断线后按 0 / 2 / 5 / 10 / 30 秒自动重连，重连成功后自动重新加入已订阅的仓库分组。
* **`js/mock.js`**：当后端不可用时自动接管请求，在浏览器本地模拟全部接口与推送事件。数据持久化在 `localStorage`，通过 `BroadcastChannel` / `storage` 事件在多个标签页之间实时广播（例如管理后台新建单据，另一个标签页的作业大屏立即收到新任务）。内置 3 个仓库、10 个商品、12 张示例单据（6 已完成 / 2 在途 / 4 待处理）及对应流水，并模拟 80–220ms 网络延迟。
* **`js/common.js`**：公共 UI 工具，包括内联 SVG 图标、Toast、Modal、确认框、日期 / 数字格式化、数字滚动动画与顶栏初始化。

**数据模式切换**

`config.js` 中 `mock` 支持三种取值：

| 取值 | 行为 |
| :--- | :--- |
| `'auto'`（默认） | 先探测 `GET /warehouses`，后端在线走真实接口，探测失败自动切换为本地演示数据 |
| `'always'` | 始终使用本地演示数据 |
| `'never'` | 始终使用真实后端，探测失败直接报错 |

也可以在地址栏临时覆盖：`?mock=1` 强制演示模式，`?mock=0` 强制真实后端。顶部状态胶囊会显示当前处于「实时已连接 / 演示模式 · Mock / 重连中」等状态。

---

## 快速开始

### 1. 环境准备

* 现代浏览器（Chrome / Edge）及本地静态服务器（推荐 VS Code 的 **Live Server** 插件，或 `python -m http.server`）
* 联调后端时另需：[.NET SDK 10.0+](https://dotnet.microsoft.com/)（以 `SyncVault.Api.csproj` 中的 `TargetFramework` 为准）、Microsoft SQL Server（2019 及以上版本）

### 2. 仅启动前端（本地演示模式，无需后端与数据库）

1. 在 `frontend/` 目录启动静态服务器，例如：

   ```bash
   cd frontend
   python -m http.server 8765
   ```

   或使用 VS Code Live Server 打开 `frontend/index.html`。

2. 浏览器访问 `http://127.0.0.1:8765/index.html`（管理后台）、`screen.html`（作业大屏）、`dashboard.html`（监控看板）。
3. 后端未启动时，页面会自动进入 Mock 演示模式；建议同时打开管理后台与作业大屏两个标签页体验实时联动。
4. 演示数据保存在浏览器 `localStorage`，可在管理后台左侧栏点击「重置演示数据」恢复初始状态。

> 提示：直接双击以 `file://` 方式打开页面时，多标签页的 Mock 实时广播可能受浏览器限制，建议通过本地静态服务器访问。

### 3. 初始化数据库（联调真实后端时）

1. 在 SQL Server (SSMS) 中执行 `docs/init.sql`：脚本会自动创建数据库 `SyncVaultDB`、表结构并导入测试数据（可重复执行）。

### 4. 启动后端服务

1. 打开 `backend/SyncVault.Api/appsettings.json`，修改数据库连接字符串 `DefaultConnection` 为本地 SQL Server 配置。
2. 在 `backend/SyncVault.Api` 目录下运行：

   ```bash
   dotnet run
   ```

3. 启动后可访问 `http://localhost:5000/swagger` 查看并调试所有 API 接口（具体端口以控制台输出为准）。

### 5. 前端接入真实后端

1. 打开 `frontend/js/config.js`，确认 `apiBase` 与 `hubUrl` 和后端实际地址一致（默认 `http://localhost:5000`）。
2. 刷新三个页面即可；`mock: 'auto'` 会自动探测并切换到真实接口，顶部状态胶囊显示实时连接状态。
3. 真实后端模式下，大屏需调用 `JoinWarehouseGroup(warehouseId)`；管理后台与看板需调用 `JoinManagerGroup()` 才能收到低库存告警（见 `docs/API.md` 第三节）。

---

## 协作与文档

* **接口规范**：前后端所有字段与状态码以 `docs/API.md` 和后端 Swagger 为准。
* **前端约定**：
  * 所有 HTTP 请求集中在 `frontend/js/api.js`，页面代码不直接调用 `fetch()`；
  * 所有实时事件监听通过 `frontend/js/signalr-client.js` 注册，页面代码不直接操作 `HubConnection`；
  * 后端地址等环境相关配置只改 `frontend/js/config.js`。
* **Git 提交规范**：
  * `feat(backend):` / `feat(frontend):` 新增功能
  * `fix:` 修复 Bug
  * `docs:` 更新接口文档或 SQL 脚本
  * `[API变更]` 涉及接口字段调整时务必标注并同步队友
