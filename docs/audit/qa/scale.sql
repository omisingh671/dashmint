-- Reproducible scale data. Rows are nested prefixes with identical schema and indexes.
USE dashmint_audit_customer;
CREATE TABLE IF NOT EXISTS events_1000000 (
  id INT PRIMARY KEY,
  region CHAR(2) NOT NULL,
  status VARCHAR(12) NOT NULL,
  occurred_at DATETIME NOT NULL,
  customer_id INT NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  KEY events_status_date (status, occurred_at)
);
CREATE TABLE IF NOT EXISTS events_1000 LIKE events_1000000;
CREATE TABLE IF NOT EXISTS events_10000 LIKE events_1000000;
CREATE TABLE IF NOT EXISTS events_100000 LIKE events_1000000;

CREATE TEMPORARY TABLE audit_sequence (id INT PRIMARY KEY);
INSERT INTO audit_sequence
WITH audit_digits AS (
  SELECT 0 AS d UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4
  UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9
)
SELECT 1 + a.d + b.d*10 + c.d*100 + d.d*1000 + e.d*10000 + f.d*100000
FROM audit_digits a CROSS JOIN audit_digits b CROSS JOIN audit_digits c
CROSS JOIN audit_digits d CROSS JOIN audit_digits e CROSS JOIN audit_digits f;

SET @started = NOW(6);
INSERT INTO events_1000
SELECT id, ELT(1 + MOD(id,4),'NE','NW','SE','SW'), IF(MOD(id,5)=0,'PENDING','PAID'),
       TIMESTAMPADD(MINUTE,id,'2025-01-01'), 1 + MOD(id,17003), MOD(id,973) / 100
FROM audit_sequence WHERE id <= 1000;
SELECT 'insert', 1000 AS rows_loaded, TIMESTAMPDIFF(MICROSECOND,@started,NOW(6))/1000 AS milliseconds;
SET @started = NOW(6);
INSERT INTO events_10000
SELECT id, ELT(1 + MOD(id,4),'NE','NW','SE','SW'), IF(MOD(id,5)=0,'PENDING','PAID'),
       TIMESTAMPADD(MINUTE,id,'2025-01-01'), 1 + MOD(id,17003), MOD(id,973) / 100
FROM audit_sequence WHERE id <= 10000;
SELECT 'insert', 10000 AS rows_loaded, TIMESTAMPDIFF(MICROSECOND,@started,NOW(6))/1000 AS milliseconds;
SET @started = NOW(6);
INSERT INTO events_100000
SELECT id, ELT(1 + MOD(id,4),'NE','NW','SE','SW'), IF(MOD(id,5)=0,'PENDING','PAID'),
       TIMESTAMPADD(MINUTE,id,'2025-01-01'), 1 + MOD(id,17003), MOD(id,973) / 100
FROM audit_sequence WHERE id <= 100000;
SELECT 'insert', 100000 AS rows_loaded, TIMESTAMPDIFF(MICROSECOND,@started,NOW(6))/1000 AS milliseconds;
SET @started = NOW(6);
INSERT INTO events_1000000
SELECT id, ELT(1 + MOD(id,4),'NE','NW','SE','SW'), IF(MOD(id,5)=0,'PENDING','PAID'),
       TIMESTAMPADD(MINUTE,id,'2025-01-01'), 1 + MOD(id,17003), MOD(id,973) / 100
FROM audit_sequence;
SELECT 'insert', 1000000 AS rows_loaded, TIMESTAMPDIFF(MICROSECOND,@started,NOW(6))/1000 AS milliseconds;
