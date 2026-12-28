using System.ComponentModel.DataAnnotations;
using SyncVault.Api.Models;

namespace SyncVault.Api.Dtos;

public class WarehouseDto
{
    public int Id { get; set; }
    public string Name { get; set; } = string.Empty;
    public string? Address { get; set; }
    /// <summary>目标库存；null 表示按「安全库存 × 3 之和」自动计算</summary>
    public int? TargetStock { get; set; }
}

/// <summary>新建 / 修改仓库（PUT 为整体更新）</summary>
public class WarehouseRequest
{
    [Required(ErrorMessage = "name 不能为空"), StringLength(100, ErrorMessage = "name 最长 100 个字符")]
    public string Name { get; set; } = string.Empty;

    [StringLength(200, ErrorMessage = "address 最长 200 个字符")]
    public string? Address { get; set; }

    [Range(1, 1_000_000_000, ErrorMessage = "targetStock 必须为正整数（留空表示自动计算）")]
    public int? TargetStock { get; set; }
}

public class ProductDto
{
    public int Id { get; set; }
    public string SkuCode { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string Unit { get; set; } = string.Empty;
    public int SafetyStock { get; set; }
    public decimal Price { get; set; }
    public bool IsOnSale { get; set; } = true;
    public string? Category { get; set; }
    public string? Description { get; set; }
    public string? ImageUrl { get; set; }
    public DateTime CreatedAt { get; set; }
}

public class CreateProductRequest
{
    [Required(ErrorMessage = "skuCode 不能为空"), StringLength(50, ErrorMessage = "skuCode 最长 50 个字符")]
    public string SkuCode { get; set; } = string.Empty;

    [Required(ErrorMessage = "name 不能为空"), StringLength(200, ErrorMessage = "name 最长 200 个字符")]
    public string Name { get; set; } = string.Empty;

    [Required(ErrorMessage = "unit 不能为空"), StringLength(20, ErrorMessage = "unit 最长 20 个字符")]
    public string Unit { get; set; } = string.Empty;

    [Range(0, 10_000_000, ErrorMessage = "safetyStock 必须为非负整数")]
    public int SafetyStock { get; set; }

    [Range(0, 1_000_000_000, ErrorMessage = "price 必须为非负数")]
    public decimal? Price { get; set; }

    public bool? IsOnSale { get; set; }

    [StringLength(50, ErrorMessage = "category 最长 50 个字符")]
    public string? Category { get; set; }

    [StringLength(500, ErrorMessage = "description 最长 500 个字符")]
    public string? Description { get; set; }

    [StringLength(500, ErrorMessage = "imageUrl 最长 500 个字符")]
    public string? ImageUrl { get; set; }
}

public class InventoryDto
{
    public int WarehouseId { get; set; }
    public string WarehouseName { get; set; } = string.Empty;
    public int ProductId { get; set; }
    public string SkuCode { get; set; } = string.Empty;
    public string ProductName { get; set; } = string.Empty;
    public string Unit { get; set; } = string.Empty;
    public int AvailableQty { get; set; }
    public int LockedQty { get; set; }
    public int SafetyStock { get; set; }
    /// <summary>availableQty &lt;= safetyStock 时为 true</summary>
    public bool IsWarning { get; set; }
}

public class InventoryLogDto
{
    public long Id { get; set; }
    public int WarehouseId { get; set; }
    public string WarehouseName { get; set; } = string.Empty;
    public int ProductId { get; set; }
    public string SkuCode { get; set; } = string.Empty;
    public string ProductName { get; set; } = string.Empty;
    public InventoryChangeType ChangeType { get; set; }
    public int AvailableDelta { get; set; }
    public int LockedDelta { get; set; }
    public int AvailableAfter { get; set; }
    public int LockedAfter { get; set; }
    public int? OrderId { get; set; }
    public string? OrderNo { get; set; }
    public int OperatorId { get; set; }
    public DateTime CreatedAt { get; set; }
}

public class OrderItemDto
{
    public int ProductId { get; set; }
    public string SkuCode { get; set; } = string.Empty;
    public string ProductName { get; set; } = string.Empty;
    public string Unit { get; set; } = string.Empty;
    public int Quantity { get; set; }
}

public class OrderDto
{
    public int Id { get; set; }
    public string OrderNo { get; set; } = string.Empty;
    public OrderType OrderType { get; set; }
    public OrderStatus Status { get; set; }
    public OrderSource Source { get; set; } = OrderSource.Admin;
    public int? CustomerOrderId { get; set; }
    public string? CustomerOrderNo { get; set; }
    public int? FromWarehouseId { get; set; }
    public string? FromWarehouseName { get; set; }
    public int? ToWarehouseId { get; set; }
    public string? ToWarehouseName { get; set; }
    public int OperatorId { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime UpdatedAt { get; set; }
    public List<OrderItemDto> Items { get; set; } = new();
}

public class CreateOrderItemRequest
{
    public int ProductId { get; set; }

