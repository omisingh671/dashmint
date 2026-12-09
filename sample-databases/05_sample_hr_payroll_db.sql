-- ============================================================
-- Dashmint Sample DB 5: HR & Payroll Analytics (sample_hr_payroll_db)
-- Demonstrates: Departments, Employees, Payroll Runs, Leave Requests.
-- Import in MySQL Workbench: File -> Open SQL Script -> Execute (Lightning Bolt)
-- ============================================================

CREATE DATABASE IF NOT EXISTS sample_hr_payroll_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE sample_hr_payroll_db;

DROP TABLE IF EXISTS leave_requests;
DROP TABLE IF EXISTS payroll_runs;
DROP TABLE IF EXISTS employees;
DROP TABLE IF EXISTS departments;

CREATE TABLE departments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  cost_center_code VARCHAR(30) NOT NULL,
  annual_budget DECIMAL(14, 2) NOT NULL
);

CREATE TABLE employees (
  id INT AUTO_INCREMENT PRIMARY KEY,
  department_id INT NOT NULL,
  full_name VARCHAR(120) NOT NULL,
  job_title VARCHAR(80) NOT NULL,
  employment_type VARCHAR(40) NOT NULL,
  location VARCHAR(60) NOT NULL,
  status VARCHAR(30) NOT NULL,
  base_salary DECIMAL(12, 2) NOT NULL,
  hire_date DATE NOT NULL,
  CONSTRAINT fk_emp_dept FOREIGN KEY (department_id) REFERENCES departments(id)
);

CREATE TABLE payroll_runs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  employee_id INT NOT NULL,
  pay_period DATE NOT NULL,
  gross_pay DECIMAL(12, 2) NOT NULL,
  bonus_amount DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
  tax_deduction DECIMAL(12, 2) NOT NULL,
  net_pay DECIMAL(12, 2) NOT NULL,
  overtime_hours DECIMAL(5, 1) NOT NULL DEFAULT 0.0,
  status VARCHAR(30) NOT NULL,
  CONSTRAINT fk_pay_emp FOREIGN KEY (employee_id) REFERENCES employees(id)
);

CREATE TABLE leave_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  employee_id INT NOT NULL,
  leave_type VARCHAR(40) NOT NULL,
  days_count INT NOT NULL,
  status VARCHAR(30) NOT NULL,
  requested_at DATE NOT NULL,
  CONSTRAINT fk_leave_emp FOREIGN KEY (employee_id) REFERENCES employees(id)
);

INSERT INTO departments (id, name, cost_center_code, annual_budget) VALUES
(1, 'Engineering', 'CC-ENG', 960000.00),
(2, 'Product & Design', 'CC-PRD', 420000.00),
(3, 'Sales & Growth', 'CC-SLS', 540000.00),
(4, 'Customer Success', 'CC-CS', 310000.00);

INSERT INTO employees (id, department_id, full_name, job_title, employment_type, location, status, base_salary, hire_date) VALUES
(1, 1, 'Karan Joshi', 'Staff Engineer', 'Full-Time', 'Bengaluru', 'ACTIVE', 144000.00, '2024-03-15'),
(2, 1, 'Emily Zhang', 'Backend Engineer', 'Full-Time', 'Remote', 'ACTIVE', 120000.00, '2025-01-10'),
(3, 1, 'Mateo Silva', 'Platform SRE', 'Full-Time', 'Austin', 'ACTIVE', 132000.00, '2025-06-01'),
(4, 2, 'Nadia Al-Mansoor', 'Lead Designer', 'Full-Time', 'London', 'ACTIVE', 108000.00, '2024-11-20'),
(5, 2, 'Samir Kulkarni', 'Product Manager', 'Full-Time', 'Bengaluru', 'ACTIVE', 114000.00, '2025-08-14'),
(6, 3, 'Olivia Grant', 'Account Executive', 'Full-Time', 'New York', 'ACTIVE', 96000.00, '2025-04-01'),
(7, 3, 'Tomoko Abe', 'Growth Lead', 'Full-Time', 'Tokyo', 'ACTIVE', 102000.00, '2026-02-09'),
(8, 4, 'Ryan O''Neil', 'Onboarding Specialist', 'Contract', 'Dublin', 'ACTIVE', 72000.00, '2026-05-18');

INSERT INTO payroll_runs (employee_id, pay_period, gross_pay, bonus_amount, tax_deduction, net_pay, overtime_hours, status) VALUES
(1, '2026-09-30', 12000.00, 1000.00, 3250.00, 9750.00, 6.0, 'PAID'),
(2, '2026-09-30', 10000.00, 0.00, 2500.00, 7500.00, 4.5, 'PAID'),
(4, '2026-09-30', 9000.00, 500.00, 2375.00, 7125.00, 0.0, 'PAID'),
(6, '2026-09-30', 8000.00, 1500.00, 2375.00, 7125.00, 2.0, 'PAID'),
(1, '2026-10-31', 12000.00, 0.00, 3000.00, 9000.00, 8.0, 'PAID'),
(2, '2026-10-31', 10000.00, 500.00, 2625.00, 7875.00, 5.0, 'PAID'),
(3, '2026-10-31', 11000.00, 0.00, 2750.00, 8250.00, 10.0, 'PAID'),
(5, '2026-10-31', 9500.00, 0.00, 2375.00, 7125.00, 0.0, 'PAID'),
(6, '2026-10-31', 8000.00, 2200.00, 2550.00, 7650.00, 0.0, 'PAID'),
(1, '2026-11-30', 12000.00, 1500.00, 3375.00, 10125.00, 4.0, 'PAID'),
(2, '2026-11-30', 10000.00, 0.00, 2500.00, 7500.00, 3.0, 'PAID'),
(3, '2026-11-30', 11000.00, 800.00, 2950.00, 8850.00, 12.0, 'PAID'),
(4, '2026-11-30', 9000.00, 0.00, 2250.00, 6750.00, 0.0, 'PAID'),
(5, '2026-11-30', 9500.00, 1000.00, 2625.00, 7875.00, 2.5, 'PAID'),
(6, '2026-11-30', 8000.00, 1800.00, 2450.00, 7350.00, 0.0, 'PAID'),
(7, '2026-11-30', 8500.00, 900.00, 2350.00, 7050.00, 1.5, 'PAID'),
(8, '2026-11-30', 6000.00, 0.00, 1200.00, 4800.00, 3.0, 'PAID');

INSERT INTO leave_requests (employee_id, leave_type, days_count, status, requested_at) VALUES
(2, 'Annual Leave', 3, 'APPROVED', '2026-10-12'),
(4, 'Sick Leave', 2, 'APPROVED', '2026-11-04'),
(6, 'Annual Leave', 5, 'PENDING', '2026-11-28'),
(7, 'Parental Leave', 10, 'APPROVED', '2026-12-01'),
(8, 'Sick Leave', 1, 'APPROVED', '2026-12-05');
