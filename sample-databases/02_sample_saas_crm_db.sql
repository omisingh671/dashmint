-- ============================================================
-- Dashmint Sample DB 2: B2B SaaS & CRM Pipeline (sample_saas_crm_db)
-- Demonstrates: Deliberately omits physical FOREIGN KEY constraints on deals.account_id,
-- deals.rep_id, and invoices.account_id so Dashmint's 3-signal Relation Discovery finds them!
-- Import in MySQL Workbench: File -> Open SQL Script -> Execute (Lightning Bolt)
-- ============================================================

CREATE DATABASE IF NOT EXISTS sample_saas_crm_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE sample_saas_crm_db;

DROP TABLE IF EXISTS support_tickets;
DROP TABLE IF EXISTS invoices;
DROP TABLE IF EXISTS deals;
DROP TABLE IF EXISTS sales_reps;
DROP TABLE IF EXISTS accounts;

CREATE TABLE accounts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  industry VARCHAR(60) NOT NULL,
  plan_tier VARCHAR(40) NOT NULL,
  region VARCHAR(50) NOT NULL,
  mrr_amount DECIMAL(10, 2) NOT NULL,
  status VARCHAR(30) NOT NULL,
  created_at DATE NOT NULL
);

CREATE TABLE sales_reps (
  id INT AUTO_INCREMENT PRIMARY KEY,
  full_name VARCHAR(100) NOT NULL,
  email VARCHAR(140) NOT NULL,
  region VARCHAR(50) NOT NULL,
  quota_amount DECIMAL(12, 2) NOT NULL
);

-- Deliberately NO FOREIGN KEY constraints here to showcase Dashmint Relation Discovery
CREATE TABLE deals (
  id INT AUTO_INCREMENT PRIMARY KEY,
  account_id INT NOT NULL,
  rep_id INT NOT NULL,
  title VARCHAR(140) NOT NULL,
  stage VARCHAR(40) NOT NULL,
  deal_amount DECIMAL(12, 2) NOT NULL,
  probability_percent INT NOT NULL,
  closed_date DATE NOT NULL
);

CREATE TABLE invoices (
  id INT AUTO_INCREMENT PRIMARY KEY,
  account_id INT NOT NULL,
  invoice_number VARCHAR(40) NOT NULL,
  status VARCHAR(30) NOT NULL,
  total_amount DECIMAL(12, 2) NOT NULL,
  issued_at DATE NOT NULL
);

CREATE TABLE support_tickets (
  id INT AUTO_INCREMENT PRIMARY KEY,
  account_id INT NOT NULL,
  priority VARCHAR(25) NOT NULL,
  status VARCHAR(30) NOT NULL,
  category VARCHAR(50) NOT NULL,
  resolution_hours DECIMAL(6, 1) NOT NULL,
  opened_at DATETIME NOT NULL
);

INSERT INTO accounts (id, name, industry, plan_tier, region, mrr_amount, status, created_at) VALUES
(1, 'Acme FinTech', 'FinTech', 'Enterprise', 'North America', 4500.00, 'ACTIVE', '2026-04-10'),
(2, 'Nova Health Systems', 'Healthcare', 'Growth', 'Europe', 1800.00, 'ACTIVE', '2026-05-15'),
(3, 'Veloce Logistics', 'Logistics', 'Enterprise', 'APAC', 5200.00, 'ACTIVE', '2026-06-01'),
(4, 'PixelCraft Media', 'Media', 'Starter', 'North America', 490.00, 'ACTIVE', '2026-07-12'),
(5, 'Zenith Retail Group', 'Retail', 'Growth', 'Europe', 2200.00, 'AT_RISK', '2026-08-03'),
(6, 'Kinetix Robotics', 'Manufacturing', 'Enterprise', 'APAC', 6100.00, 'ACTIVE', '2026-09-18'),
(7, 'BrightLearn Labs', 'EdTech', 'Starter', 'India', 390.00, 'CHURNED', '2026-06-22'),
(8, 'Orbit Cloud Corp', 'SaaS', 'Enterprise', 'North America', 4800.00, 'ACTIVE', '2026-10-05');

