using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;

namespace SyncVault.Api.Hubs;

/// <summary>
/// 实时推送 Hub：/hubs/inventory（需登录，连接时携带 ?access_token= 或 Bearer 请求头）
/// 客户端 → 服务端：JoinWarehouseGroup / LeaveWarehouseGroup / JoinManagerGroup / LeaveManagerGroup
/// 服务端 → 客户端：ReceiveNewOrder / ReceiveOrderStatusChanged / ReceiveLowStockAlert
/// </summary>
[Authorize]
public class InventoryHub : Hub
{
    public const string ManagerGroup = "managers";

    public static string WarehouseGroup(int warehouseId) => $"warehouse-{warehouseId}";

    /// <summary>仓库大屏打开时调用，加入对应仓库的推送组</summary>
    public Task JoinWarehouseGroup(int warehouseId) =>
        Groups.AddToGroupAsync(Context.ConnectionId, WarehouseGroup(warehouseId));

    public Task LeaveWarehouseGroup(int warehouseId) =>
        Groups.RemoveFromGroupAsync(Context.ConnectionId, WarehouseGroup(warehouseId));

    /// <summary>管理后台 / 看板打开时调用，接收低库存红灯告警</summary>
    public Task JoinManagerGroup() =>
        Groups.AddToGroupAsync(Context.ConnectionId, ManagerGroup);

    public Task LeaveManagerGroup() =>
        Groups.RemoveFromGroupAsync(Context.ConnectionId, ManagerGroup);
}
