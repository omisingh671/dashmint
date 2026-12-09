-- ============================================================
-- Dashmint Sample DB 1: D2C E-Commerce Store (sample_ecommerce_db)
-- Demonstrates: Standard FKs, Multi-hop joins (order_items -> orders -> customers),
-- Currency metrics, Date trends, Status & Channel dimensions.
-- Import in MySQL Workbench: File -> Open SQL Script -> Execute (Lightning Bolt)
-- ============================================================

CREATE DATABASE IF NOT EXISTS sample_ecommerce_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE sample_ecommerce_db;

DROP TABLE IF EXISTS payments;
DROP TABLE IF EXISTS order_items;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS products;
DROP TABLE IF EXISTS categories;
DROP TABLE IF EXISTS customers;

CREATE TABLE categories (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  slug VARCHAR(80) NOT NULL
);

CREATE TABLE products (
  id INT AUTO_INCREMENT PRIMARY KEY,
  category_id INT NOT NULL,
  name VARCHAR(140) NOT NULL,
  sku VARCHAR(40) NOT NULL,
  unit_price DECIMAL(10, 2) NOT NULL,
  stock_qty INT NOT NULL DEFAULT 0,
  status VARCHAR(30) NOT NULL DEFAULT 'ACTIVE',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_products_category FOREIGN KEY (category_id) REFERENCES categories(id)
);

CREATE TABLE customers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  full_name VARCHAR(120) NOT NULL,
  email VARCHAR(160) NOT NULL,
  city VARCHAR(80) NOT NULL,
  country VARCHAR(80) NOT NULL,
  segment VARCHAR(40) NOT NULL,
  signup_date DATE NOT NULL
);

CREATE TABLE orders (
  id INT AUTO_INCREMENT PRIMARY KEY,
  customer_id INT NOT NULL,
  order_number VARCHAR(40) NOT NULL,
  status VARCHAR(30) NOT NULL,
  channel VARCHAR(40) NOT NULL,
  subtotal_amount DECIMAL(12, 2) NOT NULL,
  discount_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  final_amount DECIMAL(12, 2) NOT NULL,
  ordered_at DATETIME NOT NULL,
  CONSTRAINT fk_orders_customer FOREIGN KEY (customer_id) REFERENCES customers(id)
);

CREATE TABLE order_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  order_id INT NOT NULL,
  product_id INT NOT NULL,
  quantity INT NOT NULL,
  unit_price DECIMAL(10, 2) NOT NULL,
  line_total DECIMAL(12, 2) NOT NULL,
  CONSTRAINT fk_items_order FOREIGN KEY (order_id) REFERENCES orders(id),
  CONSTRAINT fk_items_product FOREIGN KEY (product_id) REFERENCES products(id)
);

CREATE TABLE payments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  order_id INT NOT NULL,
  method VARCHAR(40) NOT NULL,
  payment_status VARCHAR(30) NOT NULL,
  paid_amount DECIMAL(12, 2) NOT NULL,
  paid_at DATETIME NOT NULL,
  CONSTRAINT fk_payments_order FOREIGN KEY (order_id) REFERENCES orders(id)
);

INSERT INTO categories (id, name, slug) VALUES
(1, 'Electronics', 'electronics'),
(2, 'Home & Living', 'home-living'),
(3, 'Apparel', 'apparel'),
(4, 'Fitness Gear', 'fitness-gear');

INSERT INTO products (id, category_id, name, sku, unit_price, stock_qty, status) VALUES
(1, 1, 'Noise-Canceling Headphones', 'EL-101', 199.00, 84, 'ACTIVE'),
(2, 1, 'Mechanical Keyboard Pro', 'EL-102', 149.00, 120, 'ACTIVE'),
(3, 1, '4K USB-C Hub Dock', 'EL-103', 89.00, 210, 'ACTIVE'),
(4, 2, 'Ergonomic Desk Lamp', 'HL-201', 75.00, 150, 'ACTIVE'),
(5, 2, 'Smart Espresso Maker', 'HL-202', 329.00, 35, 'ACTIVE'),
(6, 3, 'Merino Travel Hoodie', 'AP-301', 115.00, 95, 'ACTIVE'),
(7, 4, 'Adjustable Dumbbell Set', 'FG-401', 249.00, 42, 'ACTIVE'),
(8, 4, 'Cork Yoga Mat', 'FG-402', 58.00, 180, 'ACTIVE');

