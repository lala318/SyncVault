using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using SyncVault.Api.Common;
using SyncVault.Api.Data;
using SyncVault.Api.Dtos;
using SyncVault.Api.Models;
using SyncVault.Api.Services;

namespace SyncVault.Api.Controllers;

[ApiController]
[Authorize(Roles = "Admin,Operator,Screen")]
[Route("api/warehouses")]
public class WarehousesController(AppDbContext db) : ApiControllerBase
{
    private static WarehouseDto ToDto(Warehouse w) =>
        new() { Id = w.Id, Name = w.Name, Address = w.Address, TargetStock = w.TargetStock };

    /// <summary>获取所有仓库列表</summary>
    [HttpGet]
    public async Task<IActionResult> GetAll() =>
        Success(await db.Warehouses.AsNoTracking().OrderBy(w => w.Id)
            .Select(w => new WarehouseDto { Id = w.Id, Name = w.Name, Address = w.Address, TargetStock = w.TargetStock })
            .ToListAsync());

    /// <summary>新建仓库（targetStock 留空表示按安全库存×3 自动计算）</summary>
    [HttpPost]
    [Authorize(Roles = "Admin")]
    public async Task<IActionResult> Create([FromBody] WarehouseRequest req)
    {
        var name = req.Name.Trim();
        if (name.Length == 0) throw BusinessException.BadRequest("name 不能为空白");
        if (await db.Warehouses.AnyAsync(w => w.Name == name))
            throw BusinessException.BadRequest($"仓库名称已存在：{name}");

        var wh = new Warehouse { Name = name, Address = NullIfBlank(req.Address), TargetStock = req.TargetStock };
        db.Warehouses.Add(wh);
        await db.SaveChangesAsync();
        return Success(ToDto(wh));
    }

    /// <summary>修改仓库名称 / 地址 / 目标库存（整体更新）</summary>
    [HttpPut("{id:int}")]
    [Authorize(Roles = "Admin")]
    public async Task<IActionResult> Update(int id, [FromBody] WarehouseRequest req)
    {
        var wh = await db.Warehouses.FirstOrDefaultAsync(w => w.Id == id)
                 ?? throw BusinessException.NotFound($"仓库不存在：{id}");
        var name = req.Name.Trim();
        if (name.Length == 0) throw BusinessException.BadRequest("name 不能为空白");
        if (await db.Warehouses.AnyAsync(w => w.Name == name && w.Id != id))
            throw BusinessException.BadRequest($"仓库名称已存在：{name}");

        wh.Name = name;
        wh.Address = NullIfBlank(req.Address);
        wh.TargetStock = req.TargetStock;
        await db.SaveChangesAsync();
        return Success(ToDto(wh));
    }

    /// <summary>
    /// 删除仓库。仅允许删除「没有任何单据、流水，且库存全为 0」的仓库（保证账目可追溯）；
    /// 其库存记录（全为 0）会随仓库一并删除。
    /// </summary>
    [HttpDelete("{id:int}")]
    [Authorize(Roles = "Admin")]
    public async Task<IActionResult> Delete(int id)
    {
        var wh = await db.Warehouses.FirstOrDefaultAsync(w => w.Id == id)
                 ?? throw BusinessException.NotFound($"仓库不存在：{id}");

        var orderCount = await db.Orders.CountAsync(o => o.FromWarehouseId == id || o.ToWarehouseId == id);
        if (orderCount > 0)
            throw BusinessException.BadRequest($"「{wh.Name}」已有 {orderCount} 张关联单据，为保证账目可追溯，无法删除");
        if (await db.InventoryLogs.AnyAsync(l => l.WarehouseId == id))
            throw BusinessException.BadRequest($"「{wh.Name}」已有库存流水记录，为保证账目可追溯，无法删除");

        var stocks = await db.Inventories.Where(i => i.WarehouseId == id).ToListAsync();
        var remain = stocks.Sum(i => i.AvailableQty + i.LockedQty);
        if (remain > 0)
            throw BusinessException.BadRequest($"「{wh.Name}」仍有库存 {remain}（含锁定），请先清空后再删除");

        db.Inventories.RemoveRange(stocks);
        db.Warehouses.Remove(wh);
        await db.SaveChangesAsync();
        return Success(new { id });
    }

    private static string? NullIfBlank(string? s) => string.IsNullOrWhiteSpace(s) ? null : s.Trim();
}

