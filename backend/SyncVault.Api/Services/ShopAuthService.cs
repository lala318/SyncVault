using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using SyncVault.Api.Common;
using SyncVault.Api.Data;
using SyncVault.Api.Dtos;
using SyncVault.Api.Models;

namespace SyncVault.Api.Services;

/// <summary>客户购买端（Shop）独立认证与资料管理服务，完全隔离于后台 Users 表</summary>
public partial class ShopAuthService(AppDbContext db, JwtTokenService jwt)
{
    private static readonly string DummyHash = PasswordHasher.Hash("shop-dummy-timing-guard-0");

    [GeneratedRegex(@"^[A-Za-z0-9_.-]{3,32}$")]
    private static partial Regex UsernameRegex();

    public static CustomerDto ToDto(Customer c) => new()
    {
        Id = c.Id,
        Username = c.Username,
        Name = c.Name,
        Phone = c.Phone,
        DefaultAddress = c.DefaultAddress,
        CreatedAt = c.CreatedAt
    };

    public async Task<CustomerLoginResponse> RegisterAsync(CustomerRegisterRequest req)
    {
        var username = (req.Username ?? string.Empty).Trim();
        if (!UsernameRegex().IsMatch(username))
            throw BusinessException.BadRequest("用户名须为 3–32 位字母、数字、下划线、点或连字符");

        AuthService.ValidatePassword(req.Password, username);

        var name = (req.Name ?? string.Empty).Trim();
        if (name.Length == 0 || name.Length > 50)
            throw BusinessException.BadRequest("姓名不能为空且最长 50 个字符");

        var lower = username.ToLowerInvariant();
        if (await db.Customers.AnyAsync(c => c.Username.ToLower() == lower))
            throw BusinessException.BadRequest($"用户名已被注册：{username}");

        var customer = new Customer
        {
            Username = username,
            PasswordHash = PasswordHasher.Hash(req.Password),
            Name = name,
            Phone = NullIfBlank(req.Phone),
            DefaultAddress = NullIfBlank(req.DefaultAddress),
            IsActive = true,
            TokenVersion = 0,
            CreatedAt = DateTime.Now
        };
        db.Customers.Add(customer);
        await db.SaveChangesAsync();

        var (token, expiresAt) = jwt.CreateCustomerToken(customer);
        return new CustomerLoginResponse { Token = token, ExpiresAt = expiresAt, Customer = ToDto(customer) };
    }

    public async Task<CustomerLoginResponse> LoginAsync(LoginRequest req)
    {
        var username = (req.Username ?? string.Empty).Trim();
        var lower = username.ToLowerInvariant();
        var customer = await db.Customers.AsNoTracking().FirstOrDefaultAsync(c => c.Username.ToLower() == lower);
        var hashToCheck = customer?.PasswordHash ?? DummyHash;
        var verified = PasswordHasher.Verify(req.Password, hashToCheck);
        if (customer is null || !verified)
            throw BusinessException.Unauthorized("用户名或密码错误");
        if (!customer.IsActive)
            throw BusinessException.Forbidden("客户账号已被停用，请联系客服");

        var (token, expiresAt) = jwt.CreateCustomerToken(customer);
        return new CustomerLoginResponse { Token = token, ExpiresAt = expiresAt, Customer = ToDto(customer) };
    }

    public async Task<CustomerDto> GetProfileAsync(int customerId)
    {
        var customer = await db.Customers.AsNoTracking().FirstOrDefaultAsync(c => c.Id == customerId && c.IsActive)
                       ?? throw BusinessException.Unauthorized("客户账号不存在或已停用，请重新登录");
        return ToDto(customer);
    }

    public async Task<CustomerDto> UpdateProfileAsync(int customerId, UpdateCustomerProfileRequest req)
    {
        var customer = await db.Customers.FirstOrDefaultAsync(c => c.Id == customerId && c.IsActive)
                       ?? throw BusinessException.Unauthorized("客户账号不存在或已停用，请重新登录");

        var name = (req.Name ?? string.Empty).Trim();
        if (name.Length == 0 || name.Length > 50)
            throw BusinessException.BadRequest("姓名不能为空且最长 50 个字符");

        customer.Name = name;
        customer.Phone = NullIfBlank(req.Phone);
        customer.DefaultAddress = NullIfBlank(req.DefaultAddress);
        customer.UpdatedAt = DateTime.Now;
        await db.SaveChangesAsync();
        return ToDto(customer);
    }

    public async Task<CustomerLoginResponse> ChangePasswordAsync(int customerId, ChangePasswordRequest req)
    {
        var customer = await db.Customers.FirstOrDefaultAsync(c => c.Id == customerId)
                       ?? throw BusinessException.Unauthorized("客户账号不存在，请重新登录");
        if (!customer.IsActive)
            throw BusinessException.Forbidden("客户账号已被停用");

        if (string.IsNullOrEmpty(req.OldPassword) || !PasswordHasher.Verify(req.OldPassword, customer.PasswordHash))
            throw BusinessException.BadRequest("原密码不正确");

        AuthService.ValidatePassword(req.NewPassword, customer.Username);
        if (PasswordHasher.Verify(req.NewPassword, customer.PasswordHash))
            throw BusinessException.BadRequest("新密码不能与原密码相同");

        customer.PasswordHash = PasswordHasher.Hash(req.NewPassword);
        customer.TokenVersion += 1;
        customer.UpdatedAt = DateTime.Now;
        await db.SaveChangesAsync();

        var (token, expiresAt) = jwt.CreateCustomerToken(customer);
        return new CustomerLoginResponse { Token = token, ExpiresAt = expiresAt, Customer = ToDto(customer) };
    }

    private static string? NullIfBlank(string? s) => string.IsNullOrWhiteSpace(s) ? null : s.Trim();
}
