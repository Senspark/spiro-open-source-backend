-- Table: user_spirit_level
drop table if exists user_spirit_level;
CREATE TABLE user_spirit_level
(
    uid              INTEGER PRIMARY KEY,
    level            INTEGER     NOT NULL,
    level_name       VARCHAR(50) NOT NULL,
    min_spirit_point INTEGER     NOT NULL,
    max_spirit_point INTEGER     NOT NULL
);

-- Enum: activity_type
-- 'walk'/'meditation' are real per-day activities. 'freeze', 'days' and 'recovery' are
-- pseudo-types pushed alongside them in the same push_streak list: 'freeze' stores the owned
-- streak-freeze item count in streak_count; 'days' stores the latest-7-days history in
-- days_status; 'recovery' stores recovery progress in recovery_start_date / recovery_time_accumulated.
DROP TYPE IF EXISTS activity_type CASCADE;
CREATE TYPE activity_type AS ENUM ('walk', 'meditation', 'freeze', 'days');

-- Table: user_streak
drop table if exists user_streak;
CREATE TABLE user_streak
(
    uid                INTEGER       NOT NULL,
    type               activity_type NOT NULL,
    streak_count       INTEGER       NOT NULL DEFAULT 0,
    last_activity_date TIMESTAMPTZ,
    unique (uid, type)
);

-- Add streak-freeze / 7-day history support. Kept as ALTERs (safe to run on an existing
-- database). 'freeze' item count reuses streak_count; only the 'days' row uses days_status:
-- status of the latest 7 days, oldest -> newest. Each entry is a StreakDayStatus:
-- 0=UnChecked, 1=Checked, 2=Freeze, 3=Recovery.
ALTER TYPE activity_type ADD VALUE IF NOT EXISTS 'freeze';
ALTER TYPE activity_type ADD VALUE IF NOT EXISTS 'days';
ALTER TYPE activity_type ADD VALUE IF NOT EXISTS 'recovery';
ALTER TABLE user_streak
    ADD COLUMN IF NOT EXISTS days_status INTEGER[] NOT NULL DEFAULT '{0,0,0,0,0,0,0}';

-- Recovery tracking: recovery_start_date is the timestamp the current recovery period
-- started (NULL when not recovering); recovery_time_accumulated is the accumulated
-- recovery time (seconds) toward completing that recovery.
ALTER TABLE user_streak
    ADD COLUMN IF NOT EXISTS recovery_start_date       TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS recovery_time_accumulated REAL NOT NULL DEFAULT 0;

-- Table: user_playtime
DROP TABLE IF EXISTS user_playtime;
CREATE TABLE user_playtime
(
    uid      INTEGER PRIMARY KEY,
    playtime DOUBLE PRECISION      NOT NULL DEFAULT 0
);

