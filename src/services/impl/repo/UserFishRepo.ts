import ILogger from "../../ILogger";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import {IQueryExecutor} from "../../IDatabaseManager";

import {
    FishConfig,
    FishTankConfig,
    LandscapeConfig,
    UserFish,
    UserFishTank,
    UserLandscape
} from "../../../data/FishData";
import {arrayToString, emptyString, stringToArray} from "../../../utils/String";
import {toNumberOrNull} from "../../../utils/Number";
import {toTimestampMs} from "../../../utils/Time";

export default class UserFishRepo {
    constructor(private readonly logger: ILogger) {
    }

    async loadFishTankConfig(executor: IQueryExecutor): Promise<Result<Map<number, FishTankConfig>, ApiError>> {
        this.logger.info("Loading FishTank config from database");
        const sql = `SELECT item_id,
                            item_type,
                            rarity,
                            weight,
                            min_base,
                            max_base,
                            min_capacity,
                            max_capacity,
                            decor_slot,
                            drop_rate
                     FROM config_fish_tank;`;
        const resR = await executor.query(sql, []);
        if (resR.isErr()) {
            this.logger.error(`Failed to load FishTank config: ${resR.error.message}`);
            return err(resR.error);
        }
        const map = new Map<number, FishTankConfig>();
        for (const row of resR.value.rows as any[]) {
            const item_id = Number(row.item_id);
            if (Number.isNaN(item_id)) {
                this.logger.error(`Invalid item_id in config_fish_tank row: ${JSON.stringify(row)}`);
                continue;
            }
            const rec: FishTankConfig = {
                itemId: item_id,
                itemType: Number(row.item_type),
                rarity: Number(row.rarity),
                weight: Number(row.weight),
                minBase: Number(row.min_base),
                maxBase: Number(row.max_base),
                minCapacity: Number(row.min_capacity),
                maxCapacity: Number(row.max_capacity),
                decorSlot: Number(row.decor_slot),
                dropRate: Number(row.drop_rate),
            };
            map.set(item_id, rec);
        }
        return ok(map);
    }

    async loadFishConfig(executor: IQueryExecutor): Promise<Result<Map<number, FishConfig>, ApiError>> {
        this.logger.info("Loading Fish config from database");
        const sql = `SELECT item_id, item_type, rarity, weight, drop_rate, bonus_rate, decor_slot
                     FROM config_fish;`;
        const resR = await executor.query(sql, []);
        if (resR.isErr()) {
            this.logger.error(`Failed to load Fish config: ${resR.error.message}`);
            return err(resR.error);
        }
        const map = new Map<number, FishConfig>();
        for (const row of resR.value.rows as any[]) {
            const item_id = Number(row.item_id);
            if (Number.isNaN(item_id)) {
                this.logger.error(`Invalid item_id in config_fish row: ${JSON.stringify(row)}`);
                continue;
            }
            const rec: FishConfig = {
                itemId: item_id,
                itemType: Number(row.item_type),
                rarity: Number(row.rarity),
                weight: Number(row.weight),
                dropRate: Number(row.drop_rate),
                bonusRate: Number(row.bonus_rate),
                decorSlot: Number(row.decor_slot),
            };
            map.set(item_id, rec);
        }
        return ok(map);
    }

    async loadLandscapeConfig(executor: IQueryExecutor): Promise<Result<Map<number, LandscapeConfig>, ApiError>> {
        this.logger.info("Loading Landscape config from database");
        const sql = `SELECT item_id, item_type, rarity, weight, drop_rate, bonus_rate, slot
                     FROM config_landscape;`;
        const resR = await executor.query(sql, []);
        if (resR.isErr()) {
            this.logger.error(`Failed to load Landscape config: ${resR.error.message}`);
            return err(resR.error);
        }
        const map = new Map<number, LandscapeConfig>();
        for (const row of resR.value.rows as any[]) {
            const item_id = Number(row.item_id);
            if (Number.isNaN(item_id)) {
                this.logger.error(`Invalid item_id in config_landscape row: ${JSON.stringify(row)}`);
                continue;
            }
            const rec: LandscapeConfig = {
                itemId: item_id,
                itemType: Number(row.item_type),
                rarity: Number(row.rarity),
                weight: Number(row.weight),
                dropRate: Number(row.drop_rate),
                bonusRate: Number(row.bonus_rate),
                slot: Number(row.slot),
            };
            map.set(item_id, rec);
        }
        return ok(map);
    }


