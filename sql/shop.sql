-- Run this script to create tables for the shop / pack purchases feature
-- Safe to re-run: drops and recreates the table

drop table if exists user_pack_purchases;

CREATE TABLE user_pack_purchases
(
    uid            BIGINT  NOT NULL,
    pack_key       TEXT    NOT NULL,
    expired_date   DATE    NOT NULL,
    purchase_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (uid, pack_key)
);

COMMENT ON TABLE user_pack_purchases IS 'Tracks, per user and pack, the calendar date the purchase block lifts';
COMMENT ON COLUMN user_pack_purchases.expired_date IS 'First calendar date on which the pack is purchasable again; set to CURRENT_DATE + days on push, so it always lands on a midnight boundary regardless of the time of day the purchase happened';
COMMENT ON COLUMN user_pack_purchases.purchase_count IS 'Lifetime count of purchases of this pack by this user; incremented by 1 on every push_pack_purchases';
