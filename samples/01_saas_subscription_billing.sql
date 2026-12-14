-- Domain 1: B2B SaaS Subscription, Metering & Multi-Currency Billing
-- Database: sample_saas_billing

DROP DATABASE IF EXISTS sample_saas_billing;
CREATE DATABASE sample_saas_billing CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE sample_saas_billing;

CREATE TABLE organizations (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  industry VARCHAR(60) NOT NULL,
  account_tier ENUM('STARTUP', 'GROWTH', 'ENTERPRISE') NOT NULL,
  country_code VARCHAR(10) NOT NULL,
  api_secret VARCHAR(120) NOT NULL,
  webhook_token VARCHAR(120) NOT NULL,
  is_deleted TINYINT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL
);

CREATE TABLE users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  org_id INT NOT NULL,
  full_name VARCHAR(120) NOT NULL,
  email VARCHAR(140) NOT NULL,
  role ENUM('OWNER', 'ADMIN', 'ANALYST', 'VIEWER') NOT NULL,
  password_hash VARCHAR(200) NOT NULL,
  otp_code VARCHAR(16) NULL,
  is_active TINYINT NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL,
  FOREIGN KEY (org_id) REFERENCES organizations(id)
);

CREATE TABLE plans (
  id INT AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(40) NOT NULL,
  name VARCHAR(80) NOT NULL,
  billing_cycle ENUM('MONTHLY', 'ANNUAL') NOT NULL,
  list_price DECIMAL(12, 2) NOT NULL,
  final_price DECIMAL(12, 2) NOT NULL,
  currency_code VARCHAR(3) NOT NULL,
  is_active TINYINT NOT NULL DEFAULT 1
);

CREATE TABLE plan_features (
  id INT AUTO_INCREMENT PRIMARY KEY,
  feature_key VARCHAR(60) NOT NULL,
  display_name VARCHAR(100) NOT NULL,
  status ENUM('ACTIVE', 'DEPRECATED') NOT NULL DEFAULT 'ACTIVE',
  is_deleted TINYINT NOT NULL DEFAULT 0
);

CREATE TABLE plan_feature_map (
  id INT AUTO_INCREMENT PRIMARY KEY,
  plan_id INT NOT NULL,
  feature_id INT NOT NULL,
  quota_limit INT NULL,
  deleted_at DATETIME NULL,
  FOREIGN KEY (plan_id) REFERENCES plans(id),
  FOREIGN KEY (feature_id) REFERENCES plan_features(id)
);

CREATE TABLE subscriptions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  org_id INT NOT NULL,
  plan_id INT NOT NULL,
  status ENUM('ACTIVE', 'TRIALING', 'PAST_DUE', 'CANCELLED') NOT NULL,
  seat_count INT NOT NULL,
  mrr_amount DECIMAL(12, 2) NOT NULL,
  currency_code VARCHAR(3) NOT NULL,
  started_at DATETIME NOT NULL,
  cancelled_at DATETIME NULL,
  FOREIGN KEY (org_id) REFERENCES organizations(id),
  FOREIGN KEY (plan_id) REFERENCES plans(id)
);

CREATE TABLE invoices (
  id INT AUTO_INCREMENT PRIMARY KEY,
  subscription_id INT NOT NULL,
  org_id INT NOT NULL,
  invoice_number VARCHAR(40) NOT NULL,
  status ENUM('PAID', 'OPEN', 'VOID') NOT NULL,
  gross_amount DECIMAL(12, 2) NOT NULL,
  discount_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  refund_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  currency_code VARCHAR(3) NOT NULL,
  issued_at DATETIME NOT NULL,
  paid_at DATETIME NULL,
  FOREIGN KEY (subscription_id) REFERENCES subscriptions(id),
  FOREIGN KEY (org_id) REFERENCES organizations(id)
);

