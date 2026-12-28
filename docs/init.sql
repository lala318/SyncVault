/* SyncVault 建表脚本 + 初始测试数据（SQL Server 2019+）
   可重复执行：表已存在则跳过，测试数据仅在表为空时导入。
   表结构需与 backend/SyncVault.Api/Models/Entities.cs 保持一致。 */

IF DB_ID(N'SyncVaultDB') IS NULL
    CREATE DATABASE SyncVaultDB;
GO

USE SyncVaultDB;
GO

IF OBJECT_ID(N'dbo.Warehouses') IS NULL
CREATE TABLE dbo.Warehouses (
    Id      INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Warehouses PRIMARY KEY,
    Name    NVARCHAR(100) NOT NULL,
    Address NVARCHAR(200) NULL,
    TargetStock INT NULL   -- 目标库存（看板水位基准），NULL=按 安全库存×3 自动计算
);
GO

/* 兼容旧库：补 TargetStock 列 */
IF COL_LENGTH(N'dbo.Warehouses', N'TargetStock') IS NULL
    ALTER TABLE dbo.Warehouses ADD TargetStock INT NULL;
GO

IF OBJECT_ID(N'dbo.Products') IS NULL
CREATE TABLE dbo.Products (
    Id          INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Products PRIMARY KEY,
    SkuCode     NVARCHAR(50)   NOT NULL,
    Name        NVARCHAR(200)  NOT NULL,
    Unit        NVARCHAR(20)   NOT NULL,
    SafetyStock INT            NOT NULL CONSTRAINT DF_Products_SafetyStock DEFAULT 0,
    Price       DECIMAL(18,2)  NOT NULL CONSTRAINT DF_Products_Price DEFAULT 0,
    IsOnSale    BIT            NOT NULL CONSTRAINT DF_Products_IsOnSale DEFAULT 1,
    Category    NVARCHAR(50)   NULL,
    Description NVARCHAR(500)  NULL,
    ImageUrl    NVARCHAR(500)  NULL,
    CreatedAt   DATETIME2      NOT NULL CONSTRAINT DF_Products_CreatedAt DEFAULT SYSDATETIME()
);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Products_SkuCode' AND object_id = OBJECT_ID(N'dbo.Products'))
    CREATE UNIQUE INDEX IX_Products_SkuCode ON dbo.Products (SkuCode);
GO

/* 兼容旧库：补商城商品扩展列 */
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
GO

/* 库存结果表：RowVersion 为乐观锁，防止并发超卖 */
IF OBJECT_ID(N'dbo.Inventories') IS NULL
CREATE TABLE dbo.Inventories (
    Id           INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Inventories PRIMARY KEY,
    WarehouseId  INT NOT NULL CONSTRAINT FK_Inventories_Warehouses FOREIGN KEY REFERENCES dbo.Warehouses(Id),
    ProductId    INT NOT NULL CONSTRAINT FK_Inventories_Products   FOREIGN KEY REFERENCES dbo.Products(Id),
    AvailableQty INT NOT NULL CONSTRAINT DF_Inventories_Available DEFAULT 0,
    LockedQty    INT NOT NULL CONSTRAINT DF_Inventories_Locked    DEFAULT 0,
    RowVersion   ROWVERSION NOT NULL,
    CONSTRAINT CK_Inventories_NonNegative CHECK (AvailableQty >= 0 AND LockedQty >= 0)
);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Inventories_Warehouse_Product' AND object_id = OBJECT_ID(N'dbo.Inventories'))
    CREATE UNIQUE INDEX IX_Inventories_Warehouse_Product ON dbo.Inventories (WarehouseId, ProductId);
GO

