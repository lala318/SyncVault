using System.Data;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using SyncVault.Api.Common;
using SyncVault.Api.Data;
using SyncVault.Api.Dtos;
using SyncVault.Api.Hubs;
using SyncVault.Api.Models;

namespace SyncVault.Api.Services;

/// <summary>
/// 单据与库存核心业务。
/// 库存口径：AvailableQty=可用（可被新单据占用），LockedQty=已被未完成单据锁定。
///  创建出库/调拨单   : 可用 → 锁定（Lock）
///  调拨发货(InTransit): 扣减发货仓锁定（Deduct）
///  出库完成           : 扣减锁定（Deduct）
///  入库完成/调拨签收  : 收货仓可用增加（Receive）
///  取消(仅 Pending)   : 锁定 → 可用（Unlock）
/// 并发安全：数据库事务 + Inventory/Order 的 RowVersion 乐观锁，冲突时由全局中间件返回 409。
/// </summary>
public class OrderService(AppDbContext db, IHubContext<InventoryHub> hub, ILogger<OrderService> logger)
{
    // ───────────── 创建单据 ─────────────
    public async Task<OrderDto> CreateAsync(CreateOrderRequest req)
    {
        var type = req.OrderType!.Value;
        if (!Enum.IsDefined(type)) throw BusinessException.BadRequest("orderType 不合法");

        int? fromId = type == OrderType.Inbound ? null : req.FromWarehouseId;
        int? toId = type == OrderType.Outbound ? null : req.ToWarehouseId;

        if (type != OrderType.Inbound && fromId is null)
            throw BusinessException.BadRequest("出库/调拨单必须指定 fromWarehouseId");
        if (type != OrderType.Outbound && toId is null)
            throw BusinessException.BadRequest("入库/调拨单必须指定 toWarehouseId");
        if (type == OrderType.Transfer && fromId == toId)
            throw BusinessException.BadRequest("调出仓与调入仓不能相同");

        // 同一商品多行合并
        var items = req.Items
            .GroupBy(i => i.ProductId)
            .Select(g => (ProductId: g.Key, Quantity: g.Sum(x => x.Quantity)))
            .ToList();

        var productIds = items.Select(i => i.ProductId).ToList();
        var products = await db.Products.Where(p => productIds.Contains(p.Id)).ToDictionaryAsync(p => p.Id);
        var missing = productIds.Where(id => !products.ContainsKey(id)).ToList();
        if (missing.Count > 0)
            throw BusinessException.BadRequest($"商品不存在：{string.Join(",", missing)}");

        var warehouseIds = new[] { fromId, toId }.Where(x => x.HasValue).Select(x => x!.Value).Distinct().ToList();
        var warehouses = await db.Warehouses.Where(w => warehouseIds.Contains(w.Id)).ToDictionaryAsync(w => w.Id);
        foreach (var wid in warehouseIds)
            if (!warehouses.ContainsKey(wid)) throw BusinessException.BadRequest($"仓库不存在：{wid}");

        var alerts = new List<LowStockAlertDto>();
        var now = DateTime.Now;
        var order = new Order
        {
            OrderNo = GenerateOrderNo(type, now),
            OrderType = type,
            Status = OrderStatus.Pending,
            FromWarehouseId = fromId,
            ToWarehouseId = toId,
            OperatorId = req.OperatorId,
            CreatedAt = now,
            UpdatedAt = now,
            Items = items.Select(i => new OrderItem { ProductId = i.ProductId, Quantity = i.Quantity }).ToList()
        };

        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);
        db.Orders.Add(order);

        if (fromId is not null)
        {
            var invs = await LoadInventoriesAsync(fromId.Value, productIds);
            foreach (var (productId, qty) in items)
            {
                var product = products[productId];
                if (!invs.TryGetValue(productId, out var inv) || inv.AvailableQty < qty)
                {
                    var have = inv?.AvailableQty ?? 0;
                    throw BusinessException.BadRequest(
                        $"库存不足：{warehouses[fromId.Value].Name} 的「{product.Name}」({product.SkuCode}) 可用 {have}，需要 {qty}");
                }

                inv.AvailableQty -= qty;
                inv.LockedQty += qty;
                AddLog(order, fromId.Value, inv, InventoryChangeType.Lock, -qty, qty, req.OperatorId);

                if (inv.AvailableQty <= product.SafetyStock)
                    alerts.Add(new LowStockAlertDto
                    {
                        WarehouseId = fromId.Value,
                        WarehouseName = warehouses[fromId.Value].Name,
                        ProductId = product.Id,
                        SkuCode = product.SkuCode,
                        ProductName = product.Name,
                        CurrentQty = inv.AvailableQty,
                        SafetyStock = product.SafetyStock
                    });
            }
        }