INSERT INTO customers (id, full_name, email, city, country, segment, signup_date) VALUES
(1, 'Aarav Mehta', 'aarav@example.com', 'Mumbai', 'India', 'VIP', '2026-05-12'),
(2, 'Sophia Chen', 'sophia@example.com', 'Singapore', 'Singapore', 'VIP', '2026-06-03'),
(3, 'Liam O''Connor', 'liam@example.com', 'Dublin', 'Ireland', 'Returning', '2026-06-19'),
(4, 'Maya Patel', 'maya@example.com', 'Bengaluru', 'India', 'VIP', '2026-07-04'),
(5, 'Noah Williams', 'noah@example.com', 'Austin', 'USA', 'Returning', '2026-07-22'),
(6, 'Elena Rossi', 'elena@example.com', 'Milan', 'Italy', 'New', '2026-08-14'),
(7, 'Kenji Sato', 'kenji@example.com', 'Tokyo', 'Japan', 'Returning', '2026-09-02'),
(8, 'Chloe Martin', 'chloe@example.com', 'Toronto', 'Canada', 'New', '2026-10-10');

INSERT INTO orders (id, customer_id, order_number, status, channel, subtotal_amount, discount_amount, final_amount, ordered_at) VALUES
(1, 1, 'ORD-2026-1001', 'DELIVERED', 'Web Store', 398.00, 20.00, 378.00, '2026-08-10 10:15:00'),
(2, 2, 'ORD-2026-1002', 'DELIVERED', 'Mobile App', 329.00, 0.00, 329.00, '2026-08-18 14:22:00'),
(3, 3, 'ORD-2026-1003', 'DELIVERED', 'Web Store', 238.00, 15.00, 223.00, '2026-08-29 18:40:00'),
(4, 4, 'ORD-2026-1004', 'DELIVERED', 'Marketplace', 448.00, 25.00, 423.00, '2026-09-05 09:30:00'),
(5, 5, 'ORD-2026-1005', 'DELIVERED', 'Web Store', 149.00, 0.00, 149.00, '2026-09-14 16:05:00'),
(6, 1, 'ORD-2026-1006', 'DELIVERED', 'Mobile App', 578.00, 40.00, 538.00, '2026-09-24 11:50:00'),
(7, 6, 'ORD-2026-1007', 'CANCELLED', 'Web Store', 115.00, 0.00, 115.00, '2026-10-03 13:12:00'),
(8, 2, 'ORD-2026-1008', 'DELIVERED', 'Web Store', 478.00, 30.00, 448.00, '2026-10-12 19:20:00'),
(9, 7, 'ORD-2026-1009', 'DELIVERED', 'Marketplace', 284.00, 10.00, 274.00, '2026-10-22 08:45:00'),
(10, 4, 'ORD-2026-1010', 'DELIVERED', 'Mobile App', 528.00, 35.00, 493.00, '2026-11-02 15:10:00'),
(11, 3, 'ORD-2026-1011', 'SHIPPED', 'Web Store', 307.00, 0.00, 307.00, '2026-11-12 12:30:00'),
(12, 8, 'ORD-2026-1012', 'DELIVERED', 'Mobile App', 249.00, 20.00, 229.00, '2026-11-19 17:05:00'),
(13, 5, 'ORD-2026-1013', 'DELIVERED', 'Web Store', 418.00, 25.00, 393.00, '2026-11-26 20:10:00'),
(14, 1, 'ORD-2026-1014', 'PROCESSING', 'Mobile App', 329.00, 0.00, 329.00, '2026-12-01 09:40:00'),
(15, 2, 'ORD-2026-1015', 'SHIPPED', 'Web Store', 348.00, 18.00, 330.00, '2026-12-04 14:55:00'),
(16, 4, 'ORD-2026-1016', 'DELIVERED', 'Web Store', 264.00, 0.00, 264.00, '2026-12-06 11:20:00'),
(17, 6, 'ORD-2026-1017', 'PROCESSING', 'Marketplace', 199.00, 10.00, 189.00, '2026-12-07 16:45:00'),
(18, 7, 'ORD-2026-1018', 'DELIVERED', 'Mobile App', 444.00, 30.00, 414.00, '2026-12-08 09:10:00');

