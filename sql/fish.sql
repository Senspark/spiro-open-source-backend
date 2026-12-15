-- Chạy lại script này khi muốn tạo lại toàn bộ database cho toàn bộ tính năng liên quan tới FISH
-- Sẽ xoá toàn bộ database local liên quan tới FISH để tạo lại table mới


-- TẠO CÁC TABLE CONFIG CHO TÍNH NĂNG FISH
--

-- table config for all item
drop table if exists config_item_price;
CREATE TABLE config_item_price
(
    item_type       INT PRIMARY KEY,
    item_name       VARCHAR(50) NOT NULL,
    price_ron       DOUBLE PRECISION,
    price_spirit    DOUBLE PRECISION,
    price_star_core DOUBLE PRECISION
);

INSERT INTO config_item_price (item_type, item_name, price_ron, price_spirit, price_star_core)
VALUES (1, 'fish_tank', 0.5, null, 50),
       (2, 'fish', 0.04, null, 4),
       (3, 'landscape', 0.06, null, 6),
       (4, 'sneaker', 0.5, null, 50),
       (5, 'insole', 0.4, null, 40);

COMMENT ON COLUMN config_item_price.item_name IS 'Tên này chỉ để dễ xem trong database';
COMMENT ON COLUMN config_item_price.price_ron IS 'Để null nếu item ko thể mua bằng loại tiền này';
COMMENT ON COLUMN config_item_price.price_spirit IS 'Để null nếu item ko thể mua bằng loại tiền này';
COMMENT ON COLUMN config_item_price.price_star_core IS 'Để null nếu item ko thể mua bằng loại tiền này';


drop table if exists config_fish_tank;
-- table config fish tank
CREATE TABLE config_fish_tank
(
    item_id      INT PRIMARY KEY,
    item_type    INT              NOT NULL DEFAULT 1,
    rarity       SMALLINT         NOT NULL,
    weight       INT              NOT NULL,
    min_base     DOUBLE PRECISION NOT NULL,
    max_base     DOUBLE PRECISION NOT NULL,
    min_capacity INT              NOT NULL,
    max_capacity INT              NOT NULL,
    decor_slot   INT              NOT NULL,
    drop_rate    DOUBLE PRECISION NOT NULL
);

COMMENT ON COLUMN config_fish_tank.rarity IS
    '0-common, 1-rare, 2-super_rare, 3-epic, 4-legend, 5-super_legend';
COMMENT ON COLUMN config_fish_tank.decor_slot IS 'Số item tiểu cảnh tối đa có thể để';


-- Thêm config cho table config_fish_tank
INSERT INTO config_fish_tank (item_id, item_type, rarity, weight, min_base, max_base, min_capacity, max_capacity,
                              decor_slot, drop_rate)
VALUES (1, 1, 1, 1, 0.1280, 0.1856, 70, 98, 8, 84.01),
       (2, 1, 2, 2, 0.1856, 0.2691, 105, 150, 12, 10.50),
       (3, 1, 3, 3, 0.2691, 0.3902, 160, 224, 16, 3.11),
       (4, 1, 4, 4, 0.3902, 0.5658, 238, 323, 20, 1.31),
       (5, 1, 5, 5, 0.5658, 0.8204, 342, 486, 24, 0.67),
       (6, 1, 6, 6, 0.8204, 1.1896, 513, 722, 28, 0.39);


-- table config fish
drop table if exists config_fish;
CREATE TABLE config_fish
(
    item_id    INT PRIMARY KEY,
    item_type  INT              NOT NULL DEFAULT 2,
    rarity     SMALLINT         NOT NULL,
    weight     INT              NOT NULL,
    drop_rate  DOUBLE PRECISION NOT NULL,
    bonus_rate DOUBLE PRECISION NOT NULL,
    decor_slot INT              NOT NULL
);
COMMENT ON COLUMN config_fish.rarity IS
    '0-common, 1-rare, 2-super_rare, 3-epic, 4-legend, 5-super_legend';
COMMENT ON COLUMN config_fish.decor_slot IS 'Số slot trang trí mà cá này chiếm dụng';

-- Thêm data config cho table config_fish
INSERT INTO config_fish (item_id, item_type, rarity, weight, drop_rate, bonus_rate, decor_slot)
VALUES (1, 2, 1, 1, 84.01, 0.10, 1),
       (2, 2, 2, 2, 10.50, 0.3, 2),
       (3, 2, 3, 3, 3.11, 0.5, 3),
       (4, 2, 4, 4, 1.31, 0.7, 4),
       (5, 2, 5, 5, 0.67, 0.95, 5),
       (6, 2, 6, 6, 0.39, 1.2, 6);


-- table config landscape (tiểu cảnh trang trí trong hồ cá)
drop table if exists config_landscape;
CREATE TABLE config_landscape
(
    item_id    INT PRIMARY KEY,
    item_type  INT              NOT NULL Default 3,
    rarity     SMALLINT         NOT NULL,
    weight     INT              NOT NULL,
    drop_rate  DOUBLE PRECISION NOT NULL,
    bonus_rate DOUBLE PRECISION NOT NULL,
    slot       INT              NOT NULL
);

