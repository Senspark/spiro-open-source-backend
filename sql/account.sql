-- For user balance
-- Enable necessary extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Create custom types
DO
$$
    BEGIN
        CREATE TYPE token_type AS ENUM ('star', 'spirit', 'token');
    EXCEPTION
        WHEN duplicate_object THEN NULL;
    END
$$;

-- Table: user_data
-- NOTE: no longer dropped on each run - this table holds real user data in production/dev.
-- CREATE TABLE IF NOT EXISTS handles fresh installs; ALTER TABLE ADD COLUMN IF NOT EXISTS
-- below handles adding new columns to a database that already has this table.
CREATE TABLE IF NOT EXISTS user_data
(
    uid               BIGSERIAL PRIMARY KEY,
    guest_name        VARCHAR(100) UNIQUE,
    user_name         VARCHAR(100) UNIQUE,
    client_secret     VARCHAR,
    secret_created_at TIMESTAMPTZ,
    email             VARCHAR(100) UNIQUE,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_login        TIMESTAMPTZ,
    last_logout       TIMESTAMPTZ
);

COMMENT ON COLUMN user_data.uid IS 'Unique user identifier';
COMMENT ON COLUMN user_data.guest_name IS 'Guest user display name';
COMMENT ON COLUMN user_data.user_name IS 'Registered user name';
COMMENT ON COLUMN user_data.client_secret IS 'Client secret for authentication';
COMMENT ON COLUMN user_data.secret_created_at IS 'Timestamp when client secret was created';
COMMENT ON COLUMN user_data.email IS 'Google email address (optional). UNIQUE: one Google address can belong to only one account. Written by the Google paths only (login_google/link_google/force_login_google) - Apple keeps its address in user_link.apple_email, so the same person can hold an Apple account and a Google account independently.';
COMMENT ON COLUMN user_data.created_at IS 'Account creation timestamp';
COMMENT ON COLUMN user_data.updated_at IS 'Last update timestamp';
COMMENT ON COLUMN user_data.last_login IS 'Last login timestamp';
COMMENT ON COLUMN user_data.last_logout IS 'Last logout timestamp';

CREATE INDEX IF NOT EXISTS idx_user_data_uid ON user_data (uid);

