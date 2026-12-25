# 通用库存与调度系统接口文档（一期 MVP）

## 一、接口契约

### 1. 全局约定

* **Base URL**：`http://localhost:5000/api`（开发阶段按实际端口调整）
* **数据格式**：统一使用 `JSON`，字段名采用**小驼峰命名（camelCase）**（ASP.NET Core 默认序列化规范）。
* **统一响应结构**：

```json
{
  "code": 200,          // 200=成功，400=参数/业务错误（如库存不足），409=并发冲突，500=服务器异常
  "message": "success", // 失败时返回具体提示，前端可直接弹窗展示
  "data": {}            // 具体业务数据（对象或数组）
}
```

---

### 2. 核心 RESTful 接口清单

> **登录鉴权约定（新增）**：
> - 除 `POST /api/auth/login` 与 `GET /api/health` 外，所有 REST 接口均要求请求头携带 `Authorization: Bearer <token>`；未携带或 Token 失效返回 **401**（响应体仍为 `{code, message, data}`）。
> - SignalR 连接 `/hubs/inventory` 也需认证：浏览器端通过 `?access_token=<token>` 传递（`@microsoft/signalr` 的 `accessTokenFactory` 会自动处理）。
> - 单据创建（`POST /orders`）与状态流转（`PATCH /orders/{id}/status`）中的 `operatorId` 由后端根据当前登录用户强制写入，前端可不传或原样传登录用户 id。

| 模块 | 请求方式与路径 | 功能说明 | 核心请求参数 / Body 示例 |
| --- | --- | --- | --- |
| **健康检查** | `GET /health` | 匿名探活接口（无需 Token，前端用于探测后端是否在线，避免未登录 401） | 无 |
| **认证** | `POST /auth/login` | 账号密码登录（无需 Token），返回 `{ token, tokenType, expiresAt, user }` | `{"username": "admin", "password": "123456"}` |
| **认证** | `GET /auth/me` | 根据 Token 获取当前登录用户信息 | 无 |
| **认证** | `PUT /auth/password` | 本人修改密码（校验原密码），成功后其它会话旧 Token 全部失效，返回当前会话新 Token 与用户信息 | `{"oldPassword": "...", "newPassword": "..."}` |
| **账号** | `GET /users/directory` | 最小用户姓名目录（任意已登录角色可读，仅含 `id`、`name`，供单据/流水显示操作人） | 无 |
| **账号** | `GET /users` | **仅 Admin**：账号列表（含 `isActive`、`createdAt`） | Query: `?keyword=&role=Admin&isActive=true`（均可选） |
| **账号** | `POST /users` | **仅 Admin**：新建账号 | `{"username": "zhangsan", "password": "...", "name": "张三", "role": "Operator"}` |
| **账号** | `PUT /users/{id}` | **仅 Admin**：修改姓名 / 角色 / 启停状态 | `{"name": "张三", "role": "Operator", "isActive": true}` |
| **账号** | `PUT /users/{id}/password` | **仅 Admin**：重置他人密码（不可重置本人；被重置账号所有旧会话立即失效） | `{"newPassword": "..."}` |
| **仓库** | `GET /warehouses` | 获取所有仓库列表 | 无 |
| **仓库** | `POST /warehouses` | 新建仓库 | `{"name": "D仓", "address": "北京市...", "targetStock": 3000}`（`targetStock` 可空） |
| **仓库** | `PUT /warehouses/{id}` | 修改仓库信息 / 目标库存 | 同 `POST /warehouses`（整体更新） |
| **仓库** | `DELETE /warehouses/{id}` | 删除仓库 | 仅允许删除无关联单据、无流水且库存全为 0 的仓库 |
| **商品** | `GET /products` | 获取商品 SKU 列表 | Query: `?keyword=螺丝`（可选） |
| **商品** | `POST /products` | 新增商品 SKU | `{"skuCode": "SKU001", "name": "M6螺丝", "unit": "盒", "safetyStock": 50}` |
| **商品** | `PUT /products/{id}` | 修改商品信息与安全库存预警线 | 同 `POST /products`（整体更新） |
| **库存** | `GET /inventories` | 查询实时库存与水位 | Query: `?warehouseId=1`（返回含 `availableQty`、`lockedQty`、`isWarning`） |
| **流水** | `GET /inventory-logs` | 查询库存变动流水 | Query: `?warehouseId=1&productId=2` |
| **单据** | `GET /orders` | 获取单据列表（大屏/后台） | Query: `?warehouseId=1&status=Pending` |
| **单据** | `POST /orders` | **仅 Admin / Operator**：创建入库/出库/调拨单 | 见下方详细 JSON |
| **单据** | `PATCH /orders/{id}/status` | 流转单据状态（发货/出库/入库/签收；`Cancelled` **仅 Admin / Operator**） | `{"targetStatus": "InTransit", "operatorId": 1}` |

