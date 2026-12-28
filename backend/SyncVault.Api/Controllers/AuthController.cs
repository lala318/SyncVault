using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SyncVault.Api.Common;
using SyncVault.Api.Dtos;
using SyncVault.Api.Services;

namespace SyncVault.Api.Controllers;

[ApiController]
[Route("api/auth")]
public class AuthController(AuthService auth) : ApiControllerBase
{
    /// <summary>账号密码登录，返回 Bearer Token 与用户信息</summary>
    [HttpPost("login")]
    [AllowAnonymous]
    public async Task<IActionResult> Login([FromBody] LoginRequest req) =>
        Success(await auth.LoginAsync(req));

    /// <summary>根据 Token 获取当前登录用户信息（仅后台员工）</summary>
    [HttpGet("me")]
    [Authorize(Roles = "Admin,Operator,Screen")]
    public async Task<IActionResult> Me()
    {
        var idStr = User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (!int.TryParse(idStr, out var id)) throw BusinessException.Unauthorized("登录状态无效");
        return Success(await auth.GetProfileAsync(id));
    }

    /// <summary>本人修改密码（验证原密码），成功后旧 Token 全部失效并返回当前会话新 Token（仅后台员工）</summary>
    [HttpPut("password")]
    [Authorize(Roles = "Admin,Operator,Screen")]
    public async Task<IActionResult> ChangePassword([FromBody] ChangePasswordRequest req)
    {
        var idStr = User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (!int.TryParse(idStr, out var id)) throw BusinessException.Unauthorized("登录状态无效");
        return Success(await auth.ChangePasswordAsync(id, req));
    }
}