COMMENT ON COLUMN config_landscape.rarity IS
    '0-common, 1-rare, 2-super_rare, 3-epic, 4-legend, 5-super_legend';
COMMENT ON COLUMN config_landscape.slot IS 'Số slot mà item này chiếm dụng';

-- Thêm data cho table config_landscape
INSERT INTO config_landscape (item_id, item_type, rarity, weight, drop_rate, bonus_rate, slot)
VALUES (1, 3, 1, 1, 84.01, 0.1, 1),
       (2, 3, 2, 2, 10.50, 0.3, 2),
       (3, 3, 3, 3, 3.11, 0.5, 3),
       (4, 3, 4, 4, 1.31, 0.7, 4),
       (5, 3, 5, 5, 0.67, 0.95, 5),
       (6, 3, 6, 6, 0.39, 1.2, 6);



--
-- TẠO CÁC TABLE CHO USER DATA
--

drop table if exists user_fish_tank;
-- table user fish tank
CREATE TABLE user_fish_tank
(
    id                 BIGINT   NOT NULL,
    uid                BIGINT   NOT NULL,
    item_id            INT      NOT NULL,
    rarity             SMALLINT NOT NULL,
    image_id           INT      NOT NULL,
    star_core_capacity INT      NOT NULL,
    current_star_core  DOUBLE PRECISION DEFAULT 0,
    current_decor_slot INT              DEFAULT 0,
    last_claim_time    TIMESTAMPTZ      DEFAULT NULL,
    active             BOOLEAN          DEFAULT FALSE,
    is_background      BOOLEAN          DEFAULT FALSE,
    can_active         BOOLEAN          DEFAULT TRUE,
    list_fist          VARCHAR,
    list_landscape     VARCHAR,
    background_path    VARCHAR          NOT NULL DEFAULT '',
    pedestal_id        INT,
    is_deleted         BOOLEAN          DEFAULT FALSE,
    UNIQUE (id, uid)
);

COMMENT ON COLUMN user_fish_tank.item_id IS 'Item của loại này: fish tank common, fish tank rare,...';
COMMENT ON COLUMN user_fish_tank.last_claim_time IS 'Thời gian claim gần nhất';
COMMENT ON COLUMN user_fish_tank.list_fist IS 'Danh sách cá đang dùng cho hồ này: id1,id2,id3';
COMMENT ON COLUMN user_fish_tank.list_landscape IS 'Danh sách tiểu cảnh đang dùng cho hồ này: id1,id2,id3';
COMMENT ON COLUMN user_fish_tank.background_path IS 'Path to the background image/asset for this fish tank';

drop table if exists user_fish;
-- table user fish
CREATE TABLE user_fish
(
    id              BIGINT   NOT NULL,
    uid             BIGINT   NOT NULL,
    item_id         INT      NOT NULL,
    fish_tank_id    INT,
    rarity          SMALLINT NOT NULL,
    image_id        INT      NOT NULL,
    renderer_type   INT      NOT NULL,
    renderer_fin    INT      NOT NULL,
    renderer_tail   INT      NOT NULL,
    renderer_animation VARCHAR,
    is_deleted      BOOLEAN DEFAULT FALSE,
    UNIQUE (id, uid)
);

COMMENT ON COLUMN user_fish.item_id IS 'Item của loại này: fish common, fish rare,...';
COMMENT ON COLUMN user_fish.renderer_type IS 'Renderer type for fish appearance';
COMMENT ON COLUMN user_fish.renderer_fin IS 'Renderer fin style for fish appearance';
COMMENT ON COLUMN user_fish.renderer_tail IS 'Renderer tail style for fish appearance';
COMMENT ON COLUMN user_fish.renderer_animation IS 'Animation style for fish, can be null';

drop table if exists user_landscape;
-- table user landscape
CREATE TABLE user_landscape
(
    id           BIGINT   NOT NULL,
    uid          BIGINT   NOT NULL,
    item_id      INT      NOT NULL,
    name         VARCHAR  NOT NULL,
    fish_tank_id INT,
    rarity       SMALLINT NOT NULL,
    image_id     INT      NOT NULL,
    position     INT,
    use_animation BOOLEAN DEFAULT FALSE,
    creature     JSONB,
    is_deleted   BOOLEAN DEFAULT FALSE,
    UNIQUE (id, uid)
);


COMMENT ON COLUMN user_landscape.item_id IS 'Item của loại này: landscape common, landscape rare,...';
COMMENT ON COLUMN user_landscape.position IS 'Vị trí tiểu cảnh này trong hồ: x,y';
COMMENT ON COLUMN user_landscape.use_animation IS 'Whether to use animation for this landscape';
COMMENT ON COLUMN user_landscape.creature IS 'Creature data stored as JSON, can be null';