    async getFishFromDb(uid: number, executor: IQueryExecutor): Promise<Result<UserFish[], ApiError>> {
        this.logger.info(`Fetching fishes for user ${uid}`);
        const sql = `SELECT id,
                            item_id,
                            fish_tank_id,
                            rarity,
                            image_id,
                            renderer_type,
                            renderer_fin,
                            renderer_tail,
                            renderer_animation
                     FROM user_fish
                     WHERE uid = $1
                       AND is_deleted = false;`;
        const resR = await executor.query(sql, [uid]);
        if (resR.isErr()) {
            this.logger.error(`Failed to fetch user_fish for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }
        const rows = resR.value.rows as any[];
        const fishes = [] as UserFish[];
        for (const row of rows) {
            try {
                const rec: UserFish = {
                    id: Number(row.id),
                    itemId: Number(row.item_id),
                    fishTankId: toNumberOrNull(row.fish_tank_id) ?? null,
                    rarity: Number(row.rarity),
                    imageId: Number(row.image_id),
                    renderer: {
                        type: Number(row.renderer_type),
                        fin: Number(row.renderer_fin),
                        tail: Number(row.renderer_tail),
                        animation: row.renderer_animation || null,
                    },
                    isDeleted: false,
                };
                if (Number.isNaN(rec.id) || Number.isNaN(rec.itemId) || Number.isNaN(rec.rarity) ||
                    Number.isNaN(rec.renderer.type) || Number.isNaN(rec.renderer.fin) || Number.isNaN(rec.renderer.tail)) {
                    this.logger.error(`Invalid user_fish row for uid=${uid}: ${JSON.stringify(row)}`);
                    continue;
                }
                fishes.push(rec);
            } catch (e) {
                this.logger.error(`Error mapping user_fish row for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        return ok(fishes);
    }

    async getFishTankFromDb(uid: number, executor: IQueryExecutor): Promise<Result<UserFishTank[], ApiError>> {
        this.logger.info(`Fetching fish tanks for user ${uid}`);
        const sql = `SELECT id,
                            item_id,
                            rarity,
                            image_id,
                            star_core_capacity,
                            current_star_core,
                            current_decor_slot,
                            last_claim_time,
                            active,
                            is_background,
                            can_active,
                            list_fist,
                            list_landscape,
                            background_path,
                            pedestal_id
                     FROM user_fish_tank
                     WHERE uid = $1
                       AND is_deleted = false;`;
        const resR = await executor.query(sql, [uid]);
        if (resR.isErr()) {
            this.logger.error(`Failed to fetch user_fish_tank for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }
        const rows = resR.value.rows as any[];
        const tanks = [] as UserFishTank[];
        for (const row of rows) {
            try {
                const rec: UserFishTank = {
                    id: Number(row.id),
                    itemId: Number(row.item_id),
                    rarity: Number(row.rarity),
                    imageId: Number(row.image_id),
                    starCoreCapacity: Number(row.star_core_capacity),
                    curStarCore: Number(row.current_star_core),
                    curDecorSlot: Number(row.current_decor_slot),
                    lastClaimedTime: row.last_claim_time ? toTimestampMs(row.last_claim_time) : null,
                    active: Boolean(row.active),
                    isBackground: Boolean(row.is_background),
                    canActive: Boolean(row.can_active),
                    listFish: stringToArray(row.list_fist ?? emptyString()),
                    listLandscape: stringToArray(row.list_landscape ?? emptyString()),
                    backgroundPath: String(row.background_path ?? ''),
                    pedestalId: Number(row.pedestal_id),
                    isDeleted: false,
                };
                if (Number.isNaN(rec.id) || Number.isNaN(rec.itemId) || Number.isNaN(rec.rarity)) {
                    this.logger.error(`Invalid user_fish_tank row for uid=${uid}: ${JSON.stringify(row)}`);
                    continue;
                }
                tanks.push(rec);
            } catch (e) {
                this.logger.error(`Error mapping user_fish_tank row for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        return ok(tanks);
    }

    async getLandscapeDb(uid: number, executor: IQueryExecutor): Promise<Result<UserLandscape[], ApiError>> {
        this.logger.info(`Fetching landscapes for user ${uid}`);
        const sql = `SELECT id,
                            item_id,
                            fish_tank_id,
                            rarity,
                            image_id,
                            position,
                            use_animation,
                            creature,
                            name
                     FROM user_landscape
                     WHERE uid = $1
                       AND is_deleted = false;`;
        const resR = await executor.query(sql, [uid]);
        if (resR.isErr()) {
            this.logger.error(`Failed to fetch user_landscape for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }
        const rows = resR.value.rows as any[];
        const landscapes = [] as UserLandscape[];
        for (const row of rows) {
            try {
                const rec: UserLandscape = {
                    id: Number(row.id),
                    itemId: Number(row.item_id),
                    fishTankId: toNumberOrNull(row.fish_tank_id),
                    rarity: Number(row.rarity),
                    imageId: Number(row.image_id),
                    name: row.name as string,
                    pedestalPos: row.position,
                    useAnimation: Boolean(row.use_animation),
                    creature: row.creature ? (typeof row.creature === 'string' ? JSON.parse(row.creature) : row.creature) : undefined,
                    isDeleted: false,
                };
                if (Number.isNaN(rec.id) || Number.isNaN(rec.itemId) || Number.isNaN(rec.rarity)) {
                    this.logger.error(`Invalid user_landscape row for uid=${uid}: ${JSON.stringify(row)}`);
                    continue;
                }
                landscapes.push(rec);
            } catch (e) {
                this.logger.error(`Error mapping user_landscape row for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            }
        }
        return ok(landscapes);
    }

    async setFish(uid: number, fish: UserFish[], executor: IQueryExecutor): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Setting fish for user ${uid}`);
        for (const f of fish) {
            const sql = `INSERT INTO user_fish (id, uid, item_id, fish_tank_id, rarity, image_id, renderer_type,
                                                renderer_fin, renderer_tail, renderer_animation, is_deleted)
                         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
                         ON CONFLICT (id, uid)
                             DO UPDATE SET item_id            = $3,
                                           fish_tank_id       = $4,
                                           rarity             = $5,
                                           image_id           = $6,
                                           renderer_type      = $7,
                                           renderer_fin       = $8,
                                           renderer_tail      = $9,
                                           renderer_animation = $10,
                                           is_deleted         = $11
                         WHERE user_fish.id = $1
                           AND user_fish.uid = $2;`;
            const values = [
                f.id,
                uid,
                f.itemId,
                f.fishTankId ?? null,
                f.rarity,
                f.imageId,
                f.renderer.type,
                f.renderer.fin,
                f.renderer.tail,
                f.renderer.animation ?? null,
                f.isDeleted ?? false
            ];
            const resR = await executor.query(sql, values);
            if (resR.isErr()) {
                this.logger.error(`Failed to set fish id=${f.id} for uid=${uid}: ${resR.error.message}`);
                return err(resR.error);
            }
        }
        return ok(true);
    }

    async setFishTank(uid: number, tanks: UserFishTank[], executor: IQueryExecutor): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Setting fish tanks for user ${uid}`);
        for (const t of tanks) {
            const sql = `INSERT INTO user_fish_tank (id, uid, item_id, rarity, image_id, star_core_capacity,
                                                     current_star_core, current_decor_slot, last_claim_time,
                                                     active, is_background, can_active, list_fist, list_landscape,
                                                     background_path, pedestal_id, is_deleted)
                         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
                         ON CONFLICT (id, uid)
                             DO UPDATE SET item_id            = $3,
                                           rarity             = $4,
                                           image_id           = $5,
                                           star_core_capacity = $6,
                                           current_star_core  = $7,
                                           current_decor_slot = $8,
                                           last_claim_time    = $9,
                                           active             = $10,
                                           is_background      = $11,
                                           can_active         = $12,
                                           list_fist          = $13,
                                           list_landscape     = $14,
                                           background_path    = $15,
                                           pedestal_id        = $16,
                                           is_deleted         = $17
                         WHERE user_fish_tank.id = $1
                           AND user_fish_tank.uid = $2;`;
            const values = [
                t.id,
                uid,
                t.itemId,
                t.rarity,
                t.imageId,
                t.starCoreCapacity,
                t.curStarCore,
                t.curDecorSlot,
                t.lastClaimedTime ? new Date(t.lastClaimedTime).toISOString() : null,
                t.active,
                t.isBackground,
                t.canActive,
                arrayToString(t.listFish),
                arrayToString(t.listLandscape),
                t.backgroundPath,
                t.pedestalId,
                t.isDeleted ?? false
            ];
            const resR = await executor.query(sql, values);
            if (resR.isErr()) {
                this.logger.error(`Failed to set fish tank id=${t.id} for uid=${uid}: ${resR.error.message}`);
                return err(resR.error);
            }
        }
        return ok(true);
    }

    async softDeleteFishTank(uid: number, ids: number[], executor: IQueryExecutor): Promise<Result<boolean, ApiError>> {
        if (ids.length === 0) {
            return ok(true);
        }
        this.logger.info(`Soft-deleting fish tanks ids=[${ids}] for uid=${uid}`);
        const sql = `UPDATE user_fish_tank
                     SET is_deleted = true
                     WHERE uid = $1
                       AND id = ANY ($2::bigint[]);`;
        const resR = await executor.query(sql, [uid, ids]);
        if (resR.isErr()) {
            this.logger.error(`Failed to soft-delete fish tanks ids=[${ids}] for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(true);
    }

    async softDeleteFish(uid: number, ids: number[], executor: IQueryExecutor): Promise<Result<boolean, ApiError>> {
        if (ids.length === 0) {
            return ok(true);
        }
        this.logger.info(`Soft-deleting fish ids=[${ids}] for uid=${uid}`);
        const sql = `UPDATE user_fish
                     SET is_deleted = true
                     WHERE uid = $1
                       AND id = ANY ($2::bigint[]);`;
        const resR = await executor.query(sql, [uid, ids]);
        if (resR.isErr()) {
            this.logger.error(`Failed to soft-delete fish ids=[${ids}] for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(true);
    }

    async softDeleteLandscape(uid: number, ids: number[], executor: IQueryExecutor): Promise<Result<boolean, ApiError>> {
        if (ids.length === 0) {
            return ok(true);
        }
        this.logger.info(`Soft-deleting landscapes ids=[${ids}] for uid=${uid}`);
        const sql = `UPDATE user_landscape
                     SET is_deleted = true
                     WHERE uid = $1
                       AND id = ANY ($2::bigint[]);`;
        const resR = await executor.query(sql, [uid, ids]);
        if (resR.isErr()) {
            this.logger.error(`Failed to soft-delete landscapes ids=[${ids}] for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(true);
    }

    async setLandscape(uid: number, landscapes: UserLandscape[], executor: IQueryExecutor): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Setting landscapes for user ${uid}`);
        for (const l of landscapes) {
            const sql = `INSERT INTO user_landscape (id, uid, item_id, fish_tank_id, rarity, image_id, position,
                                                     use_animation, creature, is_deleted, name)
                         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
                         ON CONFLICT (id, uid)
                             DO UPDATE SET item_id       = $3,
                                           fish_tank_id  = $4,
                                           rarity        = $5,
                                           image_id      = $6,
                                           position      = $7,
                                           use_animation = $8,
                                           creature      = $9,
                                           is_deleted    = $10,
                                           name          = $11
                         WHERE user_landscape.id = $1
                           AND user_landscape.uid = $2;`;
            const values = [
                l.id,
                uid,
                l.itemId,
                l.fishTankId ?? null,
                l.rarity,
                l.imageId,
                l.pedestalPos,
                l.useAnimation,
                l.creature ? JSON.stringify(l.creature) : null,
                l.isDeleted ?? false,
                l.name ? JSON.stringify(l.name) : null,
            ];
            const resR = await executor.query(sql, values);
            if (resR.isErr()) {
                this.logger.error(`Failed to set landscape id=${l.id} for uid=${uid}: ${resR.error.message}`);
                return err(resR.error);
            }
        }
        return ok(true);
    }

    // async getFreeFish(uid: number, executor: IQueryExecutor): Promise<Result<number, ApiError>> {
    //     this.logger.info(`Counting free fish for user ${uid}`);
    //     const sql = `SELECT COUNT(*) as count
    //                  FROM user_fish
    //                  WHERE uid = $1
    //                    AND is_free_mint = true;`;
    //     const resR = await executor.query(sql, [uid]);
    //     if (resR.isErr()) {
    //         this.logger.error(`Failed to count free fish for uid=${uid}: ${resR.error.message}`);
    //         return err(resR.error);
    //     }
    //     const count = Number(resR.value.rows[0]?.count ?? 0);
    //     this.logger.info(`User ${uid} has ${count} free fish`);
    //     return ok(count);
    // }
    //
    // async getFreeFishTank(uid: number, executor: IQueryExecutor): Promise<Result<number, ApiError>> {
    //     this.logger.info(`Counting free fish tanks for user ${uid}`);
    //     const sql = `SELECT COUNT(*) as count
    //                  FROM user_fish_tank
    //                  WHERE uid = $1
    //                    AND is_free_mint = true;`;
    //     const resR = await executor.query(sql, [uid]);
    //     if (resR.isErr()) {
    //         this.logger.error(`Failed to count free fish tanks for uid=${uid}: ${resR.error.message}`);
    //         return err(resR.error);
    //     }
    //     const count = Number(resR.value.rows[0]?.count ?? 0);
    //     this.logger.info(`User ${uid} has ${count} free fish tanks`);
    //     return ok(count);
    // }
    //
    // async getFreeLandscape(uid: number, executor: IQueryExecutor): Promise<Result<number, ApiError>> {
    //     this.logger.info(`Counting free landscapes for user ${uid}`);
    //     const sql = `SELECT COUNT(*) as count
    //                  FROM user_landscape
    //                  WHERE uid = $1
    //                    AND is_free_mint = true;`;
    //     const resR = await executor.query(sql, [uid]);
    //     if (resR.isErr()) {
    //         this.logger.error(`Failed to count free landscapes for uid=${uid}: ${resR.error.message}`);
    //         return err(resR.error);
    //     }
    //     const count = Number(resR.value.rows[0]?.count ?? 0);
    //     this.logger.info(`User ${uid} has ${count} free landscapes`);
    //     return ok(count);
    // }
    //
    // async addFish(fish: UserFish, uid: number, executor: IQueryExecutor): Promise<Result<UserFish, ApiError>> {
    //     this.logger.info(`Adding fish for user ${uid}`);
    //
    //     const insertFishQuery = `
    //         INSERT INTO user_fish (uid, item_id, item_type, fish_tank_id, rarity, is_free_mint)
    //         VALUES ($1, $2, $3, $4, $5, $6)
    //         RETURNING id;
    //     `;
    //
    //     const values = [
    //         uid,
    //         fish.itemId,
    //         fish.itemType,
    //         fish.fishTankId,
    //         fish.rarity,
    //         fish.isFreeMint
    //     ];
    //
    //     const resultR = await executor.query(insertFishQuery, values);
    //     if (resultR.isErr()) {
    //         this.logger.error(`Failed to insert fish into database: ${resultR.error.message}`);
    //         return err(resultR.error);
    //     }
    //
    //     const result = resultR.value;
    //     if (!result.rowCount) {
    //         this.logger.error(`No rows returned when inserting fish into database`);
    //         return err(new DataNotFoundError('No fish found after purchase'));
    //     }
    //
    //
    //     const id = Number(result.rows[0].id);
    //     if (Number.isNaN(id)) {
    //         this.logger.error(`Failed to parse inserted fish ID: ${result.rows[0].id}`);
    //         return err(new DataNotFoundError('No fish id found after purchase'));
    //     }
    //     fish.id = id;
    //
    //
    //     this.logger.info(`Fish inserted into database for user ${uid} with ID: ${fish.id}`);
    //     return ok(fish);
    // }
    //
    // async addFishTank(fishTank: UserFishTank, uid: number, executor: IQueryExecutor): Promise<Result<UserFishTank, ApiError>> {
    //     this.logger.info(`Adding fish tank for user ${uid}`);
    //
    //     const insertFishTankQuery = `
    //         INSERT INTO user_fish_tank (uid, item_id, item_type, rarity, star_core_capacity, current_star_core,
    //                                     decor_slot, current_decor_slot, last_claim_time, active, is_free_mint,
    //                                     list_fist, list_landscape)
    //         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
    //         RETURNING id;
    //     `;
    //
    //     const values = [
    //         uid,
    //         fishTank.itemId,
    //         fishTank.itemType,
    //         fishTank.rarity,
    //         fishTank.starCoreCapacity,
    //         fishTank.curStarCore,
    //         fishTank.decorSlot,
    //         fishTank.curDecorSlot,
    //         null, // last_claim_time is null for new tanks
    //         fishTank.active,
    //         fishTank.isFreeMint,
    //         fishTank.listFish.join(','),
    //         fishTank.listLandscape.join(',')
    //     ];
    //
    //     const resultR = await executor.query(insertFishTankQuery, values);
    //     if (resultR.isErr()) {
    //         this.logger.error(`Failed to insert fish tank into database: ${resultR.error.message}`);
    //         return err(resultR.error);
    //     }
    //
    //     const result = resultR.value;
    //     if (!result.rowCount) {
    //         this.logger.error(`No rows returned when inserting fish tank into database`);
    //         return err(new DataNotFoundError('No fish tank found after purchase'));
    //     }
    //
    //     const id = Number(result.rows[0].id);
    //     if (Number.isNaN(id)) {
    //         this.logger.error(`Failed to parse inserted fish tank ID: ${result.rows[0].id}`);
    //         return err(new DataNotFoundError('No fish tank id found after purchase'));
    //     }
    //     fishTank.id = id;
    //
    //     this.logger.info(`Fish tank inserted into database with ID: ${fishTank.id}`);
    //     return ok(fishTank);
    // }
    //
    // async addLandscape(landscape: UserLandscape, uid: number, executor: IQueryExecutor): Promise<Result<UserLandscape, ApiError>> {
    //     this.logger.info(`Adding landscape for user ${uid}`);
    //
    //     const insertLandscapeQuery = `
    //         INSERT INTO user_landscape (uid, item_id, item_type, fish_tank_id, rarity, position, is_free_mint)
    //         VALUES ($1, $2, $3, $4, $5, $6, $7)
    //         RETURNING id;
    //     `;
    //
    //     const values = [
    //         uid,
    //         landscape.itemId,
    //         landscape.itemType,
    //         landscape.fishTankId,
    //         landscape.rarity,
    //         landscape.position,
    //         landscape.isFreeMint
    //     ];
    //
    //     const resultR = await executor.query(insertLandscapeQuery, values);
    //     if (resultR.isErr()) {
    //         this.logger.error(`Failed to insert landscape into database: ${resultR.error.message}`);
    //         return err(resultR.error);
    //     }
    //
    //     const result = resultR.value;
    //     const id = Number(result.rows[0].id);
    //     if (Number.isNaN(id)) {
    //         this.logger.error(`Failed to parse inserted landscape ID: ${result.rows[0].id}`);
    //         return err(new DataNotFoundError('No landscape id found after purchase'));
    //     }
    //     landscape.id = id;
    //
    //     this.logger.info(`Landscape inserted into database with ID: ${landscape.id}`);
    //     return ok(landscape);
    // }
}
