-- this have subscription benefit by buy subscription in-game
drop table if exists user_subscription;
CREATE TABLE IF NOT EXISTS user_subscription (
    purchase_token  TEXT PRIMARY KEY,
    uid             BIGINT NOT NULL,
    subscription_id TEXT NOT NULL,
    platform        TEXT NOT NULL DEFAULT 'android',
    status          TEXT NOT NULL,
    expiry_time     TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- status values: 'pending' | 'active' | 'grace_period' | 'on_hold' | 'paused' | 'canceled' | 'expired'

CREATE INDEX IF NOT EXISTS idx_user_subscription_uid ON user_subscription(uid);

-- v2 of the dev-granted premium table: adds explicit expiry support.
-- is_active is the master switch: if false, the user is never premium regardless of
-- is_expired/expired_date. If true, check is_expired: if true, not premium. If false,
-- check expired_date: NULL means never expires; otherwise compare against now().
drop table if exists user_premium_v2;
CREATE TABLE user_premium_v2 (
    uid          BIGINT PRIMARY KEY,
    email        VARCHAR(255),
    create_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    update_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expired_date TIMESTAMPTZ,                        -- NULL = never expires
    is_expired   BOOLEAN NOT NULL DEFAULT FALSE,
    is_active    BOOLEAN NOT NULL DEFAULT TRUE
);
