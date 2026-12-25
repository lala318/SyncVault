using System.Data;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using SyncVault.Api.Common;
using SyncVault.Api.Data;
using SyncVault.Api.Dtos;
using SyncVault.Api.Models;

namespace SyncVault.Api.Services;

/// <summary>
/// 账号管理业务（仅 Admin 角色可调用，控制器层已强制 [Authorize(Roles = "Admin")]）。
/// 安全约束：
/// 1. 角色白名单 Admin / Operator / Screen；账号名 3-32 位字母数字._- 且不可修改；
/// 2. 禁止修改本人角色、禁止停用本人账号（防自锁与权限误操作）；
/// 3. 串行化事务保护「系统至少保留一名启用的 Admin」，防并发把最后管理员降级/停用；
/// 4. 角色或状态变化自增 TokenVersion 使旧 Token 立即失效；不做物理删除以保留单据/流水审计追溯。
/// </summary>
public class UserService(AppDbContext db)
{
    private static readonly Regex UsernameRegex = new("^[A-Za-z0-9_.-]{3,32}$", RegexOptions.Compiled);

    private static string NormalizeRole(string? role)
    {
        var r = (role ?? string.Empty).Trim();
        var matched = AuthService.ValidRoles.FirstOrDefault(x => x.Equals(r, StringComparison.OrdinalIgnoreCase));
        return matched ?? throw BusinessException.BadRequest("角色必须是 Admin（仓储主管）、Operator（调度专员）或 Screen（仓库作业员）");
    }

    private static string ValidateName(string? name)
    {
        var n = (name ?? string.Empty).Trim();
        if (n.Length == 0 || n.Length > 50)
            throw BusinessException.BadRequest("姓名不能为空且长度不能超过 50 个字符");
        return n;
    }

    public async Task<List<UserDto>> ListAsync(string? keyword, string? role, bool? isActive)
    {
        var query = db.Users.AsNoTracking().AsQueryable();
        if (!string.IsNullOrWhiteSpace(keyword))
        {
            var kw = keyword.Trim();
            query = query.Where(u => u.Username.Contains(kw) || u.Name.Contains(kw));
        }
        if (!string.IsNullOrWhiteSpace(role))
        {
            var r = NormalizeRole(role);
            query = query.Where(u => u.Role == r);
        }
        if (isActive.HasValue) query = query.Where(u => u.IsActive == isActive.Value);

        var list = await query.OrderBy(u => u.Id).ToListAsync();
        return list.Select(AuthService.ToDto).ToList();
    }

    public async Task<List<UserDirectoryItem>> GetDirectoryAsync() =>
        await db.Users.AsNoTracking().OrderBy(u => u.Id)
            .Select(u => new UserDirectoryItem { Id = u.Id, Name = u.Name })
            .ToListAsync();

    public async Task<UserDto> CreateAsync(CreateUserRequest req)
    {
        var username = (req.Username ?? string.Empty).Trim();
        if (!UsernameRegex.IsMatch(username))
            throw BusinessException.BadRequest("登录账号须为 3–32 位字母、数字或 . _ - 组合");
        var name = ValidateName(req.Name);
        var role = NormalizeRole(req.Role);
        AuthService.ValidatePassword(req.Password, username);

        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);
        if (await db.Users.AnyAsync(u => u.Username == username))
            throw BusinessException.Conflict($"登录账号已存在：{username}");

        var user = new User
        {
            Username = username,
            Name = name,
            Role = role,
            PasswordHash = PasswordHasher.Hash(req.Password),
            IsActive = true,
            TokenVersion = 0,
            CreatedAt = DateTime.Now
        };
        db.Users.Add(user);
        try
        {
            await db.SaveChangesAsync();
        }
        catch (DbUpdateException)
        {
            throw BusinessException.Conflict($"登录账号已存在：{username}");
        }
        await tx.CommitAsync();
        return AuthService.ToDto(user);
    }

    public async Task<UserDto> UpdateAsync(int id, UpdateUserRequest req, int operatorId)
    {
        var name = ValidateName(req.Name);
        var role = NormalizeRole(req.Role);

        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);
        var user = await db.Users.FirstOrDefaultAsync(u => u.Id == id)
                   ?? throw BusinessException.NotFound("账号不存在");
        var isActive = req.IsActive ?? user.IsActive;

        if (user.Id == operatorId)
        {
            if (!string.Equals(role, user.Role, StringComparison.Ordinal))
                throw BusinessException.Forbidden("不能修改自己的角色权限，请由其他管理员操作");
            if (isActive != user.IsActive)
                throw BusinessException.Forbidden("不能停用自己的账号");
        }

        // 防止最后一个启用状态的 Admin 被降级或停用（含并发场景）
        if (user.Role == "Admin" && user.IsActive && (role != "Admin" || !isActive))
        {
            var otherActiveAdmins = await db.Users.CountAsync(u => u.Role == "Admin" && u.IsActive && u.Id != user.Id);
            if (otherActiveAdmins == 0)
                throw BusinessException.Conflict("系统至少需要保留一名启用状态的仓储主管（Admin）账号");
        }

        var permChanged = !string.Equals(role, user.Role, StringComparison.Ordinal) || isActive != user.IsActive;
        user.Name = name;
        user.Role = role;
        user.IsActive = isActive;
        if (permChanged) user.TokenVersion += 1;
        user.UpdatedAt = DateTime.Now;
        await db.SaveChangesAsync();
        await tx.CommitAsync();
        return AuthService.ToDto(user);
    }

    public async Task ResetPasswordAsync(int id, ResetPasswordRequest req, int operatorId)
    {
        if (id == operatorId)
            throw BusinessException.BadRequest("修改本人密码请使用「修改密码」并验证原密码，不能使用重置密码");

        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable);
        var user = await db.Users.FirstOrDefaultAsync(u => u.Id == id)
                   ?? throw BusinessException.NotFound("账号不存在");
        AuthService.ValidatePassword(req.NewPassword, user.Username);

        user.PasswordHash = PasswordHasher.Hash(req.NewPassword);
        user.TokenVersion += 1; // 强制该账号所有已登录会话下线
        user.UpdatedAt = DateTime.Now;
        await db.SaveChangesAsync();
        await tx.CommitAsync();
    }
}
