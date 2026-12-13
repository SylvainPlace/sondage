PRAGMA foreign_keys = ON;

-- Jeu de données strictement local pour tester l'explorateur.
-- Les identifiants préfixés par demo_ rendent ce script réexécutable sans
-- modifier les comptes créés manuellement.
DELETE FROM account WHERE id LIKE 'demo_account_%';

INSERT INTO account (
  id,
  email_normalized,
  firebase_uid,
  role,
  status,
  activated_at,
  created_at,
  updated_at
)
WITH RECURSIVE demo(n) AS (
  SELECT 1
  UNION ALL
  SELECT n + 1 FROM demo WHERE n < 24
)
SELECT
  printf('demo_account_%02d', n),
  printf('demo%02d@nil.local', n),
  printf('demo-firebase-%02d', n),
  'alumni',
  'active',
  '2026-01-15T09:00:00.000Z',
  '2026-01-15T09:00:00.000Z',
  '2026-09-20T09:00:00.000Z'
FROM demo;

INSERT INTO alumni_profile (
  account_id,
  display_name,
  graduation_year,
  specialty,
  additional_degrees,
  available_for_recruiting,
  available_for_mentoring,
  reminders_enabled,
  created_at,
  updated_at
)
WITH RECURSIVE demo(n) AS (
  SELECT 1
  UNION ALL
  SELECT n + 1 FROM demo WHERE n < 24
)
SELECT
  printf('demo_account_%02d', n),
  printf('Alumni Démo %02d', n),
  CASE
    WHEN n <= 6 THEN 1998 + n
    WHEN n <= 12 THEN 2002 + n
    WHEN n <= 18 THEN 2000 + n
    ELSE 2004 + n
  END,
  CASE WHEN n % 2 = 0 THEN 'Data' ELSE 'IOT' END,
  CASE WHEN n % 5 = 0 THEN 'Double diplôme' ELSE NULL END,
  n % 3 = 0,
  n % 4 = 0,
  0,
  '2026-01-15T09:00:00.000Z',
  '2026-09-20T09:00:00.000Z'
FROM demo;

INSERT INTO professional_activity (
  id,
  account_id,
  occupation_category_id,
  employer_name,
  started_on,
  ended_on,
  is_primary,
  created_at,
  updated_at
)
WITH RECURSIVE demo(n) AS (
  SELECT 1
  UNION ALL
  SELECT n + 1 FROM demo WHERE n < 24
)
SELECT
  printf('demo_activity_%02d', n),
  printf('demo_account_%02d', n),
  CASE ((n - 1) / 4)
    WHEN 0 THEN 'occupation_software_engineer'
    WHEN 1 THEN 'occupation_backend'
    WHEN 2 THEN 'occupation_data_analyst'
    WHEN 3 THEN 'occupation_data_engineer'
    WHEN 4 THEN 'occupation_security_engineer'
    ELSE 'occupation_consultant'
  END,
  CASE (n % 6)
    WHEN 0 THEN 'Nova Systems'
    WHEN 1 THEN 'Hexa Data'
    WHEN 2 THEN 'Alpine Cloud'
    WHEN 3 THEN 'Atelier Numérique'
    WHEN 4 THEN 'Cobalt Conseil'
    ELSE 'Orbite Industrie'
  END,
  printf('%04d-01-01', 2013 + (n % 10)),
  NULL,
  1,
  '2026-01-15T09:00:00.000Z',
  '2026-09-20T09:00:00.000Z'
FROM demo;

