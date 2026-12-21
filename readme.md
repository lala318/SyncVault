```markdown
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
| **前端** | 原生 HTML5 / CSS3 / JavaScript (ES6+ Fetch API)、Bootstrap、ECharts、`@microsoft/signalr` |

---

## 项目目录结构

```text
SyncVault/
├── docs/                   # 共享文档与数据库脚本
│   ├── API.md              # 前后端接口契约文档
│   └── init.sql            # SQL Server 建表脚本与初始测试数据
├── backend/                # 后端项目目录 (ASP.NET Core Web API)
│   └── SyncVault.Api/
├── frontend/               # 前端项目目录 (原生 Web)
│   ├── index.html          # 管理后台（商品/仓库管理、发起单据、流水查询）
│   ├── screen.html         # 仓库作业大屏（实时接收拣货/调拨任务）
│   ├── dashboard.html      # 库存水位与数据可视化看板
│   ├── css/
│   ├── js/
│   │   ├── api.js          # 统一封装后端 HTTP 请求
│   │   └── signalr-client.js # 统一封装 SignalR 实时推送监听
│   └── assets/             # 提示音等静态资源
├── .gitignore
└── README.md

```

---

## 快速开始

### 1. 环境准备

* [.NET SDK 8.0+](https://dotnet.microsoft.com/)（或 Visual Studio 2022）
* Microsoft SQL Server（2019 及以上版本）
* 现代浏览器（Chrome / Edge）及本地静态服务器（推荐 VS Code 的 **Live Server** 插件）

### 2. 初始化数据库

1. 在 SQL Server (SSMS) 中新建数据库 `SyncVaultDB`。
2. 执行 `docs/init.sql` 脚本，完成表结构创建与测试数据导入。

### 3. 启动后端服务

1. 打开 `backend/SyncVault.Api/appsettings.json`，修改数据库连接字符串 `DefaultConnection` 为本地 SQL Server 配置。
2. 在 `backend/SyncVault.Api` 目录下运行：
```bash
dotnet run

```


3. 启动后可访问 `http://localhost:5000/swagger` 查看并调试所有 API 接口（具体端口以控制台输出为准）。

### 4. 启动前端页面

1. 打开 `frontend/js/api.js`，确认 `BASE_URL` 与后端运行端口一致。
2. 使用 VS Code 的 **Live Server** 打开 `frontend/index.html`、`screen.html` 和 `dashboard.html` 即可体验三屏联动。

---

## 协作与文档

* **接口规范**：前后端所有字段与状态码以 `docs/API.md` 和后端 Swagger 为准。
* **Git 提交规范**：
* `feat(backend):` / `feat(frontend):` 新增功能
* `fix:` 修复 Bug
* `docs:` 更新接口文档或 SQL 脚本
* `[API变更]` 涉及接口字段调整时务必标注并同步队友



```

```