using Microsoft.EntityFrameworkCore;
using SyncVault.Api.Common;
using SyncVault.Api.Data;
using SyncVault.Api.Dtos;
using SyncVault.Api.Models;

namespace SyncVault.Api.Services;

/// <summary>商城商品目录（匿名可读）与后端持久化购物车服务</summary>
public class ShopService(AppDbContext db)
{
    public async Task<List<string>> GetCategoriesAsync() =>
        await db.Products.AsNoTracking()
            .Where(p => p.IsOnSale && p.Category != null && p.Category != "")
            .Select(p => p.Category!)
            .Distinct()
            .OrderBy(c => c)
            .ToListAsync();

    public async Task<List<ShopProductDto>> GetProductsAsync(
        string? keyword, string? category, bool? inStockOnly, string? sort)
    {
        var q = db.Products.AsNoTracking().Where(p => p.IsOnSale);

        if (!string.IsNullOrWhiteSpace(keyword))
        {
            var k = keyword.Trim();
            q = q.Where(p => p.Name.Contains(k) || p.SkuCode.Contains(k)
                          || (p.Description != null && p.Description.Contains(k))
                          || (p.Category != null && p.Category.Contains(k)));
        }

        if (!string.IsNullOrWhiteSpace(category))
        {
            var c = category.Trim();
            q = q.Where(p => p.Category == c);
        }

        var products = await q.ToListAsync();
        if (products.Count == 0) return [];

        var productIds = products.Select(p => p.Id).ToList();
        var stockStats = await db.Inventories.AsNoTracking()
            .Where(i => productIds.Contains(i.ProductId) && i.AvailableQty > 0)
            .GroupBy(i => i.ProductId)
            .Select(g => new
            {
                ProductId = g.Key,
                TotalAvailable = g.Sum(x => x.AvailableQty),
                WarehouseCount = g.Count()
            })
            .ToDictionaryAsync(x => x.ProductId);

        IEnumerable<ShopProductDto> list = products.Select(p =>
        {
            stockStats.TryGetValue(p.Id, out var stat);
            var total = stat?.TotalAvailable ?? 0;
            return new ShopProductDto
            {
                Id = p.Id,
                SkuCode = p.SkuCode,
                Name = p.Name,
                Unit = p.Unit,
                Price = p.Price,
                Category = p.Category,
                Description = p.Description,
                ImageUrl = p.ImageUrl,
                TotalAvailableQty = total,
                WarehouseStockCount = stat?.WarehouseCount ?? 0,
                InStock = total > 0
            };
        });

        if (inStockOnly == true)
            list = list.Where(x => x.InStock);

        list = (sort ?? string.Empty).Trim().ToLowerInvariant() switch
        {
            "price_asc" => list.OrderBy(x => x.Price).ThenBy(x => x.Id),
            "price_desc" => list.OrderByDescending(x => x.Price).ThenBy(x => x.Id),
            "stock_desc" => list.OrderByDescending(x => x.TotalAvailableQty).ThenBy(x => x.Id),
            "newest" => list.OrderByDescending(x => x.Id),
            _ => list.OrderBy(x => x.Id)
        };

        return list.ToList();
    }

    public async Task<ShopProductDetailDto> GetProductDetailAsync(int id)
    {
        var p = await db.Products.AsNoTracking().FirstOrDefaultAsync(x => x.Id == id && x.IsOnSale)
                ?? throw BusinessException.NotFound($"商品不存在或已下架：{id}");

        var stocks = await db.Inventories.AsNoTracking()
            .Where(i => i.ProductId == id && i.AvailableQty > 0)
            .OrderByDescending(i => i.AvailableQty).ThenBy(i => i.WarehouseId)
            .Select(i => new WarehouseStockSummaryDto
            {
                WarehouseId = i.WarehouseId,
                WarehouseName = i.Warehouse.Name,
                AvailableQty = i.AvailableQty
            })
            .ToListAsync();

        var total = stocks.Sum(s => s.AvailableQty);
        return new ShopProductDetailDto
        {
            Id = p.Id,
            SkuCode = p.SkuCode,
            Name = p.Name,
            Unit = p.Unit,
            Price = p.Price,
            Category = p.Category,
            Description = p.Description,
            ImageUrl = p.ImageUrl,
            TotalAvailableQty = total,
            WarehouseStockCount = stocks.Count,
            InStock = total > 0,
            WarehouseStocks = stocks
        };
    }

    // ───────────── 持久化购物车 ─────────────

