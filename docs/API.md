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
  | Outbound | 发货仓 可用 -qty，锁定 +qty（库存不足返回 400） | `Pending→InTransit`：发货仓锁定 -qty（货物转入在途）；`InTransit→Completed`：外部客户签收完成，仅更新状态、库存不再变动 | 锁定 -qty，可用 +qty（仅 Pending 可取消） |
  | Transfer | 同 Outbound | `Pending→InTransit`：发货仓锁定 -qty；`InTransit→Completed`：收货仓可用 +qty | 同 Outbound（仅 Pending 可取消） |

* `GET /orders?warehouseId=` 匹配「调出仓或调入仓」；另支持 `orderType` 过滤。`GET /inventories` 另支持 `productId`；`GET /inventory-logs` 另支持 `orderId`、`limit`（默认 200，最大 1000）。
* 流水 `changeType`：`Lock | Unlock | Deduct | Receive`，字段含 `availableDelta / lockedDelta / availableAfter / lockedAfter`。
* **低库存告警触发时机**：可用库存只会在「创建出库/调拨单」时减少，因此只在创建单据时判断 `availableQty <= safetyStock` 并推送告警；取消、发货、签收、入库只会增加可用库存或扣减锁定库存，不会触发新告警。
* **SignalR 补充**
  * 新增 `JoinManagerGroup()`：管理后台 / 看板连接后调用，才能收到 `ReceiveLowStockAlert`（低库存告警只推送给该组）。
  * `ReceiveNewOrder`：入库单推给收货仓；出库/调拨单推给发货仓；调拨单发货后再推给收货仓（待签收）。
  * `ReceiveOrderStatusChanged(orderId, newStatus)`：推给该单涉及的所有仓库组，`newStatus` 为字符串。
  * `alertDto` 新增字段：`warehouseId`、`productId`、`skuCode`。

---

## 四、客户购买端（Shop）与跨仓拆单接口契约（二期新增）

> 本节为独立面向客户的购买端（Shop Client）接口契约，所有对现有接口的补充均严格遵循**「只增不改」**原则，不影响现有管理后台、作业大屏与监控看板。

### 1. 认证与权限隔离约定

* **独立客户账号体系**：客户账号存储于独立表 `dbo.Customers`，与后台员工表 `dbo.Users` 完全隔离。
* **Token 隔离**：
  * 客户通过 `POST /api/shop/auth/register` 或 `POST /api/shop/auth/login` 获取客户 JWT（含 `role = "Customer"`、`userType = "Customer"` 与 `tv = TokenVersion`）。
  * **严禁跨端越权**：
    * 客户 Token 访问任何后台接口（`/api/orders`、`/api/warehouses`、`/api/products` 写操作、`/api/users`、`/api/customer-orders` 等）一律返回 **403**。
    * 后台员工 Token（`Admin / Operator / Screen`）访问客户专属接口（`/api/shop/auth/me`、`/api/shop/cart/**`、`/api/shop/orders/**`）一律返回 **403**。
  * **即时失效**：客户修改密码或被停用时 `TokenVersion` 自增，旧 Token 立即返回 **401**。
  * **前端会话键名建议**：客户端使用 `syncvault_shop_auth_v1`（与后台 `syncvault_auth_v1` 分离，避免同域双开时互相覆盖登录态）。
* **匿名可访问接口**：`GET /api/shop/categories`、`GET /api/shop/products`、`GET /api/shop/products/{id}`、`POST /api/shop/auth/register`、`POST /api/shop/auth/login`。其余 `/api/shop/**` 接口均需携带客户 `Authorization: Bearer <token>`。

---

### 2. 现有后台接口的向后兼容增量字段

#### 2.1 商品（`Products`）扩展字段

`GET /api/products`、`POST /api/products`、`PUT /api/products/{id}` 新增以下字段（请求中均为可选，响应中始终返回）：

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `price` | `number (decimal)` | `0` | 商品单价（元，非负数，`>= 0`） |
| `isOnSale` | `boolean` | `true` | 是否上架销售；`false` 时商城不可见且不可加购/下单 |
| `category` | `string \| null` | `null` | 商品分类（最长 50 字符，如 `紧固件`、`包装耗材`） |
| `description` | `string \| null` | `null` | 商品简介（最长 500 字符） |
| `imageUrl` | `string \| null` | `null` | 商品图片 URL（最长 500 字符） |

#### 2.2 后台单据（`Orders`）扩展字段与筛选

