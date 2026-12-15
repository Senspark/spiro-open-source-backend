import ILogger from "../../ILogger";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import {IQueryExecutor} from "../../IDatabaseManager";
import {Achievement, AchievementReward, PersonalBest} from "../../../types/AchievementType";

export default class UserAchievementRepo {
    constructor(private readonly logger: ILogger) {
    }

    async getAchievement(executor: IQueryExecutor, uid: number): Promise<Result<Achievement | null, ApiError>> {
        const personalBestSql = `SELECT type, count, max_count, date, is_new, last_count_date
                                 FROM user_achievement_personal_best
                                 WHERE uid = $1
                                   AND is_deleted = false;`;
        const rewardSql = `SELECT type, count, date, is_new, progress, is_claimed, last_count_date
                           FROM user_achievement_reward
                           WHERE uid = $1
                             AND is_deleted = false;`;

        const resR = await executor.queryBatch([
            {sql: personalBestSql, params: [uid]},
            {sql: rewardSql, params: [uid]},
        ]);
        if (resR.isErr()) {
            this.logger.error(`Failed to get achievement for uid ${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        const [personalBestRes, rewardRes] = resR.value;

        if (personalBestRes.rows.length === 0 && rewardRes.rows.length === 0) {
            this.logger.info(`No achievement data found for uid: ${uid}`);
            return ok(null);
        }

        const personalBests: PersonalBest[] = (personalBestRes.rows as any[]).map((row) => ({
            type: String(row.type),
            count: Number(row.count),
            maxCount: Number(row.max_count),
            date: String(row.date),
            isNew: Boolean(row.is_new),
            lastCountDate: String(row.last_count_date),
        }));

        const rewards: AchievementReward[] = (rewardRes.rows as any[]).map((row) => ({
            type: String(row.type),
            count: Number(row.count),
            date: String(row.date),
            isNew: Boolean(row.is_new),
            progress: Number(row.progress),
            isClaimed: Boolean(row.is_claimed),
            lastCountDate: String(row.last_count_date),
        }));

        this.logger.info(`Retrieved achievement for uid ${uid}`);
        return ok({personalBests, rewards});
    }

    /**
     * `count` of one personal-best type for a user; 0 when the user has no (live) row for it.
     */
    async getPersonalBestCount(executor: IQueryExecutor, uid: number, type: string): Promise<Result<number, ApiError>> {
        const sql = `SELECT count
                     FROM user_achievement_personal_best
                     WHERE uid = $1
                       AND type = $2
                       AND is_deleted = false;`;
        const resR = await executor.query(sql, [uid, type]);
        if (resR.isErr()) {
            this.logger.error(`Failed to get personal best type=${type} for uid ${uid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(resR.value.rows.length > 0 ? Number(resR.value.rows[0].count) : 0);
    }

    async pushAchievement(executor: IQueryExecutor, uid: number, achievement: Achievement): Promise<Result<boolean, ApiError>> {
        // Delta sync: `payload` is partial — only entries created/changed since the client's last
        // successful push arrive here. Never delete-by-absence: an entry simply missing from the
        // payload means "unchanged". Only an explicit `isDeleted: true` tombstone (which carries
        // just `type`) triggers a soft-delete; everything else is upserted by (uid, type).
        for (const pb of achievement.personalBests ?? []) {
            if (pb.isDeleted === true) {
                const resR = await this.softDelete(executor, 'user_achievement_personal_best', uid, pb.type);
                if (resR.isErr()) {
                    return err(resR.error);
                }
                continue;
            }
            // `max_count` only ever climbs: keep GREATEST of stored vs incoming. Incoming defaults to
            // `count` when the client omits maxCount (0), so a fresh row still records the current count.
            const maxCount = Math.max(pb.maxCount ?? 0, pb.count ?? 0);
            const sql = `INSERT INTO user_achievement_personal_best (uid, type, count, max_count, date, is_new, last_count_date, is_deleted)
                         VALUES ($1, $2, $3, $4, $5, $6, $7, false)
                         ON CONFLICT (uid, type) DO UPDATE
                             SET count           = EXCLUDED.count,
                                 max_count       = GREATEST(user_achievement_personal_best.max_count, EXCLUDED.max_count),
                                 date            = EXCLUDED.date,
                                 is_new          = EXCLUDED.is_new,
                                 last_count_date = EXCLUDED.last_count_date,
                                 is_deleted      = false;`;
            const resR = await executor.query(sql, [uid, pb.type, pb.count ?? 0, maxCount, pb.date ?? '', pb.isNew ?? false, pb.lastCountDate ?? '']);
            if (resR.isErr()) {
                this.logger.error(`Failed to push personal best type=${pb.type} for uid ${uid}: ${resR.error.message}`);
                return err(resR.error);
            }
        }

        for (const reward of achievement.rewards ?? []) {
            if (reward.isDeleted === true) {
                const resR = await this.softDelete(executor, 'user_achievement_reward', uid, reward.type);
                if (resR.isErr()) {
                    return err(resR.error);
                }
                continue;
            }
            const sql = `INSERT INTO user_achievement_reward (uid, type, count, date, is_new, progress, is_claimed, last_count_date, is_deleted)
                         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, false)
                         ON CONFLICT (uid, type) DO UPDATE
                             SET count           = GREATEST(user_achievement_reward.count, EXCLUDED.count),
                                 date            = EXCLUDED.date,
                                 is_new          = EXCLUDED.is_new,
                                 progress        = GREATEST(user_achievement_reward.progress, EXCLUDED.progress),
                                 is_claimed      = EXCLUDED.is_claimed,
                                 last_count_date = EXCLUDED.last_count_date,
                                 is_deleted      = false;`;
            const resR = await executor.query(sql, [
                uid,
                reward.type,
                reward.count ?? 0,
                reward.date ?? '',
                reward.isNew ?? false,
                reward.progress ?? 0,
                reward.isClaimed ?? false,
                reward.lastCountDate ?? '',
            ]);
            if (resR.isErr()) {
                this.logger.error(`Failed to push reward type=${reward.type} for uid ${uid}: ${resR.error.message}`);
                return err(resR.error);
            }
        }

        return ok(true);
    }

    // Delta sync tombstone: soft-delete a single (uid, type) row. Tombstones carry only `type`, so
    // we don't touch the other columns — pull already excludes rows with is_deleted = true.
    private async softDelete(executor: IQueryExecutor, table: string, uid: number, type: string): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Soft-deleting ${table} type=${type} for uid=${uid}`);
        const sql = `UPDATE ${table}
                     SET is_deleted = true
                     WHERE uid = $1
                       AND type = $2;`;
        const resR = await executor.query(sql, [uid, type]);
        if (resR.isErr()) {
            this.logger.error(`Failed to soft-delete ${table} type=${type} for uid ${uid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(true);
    }
}