    public async Task<CartDto> GetCartAsync(int customerId)
    {
        var rows = await db.CartItems.AsNoTracking()
            .Include(c => c.Product)
            .Where(c => c.CustomerId == customerId)
            .OrderByDescending(c => c.UpdatedAt).ThenByDescending(c => c.Id)
            .ToListAsync();

        if (rows.Count == 0)
            return new CartDto();

        var productIds = rows.Select(r => r.ProductId).Distinct().ToList();
        var stockTotals = await db.Inventories.AsNoTracking()
            .Where(i => productIds.Contains(i.ProductId))
            .GroupBy(i => i.ProductId)
            .Select(g => new { ProductId = g.Key, Total = g.Sum(x => x.AvailableQty) })
            .ToDictionaryAsync(x => x.ProductId, x => x.Total);

        var items = rows.Select(r =>
        {
            var available = stockTotals.GetValueOrDefault(r.ProductId, 0);
            var isAvailable = r.Product.IsOnSale && available >= r.Quantity;
            return new CartItemDto
            {
                ProductId = r.ProductId,
                SkuCode = r.Product.SkuCode,
                ProductName = r.Product.Name,
                Unit = r.Product.Unit,
                ImageUrl = r.Product.ImageUrl,
                UnitPrice = r.Product.Price,
                Quantity = r.Quantity,
                Subtotal = r.Product.Price * r.Quantity,
                TotalAvailableQty = available,
                IsOnSale = r.Product.IsOnSale,
                IsAvailable = isAvailable
            };
        }).ToList();

        return new CartDto
        {
            Items = items,
            TotalQuantity = items.Sum(x => x.Quantity),
            TotalAmount = items.Sum(x => x.Subtotal),
            HasInvalidItems = items.Any(x => !x.IsAvailable)
        };
    }

    public async Task<CartDto> AddCartItemAsync(int customerId, AddCartItemRequest req)
    {
        var product = await db.Products.AsNoTracking().FirstOrDefaultAsync(p => p.Id == req.ProductId)
                      ?? throw BusinessException.BadRequest($"商品不存在：{req.ProductId}");
        if (!product.IsOnSale)
            throw BusinessException.BadRequest($"商品「{product.Name}」已下架，无法加入购物车");

        var totalAvailable = await db.Inventories.AsNoTracking()
            .Where(i => i.ProductId == req.ProductId)
            .SumAsync(i => (int?)i.AvailableQty) ?? 0;

        var existing = await db.CartItems
            .FirstOrDefaultAsync(c => c.CustomerId == customerId && c.ProductId == req.ProductId);

        var nextQty = (existing?.Quantity ?? 0) + req.Quantity;
        if (nextQty > totalAvailable)
            throw BusinessException.BadRequest(
                $"库存不足：「{product.Name}」当前全网可售 {totalAvailable} {product.Unit}，购物车合计需要 {nextQty} {product.Unit}");

        var now = DateTime.Now;
        if (existing is null)
        {
            db.CartItems.Add(new CartItem
            {
                CustomerId = customerId,
                ProductId = req.ProductId,
                Quantity = req.Quantity,
                CreatedAt = now,
                UpdatedAt = now
            });
        }
        else
        {
            existing.Quantity = nextQty;
            existing.UpdatedAt = now;
        }

        await db.SaveChangesAsync();
        return await GetCartAsync(customerId);
    }

    public async Task<CartDto> UpdateCartItemAsync(int customerId, int productId, UpdateCartItemRequest req)
    {
        var existing = await db.CartItems
            .Include(c => c.Product)
            .FirstOrDefaultAsync(c => c.CustomerId == customerId && c.ProductId == productId)
            ?? throw BusinessException.NotFound("购物车中不存在该商品");

        if (!existing.Product.IsOnSale)
            throw BusinessException.BadRequest($"商品「{existing.Product.Name}」已下架");

        var totalAvailable = await db.Inventories.AsNoTracking()
            .Where(i => i.ProductId == productId)
            .SumAsync(i => (int?)i.AvailableQty) ?? 0;

        if (req.Quantity > totalAvailable)
            throw BusinessException.BadRequest(
                $"库存不足：「{existing.Product.Name}」当前全网可售 {totalAvailable} {existing.Product.Unit}，请求数量 {req.Quantity} {existing.Product.Unit}");

        existing.Quantity = req.Quantity;
        existing.UpdatedAt = DateTime.Now;
        await db.SaveChangesAsync();
        return await GetCartAsync(customerId);
    }

    public async Task<CartDto> RemoveCartItemAsync(int customerId, int productId)
    {
        var existing = await db.CartItems
            .FirstOrDefaultAsync(c => c.CustomerId == customerId && c.ProductId == productId)
            ?? throw BusinessException.NotFound("购物车中不存在该商品");

        db.CartItems.Remove(existing);
        await db.SaveChangesAsync();
        return await GetCartAsync(customerId);
    }

    public async Task<CartDto> ClearCartAsync(int customerId)
    {
        var items = await db.CartItems.Where(c => c.CustomerId == customerId).ToListAsync();
        if (items.Count > 0)
        {
            db.CartItems.RemoveRange(items);
            await db.SaveChangesAsync();
        }
        return new CartDto();
    }
}