* `OrderDto`（`GET /api/orders`、`POST /api/orders`、`PATCH /api/orders/{id}/status` 及 SignalR `ReceiveNewOrder`）新增字段：
  * `source`：`string`，枚举 `"Admin" | "Customer"`（区分后台自建单与客户商城下单生成的出库单）
  * `customerOrderId`：`number | null`，来源为 `"Customer"` 时指向关联的客户主订单 ID
  * `customerOrderNo`：`string | null`，来源为 `"Customer"` 时指向关联的客户主订单号（如 `CO20261228093000123`）
* `GET /api/orders` 新增可选查询参数：`?source=Admin|Customer`。

---

### 3. 客户购买端 RESTful 接口清单

| 模块 | 请求方式与路径 | 鉴权 | 功能说明 | 核心请求参数 / Body 示例 |
| --- | --- | --- | --- | --- |
| **客户认证** | `POST /shop/auth/register` | 匿名 | 客户自助注册，成功后直接返回登录态 `{ token, tokenType, expiresAt, customer }` | `{"username": "buyer01", "password": "abc123", "name": "陈小明", "phone": "13800138000", "defaultAddress": "上海市浦东新区张江路1号"}`（`phone`、`defaultAddress` 可选） |
| **客户认证** | `POST /shop/auth/login` | 匿名 | 客户登录，返回 `{ token, tokenType, expiresAt, customer }` | `{"username": "buyer01", "password": "abc123"}` |
| **客户认证** | `GET /shop/auth/me` | 客户 | 获取当前登录客户资料 | 无 |
| **客户认证** | `PUT /shop/auth/profile` | 客户 | 修改本人姓名、默认手机号、默认收货地址 | `{"name": "陈小明", "phone": "13800138000", "defaultAddress": "上海市..."}` |
| **客户认证** | `PUT /shop/auth/password` | 客户 | 本人修改密码（校验原密码，旧会话全部失效，返回新 Token 与客户信息） | `{"oldPassword": "...", "newPassword": "..."}` |
| **商城商品** | `GET /shop/categories` | 匿名 | 获取当前在售商品分类列表（去重字符串数组） | 无 |
| **商城商品** | `GET /shop/products` | 匿名 | 查询在售商品列表（含全网可售总库存） | Query: `?keyword=&category=&inStockOnly=true&sort=price_asc\|price_desc\|stock_desc\|newest`（均可选） |
| **商城商品** | `GET /shop/products/{id}` | 匿名 | 获取单个在售商品详情（含各仓可售库存分布；下架或不存在返回 404） | 无 |
| **购物车** | `GET /shop/cart` | 客户 | 获取当前客户购物车（实时带出最新单价、可售库存与小计） | 无 |
| **购物车** | `POST /shop/cart/items` | 客户 | 加入购物车（已存在则累加数量，校验上架与全网库存） | `{"productId": 1, "quantity": 5}` |
| **购物车** | `PUT /shop/cart/items/{productId}` | 客户 | 修改购物车中指定商品数量（`quantity >= 1`，校验库存） | `{"quantity": 10}` |
| **购物车** | `DELETE /shop/cart/items/{productId}` | 客户 | 从购物车移除指定商品 | 无 |
| **购物车** | `DELETE /shop/cart` | 客户 | 清空当前客户购物车 | 无 |
| **客户订单** | `POST /shop/orders` | 客户 | 提交购买订单（自动跨仓拆单、锁库并实时推送后台大屏） | 见下方详细 JSON |
| **客户订单** | `GET /shop/orders` | 客户 | 获取本人订单列表（含拆单履约进度） | Query: `?status=Pending\|PartialCompleted\|Completed\|Cancelled`（可选） |
| **客户订单** | `GET /shop/orders/{id}` | 客户 | 获取本人单笔订单详情（非本人订单返回 404） | 无 |
| **客户订单** | `POST /shop/orders/{id}/cancel` | 客户 | 取消本人订单（仅当全部关联子出库单均为 `Pending` 时可取消） | 无 |
| **客户订单** | `POST /shop/orders/{id}/sub-orders/{subOrderId}/confirm-receipt` | 客户 | 客户确认签收指定在途子出库单（`InTransit` → `Completed`） | 无 |
| **客户订单** | `POST /shop/orders/{id}/confirm-receipt` | 客户 | 客户确认签收本人订单下全部在途子出库单（`InTransit` → `Completed`） | 无 |
| **后台管理** | `GET /customer-orders` | 后台员工 | 后台查看全部客户主订单与收货信息 | Query: `?status=&keyword=`（支持按客户单号/客户名/收货人/手机号模糊搜） |
| **后台管理** | `GET /customer-orders/{id}` | 后台员工 | 后台查看单笔客户主订单详情（含关联子出库单） | 无 |