IF OBJECT_ID(N'dbo.Orders') IS NULL
CREATE TABLE dbo.Orders (
    Id              INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Orders PRIMARY KEY,
    OrderNo         NVARCHAR(40) NOT NULL,
    OrderType       NVARCHAR(20) NOT NULL,   -- Inbound | Outbound | Transfer
    Status          NVARCHAR(20) NOT NULL,   -- Pending | InTransit | Completed | Cancelled
    Source          NVARCHAR(20) NOT NULL CONSTRAINT DF_Orders_Source DEFAULT 'Admin', -- Admin | Customer
    CustomerOrderId INT NULL,
    FromWarehouseId INT NULL CONSTRAINT FK_Orders_FromWarehouse FOREIGN KEY REFERENCES dbo.Warehouses(Id),
    ToWarehouseId   INT NULL CONSTRAINT FK_Orders_ToWarehouse   FOREIGN KEY REFERENCES dbo.Warehouses(Id),
    OperatorId      INT NOT NULL,
    CreatedAt       DATETIME2 NOT NULL,
    UpdatedAt       DATETIME2 NOT NULL,
    RowVersion      ROWVERSION NOT NULL
);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Orders_OrderNo' AND object_id = OBJECT_ID(N'dbo.Orders'))
    CREATE UNIQUE INDEX IX_Orders_OrderNo ON dbo.Orders (OrderNo);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Orders_Status_CreatedAt' AND object_id = OBJECT_ID(N'dbo.Orders'))
    CREATE INDEX IX_Orders_Status_CreatedAt ON dbo.Orders (Status, CreatedAt);
GO

/* 兼容旧库：补 Orders 来源与客户主单外键列 */
IF COL_LENGTH(N'dbo.Orders', N'Source') IS NULL
    ALTER TABLE dbo.Orders ADD Source NVARCHAR(20) NOT NULL CONSTRAINT DF_Orders_Source DEFAULT 'Admin';
IF COL_LENGTH(N'dbo.Orders', N'CustomerOrderId') IS NULL
    ALTER TABLE dbo.Orders ADD CustomerOrderId INT NULL;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Orders_CustomerOrderId' AND object_id = OBJECT_ID(N'dbo.Orders'))
    CREATE INDEX IX_Orders_CustomerOrderId ON dbo.Orders (CustomerOrderId);
GO

IF OBJECT_ID(N'dbo.OrderItems') IS NULL
CREATE TABLE dbo.OrderItems (
    Id        INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_OrderItems PRIMARY KEY,
    OrderId   INT NOT NULL CONSTRAINT FK_OrderItems_Orders   FOREIGN KEY REFERENCES dbo.Orders(Id) ON DELETE CASCADE,
    ProductId INT NOT NULL CONSTRAINT FK_OrderItems_Products FOREIGN KEY REFERENCES dbo.Products(Id),
    Quantity  INT NOT NULL CONSTRAINT CK_OrderItems_Qty CHECK (Quantity > 0)
);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_OrderItems_OrderId' AND object_id = OBJECT_ID(N'dbo.OrderItems'))
    CREATE INDEX IX_OrderItems_OrderId ON dbo.OrderItems (OrderId);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_OrderItems_ProductId' AND object_id = OBJECT_ID(N'dbo.OrderItems'))
    CREATE INDEX IX_OrderItems_ProductId ON dbo.OrderItems (ProductId);
GO

/* 库存流水表：只增不改，每笔库存变动都留痕 */
IF OBJECT_ID(N'dbo.InventoryLogs') IS NULL
CREATE TABLE dbo.InventoryLogs (
    Id             BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_InventoryLogs PRIMARY KEY,
    WarehouseId    INT NOT NULL CONSTRAINT FK_InventoryLogs_Warehouses FOREIGN KEY REFERENCES dbo.Warehouses(Id),
    ProductId      INT NOT NULL CONSTRAINT FK_InventoryLogs_Products   FOREIGN KEY REFERENCES dbo.Products(Id),
    ChangeType     NVARCHAR(20) NOT NULL,    -- Lock | Unlock | Deduct | Receive
    AvailableDelta INT NOT NULL,
    LockedDelta    INT NOT NULL,
    AvailableAfter INT NOT NULL,
    LockedAfter    INT NOT NULL,
    OrderId        INT NULL CONSTRAINT FK_InventoryLogs_Orders FOREIGN KEY REFERENCES dbo.Orders(Id),
    OperatorId     INT NOT NULL,
    CreatedAt      DATETIME2 NOT NULL
);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_InventoryLogs_Wh_Prod_Time' AND object_id = OBJECT_ID(N'dbo.InventoryLogs'))
    CREATE INDEX IX_InventoryLogs_Wh_Prod_Time ON dbo.InventoryLogs (WarehouseId, ProductId, CreatedAt);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_InventoryLogs_OrderId' AND object_id = OBJECT_ID(N'dbo.InventoryLogs'))
    CREATE INDEX IX_InventoryLogs_OrderId ON dbo.InventoryLogs (OrderId);
GO

