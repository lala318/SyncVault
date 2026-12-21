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
            // 唯一索引冲突、检查约束（负库存）等
            logger.LogWarning(ex, "数据库更新失败");
            await WriteAsync(context, 409, "数据冲突或库存不足，请刷新后重试");
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "未处理的服务器异常");
            await WriteAsync(context, 500, "服务器内部错误，请稍后重试");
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