-- Table: user_link
-- NOTE: no longer dropped on each run - same reasoning as user_data above.
CREATE TABLE IF NOT EXISTS user_link
(
    uid           BIGINT PRIMARY KEY REFERENCES user_data (uid),
    google_id     VARCHAR UNIQUE,
    email         VARCHAR(100) UNIQUE,
    client_secret VARCHAR,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Apple sign-in columns - added via ALTER so they apply to a database that already has
-- user_link from before this change, without dropping the table (and its data).
ALTER TABLE user_link
    ADD COLUMN IF NOT EXISTS last_jwt VARCHAR(20),
    ADD COLUMN IF NOT EXISTS apple_id VARCHAR UNIQUE,
    ADD COLUMN IF NOT EXISTS apple_email VARCHAR(100),
    ADD COLUMN IF NOT EXISTS apple_full_name VARCHAR(255),
    ADD COLUMN IF NOT EXISTS last_apple_jwt VARCHAR(20);

COMMENT ON COLUMN user_link.uid IS 'Unique user identifier';
COMMENT ON COLUMN user_link.google_id IS 'Google account identifier';
COMMENT ON COLUMN user_link.email IS 'User email address';
COMMENT ON COLUMN user_link.client_secret IS 'Client secret for authentication';
COMMENT ON COLUMN user_link.last_jwt IS 'Last 20 characters of the verified Google JWT, used for cheap unlink verification';
COMMENT ON COLUMN user_link.apple_id IS 'Apple account identifier (the JWT "sub" claim)';
COMMENT ON COLUMN user_link.apple_email IS 'User email address from Apple. Not unique: Apple only returns it on the first authorization, and private-relay emails are not a reliable uniqueness key. This is the ONLY place an Apple address is stored - it is never copied into user_data.email, which is the Google identity.';
COMMENT ON COLUMN user_link.apple_full_name IS 'User full name from Apple. Only returned on the first authorization, so it is preserved (not overwritten with NULL) on subsequent logins';
COMMENT ON COLUMN user_link.last_apple_jwt IS 'Last 20 characters of the verified Apple identity token, used for cheap unlink verification';

CREATE INDEX IF NOT EXISTS idx_user_link_uid ON user_link (uid);

-- Table: user_link_deleted
-- NOTE: no longer dropped on each run - it is an audit trail of past unlinks, deleting it
-- would destroy that history.
CREATE TABLE IF NOT EXISTS user_link_deleted
(
    uid           BIGINT      NOT NULL REFERENCES user_data (uid),
    google_id     VARCHAR,
    email         VARCHAR(100),
    client_secret VARCHAR,
    deleted_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE user_link_deleted
    ADD COLUMN IF NOT EXISTS apple_id VARCHAR,
    ADD COLUMN IF NOT EXISTS apple_email VARCHAR(100),
    ADD COLUMN IF NOT EXISTS apple_full_name VARCHAR(255);

COMMENT ON COLUMN user_link_deleted.uid IS 'User identifier';
COMMENT ON COLUMN user_link_deleted.google_id IS 'Google account identifier';
COMMENT ON COLUMN user_link_deleted.email IS 'User email address';
COMMENT ON COLUMN user_link_deleted.client_secret IS 'Client secret for authentication';
COMMENT ON COLUMN user_link_deleted.apple_id IS 'Apple account identifier';
COMMENT ON COLUMN user_link_deleted.apple_email IS 'User email address from Apple';
COMMENT ON COLUMN user_link_deleted.apple_full_name IS 'User full name from Apple';
COMMENT ON COLUMN user_link_deleted.deleted_at IS 'Timestamp when the link was deleted';

-- Function: user_register_vv2
CREATE OR REPLACE FUNCTION user_register_v2(
    p_guest_name VARCHAR,
    p_client_secret VARCHAR,
    p_ip_address VARCHAR,
    p_device_info VARCHAR
)
    RETURNS TABLE
            (
                uid        BIGINT,
                guest_name VARCHAR
            )
    LANGUAGE plpgsql
AS
$$
DECLARE
    v_uid BIGINT;
BEGIN
    -- Insert new user into user_data table
    INSERT INTO user_data (guest_name, user_name, client_secret, secret_created_at, last_login)
    VALUES (p_guest_name,
            p_guest_name,
            p_client_secret,
            CURRENT_TIMESTAMP,
            CURRENT_TIMESTAMP)
    RETURNING user_data.uid INTO v_uid;

    -- Insert into user_link table with the new uid and client_secret
    INSERT INTO user_link (uid, client_secret)
    VALUES (v_uid, p_client_secret);

    -- Log access
    INSERT INTO user_account_access_log (uid, login_at, ip_address, device_info)
    VALUES (v_uid, CURRENT_TIMESTAMP, p_ip_address, p_device_info);

    -- Return user info
    RETURN QUERY
        SELECT ud.uid,
               ud.guest_name
        FROM user_data ud
        WHERE ud.uid = v_uid;
END;
$$;


COMMENT ON FUNCTION user_register_v2(VARCHAR, VARCHAR, VARCHAR, VARCHAR) IS 'Register a new guest user in user_data table';

-- Function: link_google
drop function if exists link_google;
CREATE OR REPLACE FUNCTION link_google(
    p_uid BIGINT,
    p_google_id VARCHAR,
    p_email VARCHAR,
    p_client_secret VARCHAR,
    p_last_jwt VARCHAR
)
    RETURNS TABLE
            (
                out_uid        bigint,
                out_guest_name varchar,
                out_google_id  varchar,
                out_email      varchar
            )
    LANGUAGE plpgsql
AS
$$
BEGIN
    -- user_data.email is the Google identity and is UNIQUE: another account may already own
    -- this address. Fail fast with a readable message instead of tripping user_data_email_key.
    -- The API pre-check (canBeLinked) normally catches this; this closes the check-then-write
    -- race against a concurrent Google login/link using the same address.
    IF EXISTS (SELECT 1 FROM user_data ud WHERE ud.email = p_email AND ud.uid <> p_uid) THEN
        RAISE EXCEPTION 'link_google: email % is already linked to another account', p_email
            USING ERRCODE = 'unique_violation';
    END IF;

    -- Insert or update user_link on conflict with uid
    INSERT INTO user_link (uid, google_id, email, client_secret, last_jwt)
    VALUES (p_uid, p_google_id, p_email, p_client_secret, p_last_jwt)
    ON CONFLICT (uid)
        DO UPDATE SET google_id     = EXCLUDED.google_id,
                      email         = EXCLUDED.email,
                      client_secret = EXCLUDED.client_secret,
                      last_jwt      = EXCLUDED.last_jwt,
                      updated_at    = CURRENT_TIMESTAMP;

    -- Update user_data with email
    UPDATE user_data
    SET email      = p_email,
        updated_at = CURRENT_TIMESTAMP
    WHERE user_data.uid = p_uid;

    -- Return the inserted/updated data
    RETURN QUERY
        SELECT ul.uid           AS uid,
               ul.google_id     AS google_id,
               ul.email         AS email,
               ul.client_secret AS client_secret
        FROM user_link ul
        WHERE ul.uid = p_uid;
END;
$$;

COMMENT ON FUNCTION link_google(BIGINT, VARCHAR, VARCHAR, VARCHAR, VARCHAR) IS 'Link Google account to user and update user email. Uses ON CONFLICT (uid) to update existing records.';

-- Function: un_link_google
CREATE OR REPLACE FUNCTION un_link_google(
    p_uid BIGINT
)
    RETURNS VOID
    LANGUAGE plpgsql
AS
$$
BEGIN
    -- Insert current data into user_link_deleted before removing
    INSERT INTO user_link_deleted (uid, google_id, email, client_secret)
    SELECT uid, google_id, email, client_secret
    FROM user_link
    WHERE user_link.uid = p_uid
      AND (google_id IS NOT NULL OR email IS NOT NULL);

    -- Update user_link to remove google_id, email and the jwt fingerprint
    UPDATE user_link
    SET google_id  = NULL,
        email      = NULL,
        last_jwt   = NULL,
        updated_at = CURRENT_TIMESTAMP
    WHERE user_link.uid = p_uid;

    -- Update user_data to remove email
    UPDATE user_data
    SET email      = NULL,
        updated_at = CURRENT_TIMESTAMP
    WHERE user_data.uid = p_uid;
END;
$$;

COMMENT ON FUNCTION un_link_google(BIGINT) IS 'Unlink Google account from user and remove email from user_link and user_data tables. Saves deleted data to user_link_deleted before removal.';

-- Function: login_google
drop function if exists login_google;
CREATE OR REPLACE FUNCTION login_google(
    p_guest_name VARCHAR,
    p_email VARCHAR,
    p_google_id VARCHAR,
    p_client_secret VARCHAR,
    p_ip_address VARCHAR,
    p_device_info VARCHAR,
    p_last_jwt VARCHAR
)
    RETURNS TABLE
            (
                out_uid        bigint,
                out_guest_name varchar,
                out_user_name  varchar,
                out_google_id  varchar,
                out_email      varchar
            )
    LANGUAGE plpgsql
AS
$$
DECLARE
    v_uid        BIGINT;
    v_guest_name VARCHAR;
BEGIN
    -- user_data.email is the Google identity and is UNIQUE: another account may already own
    -- this address. Check before registering, so we never create a user and then trip
    -- user_data_email_key. The API pre-check (canEmailBeLinked) normally catches this; this
    -- closes the race against a concurrent Google login using the same address.
    IF EXISTS (SELECT 1 FROM user_data ud WHERE ud.email = p_email) THEN
        RAISE EXCEPTION 'login_google: email % is already linked to another account', p_email
            USING ERRCODE = 'unique_violation';
    END IF;

    -- Call user_register_v2 function to create new user
    BEGIN
        SELECT ur.uid, ur.guest_name
        INTO v_uid, v_guest_name
        FROM user_register_v2(p_guest_name, p_client_secret, p_ip_address, p_device_info) AS ur;

        IF v_uid IS NULL THEN
            RAISE EXCEPTION 'login_google: Failed to register user - user_register_v2 returned NULL';
        END IF;

    EXCEPTION
        WHEN OTHERS THEN
            RAISE EXCEPTION 'login_google: Failed to register user - %', SQLERRM;
    END;

    -- Insert into user_link table with google_id and email, update on conflict
    INSERT INTO user_link (uid, google_id, email, client_secret, last_jwt)
    VALUES (v_uid, p_google_id, p_email, p_client_secret, p_last_jwt)
    ON CONFLICT (uid)
        DO UPDATE SET google_id     = EXCLUDED.google_id,
                      email         = EXCLUDED.email,
                      client_secret = EXCLUDED.client_secret,
                      last_jwt      = EXCLUDED.last_jwt,
                      updated_at    = CURRENT_TIMESTAMP;

    -- Update user_data with email
    UPDATE user_data
    SET email      = p_email,
        updated_at = CURRENT_TIMESTAMP
    WHERE user_data.uid = v_uid;

    -- Return the user data
    RETURN QUERY
        SELECT ud.uid,
               ud.guest_name,
               ud.user_name,
               p_google_id,
               p_email
        FROM user_data ud
        WHERE ud.uid = v_uid;
END;
$$;

COMMENT ON FUNCTION login_google(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) IS 'Register a new user via Google login. Creates user account and links Google credentials. Uses ON CONFLICT (uid) to update existing user_link records.';


-- Function: force_login_google
drop function if exists force_login_google;
CREATE OR REPLACE FUNCTION force_login_google(
    p_uid BIGINT,
    p_email VARCHAR,
    p_google_id VARCHAR,
    p_new_client_secret VARCHAR,
    p_last_jwt VARCHAR
)
    RETURNS TABLE
            (
                out_uid           BIGINT,
                out_user_name     VARCHAR,
                out_guest_name    VARCHAR,
                out_client_secret VARCHAR,
                out_google_id     VARCHAR,
                out_email         VARCHAR
            )
    LANGUAGE plpgsql
AS
$$
BEGIN
    -- Update or insert into user_link
    INSERT INTO user_link (uid, google_id, email, client_secret, last_jwt)
    VALUES (p_uid, p_google_id, p_email, p_new_client_secret, p_last_jwt)
    ON CONFLICT (uid)
        DO UPDATE SET google_id     = EXCLUDED.google_id,
                      email         = EXCLUDED.email,
                      client_secret = EXCLUDED.client_secret,
                      last_jwt      = EXCLUDED.last_jwt,
                      updated_at    = CURRENT_TIMESTAMP;

    -- Update client_secret in user_data
    UPDATE user_data
    SET client_secret     = p_new_client_secret,
        email             = p_email,
        secret_created_at = CURRENT_TIMESTAMP,
        updated_at        = CURRENT_TIMESTAMP
    WHERE user_data.uid = p_uid;

    -- Return the updated data from both tables
    RETURN QUERY
        SELECT ud.uid,
               ud.user_name,
               ud.guest_name,
               ud.client_secret,
               ul.google_id,
               ul.email
        FROM user_data ud
                 INNER JOIN user_link ul ON ud.uid = ul.uid
        WHERE ud.uid = p_uid;
END;
$$;

COMMENT ON FUNCTION force_login_google(BIGINT, VARCHAR, VARCHAR, VARCHAR, VARCHAR) IS 'Force update Google account link and client secret for a user, overwriting existing data if necessary. Uses ON CONFLICT (uid) to update existing records. Returns complete user data including user_name and guest_name.';

-- Function: link_apple
-- Unlike link_google, p_email/p_full_name may be NULL (Apple only returns them on the
-- user's first authorization), so they are merged with COALESCE instead of blindly overwritten.
drop function if exists link_apple;
CREATE OR REPLACE FUNCTION link_apple(
    p_uid BIGINT,
    p_apple_id VARCHAR,
    p_email VARCHAR,
    p_full_name VARCHAR,
    p_client_secret VARCHAR,
    p_last_apple_jwt VARCHAR
)
    RETURNS TABLE
            (
                out_uid        bigint,
                out_guest_name varchar,
                out_apple_id   varchar,
                out_email      varchar
            )
    LANGUAGE plpgsql
AS
$$
BEGIN
    -- Insert or update user_link on conflict with uid
    INSERT INTO user_link (uid, apple_id, apple_email, apple_full_name, client_secret, last_apple_jwt)
    VALUES (p_uid, p_apple_id, p_email, p_full_name, p_client_secret, p_last_apple_jwt)
    ON CONFLICT (uid)
        DO UPDATE SET apple_id        = EXCLUDED.apple_id,
                      apple_email     = COALESCE(EXCLUDED.apple_email, user_link.apple_email),
                      apple_full_name = COALESCE(EXCLUDED.apple_full_name, user_link.apple_full_name),
                      client_secret   = EXCLUDED.client_secret,
                      last_apple_jwt  = EXCLUDED.last_apple_jwt,
                      updated_at      = CURRENT_TIMESTAMP;

    -- Apple never writes user_data.email: that column is the Google identity and is UNIQUE,
    -- so an Apple address landing there would block the same person from signing in with
    -- Google. The Apple address lives only in user_link.apple_email.
    UPDATE user_data
    SET updated_at = CURRENT_TIMESTAMP
    WHERE user_data.uid = p_uid;

    -- Return the inserted/updated data
    RETURN QUERY
        SELECT ul.uid           AS uid,
               ud.guest_name    AS guest_name,
               ul.apple_id      AS apple_id,
               ul.apple_email   AS email
        FROM user_link ul
                 JOIN user_data ud ON ud.uid = ul.uid
        WHERE ul.uid = p_uid;
END;
$$;

COMMENT ON FUNCTION link_apple(BIGINT, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) IS 'Link Apple account to user. Stores the address in user_link.apple_email only - user_data.email is the Google identity and is never written by an Apple path. Preserves existing apple_email/apple_full_name when the call does not supply a new value (Apple only sends them on first authorization).';

-- Function: un_link_apple
CREATE OR REPLACE FUNCTION un_link_apple(
    p_uid BIGINT
)
    RETURNS VOID
    LANGUAGE plpgsql
AS
$$
BEGIN
    -- Insert current data into user_link_deleted before removing
    INSERT INTO user_link_deleted (uid, apple_id, apple_email, apple_full_name, client_secret)
    SELECT uid, apple_id, apple_email, apple_full_name, client_secret
    FROM user_link
    WHERE user_link.uid = p_uid
      AND (apple_id IS NOT NULL OR apple_email IS NOT NULL);

    -- Update user_link to remove apple_id, apple_email, apple_full_name and the jwt fingerprint
    UPDATE user_link
    SET apple_id        = NULL,
        apple_email     = NULL,
        apple_full_name = NULL,
        last_apple_jwt  = NULL,
        updated_at      = CURRENT_TIMESTAMP
    WHERE user_link.uid = p_uid;

    -- user_data.email is not touched: Apple never sets it (it is the Google identity column),
    -- so there is nothing Apple-owned to clear here.
END;
$$;

COMMENT ON FUNCTION un_link_apple(BIGINT) IS 'Unlink Apple account from user and remove apple_email/apple_full_name. Never touches user_data.email, which belongs to the Google identity. Saves deleted data to user_link_deleted before removal.';

-- Function: login_apple
drop function if exists login_apple;
CREATE OR REPLACE FUNCTION login_apple(
    p_guest_name VARCHAR,
    p_email VARCHAR,
    p_apple_id VARCHAR,
    p_full_name VARCHAR,
    p_client_secret VARCHAR,
    p_ip_address VARCHAR,
    p_device_info VARCHAR,
    p_last_apple_jwt VARCHAR
)
    RETURNS TABLE
            (
                out_uid        bigint,
                out_guest_name varchar,
                out_user_name  varchar,
                out_apple_id   varchar,
                out_email      varchar,
                out_full_name  varchar
            )
    LANGUAGE plpgsql
AS
$$
DECLARE
    v_uid        BIGINT;
    v_guest_name VARCHAR;
BEGIN
    -- Call user_register_v2 function to create new user
    BEGIN
        SELECT ur.uid, ur.guest_name
        INTO v_uid, v_guest_name
        FROM user_register_v2(p_guest_name, p_client_secret, p_ip_address, p_device_info) AS ur;

        IF v_uid IS NULL THEN
            RAISE EXCEPTION 'login_apple: Failed to register user - user_register_v2 returned NULL';
        END IF;

    EXCEPTION
        WHEN OTHERS THEN
            RAISE EXCEPTION 'login_apple: Failed to register user - %', SQLERRM;
    END;

    -- Insert into user_link table with apple_id, email and full_name, update on conflict
    INSERT INTO user_link (uid, apple_id, apple_email, apple_full_name, client_secret, last_apple_jwt)
    VALUES (v_uid, p_apple_id, p_email, p_full_name, p_client_secret, p_last_apple_jwt)
    ON CONFLICT (uid)
        DO UPDATE SET apple_id        = EXCLUDED.apple_id,
                      apple_email     = COALESCE(EXCLUDED.apple_email, user_link.apple_email),
                      apple_full_name = COALESCE(EXCLUDED.apple_full_name, user_link.apple_full_name),
                      client_secret   = EXCLUDED.client_secret,
                      last_apple_jwt  = EXCLUDED.last_apple_jwt,
                      updated_at      = CURRENT_TIMESTAMP;

    -- Apple never writes user_data.email: that column is the Google identity and is UNIQUE,
    -- so an Apple address landing there would block the same person from signing in with
    -- Google. The Apple address lives only in user_link.apple_email.
    UPDATE user_data
    SET updated_at = CURRENT_TIMESTAMP
    WHERE user_data.uid = v_uid;

    -- Return the user data
    RETURN QUERY
        SELECT ud.uid,
               ud.guest_name,
               ud.user_name,
               p_apple_id,
               p_email,
               p_full_name
        FROM user_data ud
        WHERE ud.uid = v_uid;
END;
$$;

COMMENT ON FUNCTION login_apple(VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) IS 'Register a new user via Apple login. Creates user account and links Apple credentials. Uses ON CONFLICT (uid) to update existing user_link records.';


-- Function: force_login_apple
drop function if exists force_login_apple;
CREATE OR REPLACE FUNCTION force_login_apple(
    p_uid BIGINT,
    p_email VARCHAR,
    p_apple_id VARCHAR,
    p_full_name VARCHAR,
    p_new_client_secret VARCHAR,
    p_last_apple_jwt VARCHAR
)
    RETURNS TABLE
            (
                out_uid           BIGINT,
                out_user_name     VARCHAR,
                out_guest_name    VARCHAR,
                out_client_secret VARCHAR,
                out_apple_id      VARCHAR,
                out_email         VARCHAR
            )
    LANGUAGE plpgsql
AS
$$
BEGIN
    -- Update or insert into user_link
    INSERT INTO user_link (uid, apple_id, apple_email, apple_full_name, client_secret, last_apple_jwt)
    VALUES (p_uid, p_apple_id, p_email, p_full_name, p_new_client_secret, p_last_apple_jwt)
    ON CONFLICT (uid)
        DO UPDATE SET apple_id        = EXCLUDED.apple_id,
                      apple_email     = COALESCE(EXCLUDED.apple_email, user_link.apple_email),
                      apple_full_name = COALESCE(EXCLUDED.apple_full_name, user_link.apple_full_name),
                      client_secret   = EXCLUDED.client_secret,
                      last_apple_jwt  = EXCLUDED.last_apple_jwt,
                      updated_at      = CURRENT_TIMESTAMP;

    -- Update client_secret in user_data. email is deliberately untouched: it is the Google
    -- identity column, the Apple address stays in user_link.apple_email.
    UPDATE user_data
    SET client_secret     = p_new_client_secret,
        secret_created_at = CURRENT_TIMESTAMP,
        updated_at        = CURRENT_TIMESTAMP
    WHERE user_data.uid = p_uid;

    -- Return the updated data from both tables
    RETURN QUERY
        SELECT ud.uid,
               ud.user_name,
               ud.guest_name,
               ud.client_secret,
               ul.apple_id,
               ul.apple_email
        FROM user_data ud
                 INNER JOIN user_link ul ON ud.uid = ul.uid
        WHERE ud.uid = p_uid;
END;
$$;

COMMENT ON FUNCTION force_login_apple(BIGINT, VARCHAR, VARCHAR, VARCHAR, VARCHAR, VARCHAR) IS 'Force update Apple account link and client secret for a user, overwriting apple_id/client_secret but preserving apple_email/apple_full_name when not supplied. Returns complete user data including user_name and guest_name.';

drop table if exists user_account_access_log cascade;
CREATE TABLE user_account_access_log
(
    uid         BIGINT NOT NULL REFERENCES user_data (uid),
    login_at    TIMESTAMPTZ,
    logout_at   TIMESTAMPTZ,
    ip_address  VARCHAR(45),
    device_info VARCHAR(255)
);

-- Indexes for access log
CREATE INDEX idx_access_log_uid ON user_account_access_log (uid);
CREATE INDEX idx_access_log_login_at ON user_account_access_log (login_at);


drop function if exists user_login;
create or replace function user_login(p_username character varying, p_ip_address character varying,
                                      p_device_info character varying)
    returns TABLE
            (
                uid           bigint,
                user_name     character varying,
                guest_name    character varying,
                client_secret character varying,
                created_at    timestamp with time zone,
                last_login    timestamp with time zone,
                last_logout   timestamp with time zone
            )
    language plpgsql
as
$$
DECLARE
    v_uid BIGINT;
BEGIN
    -- Find existing user (no longer creates new users)
    SELECT ua.uid
    INTO v_uid
    FROM user_data ua
    WHERE ua.guest_name = p_username;

-- Return NULL if user doesn't exist
    IF v_uid IS NULL THEN
        RETURN;
    END IF;

    -- Update last login time
    UPDATE user_data ua
    SET last_login = CURRENT_TIMESTAMP
    WHERE ua.uid = v_uid;

-- Log access
    INSERT INTO user_account_access_log (uid, login_at, ip_address, device_info)
    VALUES (v_uid, CURRENT_TIMESTAMP, p_ip_address, p_device_info);

-- Return user info
    RETURN QUERY
        SELECT ua.uid,
               ua.user_name,
               ua.guest_name,
               ua.client_secret,
               ua.created_at,
               ua.last_login,
               ua.last_logout
        FROM user_data ua
        WHERE ua.uid = v_uid;
END;
$$;

drop function if exists user_logout;
create or replace function user_logout(p_uid bigint) returns void
    language plpgsql
as
$$
BEGIN
    -- Update last logout time
    UPDATE user_data
    SET last_logout = CURRENT_TIMESTAMP
    WHERE uid = p_uid;

-- Update the most recent access log entry
    UPDATE user_account_access_log
    SET logout_at = CURRENT_TIMESTAMP
    WHERE uid = p_uid
      AND login_at = (SELECT MAX(login_at)
                      FROM user_account_access_log
                      WHERE uid = p_uid
                        AND logout_at IS NULL);
END;
$$;


-- 3. Table user_balance
drop table if exists user_balance cascade;
CREATE TABLE user_balance
(
    uid        BIGINT           NOT NULL REFERENCES user_data (uid),
    token_type token_type       NOT NULL,
    amount     DOUBLE PRECISION NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (uid, token_type)
);

-- Indexes for user_balance
CREATE INDEX idx_user_balance_uid ON user_balance (uid);
CREATE INDEX idx_user_balance_updated_at ON user_balance (updated_at);

-- 4. Table user_balance_log
drop table if exists user_balance_log cascade;
CREATE TABLE user_balance_log
(
    uid            BIGINT           NOT NULL REFERENCES user_data (uid),
    token_type     token_type       NOT NULL,
    from_amount    DOUBLE PRECISION NOT NULL,
    to_amount      DOUBLE PRECISION NOT NULL,
    amount         DOUBLE PRECISION NOT NULL,
    transaction_id VARCHAR(36)      NOT NULL,
    created_at     TIMESTAMPTZ      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    description    VARCHAR(255)
);

-- Indexes for balance log
CREATE INDEX idx_balance_log_uid ON user_balance_log (uid);
CREATE INDEX idx_balance_log_transaction_id ON user_balance_log (transaction_id);
CREATE INDEX idx_balance_log_created_at ON user_balance_log (created_at);
CREATE INDEX idx_balance_log_uid_token_created ON user_balance_log (uid, token_type, created_at DESC);


-- 5. Table user_transaction_log
drop table if exists user_transaction_log cascade;
CREATE TABLE user_transaction_log
(
    transaction_id VARCHAR(36) NOT NULL,
    uid            BIGINT      NOT NULL REFERENCES user_data (uid),
    type           VARCHAR(50) NOT NULL,
    payload        JSONB       NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (transaction_id, uid)
);

-- Indexes for transaction log
CREATE INDEX idx_transaction_log_uid ON user_transaction_log (uid);
CREATE INDEX idx_transaction_log_type ON user_transaction_log (type);
CREATE INDEX idx_transaction_log_created_at ON user_transaction_log (created_at);
CREATE INDEX idx_transaction_payload_gin ON user_transaction_log USING GIN (payload);


-- Table: user_pre_registration
-- Tracks whether a user has claimed the pre-registration reward. Not dropped on each run -
-- same reasoning as user_data above, this holds real claim state.
CREATE TABLE IF NOT EXISTS user_pre_registration
(
    uid        BIGINT PRIMARY KEY REFERENCES user_data (uid),
    claimed    BOOLEAN     NOT NULL DEFAULT FALSE,
    claimed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON COLUMN user_pre_registration.uid IS 'Unique user identifier';
COMMENT ON COLUMN user_pre_registration.claimed IS 'Whether the pre-registration reward has been claimed';
COMMENT ON COLUMN user_pre_registration.claimed_at IS 'Timestamp when the reward was claimed';

-- Additional utility functions

-- Function to update balance with validation
CREATE OR REPLACE FUNCTION update_user_balance(
    p_uid BIGINT,
    p_token_type token_type,
    p_amount DOUBLE PRECISION,
    p_transaction_id VARCHAR(36),
    p_description VARCHAR(255)
) RETURNS BOOLEAN AS
$$
DECLARE
    v_current_amount DOUBLE PRECISION;
    v_new_amount     DOUBLE PRECISION;
BEGIN
    -- Get current amount with lock
    SELECT amount
    INTO v_current_amount
    FROM user_balance
    WHERE uid = p_uid
      AND token_type = p_token_type
        FOR UPDATE;

-- If balance doesn't exist, create it
    IF v_current_amount IS NULL THEN
        INSERT INTO user_balance (uid, token_type, amount)
        VALUES (p_uid, p_token_type, 0);
        v_current_amount := 0;
    END IF;

-- Calculate new amount
    v_new_amount := v_current_amount + p_amount;

    -- Check for negative balance
    IF v_new_amount < 0 THEN
        RETURN FALSE;
    END IF;

-- Update balance
    UPDATE user_balance
    SET amount     = v_new_amount,
        updated_at = CURRENT_TIMESTAMP
    WHERE uid = p_uid
      AND token_type = p_token_type;

-- Log the transaction
    INSERT INTO user_balance_log (uid, token_type, from_amount, to_amount,
                                  amount, transaction_id, description)
    VALUES (p_uid, p_token_type, v_current_amount, v_new_amount,
            p_amount, p_transaction_id, p_description);

    RETURN TRUE;
END;
$$ LANGUAGE plpgsql;