    [Range(1, 1_000_000, ErrorMessage = "quantity 必须为 1 ~ 1000000 的整数")]
    public int Quantity { get; set; }
}

public class CreateOrderRequest
{
    [Required(ErrorMessage = "orderType 不能为空（Inbound | Outbound | Transfer）")]
    public OrderType? OrderType { get; set; }

    public int? FromWarehouseId { get; set; }
    public int? ToWarehouseId { get; set; }
    public int OperatorId { get; set; }

    [Required(ErrorMessage = "items 不能为空"), MinLength(1, ErrorMessage = "items 至少包含一项")]
    public List<CreateOrderItemRequest> Items { get; set; } = new();
}

public class ChangeStatusRequest
{
    [Required(ErrorMessage = "targetStatus 不能为空")]
    public OrderStatus? TargetStatus { get; set; }

    public int OperatorId { get; set; }
}

/// <summary>低库存告警（SignalR: ReceiveLowStockAlert）。前四个字段为契约字段，其余为新增字段。</summary>
public class LowStockAlertDto
{
    public string WarehouseName { get; set; } = string.Empty;
    public string ProductName { get; set; } = string.Empty;
    public int CurrentQty { get; set; }
    public int SafetyStock { get; set; }

    public int WarehouseId { get; set; }
    public int ProductId { get; set; }
    public string SkuCode { get; set; } = string.Empty;
}

public class LoginRequest
{
    [Required(ErrorMessage = "username 不能为空"), StringLength(50)]
    public string Username { get; set; } = string.Empty;

    [Required(ErrorMessage = "password 不能为空"), StringLength(100, MinimumLength = 1)]
    public string Password { get; set; } = string.Empty;
}

public class UserDto
{
    public int Id { get; set; }
    public string Username { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string Role { get; set; } = string.Empty;
    /// <summary>角色中文显示名，如 仓储主管 / 调度专员 / 仓库作业员</summary>
    public string RoleLabel { get; set; } = string.Empty;
    public bool IsActive { get; set; } = true;
    public DateTime? CreatedAt { get; set; }
}

public class CreateUserRequest
{
    public string Username { get; set; } = string.Empty;
    public string Password { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string Role { get; set; } = "Operator";
}

public class UpdateUserRequest
{
    public string Name { get; set; } = string.Empty;
    public string Role { get; set; } = string.Empty;
    public bool? IsActive { get; set; }
}

public class ResetPasswordRequest
{
    public string NewPassword { get; set; } = string.Empty;
}

public class ChangePasswordRequest
{
    public string OldPassword { get; set; } = string.Empty;
    public string NewPassword { get; set; } = string.Empty;
}

public class UserDirectoryItem
{
    public int Id { get; set; }
    public string Name { get; set; } = string.Empty;
}

public class LoginResponse
{
    public string Token { get; set; } = string.Empty;
    public string TokenType { get; set; } = "Bearer";
    public DateTime ExpiresAt { get; set; }
    public UserDto User { get; set; } = new();
}

// ───────────── 客户购买端（Shop）DTO ─────────────

public class CustomerRegisterRequest
{
    [Required(ErrorMessage = "username 不能为空"), StringLength(50)]
    public string Username { get; set; } = string.Empty;

    [Required(ErrorMessage = "password 不能为空"), StringLength(100, MinimumLength = 1)]
    public string Password { get; set; } = string.Empty;

    [Required(ErrorMessage = "name 不能为空"), StringLength(50, ErrorMessage = "name 最长 50 个字符")]
    public string Name { get; set; } = string.Empty;

    [StringLength(30, ErrorMessage = "phone 最长 30 个字符")]
    public string? Phone { get; set; }

    [StringLength(300, ErrorMessage = "defaultAddress 最长 300 个字符")]
    public string? DefaultAddress { get; set; }
}

public class UpdateCustomerProfileRequest
{
    [Required(ErrorMessage = "name 不能为空"), StringLength(50, ErrorMessage = "name 最长 50 个字符")]
    public string Name { get; set; } = string.Empty;

    [StringLength(30, ErrorMessage = "phone 最长 30 个字符")]
    public string? Phone { get; set; }

