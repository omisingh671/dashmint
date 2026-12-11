-- Load into an empty disposable local schema.
-- The eligibility flag reflects the synthetic fixture's reviewed enrollment policy.
CREATE TABLE enrollment_events (
  id INT PRIMARY KEY,
  learner_key VARCHAR(12),
  course_code VARCHAR(12) NOT NULL,
  enrolled_at DATETIME(6) NOT NULL,
  eligibility VARCHAR(20) NOT NULL
);

INSERT INTO enrollment_events (id, learner_key, course_code, enrolled_at, eligibility) VALUES
  (1, 'L1', 'A', '2026-04-01 00:00:00.000000', 'eligible'),
  (2, 'L1', 'A', '2026-04-01 23:59:59.999999', 'eligible'),
  (3, 'L1', 'B', '2026-05-01 00:00:00.000000', 'eligible'),
  (4, 'L2', 'A', '2026-05-10 10:00:00.000000', 'eligible'),
  (5, 'L3', 'B', '2026-05-12 10:00:00.000000', 'full_refund'),
  (6, NULL, 'A', '2026-05-15 10:00:00.000000', 'eligible');
