-- ============================================================
-- Dashmint Sample DB 4: Supply Chain & Fleet Logistics (sample_logistics_db)
-- Demonstrates: Warehouses, Vehicles, Drivers, Shipments, Delivery Milestones.
-- Import in MySQL Workbench: File -> Open SQL Script -> Execute (Lightning Bolt)
-- ============================================================

CREATE DATABASE IF NOT EXISTS sample_logistics_db
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE sample_logistics_db;

DROP TABLE IF EXISTS shipments;
DROP TABLE IF EXISTS vehicles;
DROP TABLE IF EXISTS drivers;
DROP TABLE IF EXISTS warehouses;

CREATE TABLE warehouses (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  city VARCHAR(60) NOT NULL,
  region VARCHAR(50) NOT NULL,
  capacity_tons INT NOT NULL
);

CREATE TABLE drivers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  full_name VARCHAR(100) NOT NULL,
  phone VARCHAR(30) NOT NULL,
  license_tier VARCHAR(30) NOT NULL,
  status VARCHAR(30) NOT NULL
);

CREATE TABLE vehicles (
  id INT AUTO_INCREMENT PRIMARY KEY,
  plate_number VARCHAR(30) NOT NULL,
  vehicle_type VARCHAR(40) NOT NULL,
  fuel_type VARCHAR(30) NOT NULL,
  max_load_kg INT NOT NULL
);

CREATE TABLE shipments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  warehouse_id INT NOT NULL,
  driver_id INT NOT NULL,
  vehicle_id INT NOT NULL,
  tracking_code VARCHAR(40) NOT NULL,
  destination_city VARCHAR(80) NOT NULL,
  carrier_mode VARCHAR(40) NOT NULL,
  status VARCHAR(30) NOT NULL,
  weight_kg DECIMAL(10, 2) NOT NULL,
  freight_cost DECIMAL(12, 2) NOT NULL,
  transit_days INT NOT NULL,
  dispatched_at DATETIME NOT NULL,
  CONSTRAINT fk_ship_wh FOREIGN KEY (warehouse_id) REFERENCES warehouses(id),
  CONSTRAINT fk_ship_driver FOREIGN KEY (driver_id) REFERENCES drivers(id),
  CONSTRAINT fk_ship_vehicle FOREIGN KEY (vehicle_id) REFERENCES vehicles(id)
);

INSERT INTO warehouses (id, name, city, region, capacity_tons) VALUES
(1, 'West Coast Hub', 'Los Angeles', 'West', 12000),
(2, 'Midwest Central', 'Chicago', 'Central', 15000),
(3, 'Atlantic Gateway', 'Newark', 'East', 10000),
(4, 'South Logistics Park', 'Dallas', 'South', 9500);

INSERT INTO drivers (id, full_name, phone, license_tier, status) VALUES
(1, 'Carlos Mendez', '+1-555-0101', 'Heavy', 'ACTIVE'),
(2, 'Rajesh Singh', '+1-555-0102', 'Heavy', 'ACTIVE'),
(3, 'Hannah Brooks', '+1-555-0103', 'Medium', 'ACTIVE'),
(4, 'Trevor Cole', '+1-555-0104', 'Heavy', 'ON_LEAVE'),
(5, 'Mei Lin', '+1-555-0105', 'Medium', 'ACTIVE');

INSERT INTO vehicles (id, plate_number, vehicle_type, fuel_type, max_load_kg) VALUES
(1, 'CA-TRK-882', 'Semi Truck', 'Diesel', 18000),
(2, 'IL-VAN-419', 'Electric Van', 'Electric', 3500),
(3, 'NJ-TRK-117', 'Box Truck', 'Diesel', 8500),
(4, 'TX-TRK-905', 'Refrigerated Truck', 'Hybrid', 12000);

INSERT INTO shipments (warehouse_id, driver_id, vehicle_id, tracking_code, destination_city, carrier_mode, status, weight_kg, freight_cost, transit_days, dispatched_at) VALUES
(1, 1, 1, 'TRK-8001', 'San Francisco', 'Ground Freight', 'DELIVERED', 4200.00, 1450.00, 2, '2026-08-12 07:00:00'),
(2, 2, 3, 'TRK-8002', 'Detroit', 'Ground Freight', 'DELIVERED', 2100.00, 890.00, 1, '2026-08-25 08:30:00'),
(3, 3, 2, 'TRK-8003', 'Boston', 'Express Van', 'DELIVERED', 950.00, 620.00, 1, '2026-09-07 06:45:00'),
(4, 1, 4, 'TRK-8004', 'Houston', 'Cold Chain', 'DELIVERED', 3600.00, 1780.00, 2, '2026-09-18 09:15:00'),
(1, 5, 1, 'TRK-8005', 'Seattle', 'Ground Freight', 'DELIVERED', 5100.00, 2150.00, 3, '2026-09-29 10:00:00'),
(2, 2, 3, 'TRK-8006', 'Minneapolis', 'Ground Freight', 'DELAYED', 2900.00, 1120.00, 4, '2026-10-10 11:20:00'),
(3, 3, 2, 'TRK-8007', 'Philadelphia', 'Express Van', 'DELIVERED', 1100.00, 540.00, 1, '2026-10-24 07:40:00'),
(4, 4, 4, 'TRK-8008', 'Austin', 'Cold Chain', 'DELIVERED', 2750.00, 1340.00, 2, '2026-11-04 08:00:00'),
(1, 1, 1, 'TRK-8009', 'Phoenix', 'Ground Freight', 'DELIVERED', 4800.00, 1690.00, 2, '2026-11-15 06:30:00'),
(2, 5, 3, 'TRK-8010', 'Columbus', 'Ground Freight', 'IN_TRANSIT', 3100.00, 1180.00, 2, '2026-11-27 12:10:00'),
(3, 3, 2, 'TRK-8011', 'New York', 'Express Van', 'DELIVERED', 840.00, 490.00, 1, '2026-12-02 09:00:00'),
(4, 2, 4, 'TRK-8012', 'Atlanta', 'Cold Chain', 'IN_TRANSIT', 4400.00, 2240.00, 3, '2026-12-06 10:30:00'),
(1, 1, 1, 'TRK-8013', 'Denver', 'Ground Freight', 'DELAYED', 5600.00, 2410.00, 5, '2026-12-07 08:20:00');
