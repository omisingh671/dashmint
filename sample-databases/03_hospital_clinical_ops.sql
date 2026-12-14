-- Domain 2: Multi-Specialty Hospital Clinical, Pharmacy & Claims Operations
-- Database: sample_hospital_hms

DROP DATABASE IF EXISTS sample_hospital_hms;
CREATE DATABASE sample_hospital_hms CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE sample_hospital_hms;

CREATE TABLE departments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(20) NOT NULL,
  name VARCHAR(100) NOT NULL,
  floor_number INT NOT NULL,
  bed_capacity INT NOT NULL,
  is_active TINYINT NOT NULL DEFAULT 1
);

CREATE TABLE doctors (
  id INT AUTO_INCREMENT PRIMARY KEY,
  department_id INT NOT NULL,
  full_name VARCHAR(120) NOT NULL,
  specialization VARCHAR(100) NOT NULL,
  license_no VARCHAR(40) NOT NULL,
  ssn_last4 VARCHAR(8) NULL,
  consultation_fee DECIMAL(10, 2) NOT NULL,
  is_deleted TINYINT NOT NULL DEFAULT 0,
  FOREIGN KEY (department_id) REFERENCES departments(id)
);

CREATE TABLE patients (
  id INT AUTO_INCREMENT PRIMARY KEY,
  mrn VARCHAR(32) NOT NULL,
  full_name VARCHAR(120) NOT NULL,
  gender ENUM('FEMALE', 'MALE', 'OTHER') NOT NULL,
  city VARCHAR(80) NOT NULL,
  blood_group VARCHAR(10) NULL,
  phone_secret_pin VARCHAR(12) NULL,
  is_deleted TINYINT NOT NULL DEFAULT 0,
  registered_at DATETIME NOT NULL
);

CREATE TABLE insurance_payers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  payer_code VARCHAR(30) NOT NULL UNIQUE,
  payer_name VARCHAR(120) NOT NULL,
  payer_type ENUM('GOVERNMENT', 'PRIVATE', 'CORPORATE') NOT NULL
);

CREATE TABLE encounters (
  id INT AUTO_INCREMENT PRIMARY KEY,
  patient_id INT NOT NULL,
  doctor_id INT NOT NULL,
  department_id INT NOT NULL,
  encounter_type ENUM('OPD', 'IPD', 'EMERGENCY') NOT NULL,
  status ENUM('OPEN', 'DISCHARGED', 'CANCELLED') NOT NULL,
  triage_level ENUM('ROUTINE', 'URGENT', 'CRITICAL') NOT NULL,
  admission_date DATETIME NOT NULL,
  discharge_date DATETIME NULL,
  FOREIGN KEY (patient_id) REFERENCES patients(id),
  FOREIGN KEY (doctor_id) REFERENCES doctors(id),
  FOREIGN KEY (department_id) REFERENCES departments(id)
);

CREATE TABLE diagnoses_icd (
  id INT AUTO_INCREMENT PRIMARY KEY,
  icd_code VARCHAR(16) NOT NULL,
  condition_name VARCHAR(140) NOT NULL,
  category VARCHAR(80) NOT NULL
);

CREATE TABLE encounter_diagnoses (
  id INT AUTO_INCREMENT PRIMARY KEY,
  encounter_id INT NOT NULL,
  diagnosis_id INT NOT NULL,
  is_primary TINYINT NOT NULL DEFAULT 1,
  deleted_at DATETIME NULL,
  FOREIGN KEY (encounter_id) REFERENCES encounters(id),
  FOREIGN KEY (diagnosis_id) REFERENCES diagnoses_icd(id)
);

CREATE TABLE hospital_bills (
  id INT AUTO_INCREMENT PRIMARY KEY,
  encounter_id INT NOT NULL,
  bill_number VARCHAR(40) NOT NULL,
  billing_status ENUM('FINALIZED', 'DRAFT', 'CANCELLED') NOT NULL,
  billed_amount DECIMAL(12, 2) NOT NULL,
  discount_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  insurance_covered DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  patient_payable DECIMAL(12, 2) NOT NULL,
  currency_code VARCHAR(3) NOT NULL DEFAULT 'INR',
  billed_at DATETIME NOT NULL,
  FOREIGN KEY (encounter_id) REFERENCES encounters(id)
);

-- Intentionally omits FK on payer_code so Smart Missing-Relation Finder discovers insurance_claims.payer_code -> insurance_payers.payer_code
CREATE TABLE insurance_claims (
  id INT AUTO_INCREMENT PRIMARY KEY,
  bill_id INT NOT NULL,
  payer_code VARCHAR(30) NOT NULL,
  claim_status ENUM('APPROVED', 'PENDING', 'REJECTED') NOT NULL,
  claimed_amount DECIMAL(12, 2) NOT NULL,
  approved_amount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
  submitted_at DATETIME NOT NULL,
  FOREIGN KEY (bill_id) REFERENCES hospital_bills(id)
);

