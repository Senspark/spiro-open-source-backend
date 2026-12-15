-- Run this script to create tables for the manual game-data tuning sync feature
-- Safe to re-run: drops and recreates the table

drop table if exists user_manual_data;

CREATE TABLE user_manual_data
(
    uid  BIGINT PRIMARY KEY,
    data JSONB NOT NULL
);

COMMENT ON TABLE user_manual_data IS 'Stores per-user manual gameplay-tuning data (bpm/fishSpeed/landscapeSpeed) as a single JSON object';
COMMENT ON COLUMN user_manual_data.data IS 'Full {bpm, fishSpeed, landscapeSpeed} object; always replaced wholesale on push. Row absent = no saved data (pull returns null)';
