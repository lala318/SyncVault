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

| 模块 | 请求方式与路径 | 功能说明 | 核心请求参数 / Body 示例 |
| --- | --- | --- | --- |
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
| **单据** | `POST /orders` | 创建入库/出库/调拨单 | 见下方详细 JSON |
| **单据** | `PATCH /orders/{id}/status` | 流转单据状态（发货/签收） | `{"targetStatus": "InTransit", "operatorId": 1}` |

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

* **连接地址**：`http://localhost:5000/hubs/inventory`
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
  | 404 | 单据不存在 |
  | 409 | 乐观锁并发冲突（`RowVersion` 不一致）；数据库死锁/锁超时；单据号等唯一键冲突。前端收到后刷新数据并重试即可 |
  | 500 | 其它未预期的服务器异常 |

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