CREATE TABLE pharmacy_dispensations (
  id INT AUTO_INCREMENT PRIMARY KEY,
  encounter_id INT NOT NULL,
  drug_category ENUM('ANTIBIOTIC', 'CARDIAC', 'ANALGESIC', 'ONCOLOGY', 'IV_FLUID') NOT NULL,
  quantity INT NOT NULL,
  total_price DECIMAL(10, 2) NOT NULL,
  dispensed_at DATETIME NOT NULL,
  FOREIGN KEY (encounter_id) REFERENCES encounters(id)
);

CREATE TABLE ward_daily_occupancy (
  id INT AUTO_INCREMENT PRIMARY KEY,
  department_id INT NOT NULL,
  occupancy_date DATE NOT NULL,
  occupied_beds INT NOT NULL,
  total_beds INT NOT NULL,
  FOREIGN KEY (department_id) REFERENCES departments(id)
);

CREATE TABLE clinical_audit_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  actor_name VARCHAR(80) NOT NULL,
  action_type VARCHAR(60) NOT NULL,
  created_at DATETIME NOT NULL
);

INSERT INTO departments (id, code, name, floor_number, bed_capacity, is_active) VALUES
  (1, 'CARD', 'Cardiology', 3, 40, 1),
  (2, 'ORTH', 'Orthopedics', 2, 35, 1),
  (3, 'PEDS', 'Pediatrics', 4, 30, 1),
  (4, 'ONCO', 'Oncology', 5, 25, 1),
  (5, 'EMER', 'Emergency Medicine', 1, 20, 1);

INSERT INTO doctors (id, department_id, full_name, specialization, license_no, ssn_last4, consultation_fee, is_deleted) VALUES
  (1, 1, 'Dr. Meera Krishnan', 'Interventional Cardiology', 'MED-9012', '4812', 1500.00, 0),
  (2, 2, 'Dr. Arjun Malhotra', 'Joint Replacement', 'MED-9044', '3391', 1200.00, 0),
  (3, 3, 'Dr. Priya Nair', 'Neonatology', 'MED-9110', '7742', 900.00, 0),
  (4, 4, 'Dr. Vikram Sethi', 'Medical Oncology', 'MED-9205', '1189', 2000.00, 0),
  (5, 5, 'Dr. Kabir Sharma', 'Trauma & ER', 'MED-9301', '5520', 1100.00, 0),
  (6, 1, 'Dr. Inactive Retired', 'General', 'MED-0001', '0000', 500.00, 1);

INSERT INTO patients (id, mrn, full_name, gender, city, blood_group, phone_secret_pin, is_deleted, registered_at) VALUES
  (1, 'MRN-1001', 'Suresh Iyer', 'MALE', 'Bengaluru', 'O+', '9101', 0, '2026-08-01 08:30:00'),
  (2, 'MRN-1002', 'Kavita Deshmukh', 'FEMALE', 'Pune', 'A+', '9102', 0, '2026-08-12 09:45:00'),
  (3, 'MRN-1003', 'Aarav Gupta', 'MALE', 'Delhi', NULL, '9103', 0, '2026-09-04 11:20:00'),
  (4, 'MRN-1004', 'Neha Kapoor', 'FEMALE', 'Mumbai', 'B+', '9104', 0, '2026-09-18 14:10:00'),
  (5, 'MRN-1005', 'Deepak Joshi', 'MALE', 'Bengaluru', NULL, '9105', 0, '2026-10-02 16:00:00'),
  (6, 'MRN-1006', 'Test Duplicate Record', 'OTHER', 'Delhi', NULL, '0000', 1, '2026-07-01 00:00:00');

INSERT INTO insurance_payers (id, payer_code, payer_name, payer_type) VALUES
  (1, 'STAR_HLTH', 'Star Health Insurance', 'PRIVATE'),
  (2, 'CGHS_GOV', 'Central Govt Health Scheme', 'GOVERNMENT'),
  (3, 'CORP_CARE', 'Corporate Mediclaim TPA', 'CORPORATE');

INSERT INTO encounters (id, patient_id, doctor_id, department_id, encounter_type, status, triage_level, admission_date, discharge_date) VALUES
  (1, 1, 1, 1, 'IPD', 'DISCHARGED', 'URGENT', '2026-09-01 10:00:00', '2026-09-05 12:00:00'),
  (2, 2, 2, 2, 'IPD', 'DISCHARGED', 'ROUTINE', '2026-09-10 08:30:00', '2026-09-14 11:00:00'),
  (3, 3, 3, 3, 'OPD', 'DISCHARGED', 'ROUTINE', '2026-10-01 09:15:00', NULL),
  (4, 4, 4, 4, 'IPD', 'OPEN', 'CRITICAL', '2026-10-12 18:00:00', NULL),
  (5, 5, 5, 5, 'EMERGENCY', 'DISCHARGED', 'CRITICAL', '2026-10-20 22:30:00', '2026-10-22 10:00:00'),
  (6, 1, 1, 1, 'OPD', 'CANCELLED', 'ROUTINE', '2026-10-25 11:00:00', NULL);