INSERT INTO situation_snapshot (
  id,
  activity_id,
  observed_on,
  recorded_at,
  job_title,
  employment_relation,
  seniority,
  responsibility,
  team_size_band,
  total_experience_months,
  occupation_experience_months,
  organization_nature,
  organization_headcount_band,
  organization_stage,
  sector_category_id,
  employment_country_code,
  work_region_code,
  work_city,
  fixed_compensation_minor,
  variable_compensation_minor,
  compensation_currency,
  fixed_compensation_eur_minor,
  variable_compensation_eur_minor,
  total_compensation_fte_eur_minor,
  exchange_rate_millionths,
  exchange_rate_date,
  exchange_rate_source,
  work_ratio_basis_points,
  weekly_minutes,
  work_mode,
  remote_days_per_week_scaled,
  source,
  updated_at
)
WITH RECURSIVE demo(n) AS (
  SELECT 1
  UNION ALL
  SELECT n + 1 FROM demo WHERE n < 24
)
SELECT
  printf('demo_snapshot_%02d', n),
  printf('demo_activity_%02d', n),
  '2026-09-01',
  '2026-09-20T09:00:00.000Z',
  CASE ((n - 1) / 4)
    WHEN 0 THEN 'Ingénieur logiciel'
    WHEN 1 THEN 'Développeur backend'
    WHEN 2 THEN 'Data Analyst'
    WHEN 3 THEN 'Data Engineer'
    WHEN 4 THEN 'Ingénieur cybersécurité'
    ELSE 'Consultant senior'
  END,
  CASE WHEN n % 8 = 0 THEN 'independent' ELSE 'permanent' END,
  CASE WHEN n <= 8 THEN 'confirmed' WHEN n <= 20 THEN 'senior' ELSE 'expert' END,
  CASE WHEN n % 6 = 0 THEN 'manager' WHEN n % 4 = 0 THEN 'lead' ELSE 'individual' END,
  CASE WHEN n % 6 = 0 THEN '10_19' ELSE '1_4' END,
  48 + n * 7,
  24 + n * 4,
  CASE WHEN n % 8 = 0 THEN 'independent' ELSE 'private' END,
  CASE ((n - 1) / 6)
    WHEN 0 THEN '10_49'
    WHEN 1 THEN '50_249'
    WHEN 2 THEN '250_999'
    ELSE '1000_4999'
  END,
  CASE WHEN n <= 6 THEN 'startup' WHEN n <= 12 THEN 'scaleup' ELSE 'established' END,
  CASE ((n - 1) / 6)
    WHEN 0 THEN 'sector_technology'
    WHEN 1 THEN 'sector_finance'
    WHEN 2 THEN 'sector_industry'
    ELSE 'sector_business_services'
  END,
  CASE WHEN n <= 16 THEN 'FR' WHEN n <= 20 THEN 'BE' ELSE 'CH' END,
  CASE
    WHEN n <= 4 THEN 'FR-IDF'
    WHEN n <= 8 THEN 'FR-ARA'
    WHEN n <= 12 THEN 'FR-HDF'
    WHEN n <= 16 THEN 'FR-PDL'
    WHEN n <= 20 THEN 'BE-BRU'
    ELSE 'CH-VD'
  END,
  CASE
    WHEN n <= 4 THEN 'Paris'
    WHEN n <= 8 THEN 'Lyon'
    WHEN n <= 12 THEN 'Lille'
    WHEN n <= 16 THEN 'Nantes'
    WHEN n <= 20 THEN 'Bruxelles'
    ELSE 'Lausanne'
  END,
  (39000 + n * 2100) * 100,
  (1500 + (n % 6) * 1100) * 100,
  'EUR',
  (39000 + n * 2100) * 100,
  (1500 + (n % 6) * 1100) * 100,
  (40500 + n * 2100 + (n % 6) * 1100) * 100,
  1000000,
  '2026-09-01',
  'demo',
  CASE WHEN n % 7 = 0 THEN 6000 WHEN n % 5 = 0 THEN 8000 ELSE 10000 END,
  CASE WHEN n % 7 = 0 THEN 1440 WHEN n % 5 = 0 THEN 1920 ELSE 2400 END,
  CASE (n % 3) WHEN 0 THEN 'onsite' WHEN 1 THEN 'hybrid' ELSE 'full_remote' END,
  CASE (n % 3) WHEN 0 THEN 0 WHEN 1 THEN 20 ELSE 50 END,
  'alumni',
  '2026-09-20T09:00:00.000Z'
FROM demo;

INSERT INTO snapshot_benefit (
  id,
  snapshot_id,
  category_id,
  numeric_value_scaled,
  scale,
  unit,
  created_at
)
WITH RECURSIVE demo(n) AS (
  SELECT 1
  UNION ALL
  SELECT n + 1 FROM demo WHERE n < 24
)
SELECT
  printf('demo_benefit_%02d', n),
  printf('demo_snapshot_%02d', n),
  CASE WHEN n % 2 = 0 THEN 'benefit_remote' ELSE 'benefit_leave' END,
  CASE WHEN n % 2 = 0 THEN 2 ELSE 10 END,
  1,
  CASE WHEN n % 2 = 0 THEN 'days_per_week' ELSE 'days_per_year' END,
  '2026-09-20T09:00:00.000Z'
FROM demo;

INSERT INTO snapshot_benefit (
  id,
  snapshot_id,
  category_id,
  amount_minor,
  currency,
  text_value,
  employer_share_basis_points,
  created_at
)
WITH RECURSIVE demo(n) AS (
  SELECT 1
  UNION ALL
  SELECT n + 1 FROM demo WHERE n < 24
)
SELECT
  printf('demo_benefit_extra_%02d', n),
  printf('demo_snapshot_%02d', n),
  CASE (n % 4)
    WHEN 0 THEN 'benefit_meal'
    WHEN 1 THEN 'benefit_profit'
    WHEN 2 THEN 'benefit_car'
    ELSE 'benefit_other'
  END,
  CASE (n % 4) WHEN 0 THEN 1100 WHEN 1 THEN 250000 ELSE NULL END,
  CASE WHEN n % 4 IN (0, 1) THEN 'EUR' ELSE NULL END,
  CASE (n % 4) WHEN 2 THEN 'Oui' WHEN 3 THEN 'Mutuelle renforcée' ELSE NULL END,
  CASE WHEN n % 4 = 0 THEN CASE WHEN n <= 12 THEN 10000 ELSE 6000 END ELSE NULL END,
  '2026-09-20T09:00:00.000Z'
FROM demo;
