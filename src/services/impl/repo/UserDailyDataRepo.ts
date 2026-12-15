import ILogger from "../../ILogger";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import {IQueryExecutor} from "../../IDatabaseManager";
import {DailyData} from "../../../data/DailyData";

export default class UserDailyDataRepo {
    constructor(private readonly logger: ILogger) {
    }

    async getDailyData(executor: IQueryExecutor, uid: number): Promise<Result<DailyData | null, ApiError>> {
        const sql = `SELECT date,
                            star_core,
                            step,
                            kcal,
                            star_core_claimed_mask,
                            step_claimed_mask,
                            kcal_claimed_mask,
                            feeding_unlock,
                            kcal_unlock,
                            kcal_time_unlock,
                            walking_unlock,
                            walking_time_unlock,
                            last_update
                     FROM user_daily_data
                     WHERE uid = $1;`;
        const resR = await executor.query(sql, [uid]);
        if (resR.isErr()) {
            this.logger.error(`Failed to get daily data for uid ${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        if (resR.value.rows.length === 0) {
            return ok(null);
        }

        return ok(this.mapRow(resR.value.rows[0]));
    }

    async pushDailyData(executor: IQueryExecutor, uid: number, data: DailyData): Promise<Result<boolean, ApiError>> {
        const sql = `INSERT INTO user_daily_data (uid, date, star_core, step, kcal,
                                                  star_core_claimed_mask, step_claimed_mask, kcal_claimed_mask,
                                                  feeding_unlock, kcal_unlock, kcal_time_unlock,
                                                  walking_unlock, walking_time_unlock, last_update)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
                     ON CONFLICT (uid) DO UPDATE SET date                   = EXCLUDED.date,
                                                     star_core              = EXCLUDED.star_core,
                                                     step                   = EXCLUDED.step,
                                                     kcal                   = EXCLUDED.kcal,
                                                     star_core_claimed_mask = EXCLUDED.star_core_claimed_mask,
                                                     step_claimed_mask      = EXCLUDED.step_claimed_mask,
                                                     kcal_claimed_mask      = EXCLUDED.kcal_claimed_mask,
                                                     -- *_unlock are all-time monotonic counters: never let a
                                                     -- smaller (stale/reset) client value overwrite server progress.
                                                     feeding_unlock         = GREATEST(user_daily_data.feeding_unlock, EXCLUDED.feeding_unlock),
                                                     kcal_unlock            = GREATEST(user_daily_data.kcal_unlock, EXCLUDED.kcal_unlock),
                                                     kcal_time_unlock       = GREATEST(user_daily_data.kcal_time_unlock, EXCLUDED.kcal_time_unlock),
                                                     walking_unlock         = GREATEST(user_daily_data.walking_unlock, EXCLUDED.walking_unlock),
                                                     walking_time_unlock    = GREATEST(user_daily_data.walking_time_unlock, EXCLUDED.walking_time_unlock),
                                                     last_update            = EXCLUDED.last_update;`;
        const params = [
            uid,
            data.date,
            data.starCore,
            data.step,
            data.kcal,
            data.starCoreClaimedMask,
            data.stepClaimedMask,
            data.kcalClaimedMask,
            data.feedingUnlock,
            data.kcalUnlock,
            data.kcalTimeUnlock,
            data.walkingUnlock,
            data.walkingTimeUnlock,
            data.lastUpdate,
        ];
        const resR = await executor.query(sql, params);
        if (resR.isErr()) {
            this.logger.error(`Failed to push daily data for uid ${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        return ok(true);
    }

    // The BIGINT last_update column comes back as a string from node-postgres, so coerce
    // numeric fields to Number across the board.
    private mapRow(row: any): DailyData {
        return {
            date: row.date,
            starCore: Number(row.star_core),
            step: Number(row.step),
            kcal: Number(row.kcal),
            starCoreClaimedMask: Number(row.star_core_claimed_mask),
            stepClaimedMask: Number(row.step_claimed_mask),
            kcalClaimedMask: Number(row.kcal_claimed_mask),
            feedingUnlock: Number(row.feeding_unlock),
            kcalUnlock: Number(row.kcal_unlock),
            kcalTimeUnlock: Number(row.kcal_time_unlock),
            walkingUnlock: Number(row.walking_unlock),
            walkingTimeUnlock: Number(row.walking_time_unlock),
            lastUpdate: Number(row.last_update),
        };
    }
}