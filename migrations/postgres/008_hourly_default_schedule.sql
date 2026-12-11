-- Set the original untouched default schedule to hourly 08:00–20:00 Kigali time.
-- Preserve any administrator-customized schedule or daily target.
UPDATE auto_publish_config
SET daily_target = 13,
    schedule_times_json = '["08:00","09:00","10:00","11:00","12:00","13:00","14:00","15:00","16:00","17:00","18:00","19:00","20:00"]'
WHERE id = 'default'
  AND daily_target = 10
  AND schedule_times_json = '["08:00","09:20","10:40","12:00","13:20","14:40","16:00","17:20","18:40","20:00"]';