> **账号与密码规则**：客户注册的 `username` 与 `password` 沿用后台规范——账号 `3–32` 位 `[A-Za-z0-9_.-]`、不区分大小写唯一、创建后不可改；密码 `6–64` 位、不含空白字符、至少含一个数字、不可与账号相同。

---

### 4. 核心数据结构示例

#### 4.1 客户资料 `CustomerDto`

```json
{
  "id": 1,
  "username": "buyer01",
  "name": "陈小明",
  "phone": "13800138000",
  "defaultAddress": "上海市浦东新区张江路1号",
  "createdAt": "2026-12-28T09:30:00"
}
```

#### 4.2 商城商品 `ShopProductDto` & 详情 `ShopProductDetailDto`

```json
// GET /api/shop/products 列表项（GET /api/shop/products/{id} 额外包含 warehouseStocks）
{
  "id": 1,
  "skuCode": "SKU001",
  "name": "M6螺丝",
  "unit": "盒",
  "price": 18.50,
  "category": "紧固件",
  "description": "304不锈钢标准M6螺丝，100颗/盒",
  "imageUrl": null,
  "totalAvailableQty": 510,
  "warehouseStockCount": 3,
  "inStock": true,
  "warehouseStocks": [
    { "warehouseId": 1, "warehouseName": "A仓", "availableQty": 60 },
    { "warehouseId": 2, "warehouseName": "B仓", "availableQty": 300 },
    { "warehouseId": 3, "warehouseName": "C仓", "availableQty": 150 }
  ]
}
```

#### 4.3 购物车 `CartDto`

```json
{
  "items": [
    {
      "productId": 1,
      "skuCode": "SKU001",
      "productName": "M6螺丝",
      "unit": "盒",
      "imageUrl": null,
      "unitPrice": 18.50,
      "quantity": 10,
      "subtotal": 185.00,
      "totalAvailableQty": 510,
      "isOnSale": true,
      "isAvailable": true
    }
  ],
  "totalQuantity": 10,
  "totalAmount": 185.00,
  "hasInvalidItems": false
}
```

#### 4.4 提交订单 `POST /api/shop/orders` 请求示例

支持两种下单模式：
1. **购物车结算**（默认）：`fromCart: true`（可不传 `items`），按当前购物车全部商品下单并在成功后自动清空购物车；
2. **立即购买**：`fromCart: false` 且传入 `items`，直接按传入明细下单（不清空购物车）。

```json
{
  "fromCart": true,
  "items": [
    { "productId": 1, "quantity": 350 },
    { "productId": 3, "quantity": 20 }
  ],
  "receiverName": "陈小明",
  "receiverPhone": "13800138000",
  "shippingAddress": "上海市浦东新区张江路1号",
  "remark": "工作日白天配送"
}
```

#### 4.5 客户订单 `CustomerOrderDto`

```json
{
  "id": 10,
  "orderNo": "CO20261228093000123",
  "customerId": 1,
  "customerName": "陈小明",
  "status": "PartialCompleted",
  "totalAmount": 6675.00,
  "receiverName": "陈小明",
  "receiverPhone": "13800138000",
  "shippingAddress": "上海市浦东新区张江路1号",
  "remark": "工作日白天配送",
  "canCancel": false,
  "createdAt": "2026-12-28T09:30:00",
  "updatedAt": "2026-12-28T09:42:10",
  "items": [
    {
      "productId": 1,
      "skuCode": "SKU001",
      "productName": "M6螺丝",
      "unit": "盒",
      "unitPrice": 18.50,
      "quantity": 350,
      "subtotal": 6475.00
    }
  ],
  "fulfillmentOrders": [
    {
      "orderId": 25,
      "orderNo": "OUT20261228093000123-1",
      "warehouseId": 2,
      "warehouseName": "B仓",
      "status": "Completed",
      "updatedAt": "2026-12-28T09:42:10",
      "items": [
        { "productId": 1, "skuCode": "SKU001", "productName": "M6螺丝", "unit": "盒", "quantity": 300 }
      ]
    },
    {
      "orderId": 26,
      "orderNo": "OUT20261228093000123-2",
      "warehouseId": 3,
      "warehouseName": "C仓",
      "status": "Pending",
      "updatedAt": "2026-12-28T09:30:00",
      "items": [
        { "productId": 1, "skuCode": "SKU001", "productName": "M6螺丝", "unit": "盒", "quantity": 50 }
      ]
    }
  ]
}
```

