-- Chạy lại script này khi muốn tạo lại toàn bộ database cho toàn bộ tính năng liên quan tới RANKING
-- Sẽ xoá toàn bộ database local liên quan tới RANKING để tạo lại table mới

--
-- TẠO CÁC TABLE CONFIG CHO TÍNH NĂNG RANKING
--
drop table if exists user_ranking;
CREATE TABLE user_ranking
(
    uid       INT NOT NULL,
    user_name VARCHAR NOT NULL,
    star_core DOUBLE PRECISION DEFAULT 0,
    season    INT NOT NULL,
    UNIQUE (uid, user_name, season)
);

-- v2: same data, but keyed on (uid, season) only - the server now reads/writes this table,
-- the original user_ranking above is left untouched.
drop table if exists user_ranking_2;
CREATE TABLE user_ranking_2
(
    uid       INT NOT NULL,
    user_name VARCHAR NOT NULL,
    star_core DOUBLE PRECISION DEFAULT 0,
    season    INT NOT NULL,
    UNIQUE (uid, season)
);

drop table if exists config_ranking;
CREATE TABLE config_ranking
(
    season     INT PRIMARY KEY,
    start_date TIMESTAMPTZ,
    end_date   TIMESTAMPTZ,
    is_started BOOLEAN DEFAULT FALSE
);


-- Thời gian của 1 season (ngày)
INSERT INTO game_config (key, value)
VALUES ('ranking_duration', '27')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;

-- Số user tối đa mà server sẽ query database và response về client
INSERT INTO game_config (key, value)
VALUES ('max_ranking_response', '1200')
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value;


--New
drop table if exists user_ranking_lifetime;
CREATE TABLE user_ranking_lifetime
(
    uid       INT NOT NULL,
    user_name VARCHAR NOT NULL,
    star_core DOUBLE PRECISION DEFAULT 0,
    UNIQUE (uid, user_name)
);

-- v2: same data, but keyed on uid only - the server now reads/writes this table, the
-- original user_ranking_lifetime above is left untouched.
drop table if exists user_ranking_lifetime_2;
CREATE TABLE user_ranking_lifetime_2
(
    uid       INT NOT NULL,
    user_name VARCHAR NOT NULL,
    star_core DOUBLE PRECISION DEFAULT 0,
    UNIQUE (uid)
);


-- Cần chỉnh lại ngày cho phù hợp với thời gian release production
-- Mùa bắt đầu ngày 1 và kết thúc vào ngày 27 của tháng đó
INSERT INTO public.config_ranking (season, start_date, end_date, is_started)
VALUES (1, '2025-07-01 00:00:00.000000 +00:00', '2025-07-27 23:59:59.000000 +00:00', false);