-- Table: user_reward_ads
DROP TABLE IF EXISTS user_reward_ads;
CREATE TABLE user_reward_ads
(
    uid         INTEGER     PRIMARY KEY,
    fish        INTEGER     DEFAULT 0,
    fish_tank   INTEGER     DEFAULT 0,
    landscape   INTEGER     DEFAULT 0,
    diamond     INTEGER     DEFAULT 0,
    meditation  INTEGER     DEFAULT 0,
    last_update TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TABLE IF EXISTS game_config;
CREATE TABLE game_config
(
    key        VARCHAR(50) NOT NULL UNIQUE,
    value      JSONB       NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Index for game_config
CREATE INDEX idx_game_config_key ON game_config (key);
CREATE INDEX idx_game_config_updated_at ON game_config (updated_at);


CREATE TABLE IF NOT EXISTS user_avatar
(
    uid              INTEGER PRIMARY KEY,
    body             INTEGER     NOT NULL DEFAULT 0,
    glasses          INTEGER     NOT NULL DEFAULT 0,
    beard            INTEGER     NOT NULL DEFAULT 0,
    emotion          INTEGER     NOT NULL DEFAULT 0,
    hair             INTEGER     NOT NULL DEFAULT 0,
    hat              INTEGER     NOT NULL DEFAULT 0,
    clothes_color    VARCHAR(20) NOT NULL DEFAULT '#FFFFFF',
    skin_color       VARCHAR(20) NOT NULL DEFAULT '#FFFFFF',
    beard_color      VARCHAR(20) NOT NULL DEFAULT '#FFFFFF',
    hair_color       VARCHAR(20) NOT NULL DEFAULT '#FFFFFF',
    hat_color        VARCHAR(20) NOT NULL DEFAULT '#FFFFFF',
    glasses_color    VARCHAR(20) NOT NULL DEFAULT '#FFFFFF',
    background_color VARCHAR(20) NOT NULL DEFAULT '#FFFFFF',
    eye_color        VARCHAR(20) NOT NULL DEFAULT '#FFFFFF',
    background       INTEGER     NOT NULL DEFAULT 0
);

-- Add background_color for existing databases
ALTER TABLE user_avatar
    ADD COLUMN IF NOT EXISTS background_color VARCHAR(20) NOT NULL DEFAULT '#FFFFFF';

-- Add eye_color and background for existing databases
ALTER TABLE user_avatar
    ADD COLUMN IF NOT EXISTS eye_color VARCHAR(20) NOT NULL DEFAULT '#FFFFFF',
    ADD COLUMN IF NOT EXISTS background INTEGER NOT NULL DEFAULT 0;

DROP TABLE IF EXISTS user_tutorial;
CREATE TABLE user_tutorial
(
    uid                        INTEGER PRIMARY KEY,
    tutorial_main_state        INTEGER NOT NULL DEFAULT 0,
    fusion_tutorial_main_state INTEGER NOT NULL DEFAULT 0
);

ALTER TABLE user_tutorial
    ADD COLUMN IF NOT EXISTS walking_tutorial_state INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS starcore_tutorial_state INTEGER NOT NULL DEFAULT 0;

ALTER TABLE user_tutorial
    ADD COLUMN IF NOT EXISTS kcal_tutorial_state INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS user_achievement_personal_best
(
    uid        INTEGER      NOT NULL,
    type       VARCHAR(100) NOT NULL,
    count      INTEGER      NOT NULL DEFAULT 0,
    max_count  INTEGER      NOT NULL DEFAULT 0,
    date       VARCHAR(50)  NOT NULL DEFAULT '',
    is_new     BOOLEAN      NOT NULL DEFAULT FALSE,
    is_deleted BOOLEAN      NOT NULL DEFAULT FALSE,
    last_count_date VARCHAR(50) NOT NULL DEFAULT '',
    PRIMARY KEY (uid, type)
);

ALTER TABLE user_achievement_personal_best
    ADD COLUMN IF NOT EXISTS is_deleted BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE user_achievement_personal_best
    ADD COLUMN IF NOT EXISTS max_count INTEGER NOT NULL DEFAULT 0;

ALTER TABLE user_achievement_personal_best
    ADD COLUMN IF NOT EXISTS last_count_date VARCHAR(50) NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS user_achievement_reward
(
    uid        INTEGER      NOT NULL,
    type       VARCHAR(100) NOT NULL,
    count      INTEGER      NOT NULL DEFAULT 0,
    date       VARCHAR(50)  NOT NULL DEFAULT '',
    is_new     BOOLEAN      NOT NULL DEFAULT FALSE,
    progress   INTEGER      NOT NULL DEFAULT 0,
    is_claimed BOOLEAN      NOT NULL DEFAULT FALSE,
    is_deleted BOOLEAN      NOT NULL DEFAULT FALSE,
    last_count_date VARCHAR(50) NOT NULL DEFAULT '',
    PRIMARY KEY (uid, type)
);

ALTER TABLE user_achievement_reward
    ADD COLUMN IF NOT EXISTS is_deleted BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE user_achievement_reward
    ADD COLUMN IF NOT EXISTS last_count_date VARCHAR(50) NOT NULL DEFAULT '';

-- Table: user_daily_data
-- Stores the latest per-user daily data (one row per user); replaced wholesale on push.
-- Row absent = no saved data (pull returns null).
drop table if exists user_daily_data;
CREATE TABLE user_daily_data
(
    uid                    INTEGER          PRIMARY KEY,
    date                   TEXT             NOT NULL,
    star_core              INTEGER          NOT NULL DEFAULT 0,
    step                   INTEGER          NOT NULL DEFAULT 0,
    kcal                   INTEGER          NOT NULL DEFAULT 0,
    star_core_claimed_mask INTEGER          NOT NULL DEFAULT 0,
    step_claimed_mask      INTEGER          NOT NULL DEFAULT 0,
    kcal_claimed_mask      INTEGER          NOT NULL DEFAULT 0,
    feeding_unlock         INTEGER          NOT NULL DEFAULT 0,
    kcal_unlock            INTEGER          NOT NULL DEFAULT 0,
    kcal_time_unlock       DOUBLE PRECISION NOT NULL DEFAULT 0,
    walking_unlock         INTEGER          NOT NULL DEFAULT 0,
    walking_time_unlock    DOUBLE PRECISION NOT NULL DEFAULT 0,
    last_update            BIGINT           NOT NULL DEFAULT 0
);