CREATE TABLE invoice_payments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  invoice_id INT NOT NULL,
  payment_method ENUM('CARD', 'WIRE', 'ACH', 'UPI') NOT NULL,
  payment_status ENUM('SUCCEEDED', 'FAILED', 'REFUNDED') NOT NULL,
  paid_amount DECIMAL(12, 2) NOT NULL,
  currency_code VARCHAR(3) NOT NULL,
  processed_at DATETIME NOT NULL,
  FOREIGN KEY (invoice_id) REFERENCES invoices(id)
);

CREATE TABLE usage_events (
  id INT AUTO_INCREMENT PRIMARY KEY,
  org_id INT NOT NULL,
  metric_type ENUM('API_CALLS', 'STORAGE_GB', 'REPORT_RUNS', 'EXPORTS') NOT NULL,
  units_consumed DECIMAL(14, 2) NOT NULL,
  event_date DATE NOT NULL,
  FOREIGN KEY (org_id) REFERENCES organizations(id)
);

CREATE TABLE daily_seat_snapshots (
  id INT AUTO_INCREMENT PRIMARY KEY,
  org_id INT NOT NULL,
  snapshot_date DATE NOT NULL,
  active_seats INT NOT NULL,
  provisioned_seats INT NOT NULL,
  FOREIGN KEY (org_id) REFERENCES organizations(id)
);

CREATE TABLE support_tickets (
  id INT AUTO_INCREMENT PRIMARY KEY,
  org_id INT NOT NULL,
  priority ENUM('LOW', 'MEDIUM', 'HIGH', 'CRITICAL') NOT NULL,
  ticket_status ENUM('OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED') NOT NULL,
  sla_breached TINYINT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL,
  resolved_at DATETIME NULL,
  FOREIGN KEY (org_id) REFERENCES organizations(id)
);

CREATE TABLE webhook_delivery_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  org_id INT NOT NULL,
  event_name VARCHAR(80) NOT NULL,
  http_status INT NOT NULL,
  payload_hash VARCHAR(64) NOT NULL,
  created_at DATETIME NOT NULL
);

CREATE TABLE _prisma_migrations (
  id VARCHAR(36) PRIMARY KEY,
  migration_name VARCHAR(255) NOT NULL,
  finished_at DATETIME NULL
);

INSERT INTO organizations (id, name, industry, account_tier, country_code, api_secret, webhook_token, is_deleted, created_at) VALUES
  (1, 'Apex Cloud Corp', 'FinTech', 'ENTERPRISE', 'US', 'sec_apex_991', 'wh_apex_111', 0, '2026-01-10 09:00:00'),
  (2, 'BharatPay Tech', 'Payments', 'ENTERPRISE', 'IN', 'sec_bharat_882', 'wh_bharat_222', 0, '2026-02-05 11:30:00'),
  (3, 'EuroLogistics GmbH', 'Supply Chain', 'GROWTH', 'DE', 'sec_euro_773', 'wh_euro_333', 0, '2026-03-14 14:15:00'),
  (4, 'NovaEd Labs', 'EdTech', 'GROWTH', 'IN', 'sec_nova_664', 'wh_nova_444', 0, '2026-04-02 10:00:00'),
  (5, 'QuickSpark Studio', 'Media', 'STARTUP', 'US', 'sec_quick_555', 'wh_quick_555', 0, '2026-06-18 16:45:00'),
  (6, 'Dormant Sandbox Org', 'Internal', 'STARTUP', 'US', 'sec_old_000', 'wh_old_000', 1, '2025-11-01 08:00:00');

INSERT INTO users (id, org_id, full_name, email, role, password_hash, otp_code, is_active, created_at) VALUES
  (1, 1, 'Elena Vance', 'elena@apexcloud.io', 'OWNER', '$2b$10$hash1', NULL, 1, '2026-01-10 09:05:00'),
  (2, 1, 'Marcus Cole', 'marcus@apexcloud.io', 'ANALYST', '$2b$10$hash2', '482910', 1, '2026-01-15 12:00:00'),
  (3, 2, 'Rohan Verma', 'rohan@bharatpay.in', 'OWNER', '$2b$10$hash3', NULL, 1, '2026-02-05 11:40:00'),
  (4, 3, 'Lukas Weber', 'lukas@eurolog.de', 'ADMIN', '$2b$10$hash4', NULL, 1, '2026-03-14 14:20:00'),
  (5, 4, 'Ananya Rao', 'ananya@novaed.in', 'OWNER', '$2b$10$hash5', NULL, 1, '2026-04-02 10:10:00'),
  (6, 5, 'Tyler Brooks', 'tyler@quickspark.co', 'VIEWER', '$2b$10$hash6', '119022', 1, '2026-06-18 16:50:00');