        await db.SaveChangesAsync();
        await tx.CommitAsync();

        var dto = await GetDtoAsync(order.Id);
        await NotifyCreatedAsync(dto, alerts);
        return dto;
    }

    // ───────────── 状态流转 ─────────────
    public async Task<OrderDto> ChangeStatusAsync(int id, ChangeStatusRequest req)
    {
        var target = req.TargetStatus!.Value;
        if (!Enum.IsDefined(target)) throw BusinessException.BadRequest("targetStatus 不合法");

        var order = await db.Orders.Include(o => o.Items).FirstOrDefaultAsync(o => o.Id == id)
                    ?? throw BusinessException.NotFound($"单据不存在：{id}");

        if (!IsAllowed(order.OrderType, order.Status, target))
            throw BusinessException.BadRequest($"不允许的状态流转：{order.OrderType} 单 {order.Status} → {target}");

        var previous = order.Status;
        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);

        var productIds = order.Items.Select(i => i.ProductId).ToList();

        if (target == OrderStatus.Cancelled)
        {
            // 仅 Pending 可取消：释放发货仓锁定库存
            if (order.FromWarehouseId is int fromId)
            {
                var invs = await LoadInventoriesAsync(fromId, productIds);
                foreach (var item in order.Items)
                {
                    var inv = RequireLocked(invs, item);
                    inv.LockedQty -= item.Quantity;
                    inv.AvailableQty += item.Quantity;
                    AddLog(order, fromId, inv, InventoryChangeType.Unlock, item.Quantity, -item.Quantity, req.OperatorId);
                }
            }
        }
        else if ((order.OrderType == OrderType.Transfer || order.OrderType == OrderType.Outbound)
                 && target == OrderStatus.InTransit)
        {
            // 发货 / 出库：扣减锁定库存，货物转入在途
            var fromId = order.FromWarehouseId!.Value;
            var invs = await LoadInventoriesAsync(fromId, productIds);
            foreach (var item in order.Items)
            {
                var inv = RequireLocked(invs, item);
                inv.LockedQty -= item.Quantity;
                AddLog(order, fromId, inv, InventoryChangeType.Deduct, 0, -item.Quantity, req.OperatorId);
            }
        }
        else if (order.OrderType == OrderType.Outbound && target == OrderStatus.Completed)
        {
            // 出库单外部客户签收：库存已在「确认出库」时扣减，此处仅完成单据，不再变动仓库库存
        }
        else
        {
            // 入库完成 / 调拨签收：收货仓可用库存增加
            var toId = order.ToWarehouseId!.Value;
            var invs = await LoadInventoriesAsync(toId, productIds);
            foreach (var item in order.Items)
            {
                if (!invs.TryGetValue(item.ProductId, out var inv))
                {
                    inv = new Inventory { WarehouseId = toId, ProductId = item.ProductId };
                    db.Inventories.Add(inv);
                    invs[item.ProductId] = inv;
                }
                inv.AvailableQty += item.Quantity;
                AddLog(order, toId, inv, InventoryChangeType.Receive, item.Quantity, 0, req.OperatorId);
            }
        }

        order.Status = target;
        order.UpdatedAt = DateTime.Now;

        CustomerOrderStatusChangedPayload? customerNotify = null;
        int? notifyCustomerId = null;

        if (order.CustomerOrderId is int coId)
        {
            var customerOrder = await db.CustomerOrders
                .Include(co => co.FulfillmentOrders)
                .FirstOrDefaultAsync(co => co.Id == coId);
            if (customerOrder is not null)
            {
                var statuses = customerOrder.FulfillmentOrders
                    .Select(fo => fo.Id == order.Id ? target : fo.Status)
                    .ToList();
                customerOrder.Status = CustomerOrderService.DeriveStatus(statuses);
                customerOrder.UpdatedAt = order.UpdatedAt;

                var whName = order.FromWarehouseId is int fwid
                    ? (await db.Warehouses.AsNoTracking().Where(w => w.Id == fwid).Select(w => w.Name).FirstOrDefaultAsync() ?? string.Empty)
                    : string.Empty;

                notifyCustomerId = customerOrder.CustomerId;
                customerNotify = new CustomerOrderStatusChangedPayload
                {
                    CustomerOrderId = customerOrder.Id,
                    CustomerOrderNo = customerOrder.OrderNo,
                    Status = customerOrder.Status,
                    CanCancel = CustomerOrderService.CanCancel(statuses),
                    SubOrderId = order.Id,
                    SubOrderNo = order.OrderNo,
                    SubOrderStatus = target,
                    WarehouseId = order.FromWarehouseId ?? 0,
                    WarehouseName = whName,
                    UpdatedAt = order.UpdatedAt
                };
            }
        }

        await db.SaveChangesAsync();
        await tx.CommitAsync();

        logger.LogInformation("单据 {OrderNo} 状态 {From} → {To}", order.OrderNo, previous, target);

        var dto = await GetDtoAsync(order.Id);
        await NotifyStatusChangedAsync(dto, notifyCustomerId, customerNotify);
        return dto;
    }

    // ───────────── 查询 ─────────────
    public async Task<List<OrderDto>> QueryAsync(int? warehouseId, OrderStatus? status, OrderType? type, OrderSource? source = null)
    {
        var q = db.Orders.AsNoTracking().AsQueryable();
        if (warehouseId.HasValue)
            q = q.Where(o => o.FromWarehouseId == warehouseId || o.ToWarehouseId == warehouseId);
        if (status.HasValue) q = q.Where(o => o.Status == status);
        if (type.HasValue) q = q.Where(o => o.OrderType == type);
        if (source.HasValue) q = q.Where(o => o.Source == source);

        var orders = await WithDetails(q)
            .OrderByDescending(o => o.CreatedAt).ThenByDescending(o => o.Id)
            .ToListAsync();
        return orders.Select(ToDto).ToList();
    }

    public async Task<OrderDto> GetDtoAsync(int id)
    {
        var order = await WithDetails(db.Orders.AsNoTracking()).FirstOrDefaultAsync(o => o.Id == id)
                    ?? throw BusinessException.NotFound($"单据不存在：{id}");
        return ToDto(order);
    }

    // ───────────── 内部方法 ─────────────
    private static IQueryable<Order> WithDetails(IQueryable<Order> q) =>
        q.Include(o => o.FromWarehouse).Include(o => o.ToWarehouse)
         .Include(o => o.CustomerOrder)
         .Include(o => o.Items).ThenInclude(i => i.Product);

    internal static OrderDto ToDto(Order o) => new()
    {
        Id = o.Id,
        OrderNo = o.OrderNo,
        OrderType = o.OrderType,
        Status = o.Status,
        Source = o.Source,
        CustomerOrderId = o.CustomerOrderId,
        CustomerOrderNo = o.CustomerOrder?.OrderNo,
        FromWarehouseId = o.FromWarehouseId,
        FromWarehouseName = o.FromWarehouse?.Name,
        ToWarehouseId = o.ToWarehouseId,
        ToWarehouseName = o.ToWarehouse?.Name,
        OperatorId = o.OperatorId,
        CreatedAt = o.CreatedAt,
        UpdatedAt = o.UpdatedAt,
        Items = o.Items.Select(i => new OrderItemDto
        {
            ProductId = i.ProductId,
            SkuCode = i.Product.SkuCode,
            ProductName = i.Product.Name,
            Unit = i.Product.Unit,
            Quantity = i.Quantity
        }).ToList()
    };

    private static bool IsAllowed(OrderType type, OrderStatus from, OrderStatus to) => (type, from, to) switch
    {
        (_, OrderStatus.Pending, OrderStatus.Cancelled) => true,
        (OrderType.Transfer, OrderStatus.Pending, OrderStatus.InTransit) => true,
        (OrderType.Transfer, OrderStatus.InTransit, OrderStatus.Completed) => true,
        (OrderType.Inbound, OrderStatus.Pending, OrderStatus.Completed) => true,
        (OrderType.Outbound, OrderStatus.Pending, OrderStatus.InTransit) => true,
        (OrderType.Outbound, OrderStatus.InTransit, OrderStatus.Completed) => true,
        _ => false
    };

    private static string GenerateOrderNo(OrderType type, DateTime now)
    {
        var prefix = type switch { OrderType.Inbound => "IN", OrderType.Outbound => "OUT", _ => "TR" };
        return $"{prefix}{now:yyyyMMddHHmmss}{Random.Shared.Next(1000, 10000)}";
    }

    private async Task<Dictionary<int, Inventory>> LoadInventoriesAsync(int warehouseId, List<int> productIds) =>
        await db.Inventories
            .Where(i => i.WarehouseId == warehouseId && productIds.Contains(i.ProductId))
            .ToDictionaryAsync(i => i.ProductId);

    private static Inventory RequireLocked(Dictionary<int, Inventory> invs, OrderItem item)
    {
        if (!invs.TryGetValue(item.ProductId, out var inv) || inv.LockedQty < item.Quantity)
            throw BusinessException.BadRequest($"锁定库存异常：商品 {item.ProductId} 锁定量不足，请联系管理员核对库存");
        return inv;
    }

    private void AddLog(Order order, int warehouseId, Inventory inv, InventoryChangeType type,
        int availableDelta, int lockedDelta, int operatorId) =>
        db.InventoryLogs.Add(new InventoryLog
        {
            Order = order,
            WarehouseId = warehouseId,
            ProductId = inv.ProductId,
            ChangeType = type,
            AvailableDelta = availableDelta,
            LockedDelta = lockedDelta,
            AvailableAfter = inv.AvailableQty,
            LockedAfter = inv.LockedQty,
            OperatorId = operatorId,
            CreatedAt = DateTime.Now
        });

    // ───────────── SignalR 推送（提交后；失败只记日志，不影响业务结果） ─────────────
    private async Task NotifyCreatedAsync(OrderDto dto, List<LowStockAlertDto> alerts)
    {
        try
        {
            // 入库单任务下发到收货仓；出库/调拨单任务下发到发货仓
            var target = dto.OrderType == OrderType.Inbound ? dto.ToWarehouseId : dto.FromWarehouseId;
            if (target is int wid)
                await hub.Clients.Group(InventoryHub.WarehouseGroup(wid)).SendAsync("ReceiveNewOrder", dto);

            foreach (var alert in alerts)
                await hub.Clients.Group(InventoryHub.ManagerGroup).SendAsync("ReceiveLowStockAlert", alert);
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "SignalR 推送新单据失败：{OrderNo}", dto.OrderNo);
        }
    }

    private async Task NotifyStatusChangedAsync(OrderDto dto, int? notifyCustomerId = null, CustomerOrderStatusChangedPayload? customerNotify = null)
    {
        try
        {
            var groups = new[] { dto.FromWarehouseId, dto.ToWarehouseId }
                .Where(x => x.HasValue).Select(x => InventoryHub.WarehouseGroup(x!.Value)).Distinct().ToList();

            await hub.Clients.Groups(groups).SendAsync("ReceiveOrderStatusChanged", dto.Id, dto.Status.ToString());

            // 调拨发货后，收货仓大屏出现"待签收"新任务
            if (dto.OrderType == OrderType.Transfer && dto.Status == OrderStatus.InTransit && dto.ToWarehouseId is int toId)
                await hub.Clients.Group(InventoryHub.WarehouseGroup(toId)).SendAsync("ReceiveNewOrder", dto);

            if (notifyCustomerId is int cid && customerNotify is not null)
                await hub.Clients.Group(InventoryHub.CustomerGroup(cid))
                    .SendAsync("ReceiveCustomerOrderStatusChanged", customerNotify);
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "SignalR 推送状态变更失败：{OrderNo}", dto.OrderNo);
        }
    }
}
