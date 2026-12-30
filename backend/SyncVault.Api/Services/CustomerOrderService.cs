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
/// 客户购买主订单与自动跨仓拆单服务。
/// 拆单策略：
///   1. 单仓优先：若存在单个仓库可同时满足本单全部商品库存，则优先取其中「所涉商品可用库存总和最高」的单个仓库；
///   2. 跨仓拆分：若无单仓满足，则逐商品按各仓可用库存降序依次分配，并按仓库归并为 1~N 张后台 Outbound 出库单；
///   3. 全流程位于同一数据库事务内（+ RowVersion 乐观锁），同步锁定库存、写流水、推送大屏与低库存告警。
/// </summary>
public class CustomerOrderService(
    AppDbContext db,
    IHubContext<InventoryHub> hub,
    ILogger<CustomerOrderService> logger)
{
    public static CustomerOrderStatus DeriveStatus(IReadOnlyCollection<OrderStatus> subStatuses)
    {
        if (subStatuses.Count == 0) return CustomerOrderStatus.Pending;
        if (subStatuses.All(s => s == OrderStatus.Completed)) return CustomerOrderStatus.Completed;
        if (subStatuses.All(s => s == OrderStatus.Cancelled)) return CustomerOrderStatus.Cancelled;
        if (subStatuses.Any(s => s == OrderStatus.Completed)) return CustomerOrderStatus.PartialCompleted;
        return CustomerOrderStatus.Pending;
    }

    public static bool CanCancel(IReadOnlyCollection<OrderStatus> subStatuses) =>
        subStatuses.Count > 0 && subStatuses.All(s => s == OrderStatus.Pending);

    // ───────────── 客户提交订单（自动跨仓拆单） ─────────────
    public async Task<CustomerOrderDto> CreateAsync(int customerId, CreateCustomerOrderRequest req)
    {
        var receiverName = (req.ReceiverName ?? string.Empty).Trim();
        var receiverPhone = (req.ReceiverPhone ?? string.Empty).Trim();
        var shippingAddress = (req.ShippingAddress ?? string.Empty).Trim();
        var remark = string.IsNullOrWhiteSpace(req.Remark) ? null : req.Remark.Trim();

        if (receiverName.Length == 0 || receiverPhone.Length == 0 || shippingAddress.Length == 0)
            throw BusinessException.BadRequest("收货人姓名、联系电话与收货地址不能为空白");

        List<(int ProductId, int Quantity)> requestedItems;
        List<CartItem>? cartRowsToClear = null;

        if (req.FromCart)
        {
            cartRowsToClear = await db.CartItems.Where(c => c.CustomerId == customerId).ToListAsync();
            if (cartRowsToClear.Count == 0)
                throw BusinessException.BadRequest("购物车为空，请先添加商品");

            requestedItems = cartRowsToClear
                .GroupBy(c => c.ProductId)
                .Select(g => (ProductId: g.Key, Quantity: g.Sum(x => x.Quantity)))
                .ToList();
        }
        else
        {
            if (req.Items is null || req.Items.Count == 0)
                throw BusinessException.BadRequest("立即购买模式下 items 不能为空");

            requestedItems = req.Items
                .GroupBy(i => i.ProductId)
                .Select(g => (ProductId: g.Key, Quantity: g.Sum(x => x.Quantity)))
                .ToList();
        }

        if (requestedItems.Any(i => i.Quantity <= 0))
            throw BusinessException.BadRequest("商品购买数量必须为正整数");

        var productIds = requestedItems.Select(i => i.ProductId).ToList();
        var products = await db.Products.AsNoTracking()
            .Where(p => productIds.Contains(p.Id))
            .ToDictionaryAsync(p => p.Id);

        foreach (var (pid, _) in requestedItems)
        {
            if (!products.TryGetValue(pid, out var prod))
                throw BusinessException.BadRequest($"商品不存在：{pid}");
            if (!prod.IsOnSale)
                throw BusinessException.BadRequest($"商品「{prod.Name}」({prod.SkuCode}) 已下架，无法下单");
        }

        var now = DateTime.Now;
        var alerts = new List<LowStockAlertDto>();
        var createdSubOrders = new List<Order>();

        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);

        // 加载所涉商品全部有库存的仓位（跟踪实体，利用 RowVersion 乐观锁防并发超卖）
        var inventories = await db.Inventories
            .Include(i => i.Warehouse)
            .Where(i => productIds.Contains(i.ProductId) && i.AvailableQty > 0)
            .ToListAsync();

        // 校验全网总可用库存
        var invByProduct = inventories.GroupBy(i => i.ProductId)
            .ToDictionary(g => g.Key, g => g.ToList());

        foreach (var (pid, qty) in requestedItems)
        {
            var prod = products[pid];
            var totalHave = invByProduct.TryGetValue(pid, out var list) ? list.Sum(i => i.AvailableQty) : 0;
            if (totalHave < qty)
                throw BusinessException.BadRequest(
                    $"库存不足：「{prod.Name}」({prod.SkuCode}) 全网可售 {totalHave} {prod.Unit}，需要 {qty} {prod.Unit}");
        }

        // 1) 单仓优先：寻找能一次性满足整单所有商品的仓库
        var invByWarehouse = inventories.GroupBy(i => i.WarehouseId)
            .ToDictionary(g => g.Key, g => g.ToDictionary(x => x.ProductId));

        int? singleWarehouseId = invByWarehouse
            .Where(kv => requestedItems.All(item =>
                kv.Value.TryGetValue(item.ProductId, out var inv) && inv.AvailableQty >= item.Quantity))
            .OrderByDescending(kv => requestedItems.Sum(item => kv.Value[item.ProductId].AvailableQty))
            .ThenBy(kv => kv.Key)
            .Select(kv => (int?)kv.Key)
            .FirstOrDefault();

        // 按仓库归集最终分配：WarehouseId -> [(Inventory, ProductId, AllocQty)]
        var allocationsByWarehouse = new Dictionary<int, List<(Inventory Inv, int ProductId, int Qty)>>();

        if (singleWarehouseId is int swid)
        {
            var whInvs = invByWarehouse[swid];
            allocationsByWarehouse[swid] = requestedItems
                .Select(item => (whInvs[item.ProductId], item.ProductId, item.Quantity))
                .ToList();
        }
        else
        {
            // 2) 跨仓拆分：逐商品按仓库可用库存降序贪心分配
            foreach (var (pid, qty) in requestedItems)
            {
                var remaining = qty;
                var candidates = invByProduct[pid]
                    .OrderByDescending(i => i.AvailableQty)
                    .ThenBy(i => i.WarehouseId);

                foreach (var inv in candidates)
                {
                    if (remaining <= 0) break;
                    var take = Math.Min(remaining, inv.AvailableQty);
                    if (take <= 0) continue;

                    if (!allocationsByWarehouse.TryGetValue(inv.WarehouseId, out var list))
                    {
                        list = [];
                        allocationsByWarehouse[inv.WarehouseId] = list;
                    }
                    list.Add((inv, pid, take));
                    remaining -= take;
                }
            }
        }

        // 创建客户主订单 + 商品快照明细
        var orderItems = requestedItems.Select(item =>
        {
            var prod = products[item.ProductId];
            return new CustomerOrderItem
            {
                ProductId = prod.Id,
                SkuCodeSnapshot = prod.SkuCode,
                ProductNameSnapshot = prod.Name,
                UnitSnapshot = prod.Unit,
                UnitPrice = prod.Price,
                Quantity = item.Quantity,
                Subtotal = prod.Price * item.Quantity
            };
        }).ToList();

        var customerOrder = new CustomerOrder
        {
            OrderNo = $"CO{now:yyyyMMddHHmmss}{Random.Shared.Next(1000, 10000)}",
            CustomerId = customerId,
            Status = CustomerOrderStatus.Pending,
            TotalAmount = orderItems.Sum(i => i.Subtotal),
            ReceiverName = receiverName,
            ReceiverPhone = receiverPhone,
            ShippingAddress = shippingAddress,
            Remark = remark,
            CreatedAt = now,
            UpdatedAt = now,
            Items = orderItems
        };
        db.CustomerOrders.Add(customerOrder);

        // 为每个涉及仓库生成 1 张后台 Outbound 出库单并锁定库存
        var baseOutNo = $"OUT{now:yyyyMMddHHmmss}{Random.Shared.Next(1000, 10000)}";
        var orderedWarehouses = allocationsByWarehouse.OrderBy(kv => kv.Key).ToList();
        var multiWarehouse = orderedWarehouses.Count > 1;

        for (var idx = 0; idx < orderedWarehouses.Count; idx++)
        {
            var (warehouseId, allocs) = orderedWarehouses[idx];
            var subOrderNo = multiWarehouse ? $"{baseOutNo}-{idx + 1}" : baseOutNo;

            var subOrder = new Order
            {
                OrderNo = subOrderNo,
                OrderType = OrderType.Outbound,
                Status = OrderStatus.Pending,
                Source = OrderSource.Customer,
                CustomerOrder = customerOrder,
                FromWarehouseId = warehouseId,
                ToWarehouseId = null,
                OperatorId = 0,
                CreatedAt = now,
                UpdatedAt = now,
                Items = allocs.Select(a => new OrderItem { ProductId = a.ProductId, Quantity = a.Qty }).ToList()
            };
            db.Orders.Add(subOrder);
            createdSubOrders.Add(subOrder);

            foreach (var (inv, pid, qty) in allocs)
            {
                var prod = products[pid];
                inv.AvailableQty -= qty;
                inv.LockedQty += qty;

                db.InventoryLogs.Add(new InventoryLog
                {
                    Order = subOrder,
                    WarehouseId = warehouseId,
                    ProductId = pid,
                    ChangeType = InventoryChangeType.Lock,
                    AvailableDelta = -qty,
                    LockedDelta = qty,
                    AvailableAfter = inv.AvailableQty,
                    LockedAfter = inv.LockedQty,
                    OperatorId = 0,
                    CreatedAt = now
                });

                if (inv.AvailableQty <= prod.SafetyStock)
                {
                    alerts.Add(new LowStockAlertDto
                    {
                        WarehouseId = warehouseId,
                        WarehouseName = inv.Warehouse.Name,
                        ProductId = prod.Id,
                        SkuCode = prod.SkuCode,
                        ProductName = prod.Name,
                        CurrentQty = inv.AvailableQty,
                        SafetyStock = prod.SafetyStock
                    });
                }
            }
        }

        if (cartRowsToClear is { Count: > 0 })
            db.CartItems.RemoveRange(cartRowsToClear);

        await db.SaveChangesAsync();
        await tx.CommitAsync();

        // 提交后：推送新建出库单到对应仓库大屏 + 推送低库存告警到管理端
        await NotifyCreatedSubOrdersAsync(createdSubOrders.Select(o => o.Id).ToList(), alerts);

        return await GetDtoAsync(customerOrder.Id);
    }

    // ───────────── 客户取消本人订单（全部子单 Pending 时允许） ─────────────
    public async Task<CustomerOrderDto> CancelByCustomerAsync(int customerId, int id)
    {
        var customerOrder = await db.CustomerOrders
            .Include(co => co.FulfillmentOrders).ThenInclude(fo => fo.Items)
            .Include(co => co.FulfillmentOrders).ThenInclude(fo => fo.FromWarehouse)
            .FirstOrDefaultAsync(co => co.Id == id && co.CustomerId == customerId)
            ?? throw BusinessException.NotFound($"订单不存在：{id}");

        var statuses = customerOrder.FulfillmentOrders.Select(fo => fo.Status).ToList();
        if (!CanCancel(statuses))
            throw BusinessException.BadRequest("当前订单已有出库单完成或已取消，仅全部子出库单均为待处理状态时允许整单取消");

        var now = DateTime.Now;
        var notifiedSubOrders = new List<(int SubOrderId, string SubOrderNo, int WarehouseId, string WarehouseName)>();

        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);

        foreach (var subOrder in customerOrder.FulfillmentOrders)
        {
            if (subOrder.FromWarehouseId is int fromId)
            {
                var pids = subOrder.Items.Select(i => i.ProductId).ToList();
                var invs = await db.Inventories
                    .Where(i => i.WarehouseId == fromId && pids.Contains(i.ProductId))
                    .ToDictionaryAsync(i => i.ProductId);

                foreach (var item in subOrder.Items)
                {
                    if (!invs.TryGetValue(item.ProductId, out var inv) || inv.LockedQty < item.Quantity)
                        throw BusinessException.BadRequest($"锁定库存异常：商品 {item.ProductId} 锁定量不足，请联系客服处理");

                    inv.LockedQty -= item.Quantity;
                    inv.AvailableQty += item.Quantity;
                    db.InventoryLogs.Add(new InventoryLog
                    {
                        Order = subOrder,
                        WarehouseId = fromId,
                        ProductId = item.ProductId,
                        ChangeType = InventoryChangeType.Unlock,
                        AvailableDelta = item.Quantity,
                        LockedDelta = -item.Quantity,
                        AvailableAfter = inv.AvailableQty,
                        LockedAfter = inv.LockedQty,
                        OperatorId = 0,
                        CreatedAt = now
                    });
                }

                notifiedSubOrders.Add((subOrder.Id, subOrder.OrderNo, fromId, subOrder.FromWarehouse?.Name ?? string.Empty));
            }

            subOrder.Status = OrderStatus.Cancelled;
            subOrder.UpdatedAt = now;
        }

        customerOrder.Status = CustomerOrderStatus.Cancelled;
        customerOrder.UpdatedAt = now;

        await db.SaveChangesAsync();
        await tx.CommitAsync();

        await NotifyCancelledAsync(customerOrder, notifiedSubOrders);
        return await GetDtoAsync(customerOrder.Id);
    }

    // ───────────── 客户确认签收（在途子出库单 InTransit → Completed） ─────────────
    /// <summary>单事务签收指定子出库单；subOrderId 为 null 时原子签收该主订单下所有在途（InTransit）子出库单。</summary>
    public async Task<CustomerOrderDto> ConfirmReceiptByCustomerAsync(int customerId, int id, int? subOrderId = null)
    {
        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted);

        var customerOrder = await db.CustomerOrders
            .Include(co => co.FulfillmentOrders).ThenInclude(fo => fo.FromWarehouse)
            .FirstOrDefaultAsync(co => co.Id == id && co.CustomerId == customerId)
            ?? throw BusinessException.NotFound($"订单不存在：{id}");

        List<Order> targets;
        if (subOrderId.HasValue)
        {
            var sub = customerOrder.FulfillmentOrders.FirstOrDefault(fo => fo.Id == subOrderId.Value)
                      ?? throw BusinessException.NotFound($"子出库单不存在或不属于该订单：{subOrderId.Value}");
            if (sub.OrderType != OrderType.Outbound || sub.Status != OrderStatus.InTransit)
                throw BusinessException.BadRequest("仅「配送中（在途）」状态的子出库单可以确认签收");
            targets = [sub];
        }
        else
        {
            targets = customerOrder.FulfillmentOrders
                .Where(fo => fo.OrderType == OrderType.Outbound && fo.Status == OrderStatus.InTransit)
                .OrderBy(fo => fo.Id)
                .ToList();
            if (targets.Count == 0)
                throw BusinessException.BadRequest("当前订单没有处于「配送中（在途）」状态的子出库单，无法确认签收");
        }

        // 出库单库存已在「确认出库（Pending → InTransit）」时核销，签收仅流转单据状态
        var now = DateTime.Now;
        var notifiedSubs = new List<(int SubOrderId, string SubOrderNo, int WarehouseId, string WarehouseName)>(targets.Count);
        foreach (var target in targets)
        {
            target.Status = OrderStatus.Completed;
            target.UpdatedAt = now;
            if (target.FromWarehouseId is int wid)
                notifiedSubs.Add((target.Id, target.OrderNo, wid, target.FromWarehouse?.Name ?? string.Empty));
        }

        var allStatuses = customerOrder.FulfillmentOrders.Select(fo => fo.Status).ToList();
        customerOrder.Status = DeriveStatus(allStatuses);
        customerOrder.UpdatedAt = now;

        await db.SaveChangesAsync();
        await tx.CommitAsync();

        await NotifyReceiptConfirmedAsync(customerOrder, CanCancel(allStatuses), notifiedSubs);
        return await GetByCustomerAsync(customerId, id);
    }

    // ───────────── 客户侧查询 ─────────────
    public async Task<List<CustomerOrderDto>> QueryByCustomerAsync(int customerId, CustomerOrderStatus? status)
    {
        var q = WithDetails(db.CustomerOrders.AsNoTracking())
            .Where(co => co.CustomerId == customerId);
        if (status.HasValue) q = q.Where(co => co.Status == status);

        var list = await q.OrderByDescending(co => co.CreatedAt).ThenByDescending(co => co.Id).ToListAsync();
        return list.Select(ToDto).ToList();
    }

    public async Task<CustomerOrderDto> GetByCustomerAsync(int customerId, int id)
    {
        var co = await WithDetails(db.CustomerOrders.AsNoTracking())
                     .FirstOrDefaultAsync(x => x.Id == id && x.CustomerId == customerId)
                 ?? throw BusinessException.NotFound($"订单不存在：{id}");
        return ToDto(co);
    }

    // ───────────── 管理后台查询 ─────────────
    public async Task<List<CustomerOrderDto>> QueryAllForAdminAsync(CustomerOrderStatus? status, string? keyword)
    {
        var q = WithDetails(db.CustomerOrders.AsNoTracking());
        if (status.HasValue) q = q.Where(co => co.Status == status);
        if (!string.IsNullOrWhiteSpace(keyword))
        {
            var k = keyword.Trim();
            q = q.Where(co => co.OrderNo.Contains(k)
                           || co.Customer.Name.Contains(k)
                           || co.Customer.Username.Contains(k)
                           || co.ReceiverName.Contains(k)
                           || co.ReceiverPhone.Contains(k));
        }

        var list = await q.OrderByDescending(co => co.CreatedAt).ThenByDescending(co => co.Id).ToListAsync();
        return list.Select(ToDto).ToList();
    }

    public async Task<CustomerOrderDto> GetForAdminAsync(int id) => await GetDtoAsync(id);

    // ───────────── 内部方法 ─────────────
    private async Task<CustomerOrderDto> GetDtoAsync(int id)
    {
        var co = await WithDetails(db.CustomerOrders.AsNoTracking()).FirstOrDefaultAsync(x => x.Id == id)
                 ?? throw BusinessException.NotFound($"客户订单不存在：{id}");
        return ToDto(co);
    }

    private static IQueryable<CustomerOrder> WithDetails(IQueryable<CustomerOrder> q) =>
        q.Include(co => co.Customer)
         .Include(co => co.Items)
         .Include(co => co.FulfillmentOrders).ThenInclude(fo => fo.FromWarehouse)
         .Include(co => co.FulfillmentOrders).ThenInclude(fo => fo.Items).ThenInclude(i => i.Product);

    private static CustomerOrderDto ToDto(CustomerOrder co)
    {
        var subOrders = co.FulfillmentOrders.OrderBy(fo => fo.Id).ToList();
        var subStatuses = subOrders.Select(fo => fo.Status).ToList();
        return new CustomerOrderDto
        {
            Id = co.Id,
            OrderNo = co.OrderNo,
            CustomerId = co.CustomerId,
            CustomerName = co.Customer.Name,
            Status = co.Status,
            TotalAmount = co.TotalAmount,
            ReceiverName = co.ReceiverName,
            ReceiverPhone = co.ReceiverPhone,
            ShippingAddress = co.ShippingAddress,
            Remark = co.Remark,
            CanCancel = CanCancel(subStatuses),
            CreatedAt = co.CreatedAt,
            UpdatedAt = co.UpdatedAt,
            Items = co.Items.OrderBy(i => i.Id).Select(i => new CustomerOrderItemDto
            {
                ProductId = i.ProductId,
                SkuCode = i.SkuCodeSnapshot,
                ProductName = i.ProductNameSnapshot,
                Unit = i.UnitSnapshot,
                UnitPrice = i.UnitPrice,
                Quantity = i.Quantity,
                Subtotal = i.Subtotal
            }).ToList(),
            FulfillmentOrders = subOrders.Select(fo => new FulfillmentOrderDto
            {
                OrderId = fo.Id,
                OrderNo = fo.OrderNo,
                WarehouseId = fo.FromWarehouseId ?? 0,
                WarehouseName = fo.FromWarehouse?.Name ?? string.Empty,
                Status = fo.Status,
                UpdatedAt = fo.UpdatedAt,
                Items = fo.Items.Select(i => new OrderItemDto
                {
                    ProductId = i.ProductId,
                    SkuCode = i.Product.SkuCode,
                    ProductName = i.Product.Name,
                    Unit = i.Product.Unit,
                    Quantity = i.Quantity
                }).ToList()
            }).ToList()
        };
    }

    private async Task NotifyCreatedSubOrdersAsync(List<int> subOrderIds, List<LowStockAlertDto> alerts)
    {
        try
        {
            var fullSubOrders = await db.Orders.AsNoTracking()
                .Include(o => o.FromWarehouse)
                .Include(o => o.ToWarehouse)
                .Include(o => o.CustomerOrder)
                .Include(o => o.Items).ThenInclude(i => i.Product)
                .Where(o => subOrderIds.Contains(o.Id))
                .ToListAsync();

            foreach (var sub in fullSubOrders)
            {
                if (sub.FromWarehouseId is int wid)
                    await hub.Clients.Group(InventoryHub.WarehouseGroup(wid))
                        .SendAsync("ReceiveNewOrder", OrderService.ToDto(sub));
            }

            foreach (var alert in alerts)
                await hub.Clients.Group(InventoryHub.ManagerGroup)
                    .SendAsync("ReceiveLowStockAlert", alert);
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "SignalR 推送客户下单出库任务失败");
        }
    }

    private async Task NotifyCancelledAsync(
        CustomerOrder customerOrder,
        List<(int SubOrderId, string SubOrderNo, int WarehouseId, string WarehouseName)> subs)
    {
        try
        {
            foreach (var sub in subs)
            {
                await hub.Clients.Group(InventoryHub.WarehouseGroup(sub.WarehouseId))
                    .SendAsync("ReceiveOrderStatusChanged", sub.SubOrderId, OrderStatus.Cancelled.ToString());
            }

            var first = subs.FirstOrDefault();
            var payload = new CustomerOrderStatusChangedPayload
            {
                CustomerOrderId = customerOrder.Id,
                CustomerOrderNo = customerOrder.OrderNo,
                Status = CustomerOrderStatus.Cancelled,
                CanCancel = false,
                SubOrderId = first.SubOrderId,
                SubOrderNo = first.SubOrderNo ?? string.Empty,
                SubOrderStatus = OrderStatus.Cancelled,
                WarehouseId = first.WarehouseId,
                WarehouseName = first.WarehouseName ?? string.Empty,
                UpdatedAt = customerOrder.UpdatedAt
            };
            await hub.Clients.Group(InventoryHub.CustomerGroup(customerOrder.CustomerId))
                .SendAsync("ReceiveCustomerOrderStatusChanged", payload);
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "SignalR 推送客户取消订单失败：{OrderNo}", customerOrder.OrderNo);
        }
    }

    private async Task NotifyReceiptConfirmedAsync(
        CustomerOrder customerOrder,
        bool canCancel,
        List<(int SubOrderId, string SubOrderNo, int WarehouseId, string WarehouseName)> subs)
    {
        try
        {
            foreach (var sub in subs)
            {
                await hub.Clients.Group(InventoryHub.WarehouseGroup(sub.WarehouseId))
                    .SendAsync("ReceiveOrderStatusChanged", sub.SubOrderId, OrderStatus.Completed.ToString());
            }

            var last = subs.LastOrDefault();
            var payload = new CustomerOrderStatusChangedPayload
            {
                CustomerOrderId = customerOrder.Id,
                CustomerOrderNo = customerOrder.OrderNo,
                Status = customerOrder.Status,
                CanCancel = canCancel,
                SubOrderId = last.SubOrderId,
                SubOrderNo = last.SubOrderNo ?? string.Empty,
                SubOrderStatus = OrderStatus.Completed,
                WarehouseId = last.WarehouseId,
                WarehouseName = last.WarehouseName ?? string.Empty,
                UpdatedAt = customerOrder.UpdatedAt
            };
            await hub.Clients.Group(InventoryHub.CustomerGroup(customerOrder.CustomerId))
                .SendAsync("ReceiveCustomerOrderStatusChanged", payload);
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "SignalR 推送客户确认签收失败：{OrderNo}", customerOrder.OrderNo);
        }
    }
}