INSERT INTO plans (id, code, name, billing_cycle, list_price, final_price, currency_code, is_active) VALUES
  (1, 'ENT_US_YR', 'Enterprise Annual USD', 'ANNUAL', 3000.00, 2400.00, 'USD', 1),
  (2, 'ENT_IN_MO', 'Enterprise Monthly INR', 'MONTHLY', 180000.00, 150000.00, 'INR', 1),
  (3, 'GRW_EU_MO', 'Growth Monthly EUR', 'MONTHLY', 650.00, 550.00, 'EUR', 1),
  (4, 'GRW_IN_YR', 'Growth Annual INR', 'ANNUAL', 55000.00, 48000.00, 'INR', 1),
  (5, 'STR_US_MO', 'Starter Monthly USD', 'MONTHLY', 199.00, 149.00, 'USD', 1),
  (6, 'LEGACY_V1', 'Legacy V1 Plan', 'MONTHLY', 99.00, 99.00, 'USD', 0);

INSERT INTO plan_features (id, feature_key, display_name, status, is_deleted) VALUES
  (1, 'SSO_SAML', 'SAML Single Sign-On', 'ACTIVE', 0),
  (2, 'CUSTOM_SQL', 'Custom SQL Studio', 'ACTIVE', 0),
  (3, 'DEDICATED_POOL', 'Dedicated DB Pools', 'ACTIVE', 0),
  (4, 'LEGACY_FLASH', 'Old Flash Exports', 'DEPRECATED', 1);

INSERT INTO plan_feature_map (id, plan_id, feature_id, quota_limit, deleted_at) VALUES
  (1, 1, 1, NULL, NULL),
  (2, 1, 2, 100, NULL),
  (3, 2, 1, NULL, NULL),
  (4, 3, 2, 25, NULL),
  (5, 6, 4, 5, '2026-01-01 00:00:00');

INSERT INTO subscriptions (id, org_id, plan_id, status, seat_count, mrr_amount, currency_code, started_at, cancelled_at) VALUES
  (1, 1, 1, 'ACTIVE', 120, 2400.00, 'USD', '2026-01-10 09:30:00', NULL),
  (2, 2, 2, 'ACTIVE', 95, 150000.00, 'INR', '2026-02-05 12:00:00', NULL),
  (3, 3, 3, 'ACTIVE', 35, 550.00, 'EUR', '2026-03-14 14:40:00', NULL),
  (4, 4, 4, 'PAST_DUE', 28, 48000.00, 'INR', '2026-04-02 10:30:00', NULL),
  (5, 5, 5, 'TRIALING', 8, 149.00, 'USD', '2026-06-18 17:00:00', NULL),
  (6, 6, 6, 'CANCELLED', 3, 99.00, 'USD', '2025-11-01 08:30:00', '2026-02-01 00:00:00');

