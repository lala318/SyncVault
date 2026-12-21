using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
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

builder.Services.AddScoped<OrderService>();

builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen();

// 前端用 Live Server 等本地静态服务器访问，开发阶段放开跨域（SignalR 需要 AllowCredentials，故不能用 AllowAnyOrigin）
builder.Services.AddCors(o => o.AddDefaultPolicy(p =>
    p.SetIsOriginAllowed(_ => true).AllowAnyHeader().AllowAnyMethod().AllowCredentials()));

var app = builder.Build();

app.UseMiddleware<ExceptionMiddleware>();
app.UseSwagger();
app.UseSwaggerUI();
app.UseCors();

app.MapControllers();
app.MapHub<InventoryHub>("/hubs/inventory");
app.MapGet("/", () => Results.Redirect("/swagger"));

app.Run();