---

### 5. 自动跨仓拆单与状态联动规则

1. **拆单分配策略（单事务 + `RowVersion` 乐观锁）**：
   * 首先校验全部商品存在、处于上架状态（`isOnSale == true`）且每个商品下单量 `<=` 全网总可用库存，否则返回 **400**。
   * **单仓优先**：若存在单个仓库能同时满足整单全部商品的购买数量，优先选择其中**所涉商品总可用库存最高**（同值取 `WarehouseId` 较小者）的单个仓库，生成 1 张后台 `Outbound` 出库单。
   * **跨仓拆分**：若无单仓可满足整单，则逐商品按各仓 `AvailableQty` 降序依次分配扣减数量，并按仓库归并明细，为每个被分配到商品的仓库各生成 1 张后台 `Outbound` 出库单（`source = "Customer"`、`customerOrderId = 主单 Id`）。
   * 库存锁定（`availableQty - qty`、`lockedQty + qty`）、`Lock` 流水、低库存告警（`ReceiveLowStockAlert`）及大屏新单推送（`ReceiveNewOrder`）均与后台手工创建出库单完全一致。

2. **客户主订单状态推导（由全部子出库单实时聚合）**：

   * 子出库单在途流转说明：仓库在大屏/后台点击「确认出库」后，子出库单进入 `InTransit`（商城子单显示「配送中」）；此时若所有子单均未完成，主单 `status` 仍为 `Pending`，但 `canCancel=false`（已发货不可取消）。全部子单 `Completed` 后主单变为 `Completed`。客户可在商城「我的订单」点击子单上的「确认签收」（或一键签收全部在途子单）触发 `InTransit → Completed`，仓库大屏点击「确认签收」同样有效。

   | 子出库单状态组合 | 客户主订单 `status` | `canCancel` |
   | --- | --- | --- |
   | 全部为 `Pending` | `Pending`（待处理） | `true` |
   | 全部为 `Completed` | `Completed`（已完成） | `false` |
   | 全部为 `Cancelled` | `Cancelled`（已取消） | `false` |
   | 至少 1 张 `Completed`，且存在 `Pending` / `InTransit` / `Cancelled` | `PartialCompleted`（部分已出库） | `false` |
   | 无 `Completed`，存在 `InTransit` 或同时存在 `Pending` 与 `Cancelled` | `Pending`（待处理） | `false` |

3. **客户取消订单规则**：
   * 仅当客户主单归属当前登录客户、且**所有关联子出库单均为 `Pending`** 时允许调用 `POST /api/shop/orders/{id}/cancel`；否则返回 **400**。
   * 取消操作在同一事务中将所有子出库单置为 `Cancelled`、释放锁定库存并写 `Unlock` 流水，同时推送 `ReceiveOrderStatusChanged` 给涉及的仓库大屏组。

---

### 6. 客户端 SignalR 实时推送扩展

* 复用连接地址：`http://localhost:5000/hubs/inventory`（携带客户 `?access_token=<customerToken>`）。
* **客户端调用后端（进组）**：
  * `JoinCustomerGroup()`：客户连接成功后调用；服务端从当前客户 JWT 解析 `customerId` 并加入私有组 `customer:{customerId}`（无需且不允许前端传参，防止越权订阅他人订单）。
  * 客户身份调用 `JoinWarehouseGroup` / `JoinManagerGroup` 将被拒绝；员工身份调用 `JoinCustomerGroup` 同样被拒绝。
* **后端推送客户端（监听事件）**：
  * `ReceiveCustomerOrderStatusChanged(payload)`：当后台操作员完成或取消任一关联子出库单（或客户本人取消订单）时，推送给对应 `customer:{customerId}` 组：

```json
{
  "customerOrderId": 10,
  "customerOrderNo": "CO20261228093000123",
  "status": "PartialCompleted",
  "canCancel": false,
  "subOrderId": 25,
  "subOrderNo": "OUT20261228093000123-1",
  "subOrderStatus": "Completed",
  "warehouseId": 2,
  "warehouseName": "B仓",
  "updatedAt": "2026-12-28T09:42:10"
}
```
