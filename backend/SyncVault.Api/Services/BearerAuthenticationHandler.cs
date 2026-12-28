using System.Security.Claims;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Authentication;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using SyncVault.Api.Common;
using SyncVault.Api.Data;

namespace SyncVault.Api.Services;

/// <summary>
/// 自定义 Bearer 认证处理器：从 Authorization: Bearer 请求头取 Token；
/// SignalR WebSocket 无法自定义请求头，因此 /hubs 路径允许从 ?access_token= 查询参数取 Token。
/// 严格权限：每次请求都查库核对账号启用状态与 TokenVersion，角色/姓名一律取数据库最新值，
/// 保证「停用账号、降级角色、重置密码」立即生效，旧 Token 无法继续越权访问。
/// </summary>
public class BearerAuthenticationHandler(
    IOptionsMonitor<AuthenticationSchemeOptions> options,
    ILoggerFactory logger,
    UrlEncoder encoder,
    JwtTokenService jwt)
    : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
{
    protected override async Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        var token = string.Empty;
        if (Request.Headers.TryGetValue("Authorization", out var header))
        {
            var raw = header.ToString();
            if (raw.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
                token = raw[7..].Trim();
        }
        else if (Request.Path.StartsWithSegments("/hubs"))
        {
            token = Request.Query["access_token"].ToString();
        }

        if (string.IsNullOrWhiteSpace(token))
            return AuthenticateResult.NoResult();

        var parsed = jwt.ValidateToken(token);
        if (parsed is null)
            return AuthenticateResult.Fail("Token 无效或已过期");

        if (!int.TryParse(parsed.FindFirstValue(ClaimTypes.NameIdentifier), out var accountId) ||
            !int.TryParse(parsed.FindFirst("tv")?.Value, out var tv))
            return AuthenticateResult.Fail("Token 缺少有效身份信息");

        var userType = parsed.FindFirst("userType")?.Value ?? "Staff";
        var db = Context.RequestServices.GetRequiredService<AppDbContext>();

        if (string.Equals(userType, "Customer", StringComparison.OrdinalIgnoreCase))
        {
            var customer = await db.Customers.AsNoTracking().FirstOrDefaultAsync(c => c.Id == accountId);
            if (customer is null)
                return AuthenticateResult.Fail("客户账号不存在");
            if (!customer.IsActive)
                return AuthenticateResult.Fail("客户账号已被停用");
            if (customer.TokenVersion != tv)
                return AuthenticateResult.Fail("登录凭证已失效（密码或账号状态已变更）");

            var customerClaims = new List<Claim>
            {
                new(ClaimTypes.NameIdentifier, customer.Id.ToString()),
                new("customerId", customer.Id.ToString()),
                new("userType", "Customer"),
                new("username", customer.Username),
                new(ClaimTypes.Name, customer.Name),
                new(ClaimTypes.Role, "Customer"),
                new("tv", customer.TokenVersion.ToString())
            };
            var customerIdentity = new ClaimsIdentity(customerClaims, Scheme.Name, ClaimTypes.Name, ClaimTypes.Role);
            return AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(customerIdentity), Scheme.Name));
        }

        var user = await db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Id == accountId);
        if (user is null)
            return AuthenticateResult.Fail("账号不存在");
        if (!user.IsActive)
            return AuthenticateResult.Fail("账号已被停用");
        if (user.TokenVersion != tv)
            return AuthenticateResult.Fail("登录凭证已失效（密码或权限已变更）");

        var claims = new List<Claim>
        {
            new(ClaimTypes.NameIdentifier, user.Id.ToString()),
            new("userId", user.Id.ToString()),
            new("userType", "Staff"),
            new("username", user.Username),
            new(ClaimTypes.Name, user.Name),
            new(ClaimTypes.Role, user.Role),
            new("tv", user.TokenVersion.ToString())
        };
        var identity = new ClaimsIdentity(claims, Scheme.Name, ClaimTypes.Name, ClaimTypes.Role);
        return AuthenticateResult.Success(new AuthenticationTicket(new ClaimsPrincipal(identity), Scheme.Name));
    }

    protected override async Task HandleChallengeAsync(AuthenticationProperties properties)
    {
        Response.StatusCode = StatusCodes.Status401Unauthorized;
        Response.ContentType = "application/json; charset=utf-8";
        await Response.WriteAsJsonAsync(ApiResponse.Fail(401, "未登录、登录已过期或账号状态已变更，请重新登录"));
    }

    protected override async Task HandleForbiddenAsync(AuthenticationProperties properties)
    {
        Response.StatusCode = StatusCodes.Status403Forbidden;
        Response.ContentType = "application/json; charset=utf-8";
        await Response.WriteAsJsonAsync(ApiResponse.Fail(403, "当前账号角色无权执行此操作"));
    }
}
