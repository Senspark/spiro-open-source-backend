import ILogger from "../../ILogger";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import {IQueryExecutor} from "../../IDatabaseManager";
import {UserSpiritLevel} from "../../../types/UserSpiritLevel";
import {Activity, UserStreak} from "../../../types/StreakTypes";
import {toTimestampMs} from "../../../utils/Time";

// Default 7-day history (all UnChecked); used for the 'days' row and as a fallback.
const DEFAULT_DAYS_STATUS = [0, 0, 0, 0, 0, 0, 0];

export default class UserGameDataRepo {
    constructor(private readonly logger: ILogger) {
    }

    async getSpiritLevel(uid: number, executor: IQueryExecutor): Promise<Result<UserSpiritLevel, ApiError>> {
        this.logger.info(`Fetching spirit level for user ${uid}`);
        const sql = `SELECT level, level_name, min_spirit_point, max_spirit_point
                     FROM user_spirit_level
                     WHERE uid = $1;`;
        const resR = await executor.query(sql, [uid]);
        if (resR.isErr()) {
            this.logger.error(`Failed to fetch spirit level for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        const rows = resR.value.rows as any[];
        if (rows.length === 0) {
            this.logger.warn(`No spirit level found for user ${uid}, using default values.`);
            // Return default values if no spirit level record exists
            return ok({
                level: 1,
                levelName: "Awakening",
                minSpiritPoint: 0,
                maxSpiritPoint: 50
            });
        }

        const row = rows[0];

        const spiritLevel: UserSpiritLevel = {
            level: Number(row.level),
            levelName: row.level_name,
            minSpiritPoint: Number(row.min_spirit_point),
            maxSpiritPoint: Number(row.max_spirit_point)
        };

        return ok(spiritLevel);
    }

    async pushSpiritLevel(uid: number, data: UserSpiritLevel, executor: IQueryExecutor): Promise<Result<void, ApiError>> {
        this.logger.debug(`Updating spirit level for user ${uid}: ${JSON.stringify(data)}`);
        const sql = `INSERT INTO user_spirit_level (uid, level, level_name, min_spirit_point, max_spirit_point)
                     VALUES ($1, $2, $3, $4, $5)
                     ON CONFLICT (uid) DO UPDATE
                         SET level            = $2,
                             level_name       = $3,
                             min_spirit_point = $4,
                             max_spirit_point = $5;`;

        const resR = await executor.query(sql, [
            uid,
            data.level,
            data.levelName,
            data.minSpiritPoint,
            data.maxSpiritPoint
        ]);

        if (resR.isErr()) {
            this.logger.error(`Failed to update spirit level for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        return ok(undefined);
    }

    async getUserStreak(uid: number, type: Activity, executor: IQueryExecutor): Promise<Result<UserStreak, ApiError>> {
        this.logger.info(`Fetching streak for user ${uid} and activity type ${type}`);

        // claimed is not stored; it's derived from whether last_activity_date falls on today.
        const sql = `SELECT type,
                            streak_count,
                            last_activity_date,
                            days_status,
                            recovery_start_date,
                            recovery_time_accumulated,
                            (last_activity_date IS NOT NULL AND DATE(last_activity_date) = DATE(NOW())) AS claimed
                     FROM user_streak
                     WHERE uid = $1
                       AND type = $2;`;
        const resR = await executor.query(sql, [uid, type]);
        if (resR.isErr()) {
            this.logger.error(`Failed to fetch streak for uid=${uid} and activity=${type}: ${resR.error.message}`);
            return err(resR.error);
        }

        const rows = resR.value.rows as any[];
        if (rows.length === 0) {
            this.logger.warn(`No streak found for user ${uid} and activity ${type}, using default values.`);
            // Return default values if no streak record exists
            return ok({
                type: type,
                streakCount: 0,
                lastActivityDate: null,
                claimed: false,
                daysStatus: [...DEFAULT_DAYS_STATUS],
                recoveryStartDate: null,
                recoveryTimeAccumulated: 0
            });
        }

        const row = rows[0];
        return ok({
            type: row.type as Activity,
            streakCount: row.streak_count,
            lastActivityDate: row.last_activity_date ? toTimestampMs(row.last_activity_date) : null,
            claimed: row.claimed,
            daysStatus: row.days_status ?? [...DEFAULT_DAYS_STATUS],
            recoveryStartDate: row.recovery_start_date ? toTimestampMs(row.recovery_start_date) : null,
            recoveryTimeAccumulated: row.recovery_time_accumulated ?? 0
        });
    }

    async pushUserStreak(uid: number, streak: UserStreak, executor: IQueryExecutor): Promise<Result<void, ApiError>> {
        const sql = `INSERT INTO user_streak (uid, type, streak_count, last_activity_date, days_status,
                                              recovery_start_date, recovery_time_accumulated)
                     VALUES ($1, $2, $3, $4, $5, $6, $7)
                     ON CONFLICT (uid, type)
                         DO UPDATE SET streak_count              = $3,
                                       last_activity_date        = $4,
                                       days_status               = $5,
                                       recovery_start_date       = $6,
                                       recovery_time_accumulated = $7;`;

        const resR = await executor.query(sql, [
            uid,
            streak.type,
            streak.streakCount,
            streak.lastActivityDate ? new Date(streak.lastActivityDate) : null,
            streak.daysStatus ?? DEFAULT_DAYS_STATUS,
            streak.recoveryStartDate ? new Date(streak.recoveryStartDate) : null,
            streak.recoveryTimeAccumulated ?? 0
        ]);

        if (resR.isErr()) {
            this.logger.error(`Failed to update streak for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        return ok(undefined);
    }

    async getUserAllStreaks(uid: number, executor: IQueryExecutor): Promise<Result<UserStreak[], ApiError>> {
        this.logger.info(`Fetching all streaks for user ${uid}`);

        // claimed is not stored; it's derived from whether last_activity_date falls on today.
        const sql = `SELECT type,
                            streak_count,
                            last_activity_date,
                            days_status,
                            recovery_start_date,
                            recovery_time_accumulated,
                            (last_activity_date IS NOT NULL AND DATE(last_activity_date) = DATE(NOW())) AS claimed
                     FROM user_streak
                     WHERE uid = $1;`;
        const resR = await executor.query(sql, [uid]);
        if (resR.isErr()) {
            this.logger.error(`Failed to fetch streaks for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        const defaultStreak = (type: Activity): UserStreak => ({
            type,
            streakCount: 0,
            lastActivityDate: null,
            claimed: false,
            daysStatus: [...DEFAULT_DAYS_STATUS],
            recoveryStartDate: null,
            recoveryTimeAccumulated: 0
        });

        // Every pull returns all entries so the client can reconstruct its full state.
        const allTypes: Activity[] = ['walk', 'meditation', 'freeze', 'days', 'recovery'];

        const rows = resR.value.rows as any[];
        if (rows.length === 0) {
            this.logger.warn(`No streaks found for user ${uid}, returning default activities.`);
            return ok(allTypes.map(defaultStreak));
        }

        const streaks: UserStreak[] = rows.map(row => ({
            type: row.type as Activity,
            streakCount: row.streak_count,
            lastActivityDate: row.last_activity_date ? toTimestampMs(row.last_activity_date) : null,
            claimed: row.claimed,
            daysStatus: row.days_status ?? [...DEFAULT_DAYS_STATUS],
            recoveryStartDate: row.recovery_start_date ? toTimestampMs(row.recovery_start_date) : null,
            recoveryTimeAccumulated: row.recovery_time_accumulated ?? 0
        }));

        // Add default entries for any type missing a stored row.
        for (const type of allTypes) {
            if (!streaks.some(streak => streak.type === type)) {
                streaks.push(defaultStreak(type));
            }
        }

        return ok(streaks);
    }

    async getUserPlaytime(uid: number, executor: IQueryExecutor): Promise<Result<number, ApiError>> {
        this.logger.info(`Fetching playtime for user ${uid}`);
        const sql = `SELECT playtime
                     FROM user_playtime
                     WHERE uid = $1;`;
        const resR = await executor.query(sql, [uid]);
        if (resR.isErr()) {
            this.logger.error(`Failed to fetch playtime for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        const rows = resR.value.rows as any[];
        if (rows.length === 0) {
            this.logger.warn(`No playtime found for user ${uid}, returning default value.`);
            return ok(0);
        }

        return ok(rows[0].playtime as number);
    }

    /**
     * Atomically add a delta to the user's stored playtime and return the new total.
     */
    async addUserPlaytime(uid: number, delta: number, executor: IQueryExecutor): Promise<Result<number, ApiError>> {
        const sql = `INSERT INTO user_playtime (uid, playtime)
                     VALUES ($1, $2)
                         ON CONFLICT (uid)
                     DO UPDATE SET playtime = user_playtime.playtime + $2
                     RETURNING playtime;`;

        const resR = await executor.query(sql, [uid, delta]);

        if (resR.isErr()) {
            this.logger.error(`Failed to add playtime for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        return ok(resR.value.rows[0].playtime as number);
    }
}
