-- Disposable MySQL 8 fixture. Use a fresh private instance and a read-only application account.
CREATE DATABASE dashmint_audit_customer CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
USE dashmint_audit_customer;

CREATE TABLE customers (
  id INT PRIMARY KEY,
  full_name VARCHAR(50) NOT NULL,
  region VARCHAR(20) NOT NULL
);
INSERT INTO customers VALUES (1, 'Alex River', 'North'), (2, 'Alex River', 'South'), (3, 'Taylor Lake', 'East');

CREATE TABLE sales_orders (
  id INT PRIMARY KEY,
  customer_id INT NULL,
  external_ref VARCHAR(24) NULL,
  status VARCHAR(20) NOT NULL,
  ordered_at DATETIME(6) NULL,
  total_amount DECIMAL(15,2) NULL,
  FOREIGN KEY (customer_id) REFERENCES customers(id),
  KEY (ordered_at, status)
);
INSERT INTO sales_orders VALUES
  (101, 1, 'SO-101', 'PAID', '2026-10-31 23:59:59.999999', 100.01),
  (102, 1, 'SO-102', 'PAID', '2026-11-01 00:00:00.000000', 50.02),
  (103, 2, 'SO-103', 'REFUNDED', '2026-11-01 23:59:59.999999', 40.03),
  (104, 2, 'SO-104', 'PENDING', '2026-11-02 00:00:00.000000', 10.04),
  (105, NULL, 'SO-105', 'PAID', NULL, 0.00),
  (106, 2, 'SO-102', 'PAID', '2026-11-01 12:00:00.000000', 100.01),
  (107, 3, NULL, 'UNMAPPED_STATUS', NULL, NULL);

CREATE TABLE sales_order_lines (
  id INT PRIMARY KEY,
  order_id INT NOT NULL,
  sku VARCHAR(20) NOT NULL,
  quantity INT NOT NULL,
  unit_price DECIMAL(12,2) NOT NULL,
  line_amount DECIMAL(12,2) NOT NULL,
  FOREIGN KEY (order_id) REFERENCES sales_orders(id)
);
INSERT INTO sales_order_lines VALUES
  (1, 101, 'SKU-A', 2, 20.00, 40.00),
  (2, 101, 'SKU-B', 3, 20.00, 60.00),
  (3, 102, 'SKU-A', 1, 50.02, 50.02),
  (4, 103, 'SKU-C', 1, 40.03, 40.03),
  (5, 106, 'SKU-A', 2, 50.00, 100.00);

CREATE TABLE financial_entries (
  id BIGINT UNSIGNED PRIMARY KEY,
  currency_code CHAR(3) NOT NULL,
  state VARCHAR(16) NOT NULL,
  amount DECIMAL(26,4) NOT NULL,
  occurred_at TIMESTAMP(6) NOT NULL
);
SET time_zone = '+00:00';
INSERT INTO financial_entries VALUES
  (9007199254740992, 'USD', 'POSTED', 9007199254740992.0100, '2026-11-01 05:59:59.999999'),
  (9007199254740993, 'USD', 'POSTED', 0.0200, '2026-11-01 06:00:00.000000'),
  (9007199254740994, 'USD', 'VOID', -0.0100, '2026-11-01 06:00:00.000001'),
  (9007199254740995, 'INR', 'POSTED', 8210.0000, '2026-11-01 07:00:00.000000');

CREATE TABLE inventory_snapshots (
  id INT PRIMARY KEY,
  sku VARCHAR(20) NOT NULL,
  warehouse VARCHAR(20) NOT NULL,
  snapshot_date DATE NOT NULL,
  units_on_hand INT NULL,
  UNIQUE KEY (sku, warehouse, snapshot_date)
);
INSERT INTO inventory_snapshots VALUES
  (1, 'SKU-A', 'North', '2026-10-31', 100), (2, 'SKU-A', 'North', '2026-11-01', 90),
  (3, 'SKU-A', 'South', '2026-10-31', 30), (4, 'SKU-A', 'South', '2026-11-01', 40),
  (5, 'SKU-B', 'South', '2026-11-01', NULL);

CREATE TABLE payroll_snapshots (
  id INT PRIMARY KEY,
  staff_code VARCHAR(12) NOT NULL,
  department VARCHAR(24) NOT NULL,
  pay_month DATE NOT NULL,
  gross_pay DECIMAL(12,2) NULL,
  employment_state VARCHAR(20) NOT NULL
);
INSERT INTO payroll_snapshots VALUES
  (1, 'E-001', 'Operations', '2026-10-01', 1000.00, 'ACTIVE'),
  (2, 'E-001', 'Operations', '2026-11-01', 1200.00, 'ACTIVE'),
  (3, 'E-002', 'Sales', '2026-11-01', 2000.00, 'ACTIVE'),
  (4, 'E-003', 'Operations', '2026-11-01', NULL, 'LEAVE');

CREATE TABLE campaign_daily (
  id INT PRIMARY KEY,
  channel VARCHAR(20) NOT NULL,
  activity_date DATE NOT NULL,
  clicks INT NOT NULL,
  leads INT NOT NULL,
  spend DECIMAL(10,2) NOT NULL
);
INSERT INTO campaign_daily VALUES
  (1, 'Search', '2026-11-01', 10, 3, 4.50), (2, 'Search', '2026-11-02', 100, 20, 60.50),
  (3, 'Referral', '2026-11-01', 0, 0, 0), (4, 'Email', '2026-11-01', 40, 2, 5.00);

CREATE TABLE shipment_events (
  id INT PRIMARY KEY,
  carrier VARCHAR(20) NOT NULL,
  warehouse VARCHAR(20) NOT NULL,
  delivered_at DATETIME NULL,
  delivery_minutes INT NULL,
  on_time TINYINT NULL,
  operator_note VARCHAR(60) NULL
);
INSERT INTO shipment_events VALUES
  (1, 'Swift', 'North', '2026-11-01 10:00:00', 45, 1, 'Receiving, dock 2'),
  (2, 'Swift', 'North', '2026-11-01 12:00:00', 75, 0, 'Customer said "later"'),
  (3, 'Road', 'South', '2026-11-02 13:00:00', 30, 1, CONCAT('Two', CHAR(10), 'lines')),
  (4, 'Road', 'South', NULL, NULL, NULL, NULL);