**核心接口 `POST /api/orders` 请求示例：**

```json
{
  "orderType": "Transfer",  // Inbound(入库) | Outbound(出库) | Transfer(调拨)
  "fromWarehouseId": 1,     // 调拨或出库时必填
  "toWarehouseId": 2,       // 调拨或入库时必填
  "operatorId": 1,
  "items": [
    { "productId": 101, "quantity": 20 },
    { "productId": 102, "quantity": 5 }
  ]
}
```

> **状态流转约定**：`Pending`（待处理）-> `InTransit`（已发货/在途，此时扣减发货仓可用库存）-> `Completed`（已完成/已签收，此时增加收货仓可用库存）。
> 具体的库存口径以下文「三、后端实现补充约定」为准。

---

### 3. SignalR 实时推送契约

* **连接地址**：`http://localhost:5000/hubs/inventory`（需登录，连接 URL 由客户端自动附带 `?access_token=<token>`）
* **前端调用后端（进组）**：
  * `JoinWarehouseGroup(warehouseId)`：仓库大屏打开时调用，加入对应仓库的推送组。
* **后端推送前端（监听事件）**：
  * `ReceiveNewOrder(orderDto)`：有新任务到达时触发，大屏插入新卡片并播放提示音。
  * `ReceiveOrderStatusChanged(orderId, newStatus)`：单据状态变更时触发，大屏更新卡片状态或移除。
  * `ReceiveLowStockAlert(alertDto)`：库存跌破安全线时触发，管理端弹出红灯告警。

```json
// alertDto 示例
{ "warehouseName": "A仓", "productName": "M6螺丝", "currentQty": 12, "safetyStock": 50 }
```

---

## 二、开发过程中需要调整契约怎么处理？

前后端并行开发时，**契约变动是必然的**（比如写到一半发现少传了一个字段，或者状态枚举不够用）。两人团队不需要搞复杂的审批流程，守住下面 4 条规矩就不会翻车：

1. **遵循“只增不改”的兼容原则**
   * **新增字段**：后端需要多返回一个字段（如加个 `remark` 备注），直接加在 JSON 里即可，前端不读取它也不会报错。
   * **修改/删除字段**：严禁一方悄悄改名（比如把 `qty` 改成 `quantity`）或改数据类型（把数字改成字符串）。如果必须改，**双方先口头/微信对齐，约定在同一个时间点一起改并提交代码**。

2. **以 Git 里的 `API.md` + Swagger 为唯一真相源**
   * `API.md` 放在 `docs/` 目录下。谁提出改接口，谁负责先改 `API.md` 并同步给对方。
   * 后端在 C# 代码里改完 DTO 后，Swagger 页面会自动更新。在 Git 提交记录里加上前缀，例如：`[API变更] orders接口新增remark字段`，方便前端拉取代码时一眼看到变化。

3. **前端把所有请求集中在 `api.js` 中管理**
   * 不要把 `fetch('/api/orders')` 散落在各个 HTML 页面里。前端单独建一个 `api.js` 封装所有请求和数据解析。
   * 这样哪怕后期后端把某个接口路径或字段名改了，前端也只需要改 `api.js` 里的这一处，不用满世界去翻页面代码。

4. **遇到阻塞先用 Mock，别干等**
   * 如果前端急需某个新字段画页面，但后端还在修 Bug 没空加，双方先定好字段名，前端直接在 `api.js` 里写一行默认值兜底（如 `const remark = item.remark || '暂无备注'`），等后端写完推上来就能无缝衔接。

---

## 三、后端实现补充约定（只增不改，不影响上文契约）

* **HTTP 状态码** 与响应体 `code` 一致：200 / 400 / 404（资源不存在，新增）/ 409 / 500。
* **常见错误对应关系**

  | code | 场景 |
  | --- | --- |
  | 400 | 参数校验失败；库存不足；SKU 已存在；不允许的状态流转；引用的商品/仓库不存在 |
  | 401 | 未登录 / Token 过期 / 账号被停用 / 角色权限被调整 / 密码被重置或修改导致 `TokenVersion` 变化。前端收到后清除会话并跳转 `login.html` |
  | 403 | 已登录但角色权限不足（如非 Admin 调用 `/api/users` 或增删改仓库、Screen 角色新增商品）；管理员尝试自降角色 / 停用本人（403）；停用账号尝试登录（403） |
  | 404 | 单据不存在 |
  | 409 | 乐观锁并发冲突（`RowVersion` 不一致）；数据库死锁/锁超时；单据号等唯一键冲突。前端收到后刷新数据并重试即可 |
  | 500 | 其它未预期的服务器异常 |

