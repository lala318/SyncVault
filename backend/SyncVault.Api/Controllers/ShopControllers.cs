using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SyncVault.Api.Common;
using SyncVault.Api.Dtos;
using SyncVault.Api.Models;
using SyncVault.Api.Services;

namespace SyncVault.Api.Controllers;

/// <summary>客户购买端（Shop）认证与个人资料接口</summary>
[ApiController]
[Route("api/shop/auth")]
public class ShopAuthController(ShopAuthService auth) : ApiControllerBase
{
    /// <summary>客户自助注册，成功后直接返回登录 Token 与客户资料</summary>
    [HttpPost("register")]
    [AllowAnonymous]
    public async Task<IActionResult> Register([FromBody] CustomerRegisterRequest req) =>
        Success(await auth.RegisterAsync(req));

    /// <summary>客户登录，返回 Bearer Token 与客户资料</summary>
    [HttpPost("login")]
    [AllowAnonymous]
    public async Task<IActionResult> Login([FromBody] LoginRequest req) =>
        Success(await auth.LoginAsync(req));

    /// <summary>获取当前登录客户资料</summary>
    [HttpGet("me")]
    [Authorize(Roles = "Customer")]
    public async Task<IActionResult> Me() =>
        Success(await auth.GetProfileAsync(RequireCustomerId()));

    /// <summary>修改本人姓名、默认联系电话与默认收货地址</summary>
    [HttpPut("profile")]
    [Authorize(Roles = "Customer")]
    public async Task<IActionResult> UpdateProfile([FromBody] UpdateCustomerProfileRequest req) =>
        Success(await auth.UpdateProfileAsync(RequireCustomerId(), req));

    /// <summary>本人修改密码（验证原密码），成功后旧会话立即失效并返回新 Token</summary>
    [HttpPut("password")]
    [Authorize(Roles = "Customer")]
    public async Task<IActionResult> ChangePassword([FromBody] ChangePasswordRequest req) =>
        Success(await auth.ChangePasswordAsync(RequireCustomerId(), req));

    private int RequireCustomerId()
    {
        var idStr = User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (!int.TryParse(idStr, out var id) || id <= 0)
            throw BusinessException.Unauthorized("客户登录状态无效");
        return id;
    }
}

/// <summary>客户购买端（Shop）公开商品目录接口（匿名可浏览）</summary>
[ApiController]
[AllowAnonymous]
[Route("api/shop")]
public class ShopProductsController(ShopService shop) : ApiControllerBase
{
    /// <summary>获取当前在售商品分类列表</summary>
    [HttpGet("categories")]
    public async Task<IActionResult> GetCategories() =>
        Success(await shop.GetCategoriesAsync());

    /// <summary>查询在售商品列表（含全网可售总库存与有货仓库数）</summary>
    [HttpGet("products")]
    public async Task<IActionResult> GetProducts(
        [FromQuery] string? keyword,
        [FromQuery] string? category,
        [FromQuery] bool? inStockOnly,
        [FromQuery] string? sort) =>
        Success(await shop.GetProductsAsync(keyword, category, inStockOnly, sort));

    /// <summary>获取单个在售商品详情（含各仓可售库存分布；下架或不存在返回 404）</summary>
    [HttpGet("products/{id:int}")]
    public async Task<IActionResult> GetProductDetail(int id) =>
        Success(await shop.GetProductDetailAsync(id));
}

/// <summary>客户购买端（Shop）后端持久化购物车接口</summary>
[ApiController]
[Authorize(Roles = "Customer")]
[Route("api/shop/cart")]
public class ShopCartController(ShopService shop) : ApiControllerBase
{
    /// <summary>获取当前客户购物车</summary>
    [HttpGet]
    public async Task<IActionResult> Get() =>
        Success(await shop.GetCartAsync(RequireCustomerId()));

    /// <summary>加入购物车（已存在则累加数量）</summary>
    [HttpPost("items")]
    public async Task<IActionResult> AddItem([FromBody] AddCartItemRequest req) =>
        Success(await shop.AddCartItemAsync(RequireCustomerId(), req));

