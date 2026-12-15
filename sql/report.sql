-- Table: client_bug_report
-- Stores crash/bug reports sent by game clients as a fallback/companion to Firebase Crashlytics.
-- Endpoint is unauthenticated (POST /api/bug-report), so there is no FK to user_data - guest_name
-- is a free-text label supplied by the client, not a verified account reference.
--
-- Schema matches AutoBugReporter.cs's payload exactly: source, error, stackTrace, platform,
-- deviceModel, appVersion, guestName, timeUtc. The client does not send a "flow" field, so this
-- table has none (a prior version did - dropped/recreated here to match the client).
--
-- Dedup: repeated reports from the same guest_name with the same error_log do not insert a new
-- row - they increment occurrence_count and bump last_seen_at on the existing row instead (see
-- BugReportRepo.insert). guest_key/error_hash are generated columns that back the unique index
-- driving that upsert: error_log is unbounded TEXT (too large to index directly), and guest_name
-- is nullable (NULLs are never equal to each other in a unique index, so raw (guest_name, error_log)
-- would never dedupe anonymous reports) - COALESCE(guest_name, '') normalizes that.
DROP TABLE IF EXISTS client_bug_report;

CREATE TABLE client_bug_report
(
    id               BIGSERIAL PRIMARY KEY,
    source           VARCHAR(100),
    error_log        TEXT        NOT NULL,
    error_hash       TEXT        GENERATED ALWAYS AS (md5(error_log)) STORED,
    platform         VARCHAR(50),
    guest_name       VARCHAR(100),
    guest_key        TEXT        GENERATED ALWAYS AS (COALESCE(guest_name, '')) STORED,
    device_model     VARCHAR(100),
    app_version      VARCHAR(50),
    time_utc         TIMESTAMPTZ,
    occurrence_count INTEGER     NOT NULL DEFAULT 1,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON COLUMN client_bug_report.id IS 'Unique bug report identifier';
COMMENT ON COLUMN client_bug_report.source IS 'Origin of the report within the client (e.g. subsystem name)';
COMMENT ON COLUMN client_bug_report.error_log IS 'Error message combined with stack trace, as reported by the client';
COMMENT ON COLUMN client_bug_report.error_hash IS 'md5(error_log) - fixed-length dedup/index key, since error_log itself is unbounded TEXT';
COMMENT ON COLUMN client_bug_report.platform IS 'Client platform (e.g. iOS, Android)';
COMMENT ON COLUMN client_bug_report.guest_name IS 'Guest display name reported by the client, if available (not a verified account reference - endpoint is unauthenticated)';
COMMENT ON COLUMN client_bug_report.guest_key IS 'COALESCE(guest_name, '''') - dedup/index key that normalizes anonymous (NULL) guest_name so repeated anonymous reports still dedupe';
COMMENT ON COLUMN client_bug_report.device_model IS 'Client device model';
COMMENT ON COLUMN client_bug_report.app_version IS 'Client app version';
COMMENT ON COLUMN client_bug_report.time_utc IS 'Client-reported UTC timestamp of the error';
COMMENT ON COLUMN client_bug_report.occurrence_count IS 'Number of times this same (guest_key, error_hash) report has been received';
COMMENT ON COLUMN client_bug_report.created_at IS 'Timestamp when the report was first received by the server';
COMMENT ON COLUMN client_bug_report.last_seen_at IS 'Timestamp when this same report was most recently received again';

-- Drives the insert ... on conflict (guest_key, error_hash) do update upsert in BugReportRepo
CREATE UNIQUE INDEX IF NOT EXISTS idx_client_bug_report_dedup ON client_bug_report (guest_key, error_hash);
CREATE INDEX IF NOT EXISTS idx_client_bug_report_created_at ON client_bug_report (created_at);
CREATE INDEX IF NOT EXISTS idx_client_bug_report_guest_name ON client_bug_report (guest_name);