[ApiController]
[Authorize(Roles = "Admin,Operator,Screen")]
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
    [Authorize(Roles = "Admin,Operator")]
    public async Task<IActionResult> Create([FromBody] CreateProductRequest req)
    {
        var sku = req.SkuCode.Trim();
        var name = req.Name.Trim();
        var unit = req.Unit.Trim();
        if (sku.Length == 0 || name.Length == 0 || unit.Length == 0)
            throw BusinessException.BadRequest("skuCode、name、unit 不能为空白");
        if (await db.Products.AnyAsync(p => p.SkuCode == sku))
            throw BusinessException.BadRequest($"SKU 已存在：{sku}");

        var product = new Product
        {
            SkuCode = sku,
            Name = name,
            Unit = unit,
            SafetyStock = req.SafetyStock,
            Price = req.Price ?? 0m,
            IsOnSale = req.IsOnSale ?? true,
            Category = NullIfBlank(req.Category),
            Description = NullIfBlank(req.Description),
            ImageUrl = NullIfBlank(req.ImageUrl)
        };
        db.Products.Add(product);
        await db.SaveChangesAsync();
        return Success(ToDto(product));
    }

    /// <summary>修改商品信息（SKU 编码 / 名称 / 单位 / 安全库存预警线 / 商城扩展字段）</summary>
    [HttpPut("{id:int}")]
    [Authorize(Roles = "Admin,Operator")]
    public async Task<IActionResult> Update(int id, [FromBody] CreateProductRequest req)
    {
        var product = await db.Products.FirstOrDefaultAsync(p => p.Id == id)
                      ?? throw BusinessException.NotFound($"商品不存在：{id}");
        var sku = req.SkuCode.Trim();
        var name = req.Name.Trim();
        var unit = req.Unit.Trim();
        if (sku.Length == 0 || name.Length == 0 || unit.Length == 0)
            throw BusinessException.BadRequest("skuCode、name、unit 不能为空白");
        if (await db.Products.AnyAsync(p => p.SkuCode == sku && p.Id != id))
            throw BusinessException.BadRequest($"SKU 已存在：{sku}");

        product.SkuCode = sku;
        product.Name = name;
        product.Unit = unit;
        product.SafetyStock = req.SafetyStock;
        if (req.Price.HasValue) product.Price = req.Price.Value;
        if (req.IsOnSale.HasValue) product.IsOnSale = req.IsOnSale.Value;
        if (req.Category is not null) product.Category = NullIfBlank(req.Category);
        if (req.Description is not null) product.Description = NullIfBlank(req.Description);
        if (req.ImageUrl is not null) product.ImageUrl = NullIfBlank(req.ImageUrl);
        await db.SaveChangesAsync();
        return Success(ToDto(product));
    }

    private static string? NullIfBlank(string? s) => string.IsNullOrWhiteSpace(s) ? null : s.Trim();

    private static ProductDto ToDto(Product p) => new()
    {
        Id = p.Id,
        SkuCode = p.SkuCode,
        Name = p.Name,
        Unit = p.Unit,
        SafetyStock = p.SafetyStock,
        Price = p.Price,
        IsOnSale = p.IsOnSale,
        Category = p.Category,
        Description = p.Description,
        ImageUrl = p.ImageUrl,
        CreatedAt = p.CreatedAt
    };
}

[ApiController]
[Authorize(Roles = "Admin,Operator,Screen")]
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
[Authorize(Roles = "Admin,Operator,Screen")]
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
[Authorize(Roles = "Admin,Operator,Screen")]
[Route("api/orders")]
public class OrdersController(OrderService service) : ApiControllerBase
{
    /// <summary>获取单据列表。warehouseId 匹配调出仓或调入仓；可按 status、orderType、source 过滤</summary>
    [HttpGet]
    public async Task<IActionResult> Get([FromQuery] int? warehouseId, [FromQuery] OrderStatus? status,
        [FromQuery] OrderType? orderType, [FromQuery] OrderSource? source) =>
        Success(await service.QueryAsync(warehouseId, status, orderType, source));

    /// <summary>创建入库/出库/调拨单（出库/调拨会锁定发货仓库存）；制单人取当前登录用户，仅 Admin / Operator</summary>
    [HttpPost]
    [Authorize(Roles = "Admin,Operator")]
    public async Task<IActionResult> Create([FromBody] CreateOrderRequest req)
    {
        req.OperatorId = CurrentUserId();
        return Success(await service.CreateAsync(req));
    }

    /// <summary>流转单据状态：Pending→InTransit→Completed，Pending 可 Cancelled（取消仅限 Admin / Operator）；操作人取当前登录用户</summary>
    [HttpPatch("{id:int}/status")]
    public async Task<IActionResult> ChangeStatus(int id, [FromBody] ChangeStatusRequest req)
    {
        if (req.TargetStatus == OrderStatus.Cancelled && !User.IsInRole("Admin") && !User.IsInRole("Operator"))
            throw BusinessException.Forbidden("仓库作业员（Screen）无权取消单据");
        req.OperatorId = CurrentUserId();
        return Success(await service.ChangeStatusAsync(id, req));
    }

    private int CurrentUserId() =>
        int.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var id) ? id : 0;
}