INSERT INTO sales_reps (id, full_name, email, region, quota_amount) VALUES
(1, 'Ananya Sharma', 'ananya@dashmintcrm.io', 'APAC', 80000.00),
(2, 'Marcus Vance', 'marcus@dashmintcrm.io', 'North America', 120000.00),
(3, 'Elena Koster', 'elena@dashmintcrm.io', 'Europe', 95000.00),
(4, 'Devon Brooks', 'devon@dashmintcrm.io', 'North America', 90000.00);

INSERT INTO deals (account_id, rep_id, title, stage, deal_amount, probability_percent, closed_date) VALUES
(1, 2, 'Acme Multi-Region Expansion', 'CLOSED_WON', 54000.00, 100, '2026-08-19'),
(2, 3, 'Nova Compliance Add-on', 'CLOSED_WON', 21600.00, 100, '2026-08-27'),
(3, 1, 'Veloce Fleet BI Rollout', 'CLOSED_WON', 62400.00, 100, '2026-09-11'),
(4, 4, 'PixelCraft Annual Upgrade', 'CLOSED_LOST', 12000.00, 0, '2026-09-22'),
(5, 3, 'Zenith Renewal Package', 'NEGOTIATION', 26400.00, 75, '2026-10-08'),
(6, 1, 'Kinetix Enterprise Suite', 'CLOSED_WON', 73200.00, 100, '2026-10-21'),
(8, 2, 'Orbit Global License', 'CLOSED_WON', 57600.00, 100, '2026-11-06'),
(1, 4, 'Acme Analytics Seat Pack', 'PROPOSAL', 18000.00, 60, '2026-11-18'),
(3, 1, 'Veloce Warehouse Add-on', 'CLOSED_WON', 28000.00, 100, '2026-11-28'),
(2, 3, 'Nova EU Portal Seats', 'DISCOVERY', 14500.00, 35, '2026-12-03'),
(6, 1, 'Kinetix Japan Subsidiary', 'NEGOTIATION', 39000.00, 80, '2026-12-06'),
(8, 2, 'Orbit Security Tier Upgrade', 'CLOSED_WON', 24000.00, 100, '2026-12-07');

INSERT INTO invoices (account_id, invoice_number, status, total_amount, issued_at) VALUES
(1, 'INV-8801', 'PAID', 4500.00, '2026-09-01'),
(2, 'INV-8802', 'PAID', 1800.00, '2026-09-01'),
(3, 'INV-8803', 'PAID', 5200.00, '2026-09-01'),
(5, 'INV-8804', 'OVERDUE', 2200.00, '2026-09-01'),
(1, 'INV-8901', 'PAID', 4500.00, '2026-10-01'),
(2, 'INV-8902', 'PAID', 1800.00, '2026-10-01'),
(3, 'INV-8903', 'PAID', 5200.00, '2026-10-01'),
(6, 'INV-8904', 'PAID', 6100.00, '2026-10-01'),
(1, 'INV-9001', 'PAID', 4500.00, '2026-11-01'),
(3, 'INV-9002', 'PAID', 5200.00, '2026-11-01'),
(6, 'INV-9003', 'PAID', 6100.00, '2026-11-01'),
(8, 'INV-9004', 'PAID', 4800.00, '2026-11-01'),
(1, 'INV-9101', 'PAID', 4500.00, '2026-12-01'),
(6, 'INV-9102', 'PENDING', 6100.00, '2026-12-01'),
(8, 'INV-9103', 'PAID', 4800.00, '2026-12-01');

INSERT INTO support_tickets (account_id, priority, status, category, resolution_hours, opened_at) VALUES
(1, 'High', 'RESOLVED', 'SSO Auth', 3.5, '2026-09-14 09:00:00'),
(5, 'Urgent', 'OPEN', 'Billing', 18.0, '2026-10-12 11:30:00'),
(3, 'Medium', 'RESOLVED', 'API Rate Limit', 5.2, '2026-10-29 14:15:00'),
(2, 'Low', 'RESOLVED', 'Onboarding', 2.0, '2026-11-09 10:00:00'),
(6, 'High', 'RESOLVED', 'Data Export', 4.1, '2026-11-24 16:40:00'),
(8, 'Medium', 'IN_PROGRESS', 'Dashboard Embed', 6.5, '2026-12-05 13:20:00');