    [StringLength(300, ErrorMessage = "defaultAddress 最长 300 个字符")]
    public string? DefaultAddress { get; set; }
}

public class CustomerDto
{
    public int Id { get; set; }
    public string Username { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string? Phone { get; set; }
    public string? DefaultAddress { get; set; }
    public DateTime CreatedAt { get; set; }
}

public class CustomerLoginResponse
{
    public string Token { get; set; } = string.Empty;
    public string TokenType { get; set; } = "Bearer";
    public DateTime ExpiresAt { get; set; }
    public CustomerDto Customer { get; set; } = new();
}

public class WarehouseStockSummaryDto
{
    public int WarehouseId { get; set; }
    public string WarehouseName { get; set; } = string.Empty;
    public int AvailableQty { get; set; }
}

public class ShopProductDto
{
    public int Id { get; set; }
    public string SkuCode { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string Unit { get; set; } = string.Empty;
    public decimal Price { get; set; }
    public string? Category { get; set; }
    public string? Description { get; set; }
    public string? ImageUrl { get; set; }
    public int TotalAvailableQty { get; set; }
    public int WarehouseStockCount { get; set; }
    public bool InStock { get; set; }
}

public class ShopProductDetailDto : ShopProductDto
{
    public List<WarehouseStockSummaryDto> WarehouseStocks { get; set; } = new();
}

public class CartItemDto
{
    public int ProductId { get; set; }
    public string SkuCode { get; set; } = string.Empty;
    public string ProductName { get; set; } = string.Empty;
    public string Unit { get; set; } = string.Empty;
    public string? ImageUrl { get; set; }
    public decimal UnitPrice { get; set; }
    public int Quantity { get; set; }
    public decimal Subtotal { get; set; }
    public int TotalAvailableQty { get; set; }
    public bool IsOnSale { get; set; }
    public bool IsAvailable { get; set; }
}

public class CartDto
{
    public List<CartItemDto> Items { get; set; } = new();
    public int TotalQuantity { get; set; }
    public decimal TotalAmount { get; set; }
    public bool HasInvalidItems { get; set; }
}

public class AddCartItemRequest
{
    [Range(1, int.MaxValue, ErrorMessage = "productId 必须为正整数")]
    public int ProductId { get; set; }

    [Range(1, 1_000_000, ErrorMessage = "quantity 必须为 1 ~ 1000000 的整数")]
    public int Quantity { get; set; }
}

public class UpdateCartItemRequest
{
    [Range(1, 1_000_000, ErrorMessage = "quantity 必须为 1 ~ 1000000 的整数")]
    public int Quantity { get; set; }
}

public class CreateCustomerOrderRequest
{
    /// <summary>默认 true：从购物车结算并在成功后清空购物车；false 时使用 items 立即购买</summary>
    public bool FromCart { get; set; } = true;

    public List<CreateOrderItemRequest>? Items { get; set; }

    [Required(ErrorMessage = "receiverName 不能为空"), StringLength(50, ErrorMessage = "receiverName 最长 50 个字符")]
    public string ReceiverName { get; set; } = string.Empty;

    [Required(ErrorMessage = "receiverPhone 不能为空"), StringLength(30, ErrorMessage = "receiverPhone 最长 30 个字符")]
    public string ReceiverPhone { get; set; } = string.Empty;

    [Required(ErrorMessage = "shippingAddress 不能为空"), StringLength(300, ErrorMessage = "shippingAddress 最长 300 个字符")]
    public string ShippingAddress { get; set; } = string.Empty;

    [StringLength(500, ErrorMessage = "remark 最长 500 个字符")]
    public string? Remark { get; set; }
}

public class CustomerOrderItemDto
{
    public int ProductId { get; set; }
    public string SkuCode { get; set; } = string.Empty;
    public string ProductName { get; set; } = string.Empty;
    public string Unit { get; set; } = string.Empty;
    public decimal UnitPrice { get; set; }
    public int Quantity { get; set; }
    public decimal Subtotal { get; set; }
}

public class FulfillmentOrderDto
{
    public int OrderId { get; set; }
    public string OrderNo { get; set; } = string.Empty;
    public int WarehouseId { get; set; }
    public string WarehouseName { get; set; } = string.Empty;
    public OrderStatus Status { get; set; }
    public DateTime UpdatedAt { get; set; }
    public List<OrderItemDto> Items { get; set; } = new();
}

public class CustomerOrderDto
{
    public int Id { get; set; }
    public string OrderNo { get; set; } = string.Empty;
    public int CustomerId { get; set; }
    public string CustomerName { get; set; } = string.Empty;
    public CustomerOrderStatus Status { get; set; }
    public decimal TotalAmount { get; set; }
    public string ReceiverName { get; set; } = string.Empty;
    public string ReceiverPhone { get; set; } = string.Empty;
    public string ShippingAddress { get; set; } = string.Empty;
    public string? Remark { get; set; }
    public bool CanCancel { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime UpdatedAt { get; set; }
    public List<CustomerOrderItemDto> Items { get; set; } = new();
    public List<FulfillmentOrderDto> FulfillmentOrders { get; set; } = new();
}

/// <summary>客户端订单状态变更推送（SignalR: ReceiveCustomerOrderStatusChanged）</summary>
public class CustomerOrderStatusChangedPayload
{
    public int CustomerOrderId { get; set; }
    public string CustomerOrderNo { get; set; } = string.Empty;
    public CustomerOrderStatus Status { get; set; }
    public bool CanCancel { get; set; }
    public int SubOrderId { get; set; }
    public string SubOrderNo { get; set; } = string.Empty;
    public OrderStatus SubOrderStatus { get; set; }
    public int WarehouseId { get; set; }
    public string WarehouseName { get; set; } = string.Empty;
    public DateTime UpdatedAt { get; set; }
}
