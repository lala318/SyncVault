using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using SyncVault.Api.Common;
using SyncVault.Api.Dtos;
using SyncVault.Api.Services;

namespace SyncVault.Api.Controllers;

/// <summary>
/// 账号管理接口：整个控制器默认要求 Admin 角色（fail-closed，新增方法默认也只有管理员可调）。
/// </summary>
[ApiController]
[Authorize(Roles = "Admin")]
[Route("api/users")]
public class UsersController(UserService users) : ApiControllerBase
{
    private int OperatorId =>
        int.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var id) ? id : 0;

    /// <summary>账号列表（支持 keyword 模糊匹配账号/姓名、role、isActive 筛选），仅 Admin</summary>
    [HttpGet]
    public async Task<IActionResult> GetList([FromQuery] string? keyword, [FromQuery] string? role, [FromQuery] bool? isActive) =>
        Success(await users.ListAsync(keyword, role, isActive));

    /// <summary>新建账号，仅 Admin</summary>
    [HttpPost]
    public async Task<IActionResult> Create([FromBody] CreateUserRequest req) =>
        Success(await users.CreateAsync(req));

    /// <summary>修改账号姓名 / 角色 / 启停状态（不可改本人角色、不可停用本人），仅 Admin</summary>
    [HttpPut("{id:int}")]
    public async Task<IActionResult> Update(int id, [FromBody] UpdateUserRequest req) =>
        Success(await users.UpdateAsync(id, req, OperatorId));

    /// <summary>管理员重置指定账号密码（被重置者所有会话立即下线），仅 Admin 且不能重置本人</summary>
    [HttpPut("{id:int}/password")]
    public async Task<IActionResult> ResetPassword(int id, [FromBody] ResetPasswordRequest req)
    {
        await users.ResetPasswordAsync(id, req, OperatorId);
        return Success(new { id, message = "密码已重置，该账号已登录的会话已全部失效" });
    }
}

/// <summary>
/// 最小用户姓名目录：任意已登录角色可读（仅含 Id 与 Name，不泄露账号/角色等敏感信息），
/// 供单据列表、库存流水把 operatorId 映射为操作人姓名。
/// </summary>
[ApiController]
[Authorize(Roles = "Admin,Operator,Screen")]
[Route("api/users")]
public class UserDirectoryController(UserService users) : ApiControllerBase
{
    [HttpGet("directory")]
    public async Task<IActionResult> GetDirectory() => Success(await users.GetDirectoryAsync());
}