INSERT INTO invoices (id, subscription_id, org_id, invoice_number, status, gross_amount, discount_amount, refund_amount, currency_code, issued_at, paid_at) VALUES
  (1, 1, 1, 'INV-2026-0001', 'PAID', 2400.00, 100.00, 0.00, 'USD', '2026-09-01 00:00:00', '2026-09-02 10:15:00'),
  (2, 1, 1, 'INV-2026-0002', 'PAID', 2400.00, 0.00, 200.00, 'USD', '2026-10-01 00:00:00', '2026-10-02 09:00:00'),
  (3, 2, 2, 'INV-2026-0003', 'PAID', 150000.00, 5000.00, 0.00, 'INR', '2026-09-05 00:00:00', '2026-09-06 11:00:00'),
  (4, 2, 2, 'INV-2026-0004', 'PAID', 150000.00, 0.00, 10000.00, 'INR', '2026-10-05 00:00:00', '2026-10-06 14:20:00'),
  (5, 3, 3, 'INV-2026-0005', 'PAID', 550.00, 0.00, 0.00, 'EUR', '2026-10-14 00:00:00', '2026-10-15 08:45:00'),
  (6, 4, 4, 'INV-2026-0006', 'OPEN', 48000.00, 2000.00, 0.00, 'INR', '2026-11-02 00:00:00', NULL),
  (7, 1, 1, 'INV-2026-VOID', 'VOID', 9999.00, 0.00, 0.00, 'USD', '2026-10-20 00:00:00', NULL);

INSERT INTO invoice_payments (id, invoice_id, payment_method, payment_status, paid_amount, currency_code, processed_at) VALUES
  (1, 1, 'WIRE', 'SUCCEEDED', 1200.00, 'USD', '2026-09-01 14:00:00'),
  (2, 1, 'CARD', 'SUCCEEDED', 1100.00, 'USD', '2026-09-02 10:15:00'),
  (3, 2, 'CARD', 'SUCCEEDED', 2400.00, 'USD', '2026-10-02 09:00:00'),
  (4, 3, 'UPI', 'FAILED', 145000.00, 'INR', '2026-09-05 10:00:00'),
  (5, 3, 'WIRE', 'SUCCEEDED', 145000.00, 'INR', '2026-09-06 11:00:00'),
  (6, 4, 'WIRE', 'SUCCEEDED', 150000.00, 'INR', '2026-10-06 14:20:00'),
  (7, 5, 'ACH', 'SUCCEEDED', 550.00, 'EUR', '2026-10-15 08:45:00');

INSERT INTO usage_events (id, org_id, metric_type, units_consumed, event_date) VALUES
  (1, 1, 'API_CALLS', 1450000.00, '2026-10-01'),
  (2, 1, 'STORAGE_GB', 420.50, '2026-10-01'),
  (3, 2, 'API_CALLS', 980000.00, '2026-10-05'),
  (4, 2, 'REPORT_RUNS', 3400.00, '2026-10-05'),
  (5, 3, 'API_CALLS', 310000.00, '2026-10-14'),
  (6, 4, 'EXPORTS', 850.00, '2026-11-01');

INSERT INTO daily_seat_snapshots (id, org_id, snapshot_date, active_seats, provisioned_seats) VALUES
  (1, 1, '2026-11-01', 112, 120),
  (2, 1, '2026-11-02', 118, 120),
  (3, 2, '2026-11-01', 88, 95),
  (4, 2, '2026-11-02', 91, 95),
  (5, 3, '2026-11-02', 31, 35);

INSERT INTO support_tickets (id, org_id, priority, ticket_status, sla_breached, created_at, resolved_at) VALUES
  (1, 1, 'HIGH', 'RESOLVED', 0, '2026-10-03 09:00:00', '2026-10-03 13:20:00'),
  (2, 2, 'CRITICAL', 'RESOLVED', 1, '2026-10-07 15:00:00', '2026-10-08 11:00:00'),
  (3, 3, 'MEDIUM', 'OPEN', 0, '2026-11-10 10:30:00', NULL),
  (4, 4, 'LOW', 'IN_PROGRESS', 0, '2026-11-12 16:00:00', NULL);

INSERT INTO webhook_delivery_logs (id, org_id, event_name, http_status, payload_hash, created_at) VALUES
  (1, 1, 'invoice.paid', 200, 'ab12cd34', '2026-10-02 09:01:00'),
  (2, 2, 'invoice.payment_failed', 500, 'ef56gh78', '2026-09-05 10:01:00');

INSERT INTO _prisma_migrations (id, migration_name, finished_at) VALUES
  ('mig-001', '20260101_init_billing', '2026-01-01 00:00:00');