/* 登录用户表：密码以 PBKDF2-SHA256 (100000 次迭代) 哈希存储，格式 iterations.salt.hash
   初始账号（密码均为 123456）：
     admin  → 潘子衡（Admin 仓储主管，拥有全部权限）
     lina   → 李娜（Operator 调度专员，可管理单据与商品，不可增删改仓库）
     screen → 王强（Screen 仓库作业员，可查看与处理单据、大屏作业） */
IF OBJECT_ID(N'dbo.Users') IS NULL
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
IF COL_LENGTH('dbo.Users', 'TokenVersion') IS NULL
    ALTER TABLE dbo.Users ADD TokenVersion INT NOT NULL CONSTRAINT DF_Users_TokenVersion DEFAULT 0;
IF COL_LENGTH('dbo.Users', 'UpdatedAt') IS NULL
    ALTER TABLE dbo.Users ADD UpdatedAt DATETIME2 NULL;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Users_Username' AND object_id = OBJECT_ID(N'dbo.Users'))
    CREATE UNIQUE INDEX IX_Users_Username ON dbo.Users (Username);
GO

IF NOT EXISTS (SELECT 1 FROM dbo.Users WHERE Username = N'admin')
    INSERT INTO dbo.Users (Username, PasswordHash, Name, Role) VALUES
        (N'admin', N'100000.WK+mOYo8PoL6+Uhvl0FyVg==.UIJB6LA/PHFpbmAZ7TuEhycUaDZzHDJPbY4MB6HC78s=', N'潘子衡', N'Admin');
IF NOT EXISTS (SELECT 1 FROM dbo.Users WHERE Username = N'lina')
    INSERT INTO dbo.Users (Username, PasswordHash, Name, Role) VALUES
        (N'lina', N'100000.Gv4KDzlheLWTm+Iex+6how==.KQZQv4FYPNWZFMHnAmYJ/FFDjRKxq4ZOvUP8nhrQHso=', N'李娜', N'Operator');
IF NOT EXISTS (SELECT 1 FROM dbo.Users WHERE Username = N'screen')
    INSERT INTO dbo.Users (Username, PasswordHash, Name, Role) VALUES
        (N'screen', N'100000.PZA/Y8SP0NYJ5KaAqkj97A==.7PVzpYQs3znjA5iuVJmzdGOXxB13Sju/bbcPUySkxQI=', N'王强', N'Screen');
GO

/* ───────── 客户购买端（Shop）独立表结构 ───────── */
IF OBJECT_ID(N'dbo.Customers') IS NULL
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
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_Customers_Username' AND object_id = OBJECT_ID(N'dbo.Customers'))
    CREATE UNIQUE INDEX IX_Customers_Username ON dbo.Customers (Username);
GO

IF OBJECT_ID(N'dbo.CartItems') IS NULL
CREATE TABLE dbo.CartItems (
    Id         INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_CartItems PRIMARY KEY,
    CustomerId INT       NOT NULL CONSTRAINT FK_CartItems_Customers FOREIGN KEY REFERENCES dbo.Customers(Id) ON DELETE CASCADE,
    ProductId  INT       NOT NULL CONSTRAINT FK_CartItems_Products  FOREIGN KEY REFERENCES dbo.Products(Id),
    Quantity   INT       NOT NULL CONSTRAINT CK_CartItems_Qty CHECK (Quantity > 0),
    CreatedAt  DATETIME2 NOT NULL CONSTRAINT DF_CartItems_CreatedAt DEFAULT SYSDATETIME(),
    UpdatedAt  DATETIME2 NOT NULL CONSTRAINT DF_CartItems_UpdatedAt DEFAULT SYSDATETIME()
);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_CartItems_Customer_Product' AND object_id = OBJECT_ID(N'dbo.CartItems'))
    CREATE UNIQUE INDEX IX_CartItems_Customer_Product ON dbo.CartItems (CustomerId, ProductId);
GO

