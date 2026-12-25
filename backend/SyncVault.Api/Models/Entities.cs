using System.ComponentModel.DataAnnotations;

namespace SyncVault.Api.Models;

public enum OrderType { Inbound, Outbound, Transfer }

public enum OrderStatus { Pending, InTransit, Completed, Cancelled }

/// <summary>库存变动类型（流水表）</summary>
public enum InventoryChangeType
{
    /// <summary>创建出库/调拨单：可用 → 锁定</summary>
    Lock,
    /// <summary>取消单据：锁定 → 可用</summary>
    Unlock,
    /// <summary>发货/出库完成：扣减锁定库存</summary>
    Deduct,
    /// <summary>入库/调拨签收：增加可用库存</summary>
    Receive
}

public class Warehouse
{
    public int Id { get; set; }
    public string Name { get; set; } = string.Empty;
    public string? Address { get; set; }

    /// <summary>仓库目标库存（看板水位的 100% 基准）；为空时按「各商品安全库存 × 3 之和」自动计算</summary>
    public int? TargetStock { get; set; }
}

public class Product
{
    public int Id { get; set; }
    public string SkuCode { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string Unit { get; set; } = string.Empty;
    public int SafetyStock { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.Now;
}

/// <summary>库存结果表（每个仓库 × 商品一行），RowVersion 用作乐观锁</summary>
public class Inventory
{
    public int Id { get; set; }
    public int WarehouseId { get; set; }
    public int ProductId { get; set; }
    public int AvailableQty { get; set; }
    public int LockedQty { get; set; }

    [Timestamp]
    public byte[] RowVersion { get; set; } = null!;

    public Warehouse Warehouse { get; set; } = null!;
    public Product Product { get; set; } = null!;
}

/// <summary>库存流水表，只增不改</summary>
public class InventoryLog
{
    public long Id { get; set; }
    public int WarehouseId { get; set; }
    public int ProductId { get; set; }
    public InventoryChangeType ChangeType { get; set; }
    public int AvailableDelta { get; set; }
    public int LockedDelta { get; set; }
    public int AvailableAfter { get; set; }
    public int LockedAfter { get; set; }
    public int? OrderId { get; set; }
    public int OperatorId { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.Now;

    public Warehouse Warehouse { get; set; } = null!;
    public Product Product { get; set; } = null!;
    public Order? Order { get; set; }
}

public class Order
{
    public int Id { get; set; }
    public string OrderNo { get; set; } = string.Empty;
    public OrderType OrderType { get; set; }
    public OrderStatus Status { get; set; }
    public int? FromWarehouseId { get; set; }
    public int? ToWarehouseId { get; set; }
    public int OperatorId { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.Now;
    public DateTime UpdatedAt { get; set; } = DateTime.Now;

    [Timestamp]
    public byte[] RowVersion { get; set; } = null!;

    public Warehouse? FromWarehouse { get; set; }
    public Warehouse? ToWarehouse { get; set; }
    public List<OrderItem> Items { get; set; } = new();
}

public class OrderItem
{
    public int Id { get; set; }
    public int OrderId { get; set; }
    public int ProductId { get; set; }
    public int Quantity { get; set; }

    public Order Order { get; set; } = null!;
    public Product Product { get; set; } = null!;
}

/// <summary>登录用户。角色：Admin（仓储主管/管理员）、Operator（调度专员）、Screen（仓库作业员）</summary>
public class User
{
    public int Id { get; set; }
    public string Username { get; set; } = string.Empty;
    /// <summary>PBKDF2-SHA256 哈希，格式：iterations.saltBase64.hashBase64</summary>
    public string PasswordHash { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string Role { get; set; } = "Operator";
    public bool IsActive { get; set; } = true;
    /// <summary>令牌版本：停用/角色变更/重置密码时自增，使已签发 JWT 立即失效</summary>
    public int TokenVersion { get; set; } = 0;
    public DateTime CreatedAt { get; set; } = DateTime.Now;
    public DateTime? UpdatedAt { get; set; }
}
