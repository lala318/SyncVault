using System.Security.Claims;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using SyncVault.Api.Common;
using SyncVault.Api.Data;
using SyncVault.Api.Dtos;
using SyncVault.Api.Models;

namespace SyncVault.Api.Services;

public class JwtSettings
{
    public const string SectionName = "Jwt";
    public string Issuer { get; set; } = "SyncVault.Api";
    public string Audience { get; set; } = "SyncVault.Client";
    public string Key { get; set; } = string.Empty;
    public int ExpireHours { get; set; } = 12;
}

/// <summary>基于内置 Rfc2898DeriveBytes 的 PBKDF2-SHA256 密码哈希（无需额外 NuGet 包）</summary>
public static class PasswordHasher
{
    private const int Iterations = 100_000;
    private const int SaltSize = 16;
    private const int KeySize = 32;

    public static string Hash(string password)
    {
        var salt = RandomNumberGenerator.GetBytes(SaltSize);
        var hash = Rfc2898DeriveBytes.Pbkdf2(Encoding.UTF8.GetBytes(password), salt, Iterations, HashAlgorithmName.SHA256, KeySize);
        return $"{Iterations}.{Convert.ToBase64String(salt)}.{Convert.ToBase64String(hash)}";
    }

    public static bool Verify(string password, string stored)
    {
        var parts = (stored ?? string.Empty).Split('.');
        if (parts.Length != 3 || !int.TryParse(parts[0], out var iterations) || iterations <= 0)
            return false;
        try
        {
            var salt = Convert.FromBase64String(parts[1]);
            var expected = Convert.FromBase64String(parts[2]);
            var actual = Rfc2898DeriveBytes.Pbkdf2(Encoding.UTF8.GetBytes(password), salt, iterations, HashAlgorithmName.SHA256, expected.Length);
            return CryptographicOperations.FixedTimeEquals(actual, expected);
        }
        catch (FormatException)
        {
            return false;
        }
    }
}

/// <summary>自包含 HMAC-SHA256 JWT 工具（兼容标准 RFC 7519 三段式 Base64Url JWT）</summary>
public class JwtTokenService(Microsoft.Extensions.Options.IOptions<JwtSettings> options)
{
    private static readonly JsonSerializerOptions JsonOpts = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
    private readonly JwtSettings _cfg = options.Value;

    private byte[] KeyBytes => Encoding.UTF8.GetBytes(_cfg.Key);

