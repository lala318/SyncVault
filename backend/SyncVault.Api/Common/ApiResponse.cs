using Microsoft.AspNetCore.Mvc;

namespace SyncVault.Api.Common;

/// <summary>统一响应结构：code 200=成功，400=参数/业务错误，404=资源不存在，409=并发冲突，500=服务器异常</summary>
public class ApiResponse<T>
{
    public int Code { get; set; }
    public string Message { get; set; } = "success";
    public T? Data { get; set; }
}

public static class ApiResponse
{
    public static ApiResponse<T> Ok<T>(T data, string message = "success") =>
        new() { Code = 200, Message = message, Data = data };

    public static ApiResponse<object> Fail(int code, string message) =>
        new() { Code = code, Message = message, Data = null };
}

/// <summary>业务异常：由全局中间件转换为统一响应（HTTP 状态码与 code 一致）</summary>
public class BusinessException(int code, string message) : Exception(message)
{
    public int Code { get; } = code;

    public static BusinessException BadRequest(string message) => new(400, message);
    public static BusinessException Unauthorized(string message) => new(401, message);
    public static BusinessException Forbidden(string message) => new(403, message);
    public static BusinessException NotFound(string message) => new(404, message);
    public static BusinessException Conflict(string message) => new(409, message);
}

public abstract class ApiControllerBase : ControllerBase
{
    protected IActionResult Success<T>(T data) => Ok(ApiResponse.Ok(data));
}
