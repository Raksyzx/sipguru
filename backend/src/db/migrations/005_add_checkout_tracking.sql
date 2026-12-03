-- Migration: Add checkout tracking to attendance_logs
-- Run this on Supabase SQL Editor

-- Add checkout_time column (nullable, only set when teacher clicks \"Keluar\")
ALTER TABLE attendance_logs 
ADD COLUMN IF NOT EXISTS checkout_time TIMESTAMP WITH TIME ZONE;

-- Add teaching_duration_minutes column (calculated when checkout)
ALTER TABLE attendance_logs 
ADD COLUMN IF NOT EXISTS teaching_duration_minutes INTEGER;

-- Create index for faster queries on checkout tracking
CREATE INDEX IF NOT EXISTS idx_attendance_checkout 
ON attendance_logs(teacher_id, created_at) 
WHERE checkout_time IS NULL;

-- Comment for documentation
COMMENT ON COLUMN attendance_logs.checkout_time IS 'Time when teacher clicked Keluar button (end of teaching session)';
COMMENT ON COLUMN attendance_logs.teaching_duration_minutes IS 'Total teaching duration in minutes (from check-in to check-out)';