    /// <summary>修改购物车中指定商品数量</summary>
    [HttpPut("items/{productId:int}")]
    public async Task<IActionResult> UpdateItem(int productId, [FromBody] UpdateCartItemRequest req) =>
        Success(await shop.UpdateCartItemAsync(RequireCustomerId(), productId, req));

    /// <summary>从购物车移除指定商品</summary>
    [HttpDelete("items/{productId:int}")]
    public async Task<IActionResult> RemoveItem(int productId) =>
        Success(await shop.RemoveCartItemAsync(RequireCustomerId(), productId));

    /// <summary>清空购物车</summary>
    [HttpDelete]
    public async Task<IActionResult> Clear() =>
        Success(await shop.ClearCartAsync(RequireCustomerId()));

    private int RequireCustomerId()
    {
        var idStr = User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (!int.TryParse(idStr, out var id) || id <= 0)
            throw BusinessException.Unauthorized("客户登录状态无效");
        return id;
    }
}

/// <summary>客户购买端（Shop）订单接口</summary>
[ApiController]
[Authorize(Roles = "Customer")]
[Route("api/shop/orders")]
public class ShopOrdersController(CustomerOrderService orders) : ApiControllerBase
{
    /// <summary>提交购买订单（支持购物车结算或立即购买，自动跨仓拆单并推送后台大屏）</summary>
    [HttpPost]
    public async Task<IActionResult> Create([FromBody] CreateCustomerOrderRequest req) =>
        Success(await orders.CreateAsync(RequireCustomerId(), req));

    /// <summary>获取本人订单列表</summary>
    [HttpGet]
    public async Task<IActionResult> GetList([FromQuery] CustomerOrderStatus? status) =>
        Success(await orders.QueryByCustomerAsync(RequireCustomerId(), status));

    /// <summary>获取本人单笔订单详情（含拆单履约进度）</summary>
    [HttpGet("{id:int}")]
    public async Task<IActionResult> GetDetail(int id) =>
        Success(await orders.GetByCustomerAsync(RequireCustomerId(), id));

    /// <summary>取消本人订单（仅当全部关联子出库单均为 Pending 时允许）</summary>
    [HttpPost("{id:int}/cancel")]
    public async Task<IActionResult> Cancel(int id) =>
        Success(await orders.CancelByCustomerAsync(RequireCustomerId(), id));

    /// <summary>客户确认签收全部在途子出库单（InTransit → Completed）</summary>
    [HttpPost("{id:int}/confirm-receipt")]
    public async Task<IActionResult> ConfirmReceipt(int id) =>
        Success(await orders.ConfirmReceiptByCustomerAsync(RequireCustomerId(), id));

    /// <summary>客户确认签收指定在途子出库单（InTransit → Completed）</summary>
    [HttpPost("{id:int}/sub-orders/{subOrderId:int}/confirm-receipt")]
    public async Task<IActionResult> ConfirmSubOrderReceipt(int id, int subOrderId) =>
        Success(await orders.ConfirmReceiptByCustomerAsync(RequireCustomerId(), id, subOrderId));

    private int RequireCustomerId()
    {
        var idStr = User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (!int.TryParse(idStr, out var id) || id <= 0)
            throw BusinessException.Unauthorized("客户登录状态无效");
        return id;
    }
}

/// <summary>管理后台查看全部客户主订单与收货信息（仅后台员工）</summary>
[ApiController]
[Authorize(Roles = "Admin,Operator,Screen")]
[Route("api/customer-orders")]
public class CustomerOrdersController(CustomerOrderService orders) : ApiControllerBase
{
    /// <summary>查询全部客户主订单（支持按 status、keyword 筛选）</summary>
    [HttpGet]
    public async Task<IActionResult> GetList([FromQuery] CustomerOrderStatus? status, [FromQuery] string? keyword) =>
        Success(await orders.QueryAllForAdminAsync(status, keyword));

    /// <summary>查看单笔客户主订单详情（含收货信息与关联子出库单）</summary>
    [HttpGet("{id:int}")]
    public async Task<IActionResult> GetDetail(int id) =>
        Success(await orders.GetForAdminAsync(id));
}