    public (string Token, DateTime ExpiresAt) CreateToken(User user)
    {
        var now = DateTimeOffset.UtcNow;
        var expires = now.AddHours(Math.Clamp(_cfg.ExpireHours, 1, 720));
        var header = Base64UrlEncode(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { alg = "HS256", typ = "JWT" }, JsonOpts)));
        var payload = Base64UrlEncode(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new
        {
            sub = user.Id.ToString(),
            userType = "Staff",
            username = user.Username,
            name = user.Name,
            role = user.Role,
            tv = user.TokenVersion,
            iss = _cfg.Issuer,
            aud = _cfg.Audience,
            iat = now.ToUnixTimeSeconds(),
            exp = expires.ToUnixTimeSeconds()
        }, JsonOpts)));

        var signingInput = header + "." + payload;
        var signature = Sign(signingInput);
        return (signingInput + "." + signature, expires.LocalDateTime);
    }

    public (string Token, DateTime ExpiresAt) CreateCustomerToken(Customer customer)
    {
        var now = DateTimeOffset.UtcNow;
        var expires = now.AddHours(Math.Clamp(_cfg.ExpireHours, 1, 720));
        var header = Base64UrlEncode(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { alg = "HS256", typ = "JWT" }, JsonOpts)));
        var payload = Base64UrlEncode(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new
        {
            sub = customer.Id.ToString(),
            userType = "Customer",
            username = customer.Username,
            name = customer.Name,
            role = "Customer",
            tv = customer.TokenVersion,
            iss = _cfg.Issuer,
            aud = _cfg.Audience,
            iat = now.ToUnixTimeSeconds(),
            exp = expires.ToUnixTimeSeconds()
        }, JsonOpts)));

        var signingInput = header + "." + payload;
        var signature = Sign(signingInput);
        return (signingInput + "." + signature, expires.LocalDateTime);
    }

    /// <summary>校验签名、签发方、接收方与有效期，成功返回带身份的 ClaimsPrincipal</summary>
    public ClaimsPrincipal? ValidateToken(string token)
    {
        if (string.IsNullOrWhiteSpace(token)) return null;
        var parts = token.Trim().Split('.');
        if (parts.Length != 3) return null;

        var expectedSig = Sign(parts[0] + "." + parts[1]);
        if (!CryptographicOperations.FixedTimeEquals(
                Encoding.ASCII.GetBytes(expectedSig), Encoding.ASCII.GetBytes(parts[2])))
            return null;

        try
        {
            using var doc = JsonDocument.Parse(Base64UrlDecode(parts[1]));
            var root = doc.RootElement;
            if (!root.TryGetProperty("exp", out var expEl)) return null;
            var nowSec = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            if (expEl.GetInt64() < nowSec - 60) return null;

            if (_cfg.Issuer != "" && (!root.TryGetProperty("iss", out var iss) || iss.GetString() != _cfg.Issuer))
                return null;
            if (_cfg.Audience != "" && (!root.TryGetProperty("aud", out var aud) || aud.GetString() != _cfg.Audience))
                return null;

            var sub = root.GetProperty("sub").GetString() ?? "";
            var tv = root.TryGetProperty("tv", out var tvEl) && tvEl.TryGetInt32(out var tvVal) ? tvVal : -1;
            var userType = root.TryGetProperty("userType", out var utEl) ? (utEl.GetString() ?? "Staff") : "Staff";

            // 注意：角色、姓名、启用状态一律以数据库实时值为准（见 BearerAuthenticationHandler），
            // JWT 内声明只用于身份定位与令牌版本核对，避免旧 Token 残留已撤销的权限。
            var claims = new List<Claim>
            {
                new(ClaimTypes.NameIdentifier, sub),
                new("userType", userType),
                new("tv", tv.ToString())
            };
            var identity = new ClaimsIdentity(claims, "Bearer");
            return new ClaimsPrincipal(identity);
        }
        catch
        {
            return null;
        }
    }

    private string Sign(string input)
    {
        var bytes = HMACSHA256.HashData(KeyBytes, Encoding.ASCII.GetBytes(input));
        return Base64UrlEncode(bytes);
    }

    private static string Base64UrlEncode(byte[] bytes) =>
        Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    private static byte[] Base64UrlDecode(string s)
    {
        var padded = s.Replace('-', '+').Replace('_', '/');
        switch (padded.Length % 4)
        {
            case 2: padded += "=="; break;
            case 3: padded += "="; break;
        }
        return Convert.FromBase64String(padded);
    }
}

public class AuthService(AppDbContext db, JwtTokenService jwt)
{
    // 预生成虚拟哈希：账号不存在时也执行一次 PBKDF2 校验，避免通过响应时间枚举账号
    private static readonly string DummyHash = PasswordHasher.Hash("dummy-timing-guard-0");

    public static string RoleLabel(string role) => role switch
    {
        "Admin" => "仓储主管",
        "Operator" => "调度专员",
        "Screen" => "仓库作业员",
        _ => role
    };

    public static readonly string[] ValidRoles = ["Admin", "Operator", "Screen"];

    public static UserDto ToDto(User u) => new()
    {
        Id = u.Id,
        Username = u.Username,
        Name = u.Name,
        Role = u.Role,
        RoleLabel = RoleLabel(u.Role),
        IsActive = u.IsActive,
        CreatedAt = u.CreatedAt
    };

    /// <summary>密码策略：6-64 位、不含空白字符、不能与登录账号相同、至少含一个数字</summary>
    public static void ValidatePassword(string password, string username)
    {
        if (string.IsNullOrEmpty(password) || password.Length < 6 || password.Length > 64)
            throw BusinessException.BadRequest("密码长度须为 6–64 位");
        if (password.Any(char.IsWhiteSpace))
            throw BusinessException.BadRequest("密码不能包含空格或换行等空白字符");
        if (!string.IsNullOrEmpty(username) && password.Equals(username, StringComparison.OrdinalIgnoreCase))
            throw BusinessException.BadRequest("密码不能与登录账号相同");
        if (!password.Any(char.IsDigit))
            throw BusinessException.BadRequest("密码须至少包含一个数字");
    }

    public async Task<LoginResponse> LoginAsync(LoginRequest req)
    {
        var username = (req.Username ?? string.Empty).Trim();
        var user = await db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Username == username);
        // 无论用户是否存在都做哈希校验，避免通过响应时间枚举账号
        var hashToCheck = user?.PasswordHash ?? DummyHash;
        var verified = PasswordHasher.Verify(req.Password, hashToCheck);
        var valid = user != null && verified;
        if (!valid)
            throw BusinessException.Unauthorized("用户名或密码错误");
        if (!user!.IsActive)
            throw BusinessException.Forbidden("账号已被停用，请联系管理员");

