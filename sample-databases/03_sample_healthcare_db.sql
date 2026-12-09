-- ============================================================
-- Dashmint Sample DB 3: Clinic & Healthcare Operations (sample_healthcare_db)
-- Demonstrates: Departments, Doctors, Patients, Appointments, Billing Invoices.
-- Import in MySQL Workbench: File -> Open SQL Script -> Execute (Lightning Bolt)
-- ============================================================

CREATE DATABASE IF NOT EXISTS sample_healthcare_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE sample_healthcare_db;

DROP TABLE IF EXISTS billing_invoices;
DROP TABLE IF EXISTS appointments;
DROP TABLE IF EXISTS doctors;
DROP TABLE IF EXISTS patients;
DROP TABLE IF EXISTS departments;

CREATE TABLE departments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  floor_code VARCHAR(20) NOT NULL
);

CREATE TABLE doctors (
  id INT AUTO_INCREMENT PRIMARY KEY,
  department_id INT NOT NULL,
  full_name VARCHAR(120) NOT NULL,
  specialization VARCHAR(80) NOT NULL,
  consultation_fee DECIMAL(10, 2) NOT NULL,
  CONSTRAINT fk_doctors_dept FOREIGN KEY (department_id) REFERENCES departments(id)
);

CREATE TABLE patients (
  id INT AUTO_INCREMENT PRIMARY KEY,
  full_name VARCHAR(120) NOT NULL,
  gender VARCHAR(20) NOT NULL,
  city VARCHAR(80) NOT NULL,
  insurance_provider VARCHAR(80) NOT NULL,
  registered_at DATE NOT NULL
);

CREATE TABLE appointments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  patient_id INT NOT NULL,
  doctor_id INT NOT NULL,
  visit_type VARCHAR(40) NOT NULL,
  status VARCHAR(30) NOT NULL,
  appointment_date DATETIME NOT NULL,
  duration_minutes INT NOT NULL,
  CONSTRAINT fk_appt_patient FOREIGN KEY (patient_id) REFERENCES patients(id),
  CONSTRAINT fk_appt_doctor FOREIGN KEY (doctor_id) REFERENCES doctors(id)
);

CREATE TABLE billing_invoices (
  id INT AUTO_INCREMENT PRIMARY KEY,
  appointment_id INT NOT NULL,
  payment_mode VARCHAR(40) NOT NULL,
  status VARCHAR(30) NOT NULL,
  billed_amount DECIMAL(10, 2) NOT NULL,
  insurance_covered DECIMAL(10, 2) NOT NULL,
  patient_paid_amount DECIMAL(10, 2) NOT NULL,
  billed_at DATE NOT NULL,
  CONSTRAINT fk_bill_appt FOREIGN KEY (appointment_id) REFERENCES appointments(id)
);

INSERT INTO departments (id, name, floor_code) VALUES
(1, 'Cardiology', 'Floor 2'),
(2, 'Orthopedics', 'Floor 3'),
(3, 'Dermatology', 'Floor 1'),
(4, 'Pediatrics', 'Floor 1'),
(5, 'Neurology', 'Floor 4');

INSERT INTO doctors (id, department_id, full_name, specialization, consultation_fee) VALUES
(1, 1, 'Dr. Priya Nair', 'Interventional Cardiology', 180.00),
(2, 2, 'Dr. Vikram Rao', 'Sports Orthopedics', 150.00),
(3, 3, 'Dr. Hannah Kim', 'Clinical Dermatology', 120.00),
(4, 4, 'Dr. Daniel Foster', 'General Pediatrics', 110.00),
(5, 5, 'Dr. Ritu Deshmukh', 'Neuro Diagnostics', 210.00);

