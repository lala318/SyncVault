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
    SkuCode     NVARCHAR(50)  NOT NULL,
    Name        NVARCHAR(200) NOT NULL,
    Unit        NVARCHAR(20)  NOT NULL,
    SafetyStock INT           NOT NULL CONSTRAINT DF_Products_SafetyStock DEFAULT 0,
    CreatedAt   DATETIME2     NOT NULL CONSTRAINT DF_Products_CreatedAt DEFAULT SYSDATETIME()
);
CREATE UNIQUE INDEX IX_Products_SkuCode ON dbo.Products (SkuCode);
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
CREATE UNIQUE INDEX IX_Inventories_Warehouse_Product ON dbo.Inventories (WarehouseId, ProductId);
GO

IF OBJECT_ID(N'dbo.Orders') IS NULL
CREATE TABLE dbo.Orders (
    Id              INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Orders PRIMARY KEY,
    OrderNo         NVARCHAR(40) NOT NULL,
    OrderType       NVARCHAR(20) NOT NULL,   -- Inbound | Outbound | Transfer
    Status          NVARCHAR(20) NOT NULL,   -- Pending | InTransit | Completed | Cancelled
    FromWarehouseId INT NULL CONSTRAINT FK_Orders_FromWarehouse FOREIGN KEY REFERENCES dbo.Warehouses(Id),
    ToWarehouseId   INT NULL CONSTRAINT FK_Orders_ToWarehouse   FOREIGN KEY REFERENCES dbo.Warehouses(Id),
    OperatorId      INT NOT NULL,
    CreatedAt       DATETIME2 NOT NULL,
    UpdatedAt       DATETIME2 NOT NULL,
    RowVersion      ROWVERSION NOT NULL
);
CREATE UNIQUE INDEX IX_Orders_OrderNo ON dbo.Orders (OrderNo);
CREATE INDEX IX_Orders_Status_CreatedAt ON dbo.Orders (Status, CreatedAt);
GO

IF OBJECT_ID(N'dbo.OrderItems') IS NULL
CREATE TABLE dbo.OrderItems (
    Id        INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_OrderItems PRIMARY KEY,
    OrderId   INT NOT NULL CONSTRAINT FK_OrderItems_Orders   FOREIGN KEY REFERENCES dbo.Orders(Id) ON DELETE CASCADE,
    ProductId INT NOT NULL CONSTRAINT FK_OrderItems_Products FOREIGN KEY REFERENCES dbo.Products(Id),
    Quantity  INT NOT NULL CONSTRAINT CK_OrderItems_Qty CHECK (Quantity > 0)
);
CREATE INDEX IX_OrderItems_OrderId ON dbo.OrderItems (OrderId);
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
CREATE INDEX IX_InventoryLogs_Wh_Prod_Time ON dbo.InventoryLogs (WarehouseId, ProductId, CreatedAt);
CREATE INDEX IX_InventoryLogs_OrderId ON dbo.InventoryLogs (OrderId);
GO

/* ───────── 初始测试数据 ───────── */
IF NOT EXISTS (SELECT 1 FROM dbo.Warehouses)
BEGIN
    INSERT INTO dbo.Warehouses (Name, Address) VALUES
        (N'A仓', N'上海市浦东新区'),
        (N'B仓', N'苏州市工业园区'),
        (N'C仓', N'杭州市余杭区');

    INSERT INTO dbo.Products (SkuCode, Name, Unit, SafetyStock) VALUES
        (N'SKU001', N'M6螺丝',     N'盒', 50),
        (N'SKU002', N'M8螺母',     N'盒', 40),
        (N'SKU003', N'垫片',       N'包', 30),
        (N'SKU004', N'工业胶带',   N'卷', 100),
        (N'SKU005', N'防护手套',   N'双', 60),
        (N'SKU006', N'包装纸箱',   N'个', 200);

    -- WarehouseId, ProductId, AvailableQty, LockedQty（A仓的 M6螺丝 与 B仓的 胶带 已接近/低于安全线，便于演示预警）
    INSERT INTO dbo.Inventories (WarehouseId, ProductId, AvailableQty, LockedQty) VALUES
        (1, 1,  60, 0), (1, 2, 200, 0), (1, 3, 120, 0), (1, 4, 300, 0), (1, 5, 150, 0), (1, 6, 800, 0),
        (2, 1, 300, 0), (2, 2,  25, 0), (2, 3,  80, 0), (2, 4,  90, 0), (2, 5, 200, 0), (2, 6, 500, 0),
        (3, 1, 150, 0), (3, 2, 100, 0), (3, 3,  60, 0), (3, 4, 400, 0), (3, 5,  30, 0), (3, 6, 1000, 0);
END
GO
