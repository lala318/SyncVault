using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.OpenApi;
using Swashbuckle.AspNetCore.SwaggerGen;
using SyncVault.Api.Common;
using SyncVault.Api.Data;
using SyncVault.Api.Hubs;
using SyncVault.Api.Services;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddDbContext<AppDbContext>(opt =>
    opt.UseSqlServer(builder.Configuration.GetConnectionString("DefaultConnection")));

builder.Services
    .AddControllers()
    .AddJsonOptions(o =>
        // 字段 camelCase（默认），枚举用字符串（Pending / Transfer ...）
        o.JsonSerializerOptions.Converters.Add(new JsonStringEnumConverter(allowIntegerValues: false)))
    .ConfigureApiBehaviorOptions(o =>
        o.InvalidModelStateResponseFactory = ctx =>
        {
            var messages = ctx.ModelState.Values
                .SelectMany(v => v.Errors)
                .Select(e => string.IsNullOrWhiteSpace(e.ErrorMessage) || e.ErrorMessage.StartsWith("The JSON")
                    || e.ErrorMessage.Contains("field is required") || e.ErrorMessage.Contains("non-empty request body")
                    ? "请求参数格式错误" : e.ErrorMessage)
                .Distinct();
            return new ObjectResult(ApiResponse.Fail(400, string.Join("；", messages))) { StatusCode = 400 };
        });

builder.Services.ConfigureHttpJsonOptions(o =>
    o.SerializerOptions.Converters.Add(new JsonStringEnumConverter()));

builder.Services.AddSignalR()
    .AddJsonProtocol(o => o.PayloadSerializerOptions.Converters.Add(new JsonStringEnumConverter()));

// JWT 与登录认证
builder.Services.Configure<JwtSettings>(builder.Configuration.GetSection(JwtSettings.SectionName));
builder.Services.AddSingleton<JwtTokenService>();
builder.Services.AddScoped<AuthService>();
builder.Services.AddScoped<UserService>();
builder.Services.AddScoped<ShopAuthService>();
builder.Services.AddScoped<ShopService>();
builder.Services.AddScoped<CustomerOrderService>();
builder.Services.AddAuthentication("Bearer")
    .AddScheme<AuthenticationSchemeOptions, BearerAuthenticationHandler>("Bearer", _ => { });
builder.Services.AddAuthorization();

builder.Services.AddScoped<OrderService>();

builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen(o =>
{
    o.AddSecurityDefinition("Bearer", new OpenApiSecurityScheme
    {
        Description = "JWT 登录令牌：填入登录接口返回的 token（无需手动加 Bearer 前缀）",
        Name = "Authorization",
        In = ParameterLocation.Header,
        Type = SecuritySchemeType.Http,
        Scheme = "bearer",
        BearerFormat = "JWT"
    });
    o.AddSecurityRequirement(document => new OpenApiSecurityRequirement
    {
        [new OpenApiSecuritySchemeReference("Bearer", document)] = new List<string>()
    });
});

// 前端用 Live Server 等本地静态服务器访问，开发阶段放开跨域（SignalR 需要 AllowCredentials，故不能用 AllowAnyOrigin）
builder.Services.AddCors(o => o.AddDefaultPolicy(p =>
    p.SetIsOriginAllowed(_ => true).AllowAnyHeader().AllowAnyMethod().AllowCredentials()));

var app = builder.Build();

app.UseMiddleware<ExceptionMiddleware>();
app.UseSwagger();
app.UseSwaggerUI();
app.UseCors();

app.UseAuthentication();
app.UseAuthorization();

app.MapControllers();
app.MapHub<InventoryHub>("/hubs/inventory");
app.MapGet("/api/health", () => Results.Ok(ApiResponse.Ok(new { status = "ok" }))).AllowAnonymous();
app.MapGet("/", () => Results.Redirect("/swagger"));

// 启动时兜底确保 Users 表与初始账号存在（数据库暂时不可达时仅记日志，不影响服务启动）
try
{
    using var scope = app.Services.CreateScope();
    await scope.ServiceProvider.GetRequiredService<AuthService>().EnsureSeedAsync();
}
catch (Exception ex)
{
    app.Services.GetRequiredService<ILoggerFactory>().CreateLogger("Startup")
        .LogWarning(ex, "初始化 Users 表或种子账号失败（请确认数据库已启动并执行 docs/init.sql）");
}

app.Run();