        var (token, expiresAt) = jwt.CreateToken(user);
        return new LoginResponse { Token = token, ExpiresAt = expiresAt, User = ToDto(user) };
    }

    public async Task<UserDto> GetProfileAsync(int userId)
    {
        var user = await db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Id == userId && u.IsActive)
                   ?? throw BusinessException.Unauthorized("账号不存在或已停用，请重新登录");
        return ToDto(user);
    }

    /// <summary>本人修改密码：校验原密码，成功后 TokenVersion 自增（其它会话全部失效）并返回当前会话新 Token</summary>
    public async Task<LoginResponse> ChangePasswordAsync(int userId, ChangePasswordRequest req)
    {
        var user = await db.Users.FirstOrDefaultAsync(u => u.Id == userId)
                   ?? throw BusinessException.Unauthorized("账号不存在或已被删除，请重新登录");
        if (!user.IsActive) throw BusinessException.Forbidden("账号已被停用");

        if (string.IsNullOrEmpty(req.OldPassword) || !PasswordHasher.Verify(req.OldPassword, user.PasswordHash))
            throw BusinessException.BadRequest("原密码不正确");

        ValidatePassword(req.NewPassword, user.Username);
        if (PasswordHasher.Verify(req.NewPassword, user.PasswordHash))
            throw BusinessException.BadRequest("新密码不能与原密码相同");

        user.PasswordHash = PasswordHasher.Hash(req.NewPassword);
        user.TokenVersion += 1;
        user.UpdatedAt = DateTime.Now;
        await db.SaveChangesAsync();

        var (token, expiresAt) = jwt.CreateToken(user);
        return new LoginResponse { Token = token, ExpiresAt = expiresAt, User = ToDto(user) };
    }

    /// <summary>启动时兜底：若 Users 表不存在则自动建表并写入默认账号（与 docs/init.sql 保持一致）</summary>
    public async Task EnsureSeedAsync()
    {
        await db.Database.ExecuteSqlRawAsync("""
            IF OBJECT_ID(N'dbo.Users') IS NULL
            BEGIN
                CREATE TABLE dbo.Users (
                    Id           INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Users PRIMARY KEY,
                    Username     NVARCHAR(50)  NOT NULL,
                    PasswordHash NVARCHAR(200) NOT NULL,
                    Name         NVARCHAR(50)  NOT NULL,
                    Role         NVARCHAR(20)  NOT NULL CONSTRAINT DF_Users_Role DEFAULT 'Operator',
                    IsActive     BIT           NOT NULL CONSTRAINT DF_Users_IsActive DEFAULT 1,
                    TokenVersion INT           NOT NULL CONSTRAINT DF_Users_TokenVersion DEFAULT 0,
                    CreatedAt    DATETIME2     NOT NULL CONSTRAINT DF_Users_CreatedAt DEFAULT SYSDATETIME(),
                    UpdatedAt    DATETIME2     NULL
                );
                CREATE UNIQUE INDEX IX_Users_Username ON dbo.Users (Username);
            END
            IF COL_LENGTH('dbo.Users', 'TokenVersion') IS NULL
                ALTER TABLE dbo.Users ADD TokenVersion INT NOT NULL CONSTRAINT DF_Users_TokenVersion DEFAULT 0;
            IF COL_LENGTH('dbo.Users', 'UpdatedAt') IS NULL
                ALTER TABLE dbo.Users ADD UpdatedAt DATETIME2 NULL;

            IF OBJECT_ID(N'dbo.Products') IS NOT NULL
            BEGIN
                IF COL_LENGTH(N'dbo.Products', N'Price') IS NULL
                    ALTER TABLE dbo.Products ADD Price DECIMAL(18,2) NOT NULL CONSTRAINT DF_Products_Price DEFAULT 0;
                IF COL_LENGTH(N'dbo.Products', N'IsOnSale') IS NULL
                    ALTER TABLE dbo.Products ADD IsOnSale BIT NOT NULL CONSTRAINT DF_Products_IsOnSale DEFAULT 1;
                IF COL_LENGTH(N'dbo.Products', N'Category') IS NULL
                    ALTER TABLE dbo.Products ADD Category NVARCHAR(50) NULL;
                IF COL_LENGTH(N'dbo.Products', N'Description') IS NULL
                    ALTER TABLE dbo.Products ADD Description NVARCHAR(500) NULL;
                IF COL_LENGTH(N'dbo.Products', N'ImageUrl') IS NULL
                    ALTER TABLE dbo.Products ADD ImageUrl NVARCHAR(500) NULL;
            END

            IF OBJECT_ID(N'dbo.Customers') IS NULL
            BEGIN
                CREATE TABLE dbo.Customers (
                    Id             INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Customers PRIMARY KEY,
                    Username       NVARCHAR(50)  NOT NULL,
                    PasswordHash   NVARCHAR(200) NOT NULL,
                    Name           NVARCHAR(50)  NOT NULL,
                    Phone          NVARCHAR(30)  NULL,
                    DefaultAddress NVARCHAR(300) NULL,
                    IsActive       BIT           NOT NULL CONSTRAINT DF_Customers_IsActive DEFAULT 1,
                    TokenVersion   INT           NOT NULL CONSTRAINT DF_Customers_TokenVersion DEFAULT 0,
                    CreatedAt      DATETIME2     NOT NULL CONSTRAINT DF_Customers_CreatedAt DEFAULT SYSDATETIME(),
                    UpdatedAt      DATETIME2     NULL
                );
                CREATE UNIQUE INDEX IX_Customers_Username ON dbo.Customers (Username);
            END

            IF OBJECT_ID(N'dbo.CartItems') IS NULL AND OBJECT_ID(N'dbo.Products') IS NOT NULL
            BEGIN
                CREATE TABLE dbo.CartItems (
                    Id         INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_CartItems PRIMARY KEY,
                    CustomerId INT       NOT NULL CONSTRAINT FK_CartItems_Customers FOREIGN KEY REFERENCES dbo.Customers(Id) ON DELETE CASCADE,
                    ProductId  INT       NOT NULL CONSTRAINT FK_CartItems_Products  FOREIGN KEY REFERENCES dbo.Products(Id),
                    Quantity   INT       NOT NULL CONSTRAINT CK_CartItems_Qty CHECK (Quantity > 0),
                    CreatedAt  DATETIME2 NOT NULL CONSTRAINT DF_CartItems_CreatedAt DEFAULT SYSDATETIME(),
                    UpdatedAt  DATETIME2 NOT NULL CONSTRAINT DF_CartItems_UpdatedAt DEFAULT SYSDATETIME()
                );
                CREATE UNIQUE INDEX IX_CartItems_Customer_Product ON dbo.CartItems (CustomerId, ProductId);
            END

            IF OBJECT_ID(N'dbo.CustomerOrders') IS NULL
            BEGIN
                CREATE TABLE dbo.CustomerOrders (
                    Id              INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_CustomerOrders PRIMARY KEY,
                    OrderNo         NVARCHAR(40)   NOT NULL,
                    CustomerId      INT            NOT NULL CONSTRAINT FK_CustomerOrders_Customers FOREIGN KEY REFERENCES dbo.Customers(Id),
                    Status          NVARCHAR(30)   NOT NULL,
                    TotalAmount     DECIMAL(18,2)  NOT NULL,
                    ReceiverName    NVARCHAR(50)   NOT NULL,
                    ReceiverPhone   NVARCHAR(30)   NOT NULL,
                    ShippingAddress NVARCHAR(300)  NOT NULL,
                    Remark          NVARCHAR(500)  NULL,
                    CreatedAt       DATETIME2      NOT NULL CONSTRAINT DF_CustomerOrders_CreatedAt DEFAULT SYSDATETIME(),
                    UpdatedAt       DATETIME2      NOT NULL CONSTRAINT DF_CustomerOrders_UpdatedAt DEFAULT SYSDATETIME(),
                    RowVersion      ROWVERSION     NOT NULL
                );
                CREATE UNIQUE INDEX IX_CustomerOrders_OrderNo ON dbo.CustomerOrders (OrderNo);
                CREATE INDEX IX_CustomerOrders_Customer_CreatedAt ON dbo.CustomerOrders (CustomerId, CreatedAt);
                CREATE INDEX IX_CustomerOrders_Status_CreatedAt ON dbo.CustomerOrders (Status, CreatedAt);
            END

            IF OBJECT_ID(N'dbo.CustomerOrderItems') IS NULL AND OBJECT_ID(N'dbo.Products') IS NOT NULL
            BEGIN
                CREATE TABLE dbo.CustomerOrderItems (
                    Id                  INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_CustomerOrderItems PRIMARY KEY,
                    CustomerOrderId     INT            NOT NULL CONSTRAINT FK_CustomerOrderItems_CustomerOrders FOREIGN KEY REFERENCES dbo.CustomerOrders(Id) ON DELETE CASCADE,
                    ProductId           INT            NOT NULL CONSTRAINT FK_CustomerOrderItems_Products       FOREIGN KEY REFERENCES dbo.Products(Id),
                    SkuCodeSnapshot     NVARCHAR(50)   NOT NULL,
                    ProductNameSnapshot NVARCHAR(200)  NOT NULL,
                    UnitSnapshot        NVARCHAR(20)   NOT NULL,
                    UnitPrice           DECIMAL(18,2)  NOT NULL,
                    Quantity            INT            NOT NULL CONSTRAINT CK_CustomerOrderItems_Qty CHECK (Quantity > 0),
                    Subtotal            DECIMAL(18,2)  NOT NULL
                );
                CREATE INDEX IX_CustomerOrderItems_CustomerOrderId ON dbo.CustomerOrderItems (CustomerOrderId);
            END

            IF OBJECT_ID(N'dbo.Orders') IS NOT NULL
            BEGIN
                IF COL_LENGTH(N'dbo.Orders', N'Source') IS NULL
                    ALTER TABLE dbo.Orders ADD Source NVARCHAR(20) NOT NULL CONSTRAINT DF_Orders_Source DEFAULT 'Admin';
                IF COL_LENGTH(N'dbo.Orders', N'CustomerOrderId') IS NULL
                    ALTER TABLE dbo.Orders ADD CustomerOrderId INT NULL;
                IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Orders_CustomerOrderId' AND object_id = OBJECT_ID(N'dbo.Orders'))
                    CREATE INDEX IX_Orders_CustomerOrderId ON dbo.Orders (CustomerOrderId);
                IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Orders_CustomerOrders')
                    ALTER TABLE dbo.Orders ADD CONSTRAINT FK_Orders_CustomerOrders FOREIGN KEY (CustomerOrderId) REFERENCES dbo.CustomerOrders(Id);
            END
            """);

        var defaults = new (string Username, string Name, string Role)[]
        {
            ("admin", "潘子衡", "Admin"),
            ("lina", "李娜", "Operator"),
            ("screen", "王强", "Screen")
        };
        foreach (var (username, name, role) in defaults)
        {
            if (!await db.Users.AnyAsync(u => u.Username == username))
            {
                db.Users.Add(new User
                {
                    Username = username,
                    Name = name,
                    Role = role,
                    PasswordHash = PasswordHasher.Hash("123456"),
                    IsActive = true,
                    CreatedAt = DateTime.Now
                });
            }
        }

        // 兜底写入演示客户账号 buyer01 / 123456（与商城前端一键填入演示账号保持一致）
        if (!await db.Customers.AnyAsync(c => c.Username == "buyer01"))
        {
            db.Customers.Add(new Customer
            {
                Username = "buyer01",
                PasswordHash = PasswordHasher.Hash("123456"),
                Name = "陈小明",
                Phone = "13800138000",
                DefaultAddress = "上海市浦东新区张江路1号",
                IsActive = true,
                TokenVersion = 0,
                CreatedAt = DateTime.Now
            });
        }

        // 兼容旧库：若内置 6 个测试商品尚未设置价格与分类（Price=0 且 Category 为空），回填默认商城展示字段
        var defaultCatalog = new Dictionary<string, (decimal Price, string Category, string Desc)>
        {
            ["SKU001"] = (18.50m, "紧固件", "304不锈钢标准M6螺丝，100颗/盒"),
            ["SKU002"] = (22.00m, "紧固件", "304不锈钢六角M8螺母，100颗/盒"),
            ["SKU003"] = (12.00m, "紧固件", "通用平垫片组合装，200片/包"),
            ["SKU004"] = (9.80m, "包装耗材", "高粘性封箱工业胶带，60mm×100m"),
            ["SKU005"] = (15.00m, "劳保用品", "耐磨防滑丁腈浸胶劳保手套"),
            ["SKU006"] = (4.50m, "包装耗材", "五层加厚瓦楞物流纸箱 40×30×25cm")
        };
        var skus = defaultCatalog.Keys.ToList();
        var existingSeedProducts = await db.Products
            .Where(p => skus.Contains(p.SkuCode) && p.Price == 0m && p.Category == null)
            .ToListAsync();
        foreach (var p in existingSeedProducts)
        {
            var (price, cat, desc) = defaultCatalog[p.SkuCode];
            p.Price = price;
            p.Category = cat;
            if (string.IsNullOrWhiteSpace(p.Description)) p.Description = desc;
        }

        await db.SaveChangesAsync();
    }
}
