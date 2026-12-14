-- Domain 3: Omnichannel Retail, Warehouse Inventory & Logistics ERP
-- Database: sample_omnichannel_retail

DROP DATABASE IF EXISTS sample_omnichannel_retail;
CREATE DATABASE sample_omnichannel_retail CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE sample_omnichannel_retail;

CREATE TABLE regions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(16) NOT NULL,
  name VARCHAR(80) NOT NULL
);

CREATE TABLE warehouses (
  id INT AUTO_INCREMENT PRIMARY KEY,
  region_id INT NOT NULL,
  code VARCHAR(20) NOT NULL,
  city VARCHAR(80) NOT NULL,
  warehouse_name VARCHAR(100) NOT NULL,
  FOREIGN KEY (region_id) REFERENCES regions(id)
);

CREATE TABLE stores (
  id INT AUTO_INCREMENT PRIMARY KEY,
  warehouse_id INT NOT NULL,
  store_code VARCHAR(20) NOT NULL,
  store_name VARCHAR(100) NOT NULL,
  store_type ENUM('FLAGSHIP', 'EXPRESS', 'ONLINE_HUB') NOT NULL,
  is_active TINYINT NOT NULL DEFAULT 1,
  FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
);

CREATE TABLE categories (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  department VARCHAR(60) NOT NULL
);

CREATE TABLE products (
  id INT AUTO_INCREMENT PRIMARY KEY,
  sku VARCHAR(40) NOT NULL,
  name VARCHAR(140) NOT NULL,
  category_id INT NOT NULL,
  list_price DECIMAL(10, 2) NOT NULL,
  unit_selling_price DECIMAL(10, 2) NOT NULL,
  unit_cost DECIMAL(10, 2) NOT NULL,
  is_disabled TINYINT NOT NULL DEFAULT 0,
  FOREIGN KEY (category_id) REFERENCES categories(id)
);

CREATE TABLE product_variants (
  id INT AUTO_INCREMENT PRIMARY KEY,
  product_id INT NOT NULL,
  variant_sku VARCHAR(50) NOT NULL,
  color VARCHAR(40) NOT NULL,
  size_label VARCHAR(20) NOT NULL,
  status ENUM('ACTIVE', 'INACTIVE') NOT NULL,
  is_deleted TINYINT NOT NULL DEFAULT 0,
  FOREIGN KEY (product_id) REFERENCES products(id)
);

CREATE TABLE promo_tags (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(60) NOT NULL,
  deleted_at DATETIME NULL
);

CREATE TABLE product_promo_map (
  id INT AUTO_INCREMENT PRIMARY KEY,
  product_id INT NOT NULL,
  tag_id INT NOT NULL,
  deleted_at DATETIME NULL,
  FOREIGN KEY (product_id) REFERENCES products(id),
  FOREIGN KEY (tag_id) REFERENCES promo_tags(id)
);

CREATE TABLE customers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  full_name VARCHAR(120) NOT NULL,
  segment ENUM('RETAIL', 'WHOLESALE', 'VIP') NOT NULL,
  loyalty_tier ENUM('BRONZE', 'SILVER', 'GOLD', 'PLATINUM') NOT NULL,
  city VARCHAR(80) NOT NULL,
  password_salt VARCHAR(64) NOT NULL,
  api_token VARCHAR(120) NOT NULL,
  joined_at DATE NOT NULL
);

CREATE TABLE orders (
  id INT AUTO_INCREMENT PRIMARY KEY,
  order_number VARCHAR(40) NOT NULL,
  customer_id INT NOT NULL,
  store_id INT NOT NULL,
  channel ENUM('WEB', 'APP', 'POS', 'MARKETPLACE') NOT NULL,
  order_status ENUM('CONFIRMED', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'RETURNED') NOT NULL,
  currency_code VARCHAR(3) NOT NULL DEFAULT 'USD',
  ordered_at DATETIME NOT NULL,
  FOREIGN KEY (customer_id) REFERENCES customers(id),
  FOREIGN KEY (store_id) REFERENCES stores(id)
);

CREATE TABLE order_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  order_id INT NOT NULL,
  product_id INT NOT NULL,
  variant_id INT NOT NULL,
  quantity INT NOT NULL,
  line_total DECIMAL(12, 2) NOT NULL,
  discount_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  FOREIGN KEY (order_id) REFERENCES orders(id),
  FOREIGN KEY (product_id) REFERENCES products(id),
  FOREIGN KEY (variant_id) REFERENCES product_variants(id)
);