INSERT INTO patients (id, full_name, gender, city, insurance_provider, registered_at) VALUES
(1, 'Rohan Kapoor', 'Male', 'Pune', 'Aetna Care', '2026-06-12'),
(2, 'Meera Iyer', 'Female', 'Chennai', 'Star Health', '2026-07-08'),
(3, 'Lucas Reed', 'Male', 'Austin', 'BlueCross', '2026-07-21'),
(4, 'Fatima Zahra', 'Female', 'Dubai', 'Self-Pay', '2026-08-05'),
(5, 'Arjun Malhotra', 'Male', 'Delhi', 'Star Health', '2026-08-24'),
(6, 'Emma Watson', 'Female', 'London', 'Bupa Global', '2026-09-14'),
(7, 'Nikhil Verma', 'Male', 'Mumbai', 'HDFC Ergo', '2026-10-03'),
(8, 'Sara Lindqvist', 'Female', 'Stockholm', 'Allianz', '2026-11-01');

INSERT INTO appointments (id, patient_id, doctor_id, visit_type, status, appointment_date, duration_minutes) VALUES
(1, 1, 1, 'In-Person', 'COMPLETED', '2026-08-14 09:30:00', 30),
(2, 2, 3, 'Telehealth', 'COMPLETED', '2026-08-22 11:00:00', 20),
(3, 3, 2, 'In-Person', 'COMPLETED', '2026-09-04 14:15:00', 40),
(4, 4, 5, 'In-Person', 'COMPLETED', '2026-09-16 10:00:00', 45),
(5, 5, 1, 'Follow-Up', 'COMPLETED', '2026-09-25 16:30:00', 25),
(6, 6, 4, 'Telehealth', 'CANCELLED', '2026-10-05 12:00:00', 20),
(7, 7, 2, 'In-Person', 'COMPLETED', '2026-10-18 15:00:00', 35),
(8, 1, 1, 'Follow-Up', 'COMPLETED', '2026-10-28 09:45:00', 25),
(9, 8, 5, 'In-Person', 'COMPLETED', '2026-11-07 11:15:00', 45),
(10, 2, 3, 'In-Person', 'COMPLETED', '2026-11-16 13:30:00', 30),
(11, 3, 2, 'Follow-Up', 'NO_SHOW', '2026-11-22 10:30:00', 30),
(12, 5, 1, 'In-Person', 'COMPLETED', '2026-11-29 14:00:00', 35),
(13, 7, 4, 'Telehealth', 'COMPLETED', '2026-12-03 10:15:00', 20),
(14, 4, 5, 'Follow-Up', 'SCHEDULED', '2026-12-06 16:00:00', 30),
(15, 8, 1, 'In-Person', 'COMPLETED', '2026-12-07 11:00:00', 35);

INSERT INTO billing_invoices (appointment_id, payment_mode, status, billed_amount, insurance_covered, patient_paid_amount, billed_at) VALUES
(1, 'Insurance', 'PAID', 240.00, 180.00, 60.00, '2026-08-14'),
(2, 'Insurance', 'PAID', 120.00, 90.00, 30.00, '2026-08-22'),
(3, 'Insurance', 'PAID', 280.00, 200.00, 80.00, '2026-09-04'),
(4, 'Card', 'PAID', 310.00, 0.00, 310.00, '2026-09-16'),
(5, 'Insurance', 'PAID', 180.00, 130.00, 50.00, '2026-09-25'),
(7, 'Insurance', 'PAID', 220.00, 160.00, 60.00, '2026-10-18'),
(8, 'Insurance', 'PAID', 180.00, 140.00, 40.00, '2026-10-28'),
(9, 'Insurance', 'PAID', 350.00, 250.00, 100.00, '2026-11-07'),
(10, 'UPI', 'PAID', 160.00, 100.00, 60.00, '2026-11-16'),
(12, 'Insurance', 'PAID', 260.00, 190.00, 70.00, '2026-11-29'),
(13, 'UPI', 'PAID', 110.00, 70.00, 40.00, '2026-12-03'),
(14, 'Card', 'PENDING', 210.00, 0.00, 210.00, '2026-12-06'),
(15, 'Insurance', 'PAID', 295.00, 210.00, 85.00, '2026-12-07');
