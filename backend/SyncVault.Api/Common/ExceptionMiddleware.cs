using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;

namespace SyncVault.Api.Common;

/// <summary>全局异常处理：统一输出 {code, message, data}</summary>
public class ExceptionMiddleware(RequestDelegate next, ILogger<ExceptionMiddleware> logger)
{
    public async Task InvokeAsync(HttpContext context)
    {
        try
        {
            await next(context);
        }
        catch (BusinessException ex)
        {
            await WriteAsync(context, ex.Code, ex.Message);
        }
        catch (DbUpdateConcurrencyException ex)
        {
            logger.LogWarning(ex, "并发冲突");
            await WriteAsync(context, 409, "数据已被其他人修改（并发冲突），请刷新后重试");
        }
        catch (DbUpdateException ex)
        {
            var (code, message) = Classify(ex);
            if (code >= 500) logger.LogError(ex, "数据库更新失败");
            else logger.LogWarning(ex, "数据库更新失败：{Message}", message);
            await WriteAsync(context, code, message);
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "未处理的服务器异常");
            await WriteAsync(context, 500, "服务器内部错误，请稍后重试");
        }
    }

    /// <summary>按 SQL Server 错误号区分失败原因，给前端更准确的提示</summary>
    private static (int Code, string Message) Classify(DbUpdateException ex)
    {
        if (ex.GetBaseException() is not SqlException sql)
            return (500, "服务器内部错误，请稍后重试");

        var text = sql.Message;
        switch (sql.Number)
        {
            // 唯一索引 / 唯一约束冲突
            case 2601 or 2627:
                if (text.Contains("IX_Products_SkuCode")) return (400, "SKU 已存在，请更换 skuCode");
                if (text.Contains("IX_Customers_Username")) return (400, "用户名已被注册，请更换");
                if (text.Contains("IX_Orders_OrderNo") || text.Contains("IX_CustomerOrders_OrderNo")) return (409, "单据号冲突，请重试");
                if (text.Contains("IX_Inventories_Warehouse_Product")) return (409, "库存记录已被其他人创建，请刷新后重试");
                if (text.Contains("IX_CartItems_Customer_Product")) return (409, "购物车并发冲突，请重试");
                return (409, "数据已存在，请勿重复提交");

            // CHECK / FOREIGN KEY 约束
            case 547:
                if (text.Contains("CK_Inventories_NonNegative")) return (400, "库存不足，请刷新后重试");
                return (400, "关联数据不存在或仍被引用，请检查后重试");

            // 死锁 / 锁等待超时：请求本身没问题，重试即可
            case 1205 or -2:
                return (409, "系统繁忙（数据库锁竞争），请稍后重试");

            default:
                return (500, "服务器内部错误，请稍后重试");
        }
    }

    private static async Task WriteAsync(HttpContext context, int code, string message)
    {
        if (context.Response.HasStarted) return;
        context.Response.Clear();
        context.Response.StatusCode = code;
        await context.Response.WriteAsJsonAsync(ApiResponse.Fail(code, message));
    }
}
