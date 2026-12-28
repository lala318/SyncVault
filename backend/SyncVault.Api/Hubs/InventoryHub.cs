using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;

namespace SyncVault.Api.Hubs;

/// <summary>
/// 实时推送 Hub：/hubs/inventory（需登录，连接时携带 ?access_token= 或 Bearer 请求头）
/// 后台员工：JoinWarehouseGroup / LeaveWarehouseGroup / JoinManagerGroup / LeaveManagerGroup
/// 商城客户：JoinCustomerGroup / LeaveCustomerGroup（自动绑定当前客户 ID，禁止越权订阅他人订单）
/// 服务端 → 客户端：ReceiveNewOrder / ReceiveOrderStatusChanged / ReceiveLowStockAlert / ReceiveCustomerOrderStatusChanged
/// </summary>
[Authorize]
public class InventoryHub : Hub
{
    public const string ManagerGroup = "managers";

    public static string WarehouseGroup(int warehouseId) => $"warehouse-{warehouseId}";
    public static string CustomerGroup(int customerId) => $"customer:{customerId}";

    /// <summary>仓库大屏打开时调用，加入对应仓库的推送组（仅后台员工）</summary>
    [Authorize(Roles = "Admin,Operator,Screen")]
    public Task JoinWarehouseGroup(int warehouseId) =>
        Groups.AddToGroupAsync(Context.ConnectionId, WarehouseGroup(warehouseId));

    [Authorize(Roles = "Admin,Operator,Screen")]
    public Task LeaveWarehouseGroup(int warehouseId) =>
        Groups.RemoveFromGroupAsync(Context.ConnectionId, WarehouseGroup(warehouseId));

    /// <summary>管理后台 / 看板打开时调用，接收低库存红灯告警（仅后台员工）</summary>
    [Authorize(Roles = "Admin,Operator,Screen")]
    public Task JoinManagerGroup() =>
        Groups.AddToGroupAsync(Context.ConnectionId, ManagerGroup);

    [Authorize(Roles = "Admin,Operator,Screen")]
    public Task LeaveManagerGroup() =>
        Groups.RemoveFromGroupAsync(Context.ConnectionId, ManagerGroup);

    /// <summary>商城客户端连接后调用，仅订阅当前登录客户自己的订单状态推送</summary>
    [Authorize(Roles = "Customer")]
    public Task JoinCustomerGroup()
    {
        var customerId = RequireCustomerId();
        return Groups.AddToGroupAsync(Context.ConnectionId, CustomerGroup(customerId));
    }

    [Authorize(Roles = "Customer")]
    public Task LeaveCustomerGroup()
    {
        var customerId = RequireCustomerId();
        return Groups.RemoveFromGroupAsync(Context.ConnectionId, CustomerGroup(customerId));
    }

    private int RequireCustomerId()
    {
        var idStr = Context.User?.FindFirstValue(ClaimTypes.NameIdentifier);
        if (!int.TryParse(idStr, out var customerId) || customerId <= 0)
            throw new HubException("无效的客户身份");
        return customerId;
    }
}
