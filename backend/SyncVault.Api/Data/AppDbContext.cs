using Microsoft.EntityFrameworkCore;
using SyncVault.Api.Models;

namespace SyncVault.Api.Data;

public class AppDbContext(DbContextOptions<AppDbContext> options) : DbContext(options)
{
    public DbSet<Warehouse> Warehouses => Set<Warehouse>();
    public DbSet<Product> Products => Set<Product>();
    public DbSet<Inventory> Inventories => Set<Inventory>();
    public DbSet<InventoryLog> InventoryLogs => Set<InventoryLog>();
    public DbSet<Order> Orders => Set<Order>();
    public DbSet<OrderItem> OrderItems => Set<OrderItem>();
    public DbSet<User> Users => Set<User>();
    public DbSet<Customer> Customers => Set<Customer>();
    public DbSet<CartItem> CartItems => Set<CartItem>();
    public DbSet<CustomerOrder> CustomerOrders => Set<CustomerOrder>();
    public DbSet<CustomerOrderItem> CustomerOrderItems => Set<CustomerOrderItem>();

    protected override void OnModelCreating(ModelBuilder b)
    {
        b.Entity<Warehouse>(e =>
        {
            e.Property(x => x.Name).HasMaxLength(100).IsRequired();
            e.Property(x => x.Address).HasMaxLength(200);
        });

        b.Entity<Product>(e =>
        {
            e.Property(x => x.SkuCode).HasMaxLength(50).IsRequired();
            e.Property(x => x.Name).HasMaxLength(200).IsRequired();
            e.Property(x => x.Unit).HasMaxLength(20).IsRequired();
            e.Property(x => x.Price).HasColumnType("decimal(18,2)").HasDefaultValue(0m);
            e.Property(x => x.IsOnSale).HasDefaultValue(true);
            e.Property(x => x.Category).HasMaxLength(50);
            e.Property(x => x.Description).HasMaxLength(500);
            e.Property(x => x.ImageUrl).HasMaxLength(500);
            e.HasIndex(x => x.SkuCode).IsUnique();
        });

        b.Entity<Inventory>(e =>
        {
            e.HasIndex(x => new { x.WarehouseId, x.ProductId }).IsUnique();
            e.HasOne(x => x.Warehouse).WithMany().HasForeignKey(x => x.WarehouseId).OnDelete(DeleteBehavior.Restrict);
            e.HasOne(x => x.Product).WithMany().HasForeignKey(x => x.ProductId).OnDelete(DeleteBehavior.Restrict);
            // 数据库层兜底：库存永远不能为负
            e.ToTable(t => t.HasCheckConstraint("CK_Inventories_NonNegative", "[AvailableQty] >= 0 AND [LockedQty] >= 0"));
        });

        b.Entity<InventoryLog>(e =>
        {
            e.Property(x => x.ChangeType).HasConversion<string>().HasMaxLength(20);
            e.HasIndex(x => new { x.WarehouseId, x.ProductId, x.CreatedAt });
            e.HasOne(x => x.Warehouse).WithMany().HasForeignKey(x => x.WarehouseId).OnDelete(DeleteBehavior.Restrict);
            e.HasOne(x => x.Product).WithMany().HasForeignKey(x => x.ProductId).OnDelete(DeleteBehavior.Restrict);
            e.HasOne(x => x.Order).WithMany().HasForeignKey(x => x.OrderId).OnDelete(DeleteBehavior.Restrict);
        });

        b.Entity<Order>(e =>
        {
            e.Property(x => x.OrderNo).HasMaxLength(40).IsRequired();
            e.HasIndex(x => x.OrderNo).IsUnique();
            e.Property(x => x.OrderType).HasConversion<string>().HasMaxLength(20);
            e.Property(x => x.Status).HasConversion<string>().HasMaxLength(20);
            e.Property(x => x.Source).HasConversion<string>().HasMaxLength(20).HasDefaultValue(OrderSource.Admin);
            e.HasIndex(x => new { x.Status, x.CreatedAt });
            e.HasIndex(x => x.CustomerOrderId);
            e.HasOne(x => x.FromWarehouse).WithMany().HasForeignKey(x => x.FromWarehouseId).OnDelete(DeleteBehavior.Restrict);
            e.HasOne(x => x.ToWarehouse).WithMany().HasForeignKey(x => x.ToWarehouseId).OnDelete(DeleteBehavior.Restrict);
            e.HasOne(x => x.CustomerOrder).WithMany(co => co.FulfillmentOrders).HasForeignKey(x => x.CustomerOrderId).OnDelete(DeleteBehavior.Restrict);
        });

        b.Entity<OrderItem>(e =>
        {
            e.HasOne(x => x.Order).WithMany(o => o.Items).HasForeignKey(x => x.OrderId).OnDelete(DeleteBehavior.Cascade);
            e.HasOne(x => x.Product).WithMany().HasForeignKey(x => x.ProductId).OnDelete(DeleteBehavior.Restrict);
        });

        b.Entity<User>(e =>
        {
            e.ToTable("Users");
            e.Property(x => x.Username).HasMaxLength(50).IsRequired();
            e.HasIndex(x => x.Username).IsUnique();
            e.Property(x => x.PasswordHash).HasMaxLength(200).IsRequired();
            e.Property(x => x.Name).HasMaxLength(50).IsRequired();
            e.Property(x => x.Role).HasMaxLength(20).IsRequired();
            e.Property(x => x.TokenVersion).HasDefaultValue(0);
        });

        b.Entity<Customer>(e =>
        {
            e.ToTable("Customers");
            e.Property(x => x.Username).HasMaxLength(50).IsRequired();
            e.HasIndex(x => x.Username).IsUnique();
            e.Property(x => x.PasswordHash).HasMaxLength(200).IsRequired();
            e.Property(x => x.Name).HasMaxLength(50).IsRequired();
            e.Property(x => x.Phone).HasMaxLength(30);
            e.Property(x => x.DefaultAddress).HasMaxLength(300);
            e.Property(x => x.TokenVersion).HasDefaultValue(0);
        });

        b.Entity<CartItem>(e =>
        {
            e.ToTable("CartItems", t => t.HasCheckConstraint("CK_CartItems_Qty", "[Quantity] > 0"));
            e.HasIndex(x => new { x.CustomerId, x.ProductId }).IsUnique();
            e.HasOne(x => x.Customer).WithMany().HasForeignKey(x => x.CustomerId).OnDelete(DeleteBehavior.Cascade);
            e.HasOne(x => x.Product).WithMany().HasForeignKey(x => x.ProductId).OnDelete(DeleteBehavior.Restrict);
        });

        b.Entity<CustomerOrder>(e =>
        {
            e.ToTable("CustomerOrders");
            e.Property(x => x.OrderNo).HasMaxLength(40).IsRequired();
            e.HasIndex(x => x.OrderNo).IsUnique();
            e.Property(x => x.Status).HasConversion<string>().HasMaxLength(30);
            e.Property(x => x.TotalAmount).HasColumnType("decimal(18,2)");
            e.Property(x => x.ReceiverName).HasMaxLength(50).IsRequired();
            e.Property(x => x.ReceiverPhone).HasMaxLength(30).IsRequired();
            e.Property(x => x.ShippingAddress).HasMaxLength(300).IsRequired();
            e.Property(x => x.Remark).HasMaxLength(500);
            e.HasIndex(x => new { x.CustomerId, x.CreatedAt });
            e.HasIndex(x => new { x.Status, x.CreatedAt });
            e.HasOne(x => x.Customer).WithMany().HasForeignKey(x => x.CustomerId).OnDelete(DeleteBehavior.Restrict);
        });

        b.Entity<CustomerOrderItem>(e =>
        {
            e.ToTable("CustomerOrderItems", t => t.HasCheckConstraint("CK_CustomerOrderItems_Qty", "[Quantity] > 0"));
            e.Property(x => x.SkuCodeSnapshot).HasMaxLength(50).IsRequired();
            e.Property(x => x.ProductNameSnapshot).HasMaxLength(200).IsRequired();
            e.Property(x => x.UnitSnapshot).HasMaxLength(20).IsRequired();
            e.Property(x => x.UnitPrice).HasColumnType("decimal(18,2)");
            e.Property(x => x.Subtotal).HasColumnType("decimal(18,2)");
            e.HasIndex(x => x.CustomerOrderId);
            e.HasOne(x => x.CustomerOrder).WithMany(co => co.Items).HasForeignKey(x => x.CustomerOrderId).OnDelete(DeleteBehavior.Cascade);
            e.HasOne(x => x.Product).WithMany().HasForeignKey(x => x.ProductId).OnDelete(DeleteBehavior.Restrict);
        });
    }
}