INSERT INTO order_items (order_id, product_id, quantity, unit_price, line_total) VALUES
(1, 1, 2, 199.00, 398.00),
(2, 5, 1, 329.00, 329.00),
(3, 2, 1, 149.00, 149.00),
(3, 3, 1, 89.00, 89.00),
(4, 1, 1, 199.00, 199.00),
(4, 7, 1, 249.00, 249.00),
(5, 2, 1, 149.00, 149.00),
(6, 5, 1, 329.00, 329.00),
(6, 7, 1, 249.00, 249.00),
(7, 6, 1, 115.00, 115.00),
(8, 1, 1, 199.00, 199.00),
(8, 2, 1, 149.00, 149.00),
(8, 6, 1, 130.00, 130.00),
(9, 4, 2, 75.00, 150.00),
(9, 3, 1, 89.00, 89.00),
(9, 8, 1, 45.00, 45.00),
(10, 5, 1, 329.00, 329.00),
(10, 1, 1, 199.00, 199.00),
(11, 7, 1, 249.00, 249.00),
(11, 8, 1, 58.00, 58.00),
(12, 7, 1, 249.00, 249.00),
(13, 1, 1, 199.00, 199.00),
(13, 2, 1, 149.00, 149.00),
(13, 4, 1, 70.00, 70.00),
(14, 5, 1, 329.00, 329.00),
(15, 1, 1, 199.00, 199.00),
(15, 2, 1, 149.00, 149.00),
(16, 6, 1, 115.00, 115.00),
(16, 2, 1, 149.00, 149.00),
(17, 1, 1, 199.00, 199.00),
(18, 5, 1, 329.00, 329.00),
(18, 6, 1, 115.00, 115.00);

INSERT INTO payments (order_id, method, payment_status, paid_amount, paid_at) VALUES
(1, 'Card', 'SUCCESS', 378.00, '2026-08-10 10:16:00'),
(2, 'UPI', 'SUCCESS', 329.00, '2026-08-18 14:23:00'),
(3, 'Card', 'SUCCESS', 223.00, '2026-08-29 18:41:00'),
(4, 'Card', 'SUCCESS', 423.00, '2026-09-05 09:31:00'),
(5, 'PayPal', 'SUCCESS', 149.00, '2026-09-14 16:06:00'),
(6, 'UPI', 'SUCCESS', 538.00, '2026-09-24 11:51:00'),
(7, 'Card', 'REFUNDED', 115.00, '2026-10-03 13:15:00'),
(8, 'Card', 'SUCCESS', 448.00, '2026-10-12 19:21:00'),
(9, 'PayPal', 'SUCCESS', 274.00, '2026-10-22 08:46:00'),
(10, 'UPI', 'SUCCESS', 493.00, '2026-11-02 15:11:00'),
(11, 'Card', 'SUCCESS', 307.00, '2026-11-12 12:31:00'),
(12, 'UPI', 'SUCCESS', 229.00, '2026-11-19 17:06:00'),
(13, 'Card', 'SUCCESS', 393.00, '2026-11-26 20:11:00'),
(14, 'UPI', 'SUCCESS', 329.00, '2026-12-01 09:41:00'),
(15, 'Card', 'SUCCESS', 330.00, '2026-12-04 14:56:00'),
(16, 'PayPal', 'SUCCESS', 264.00, '2026-12-06 11:21:00'),
(17, 'Card', 'PENDING', 189.00, '2026-12-07 16:46:00'),
(18, 'UPI', 'SUCCESS', 414.00, '2026-12-08 09:11:00');