CREATE TABLE shipments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  order_id INT NOT NULL,
  warehouse_id INT NOT NULL,
  carrier ENUM('FEDEX', 'DHL', 'UPS', 'BLUE_DART') NOT NULL,
  shipment_status ENUM('DISPATCHED', 'IN_TRANSIT', 'DELIVERED', 'FAILED') NOT NULL,
  shipping_cost DECIMAL(10, 2) NOT NULL,
  shipped_at DATETIME NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id),
  FOREIGN KEY (warehouse_id) REFERENCES warehouses(id)
);

CREATE TABLE returns_rma (
  id INT AUTO_INCREMENT PRIMARY KEY,
  order_id INT NOT NULL,
  order_item_id INT NOT NULL,
  reason ENUM('DEFECTIVE', 'WRONG_SIZE', 'LATE_DELIVERY', 'CHANGED_MIND') NOT NULL,
  refund_amount DECIMAL(12, 2) NOT NULL,
  rma_status ENUM('APPROVED', 'PENDING', 'REJECTED') NOT NULL,
  requested_at DATETIME NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id),
  FOREIGN KEY (order_item_id) REFERENCES order_items(id)
);

CREATE TABLE warehouse_daily_stock (
  id INT AUTO_INCREMENT PRIMARY KEY,
  warehouse_id INT NOT NULL,
  product_id INT NOT NULL,
  snapshot_date DATE NOT NULL,
  on_hand_qty INT NOT NULL,
  stock_value DECIMAL(12, 2) NOT NULL,
  FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
  FOREIGN KEY (product_id) REFERENCES products(id)
);

CREATE TABLE inventory_sync_jobs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  job_status VARCHAR(30) NOT NULL,
  rows_synced INT NOT NULL,
  ran_at DATETIME NOT NULL
);

CREATE TABLE erp_sessions (
  id VARCHAR(64) PRIMARY KEY,
  user_id INT NOT NULL,
  expires_at DATETIME NOT NULL
);

INSERT INTO regions (id, code, name) VALUES
  (1, 'NA', 'North America'),
  (2, 'EU', 'Europe'),
  (3, 'APAC', 'Asia Pacific');

INSERT INTO warehouses (id, region_id, code, city, warehouse_name) VALUES
  (1, 1, 'WH-NYC', 'New York', 'East Coast Fulfillment Center'),
  (2, 1, 'WH-SFO', 'San Francisco', 'West Coast Hub'),
  (3, 2, 'WH-BER', 'Berlin', 'Central Europe Depot'),
  (4, 3, 'WH-BLR', 'Bengaluru', 'South Asia Hub');

INSERT INTO stores (id, warehouse_id, store_code, store_name, store_type, is_active) VALUES
  (1, 1, 'ST-SOHO', 'SoHo Flagship NYC', 'FLAGSHIP', 1),
  (2, 2, 'ST-SFWEB', 'US West Web Store', 'ONLINE_HUB', 1),
  (3, 3, 'ST-MITTE', 'Berlin Mitte Express', 'EXPRESS', 1),
  (4, 4, 'ST-BLR01', 'Indiranagar Flagship', 'FLAGSHIP', 1);

INSERT INTO categories (id, name, department) VALUES
  (1, 'Running Shoes', 'Footwear'),
  (2, 'Smart Watches', 'Wearables'),
  (3, 'Travel Backpacks', 'Accessories');

INSERT INTO products (id, sku, name, category_id, list_price, unit_selling_price, unit_cost, is_disabled) VALUES
  (1, 'SKU-RUN-01', 'AeroStride Pro Runner', 1, 180.00, 150.00, 65.00, 0),
  (2, 'SKU-WTC-02', 'PulseSync GPS Watch', 2, 320.00, 280.00, 120.00, 0),
  (3, 'SKU-BAG-03', 'Nomad 30L Pack', 3, 140.00, 115.00, 42.00, 0),
  (4, 'SKU-GHOST-04', 'Unstocked Prototype Shoe', 1, 200.00, 180.00, 80.00, 0),
  (5, 'SKU-OLD-05', 'Discontinued Gen1 Watch', 2, 199.00, 99.00, 70.00, 1);

INSERT INTO product_variants (id, product_id, variant_sku, color, size_label, status, is_deleted) VALUES
  (1, 1, 'SKU-RUN-01-BLK-10', 'Obsidian', 'US-10', 'ACTIVE', 0),
  (2, 1, 'SKU-RUN-01-BLU-9', 'Cobalt', 'US-9', 'ACTIVE', 0),
  (3, 2, 'SKU-WTC-02-TIT', 'Titanium', '44mm', 'ACTIVE', 0),
  (4, 3, 'SKU-BAG-03-OLV', 'Olive', '30L', 'ACTIVE', 0),
  (5, 4, 'SKU-GHOST-04-RED', 'Crimson', 'US-10', 'INACTIVE', 0),
  (6, 5, 'SKU-OLD-05-SLV', 'Silver', '40mm', 'ACTIVE', 1);