INSERT INTO diagnoses_icd (id, icd_code, condition_name, category) VALUES
  (1, 'I21.9', 'Acute Myocardial Infarction', 'Cardiovascular'),
  (2, 'M17.1', 'Primary Knee Osteoarthritis', 'Musculoskeletal'),
  (3, 'J21.9', 'Acute Bronchiolitis', 'Respiratory'),
  (4, 'C50.9', 'Malignant Neoplasm Treatment', 'Oncology'),
  (5, 'S06.0', 'Concussion Observation', 'Trauma');

INSERT INTO encounter_diagnoses (id, encounter_id, diagnosis_id, is_primary, deleted_at) VALUES
  (1, 1, 1, 1, NULL),
  (2, 2, 2, 1, NULL),
  (3, 3, 3, 1, NULL),
  (4, 4, 4, 1, NULL),
  (5, 5, 5, 1, NULL),
  (6, 6, 1, 1, '2026-10-25 12:00:00');

INSERT INTO hospital_bills (id, encounter_id, bill_number, billing_status, billed_amount, discount_amount, insurance_covered, patient_payable, currency_code, billed_at) VALUES
  (1, 1, 'BL-2026-101', 'FINALIZED', 240000.00, 15000.00, 180000.00, 45000.00, 'INR', '2026-09-05 11:30:00'),
  (2, 2, 'BL-2026-102', 'FINALIZED', 185000.00, 5000.00, 140000.00, 40000.00, 'INR', '2026-09-14 10:30:00'),
  (3, 3, 'BL-2026-103', 'FINALIZED', 3200.00, 0.00, 0.00, 3200.00, 'INR', '2026-10-01 10:00:00'),
  (4, 4, 'BL-2026-104', 'DRAFT', 120000.00, 0.00, 90000.00, 30000.00, 'INR', '2026-10-15 17:00:00'),
  (5, 5, 'BL-2026-105', 'FINALIZED', 78000.00, 3000.00, 50000.00, 25000.00, 'INR', '2026-10-22 09:45:00'),
  (6, 6, 'BL-2026-CANC', 'CANCELLED', 1500.00, 0.00, 0.00, 1500.00, 'INR', '2026-10-25 11:10:00');

INSERT INTO insurance_claims (id, bill_id, payer_code, claim_status, claimed_amount, approved_amount, submitted_at) VALUES
  (1, 1, 'STAR_HLTH', 'APPROVED', 120000.00, 115000.00, '2026-09-06 09:00:00'),
  (2, 1, 'CORP_CARE', 'APPROVED', 60000.00, 60000.00, '2026-09-06 09:15:00'),
  (3, 2, 'CGHS_GOV', 'APPROVED', 140000.00, 135000.00, '2026-09-15 10:00:00'),
  (4, 4, 'STAR_HLTH', 'PENDING', 90000.00, 0.00, '2026-10-16 11:00:00'),
  (5, 5, 'CORP_CARE', 'REJECTED', 50000.00, 0.00, '2026-10-23 12:00:00');

INSERT INTO pharmacy_dispensations (id, encounter_id, drug_category, quantity, total_price, dispensed_at) VALUES
  (1, 1, 'CARDIAC', 14, 8400.00, '2026-09-02 09:00:00'),
  (2, 2, 'ANALGESIC', 20, 2200.00, '2026-09-11 10:00:00'),
  (3, 3, 'ANTIBIOTIC', 7, 1100.00, '2026-10-01 09:45:00'),
  (4, 4, 'ONCOLOGY', 2, 46000.00, '2026-10-13 15:00:00'),
  (5, 5, 'IV_FLUID', 6, 3600.00, '2026-10-21 01:00:00');

INSERT INTO ward_daily_occupancy (id, department_id, occupancy_date, occupied_beds, total_beds) VALUES
  (1, 1, '2026-11-01', 34, 40),
  (2, 1, '2026-11-02', 36, 40),
  (3, 2, '2026-11-01', 28, 35),
  (4, 2, '2026-11-02', 26, 35),
  (5, 4, '2026-11-02', 23, 25),
  (6, 5, '2026-11-02', 18, 20);

INSERT INTO clinical_audit_logs (id, actor_name, action_type, created_at) VALUES
  (1, 'nurse_station_1', 'VIEW_CHART', '2026-11-02 08:00:00'),
  (2, 'billing_desk_2', 'PRINT_INVOICE', '2026-11-02 09:30:00');