IF OBJECT_ID(N'dbo.CustomerOrders') IS NULL
CREATE TABLE dbo.CustomerOrders (
    Id              INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_CustomerOrders PRIMARY KEY,
    OrderNo         NVARCHAR(40)   NOT NULL,
    CustomerId      INT            NOT NULL CONSTRAINT FK_CustomerOrders_Customers FOREIGN KEY REFERENCES dbo.Customers(Id),
    Status          NVARCHAR(30)   NOT NULL, -- Pending | PartialCompleted | Completed | Cancelled
    TotalAmount     DECIMAL(18,2)  NOT NULL,
    ReceiverName    NVARCHAR(50)   NOT NULL,
    ReceiverPhone   NVARCHAR(30)   NOT NULL,
    ShippingAddress NVARCHAR(300)  NOT NULL,
    Remark          NVARCHAR(500)  NULL,
    CreatedAt       DATETIME2      NOT NULL CONSTRAINT DF_CustomerOrders_CreatedAt DEFAULT SYSDATETIME(),
    UpdatedAt       DATETIME2      NOT NULL CONSTRAINT DF_CustomerOrders_UpdatedAt DEFAULT SYSDATETIME(),
    RowVersion      ROWVERSION     NOT NULL
);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_CustomerOrders_OrderNo' AND object_id = OBJECT_ID(N'dbo.CustomerOrders'))
    CREATE UNIQUE INDEX IX_CustomerOrders_OrderNo ON dbo.CustomerOrders (OrderNo);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_CustomerOrders_Customer_CreatedAt' AND object_id = OBJECT_ID(N'dbo.CustomerOrders'))
    CREATE INDEX IX_CustomerOrders_Customer_CreatedAt ON dbo.CustomerOrders (CustomerId, CreatedAt);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_CustomerOrders_Status_CreatedAt' AND object_id = OBJECT_ID(N'dbo.CustomerOrders'))
    CREATE INDEX IX_CustomerOrders_Status_CreatedAt ON dbo.CustomerOrders (Status, CreatedAt);
GO

IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = N'FK_Orders_CustomerOrders')
    ALTER TABLE dbo.Orders ADD CONSTRAINT FK_Orders_CustomerOrders FOREIGN KEY (CustomerOrderId) REFERENCES dbo.CustomerOrders(Id);
GO

IF OBJECT_ID(N'dbo.CustomerOrderItems') IS NULL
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
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_CustomerOrderItems_CustomerOrderId' AND object_id = OBJECT_ID(N'dbo.CustomerOrderItems'))
    CREATE INDEX IX_CustomerOrderItems_CustomerOrderId ON dbo.CustomerOrderItems (CustomerOrderId);
GO

/* ───────── 初始测试数据 ───────── */
IF NOT EXISTS (SELECT 1 FROM dbo.Warehouses)
BEGIN
    INSERT INTO dbo.Warehouses (Name, Address) VALUES
        (N'A仓', N'上海市浦东新区'),
        (N'B仓', N'苏州市工业园区'),
        (N'C仓', N'杭州市余杭区');

    INSERT INTO dbo.Products (SkuCode, Name, Unit, SafetyStock, Price, IsOnSale, Category, Description) VALUES
        (N'SKU001', N'M6螺丝',   N'盒', 50,  18.50, 1, N'紧固件',   N'304不锈钢标准M6螺丝，100颗/盒'),
        (N'SKU002', N'M8螺母',   N'盒', 40,  22.00, 1, N'紧固件',   N'304不锈钢六角M8螺母，100颗/盒'),
        (N'SKU003', N'垫片',     N'包', 30,  12.00, 1, N'紧固件',   N'通用平垫片组合装，200片/包'),
        (N'SKU004', N'工业胶带', N'卷', 100,  9.80, 1, N'包装耗材', N'高粘性封箱工业胶带，60mm×100m'),
        (N'SKU005', N'防护手套', N'双', 60,  15.00, 1, N'劳保用品', N'耐磨防滑丁腈浸胶劳保手套'),
        (N'SKU006', N'包装纸箱', N'个', 200,  4.50, 1, N'包装耗材', N'五层加厚瓦楞物流纸箱 40×30×25cm');

    -- WarehouseId, ProductId, AvailableQty, LockedQty（A仓的 M6螺丝 与 B仓的 胶带 已接近/低于安全线，便于演示预警）
    INSERT INTO dbo.Inventories (WarehouseId, ProductId, AvailableQty, LockedQty) VALUES
        (1, 1,  60, 0), (1, 2, 200, 0), (1, 3, 120, 0), (1, 4, 300, 0), (1, 5, 150, 0), (1, 6, 800, 0),
        (2, 1, 300, 0), (2, 2,  25, 0), (2, 3,  80, 0), (2, 4,  90, 0), (2, 5, 200, 0), (2, 6, 500, 0),
        (3, 1, 150, 0), (3, 2, 100, 0), (3, 3,  60, 0), (3, 4, 400, 0), (3, 5,  30, 0), (3, 6, 1000, 0);
END
GO
