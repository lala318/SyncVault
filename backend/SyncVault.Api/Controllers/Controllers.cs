using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using SyncVault.Api.Common;
using SyncVault.Api.Data;
using SyncVault.Api.Dtos;
using SyncVault.Api.Models;
using SyncVault.Api.Services;

namespace SyncVault.Api.Controllers;

[ApiController]
[Route("api/warehouses")]
public class WarehousesController(AppDbContext db) : ApiControllerBase
{
    /// <summary>获取所有仓库列表</summary>
    [HttpGet]
    public async Task<IActionResult> GetAll() =>
        Success(await db.Warehouses.AsNoTracking().OrderBy(w => w.Id)
            .Select(w => new WarehouseDto { Id = w.Id, Name = w.Name, Address = w.Address })
            .ToListAsync());
}

[ApiController]
[Route("api/products")]
public class ProductsController(AppDbContext db) : ApiControllerBase
{
    /// <summary>获取商品 SKU 列表，keyword 模糊匹配名称或 SKU</summary>
    [HttpGet]
    public async Task<IActionResult> Get([FromQuery] string? keyword)
    {
        var q = db.Products.AsNoTracking().AsQueryable();
        if (!string.IsNullOrWhiteSpace(keyword))
        {
            var k = keyword.Trim();
            q = q.Where(p => p.Name.Contains(k) || p.SkuCode.Contains(k));
        }
        return Success(await q.OrderBy(p => p.Id).Select(p => ToDto(p)).ToListAsync());
    }

    /// <summary>新增商品 SKU</summary>
    [HttpPost]
    public async Task<IActionResult> Create([FromBody] CreateProductRequest req)
    {
        var sku = req.SkuCode.Trim();
        var name = req.Name.Trim();
        var unit = req.Unit.Trim();
        if (sku.Length == 0 || name.Length == 0 || unit.Length == 0)
            throw BusinessException.BadRequest("skuCode、name、unit 不能为空白");
        if (await db.Products.AnyAsync(p => p.SkuCode == sku))
            throw BusinessException.BadRequest($"SKU 已存在：{sku}");

        var product = new Product { SkuCode = sku, Name = name, Unit = unit, SafetyStock = req.SafetyStock };
        db.Products.Add(product);
        await db.SaveChangesAsync();
        return Success(ToDto(product));
    }

    private static ProductDto ToDto(Product p) => new()
    {
        Id = p.Id, SkuCode = p.SkuCode, Name = p.Name, Unit = p.Unit,
        SafetyStock = p.SafetyStock, CreatedAt = p.CreatedAt
    };
}

[ApiController]
[Route("api/inventories")]
public class InventoriesController(AppDbContext db) : ApiControllerBase
{
    /// <summary>查询实时库存与水位（availableQty &lt;= safetyStock 时 isWarning=true）</summary>
    [HttpGet]
    public async Task<IActionResult> Get([FromQuery] int? warehouseId, [FromQuery] int? productId)
    {
        var q = db.Inventories.AsNoTracking().AsQueryable();
        if (warehouseId.HasValue) q = q.Where(i => i.WarehouseId == warehouseId);
        if (productId.HasValue) q = q.Where(i => i.ProductId == productId);

        var list = await q.OrderBy(i => i.WarehouseId).ThenBy(i => i.ProductId)
            .Select(i => new InventoryDto
            {
                WarehouseId = i.WarehouseId,
                WarehouseName = i.Warehouse.Name,
                ProductId = i.ProductId,
                SkuCode = i.Product.SkuCode,
                ProductName = i.Product.Name,
                Unit = i.Product.Unit,
                AvailableQty = i.AvailableQty,
                LockedQty = i.LockedQty,
                SafetyStock = i.Product.SafetyStock,
                IsWarning = i.AvailableQty <= i.Product.SafetyStock
            }).ToListAsync();
        return Success(list);
    }
}

[ApiController]
[Route("api/inventory-logs")]
public class InventoryLogsController(AppDbContext db) : ApiControllerBase
{
    /// <summary>查询库存变动流水（按时间倒序，limit 默认 200，最大 1000）</summary>
    [HttpGet]
    public async Task<IActionResult> Get([FromQuery] int? warehouseId, [FromQuery] int? productId,
        [FromQuery] int? orderId, [FromQuery] int limit = 200)
    {
        limit = Math.Clamp(limit, 1, 1000);
        var q = db.InventoryLogs.AsNoTracking().AsQueryable();
        if (warehouseId.HasValue) q = q.Where(l => l.WarehouseId == warehouseId);
        if (productId.HasValue) q = q.Where(l => l.ProductId == productId);
        if (orderId.HasValue) q = q.Where(l => l.OrderId == orderId);

        var list = await q.OrderByDescending(l => l.CreatedAt).ThenByDescending(l => l.Id).Take(limit)
            .Select(l => new InventoryLogDto
            {
                Id = l.Id,
                WarehouseId = l.WarehouseId,
                WarehouseName = l.Warehouse.Name,
                ProductId = l.ProductId,
                SkuCode = l.Product.SkuCode,
                ProductName = l.Product.Name,
                ChangeType = l.ChangeType,
                AvailableDelta = l.AvailableDelta,
                LockedDelta = l.LockedDelta,
                AvailableAfter = l.AvailableAfter,
                LockedAfter = l.LockedAfter,
                OrderId = l.OrderId,
                OrderNo = l.Order != null ? l.Order.OrderNo : null,
                OperatorId = l.OperatorId,
                CreatedAt = l.CreatedAt
            }).ToListAsync();
        return Success(list);
    }
}

[ApiController]
[Route("api/orders")]
public class OrdersController(OrderService service) : ApiControllerBase
{
    /// <summary>获取单据列表。warehouseId 匹配调出仓或调入仓；可按 status、orderType 过滤</summary>
    [HttpGet]
    public async Task<IActionResult> Get([FromQuery] int? warehouseId, [FromQuery] OrderStatus? status,
        [FromQuery] OrderType? orderType) =>
        Success(await service.QueryAsync(warehouseId, status, orderType));

    /// <summary>创建入库/出库/调拨单（出库/调拨会锁定发货仓库存）</summary>
    [HttpPost]
    public async Task<IActionResult> Create([FromBody] CreateOrderRequest req) =>
        Success(await service.CreateAsync(req));

    /// <summary>流转单据状态：Pending→InTransit→Completed，Pending 可 Cancelled</summary>
    [HttpPatch("{id:int}/status")]
    public async Task<IActionResult> ChangeStatus(int id, [FromBody] ChangeStatusRequest req) =>
        Success(await service.ChangeStatusAsync(id, req));
}