* **登录与角色约定**
  * 密码使用 PBKDF2-SHA256（100000 次迭代）哈希存储于 `dbo.Users` 表，JWT 使用 HMAC-SHA256 签发，默认有效期 12 小时（`appsettings.json` → `Jwt` 节可配置）。
  * 初始账号（密码均为 `123456`）：
    * `admin`：潘子衡，`role = Admin`（`roleLabel = 仓储主管`）——全部权限，含仓库增删改与**账号管理**（`/api/users` 全部管理端点仅限 Admin）。
    * `lina`：李娜，`role = Operator`（`roleLabel = 调度专员`）——可建单、流转单据、增改商品；不可增删改仓库、不可访问账号管理（403）。
    * `screen`：王强，`role = Screen`（`roleLabel = 仓库作业员`）——可查看数据与在大屏流转单据（发货/出库/入库/签收）；不可建单、不可取消单据、不可增删改仓库或商品、不可访问账号管理（403）。
  * **严格权限即时生效机制**：
    * `Users` 表含 `TokenVersion` 列，JWT 携带 `tv` 声明；认证处理器每次请求查库核对 `IsActive` 与 `TokenVersion`，并以数据库最新 `Role` / `Name` 构建身份。
    * 因此「停用账号」「调整角色」「管理员重置密码」「本人修改密码」后，旧 Token **立即返回 401**，无需等待 JWT 自然过期。
    * 防误锁保护：禁止修改本人角色、禁止停用本人、禁止通过重置密码接口绕过原密码改本人密码；系统采用串行化事务保证始终至少保留一名启用的 Admin。
    * 账号不提供物理删除接口（仅支持停用/启用），确保历史单据与库存流水的操作人审计可追溯。
    * 账号/密码规则：账号 `3–32` 位 `[A-Za-z0-9_.-]` 且创建后不可改、不区分大小写唯一；角色仅限 `Admin / Operator / Screen`；密码 `6–64` 位、不含空白字符、至少含一个数字、不能与账号相同。
  * `login` 返回的 `user` 结构：`{ id, username, name, role, roleLabel }`；`expiresAt` 为本地时间字符串。
  * 前端登录状态保存在 `localStorage`（勾选记住我）或 `sessionStorage`，键名 `syncvault_auth_v1`。

* **枚举** 一律用字符串：`orderType` = `Inbound | Outbound | Transfer`；`status` = `Pending | InTransit | Completed | Cancelled`（`Cancelled` 为新增状态）。
* **库存口径**：`availableQty` 为可用库存，`lockedQty` 为被未完成单据占用的库存；`isWarning = availableQty <= safetyStock`。
* **状态流转与库存变化**

  | 单据 | 创建 (Pending) | 流转 | 取消 (Pending→Cancelled) |
  | --- | --- | --- | --- |
  | Inbound | 不动库存 | `Pending→Completed`：收货仓可用 +qty | 不动库存 |
  | Outbound | 发货仓 可用 -qty，锁定 +qty（库存不足返回 400） | `Pending→Completed`：锁定 -qty | 锁定 -qty，可用 +qty |
  | Transfer | 同 Outbound | `Pending→InTransit`：发货仓锁定 -qty；`InTransit→Completed`：收货仓可用 +qty | 同 Outbound（仅 Pending 可取消） |

* `GET /orders?warehouseId=` 匹配「调出仓或调入仓」；另支持 `orderType` 过滤。`GET /inventories` 另支持 `productId`；`GET /inventory-logs` 另支持 `orderId`、`limit`（默认 200，最大 1000）。
* 流水 `changeType`：`Lock | Unlock | Deduct | Receive`，字段含 `availableDelta / lockedDelta / availableAfter / lockedAfter`。
* **低库存告警触发时机**：可用库存只会在「创建出库/调拨单」时减少，因此只在创建单据时判断 `availableQty <= safetyStock` 并推送告警；取消、发货、签收、入库只会增加可用库存或扣减锁定库存，不会触发新告警。
* **SignalR 补充**
  * 新增 `JoinManagerGroup()`：管理后台 / 看板连接后调用，才能收到 `ReceiveLowStockAlert`（低库存告警只推送给该组）。
  * `ReceiveNewOrder`：入库单推给收货仓；出库/调拨单推给发货仓；调拨单发货后再推给收货仓（待签收）。
  * `ReceiveOrderStatusChanged(orderId, newStatus)`：推给该单涉及的所有仓库组，`newStatus` 为字符串。
  * `alertDto` 新增字段：`warehouseId`、`productId`、`skuCode`。