INSERT INTO promo_tags (id, name, deleted_at) VALUES
  (1, 'BOGO', NULL),
  (2, 'BF', NULL),
  (3, 'OLD_SUMMER', '2026-08-01 00:00:00');

INSERT INTO product_promo_map (id, product_id, tag_id, deleted_at) VALUES
  (1, 1, 1, NULL),
  (2, 2, 2, NULL),
  (3, 3, 1, NULL),
  (4, 5, 3, '2026-08-01 00:00:00');

INSERT INTO customers (id, full_name, segment, loyalty_tier, city, password_salt, api_token, joined_at) VALUES
  (1, 'Jordan Ellis', 'VIP', 'PLATINUM', 'New York', 'salt_1', 'tok_vip_1', '2025-10-01'),
  (2, 'Hannah Meyer', 'RETAIL', 'GOLD', 'Berlin', 'salt_2', 'tok_ret_2', '2026-01-15'),
  (3, 'Vikram Nair', 'WHOLESALE', 'GOLD', 'Bengaluru', 'salt_3', 'tok_whs_3', '2026-03-20'),
  (4, 'Chloe Park', 'RETAIL', 'SILVER', 'San Francisco', 'salt_4', 'tok_ret_4', '2026-05-11');

INSERT INTO orders (id, order_number, customer_id, store_id, channel, order_status, currency_code, ordered_at) VALUES
  (1, 'ORD-9001', 1, 1, 'POS', 'DELIVERED', 'USD', '2026-10-02 14:20:00'),
  (2, 'ORD-9002', 2, 3, 'WEB', 'DELIVERED', 'USD', '2026-10-08 11:05:00'),
  (3, 'ORD-9003', 3, 4, 'APP', 'SHIPPED', 'USD', '2026-10-15 16:40:00'),
  (4, 'ORD-9004', 4, 2, 'MARKETPLACE', 'RETURNED', 'USD', '2026-10-19 09:30:00'),
  (5, 'ORD-9005', 1, 1, 'WEB', 'CANCELLED', 'USD', '2026-10-22 18:10:00'),
  (6, 'ORD-9006', 2, 3, 'POS', 'DELIVERED', 'USD', '2026-11-01 12:00:00');

INSERT INTO order_items (id, order_id, product_id, variant_id, quantity, line_total, discount_amount) VALUES
  (1, 1, 1, 1, 2, 300.00, 20.00),
  (2, 1, 2, 3, 1, 280.00, 0.00),
  (3, 2, 2, 3, 2, 560.00, 40.00),
  (4, 3, 3, 4, 5, 575.00, 25.00),
  (5, 4, 1, 2, 1, 150.00, 0.00),
  (6, 5, 5, 6, 1, 99.00, 0.00),
  (7, 6, 1, 1, 3, 450.00, 30.00);

INSERT INTO shipments (id, order_id, warehouse_id, carrier, shipment_status, shipping_cost, shipped_at) VALUES
  (1, 1, 1, 'FEDEX', 'DELIVERED', 14.50, '2026-10-02 18:00:00'),
  (2, 1, 2, 'UPS', 'DELIVERED', 18.00, '2026-10-03 09:00:00'),
  (3, 2, 3, 'DHL', 'DELIVERED', 16.00, '2026-10-09 08:30:00'),
  (4, 3, 4, 'BLUE_DART', 'IN_TRANSIT', 12.00, '2026-10-16 10:00:00'),
  (5, 4, 2, 'UPS', 'DELIVERED', 11.00, '2026-10-19 15:00:00'),
  (6, 6, 3, 'DHL', 'DELIVERED', 15.00, '2026-11-01 17:00:00');

INSERT INTO returns_rma (id, order_id, order_item_id, reason, refund_amount, rma_status, requested_at) VALUES
  (1, 4, 5, 'WRONG_SIZE', 150.00, 'APPROVED', '2026-10-23 11:00:00');

INSERT INTO warehouse_daily_stock (id, warehouse_id, product_id, snapshot_date, on_hand_qty, stock_value) VALUES
  (1, 1, 1, '2026-11-01', 120, 7800.00),
  (2, 1, 1, '2026-11-02', 117, 7605.00),
  (3, 2, 2, '2026-11-01', 45, 5400.00),
  (4, 2, 2, '2026-11-02', 44, 5280.00),
  (5, 4, 3, '2026-11-02', 80, 3360.00);

INSERT INTO inventory_sync_jobs (id, job_status, rows_synced, ran_at) VALUES
  (1, 'COMPLETED', 412, '2026-11-02 04:00:00');

INSERT INTO erp_sessions (id, user_id, expires_at) VALUES
  ('sess-erp-1', 1, '2026-12-31 23:59:59');
