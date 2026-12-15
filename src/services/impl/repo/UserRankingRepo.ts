import {err, ok, Result} from "neverthrow";

import {ApiError} from "../../../types/Errors";
import {RankingConfigDb, RankingList, RankingListWithUid, UserRankingInfo} from "../../../data/RankingData";
import IDatabaseManager from "../../IDatabaseManager";
import {toNumberOrZero} from "../../../utils/Number";
import {ILogger} from "../../index";

export default class UserRankingRepo {
    private readonly database: IDatabaseManager
    private readonly logger: ILogger;

    // Leaderboard được query theo từng khoảng star_core để tránh 1 câu query quét quá nhiều dòng cùng lúc,
    // mỗi khoảng lấy tối đa LEADERBOARD_PART_LIMIT user, sau đó gộp lại thành 1 list duy nhất
    private static readonly LEADERBOARD_PART_LIMIT = 200;
    private static readonly LEADERBOARD_RANGES: { min: number; max: number | null }[] = [
        {min: 0, max: 1000},
        {min: 1000, max: 5000},
        {min: 5000, max: 10000},
        {min: 10000, max: 50000},
        {min: 50000, max: 150000},
        {min: 150000, max: null},
    ];

    constructor(database: IDatabaseManager, logger: ILogger) {
        this.database = database;
        this.logger = logger.clone("[UserRankingRepo]");
    }


    async updateRanking(uid: number, userName: string, starCore: number, season: number): Promise<Result<boolean, ApiError>> {
        const sql = `INSERT INTO user_ranking_2 (uid, user_name, star_core, season)
                     VALUES ($1, $2, $3, $4)
                     ON CONFLICT (uid, season)
                         DO UPDATE SET star_core = user_ranking_2.star_core + $3,
                                       user_name = $2;`;

        const resR =
            await this.database.query(sql, [uid, userName, starCore, season]);

        if (resR.isErr()) {
            return err(resR.error);
        }
        return ok(true);
    }

    async updateRankingLifetime(uid: number, userName: string, starCore: number): Promise<Result<boolean, ApiError>> {
        const sql = `INSERT INTO user_ranking_lifetime_2 (uid, user_name, star_core)
                     VALUES ($1, $2, $3)
                     ON CONFLICT (uid)
                         DO UPDATE SET star_core = user_ranking_lifetime_2.star_core + $3,
                                       user_name = $2;`;

        const resR = await this.database.query(sql, [uid, userName, starCore]);

        if (resR.isErr()) {
            return err(resR.error);
        }
        return ok(true);
    }

    async getLeaderboard(season: number): Promise<Result<RankingListWithUid[], ApiError>> {
        const parts: RankingListWithUid[] = [];

        for (const range of UserRankingRepo.LEADERBOARD_RANGES) {
            const sql = range.max !== null
                ? `SELECT uid, user_name, star_core
                   FROM user_ranking_2
                   WHERE season = $1
                     AND star_core >= $2
                     AND star_core < $3
                   ORDER BY star_core DESC
                   LIMIT $4`
                : `SELECT uid, user_name, star_core
                   FROM user_ranking_2
                   WHERE season = $1
                     AND star_core >= $2
                   ORDER BY star_core DESC
                   LIMIT $3`;

            const params = range.max !== null
                ? [season, range.min, range.max, UserRankingRepo.LEADERBOARD_PART_LIMIT]
                : [season, range.min, UserRankingRepo.LEADERBOARD_PART_LIMIT];

            const resR = await this.database.query(sql, params);
            if (resR.isErr()) {
                return err(resR.error);
            }

            for (const row of resR.value.rows) {
                parts.push({
                    uid: row.uid,
                    userName: row.user_name,
                    starCore: row.star_core
                });
            }
        }

        // Mỗi khoảng đã được sắp xếp riêng, gộp lại rồi sort lại toàn bộ theo star_core DESC như cũ
        parts.sort((a, b) => b.starCore - a.starCore);

        return ok(parts);
    }

    async getUserStarCore(uid: number, season: number): Promise<Result<number, ApiError>> {
        const sql = `SELECT star_core
                     FROM user_ranking_2
                     WHERE uid = $1
                       AND season = $2
                     LIMIT 1`;

        const resR = await this.database.query(sql, [uid, season]);

        // Ko tìm thấy user này trong bảng ranking thì trả về 0
        if (resR.isErr()) {
            this.logger.warn(`Failed to get user star core ${resR.error}`);
            return ok(0)
        }
        if (resR.value.rows.length === 0) {
            this.logger.warn(`Not found user ${uid} in user ranking`);
            return ok(0);
        }

        // Return 0 if no record found, otherwise return the star_core value
        const starCore = toNumberOrZero(resR.value.rows[0].star_core);

        return ok(starCore);
    }

    async getUserRanking(uid: number, season: number): Promise<Result<UserRankingInfo, ApiError>> {
        const sql = `
            SELECT star_core, ranking
            FROM (SELECT uid,
                         star_core,
                         RANK() OVER (ORDER BY star_core DESC) AS ranking
                  FROM user_ranking_2
                  WHERE season = $1) ranked
            WHERE uid = $2
            LIMIT 1
        `;

        const resR = await this.database.query(sql, [season, uid]);

        // Handle errors or no results found
        if (resR.isErr()) {
            this.logger.warn(`Failed to get user ranking: ${resR.error}`);
            return ok({starCore: 0, rank: 0});
        }

        if (resR.value.rows.length === 0) {
            this.logger.warn(`Not found user ${uid} in user ranking for season ${season}`);
            return ok({starCore: 0, rank: 0});
        }

        const starCore = toNumberOrZero(resR.value.rows[0].star_core);
        const rank = toNumberOrZero(resR.value.rows[0].ranking);

        return ok({starCore, rank});
    }

    async loadConfig(): Promise<Result<RankingConfigDb, ApiError>> {
        const sql = `SELECT season, start_date, end_date, is_started
                     FROM config_ranking`;

        const resR = await this.database.query(sql, []);

        if (resR.isErr()) {
            this.logger.error(`Failed to load ranking config: ${resR.error}`);
            return err(resR.error);
        }

        const items = resR.value.rows.map(row => ({
            season: row.season,
            startDate: row.start_date,
            endDate: row.end_date,
            isStarted: row.is_started
        }));

        return ok({items});
    }

    async createNewSeasonConfig(season: number, startDate: Date, endDate: Date): Promise<Result<boolean, ApiError>> {
        const sql = `INSERT INTO config_ranking (season, start_date, end_date, is_started)
                     VALUES ($1, $2, $3, false)
                     ON CONFLICT (season)
                         DO UPDATE SET start_date = $2,
                                       end_date   = $3`;

        const resR = await this.database.query(sql, [season, startDate, endDate]);

        if (resR.isErr()) {
            this.logger.error(`Failed to create new season config: ${resR.error}`);
            return err(resR.error);
        }

        return ok(true);
    }

    async startNewSeason(season: number): Promise<Result<boolean, ApiError>> {
        const sql = `UPDATE config_ranking
                     SET is_started = true
                     WHERE season = $1
                       AND is_started = false`;
        const resR = await this.database.query(sql, [season]);
        if (resR.isErr()) {
            this.logger.error(`Failed to start new season: ${resR.error}`);
            return err(resR.error);
        }
        return ok(true);
    }

    async endCurrentSeason(season: number): Promise<Result<boolean, ApiError>> {
        const sql = `UPDATE config_ranking
                     SET is_started = false
                     WHERE season = $1
                       AND is_started = true`;
        const resR = await this.database.query(sql, [season]);
        if (resR.isErr()) {
            this.logger.error(`Failed to end current season: ${resR.error}`);
            return err(resR.error);
        }
        return ok(true);
    }

    async syncSeasonWithDb(seasonStart: number | null): Promise<Result<boolean, ApiError>> {
        return await this.database.executeInTransaction(async (client) => {
            // set đóng tất cả các season hiện tại
            const sql1 = `UPDATE config_ranking
                          SET is_started = false
                          WHERE is_started = true`;
            const resR1 = await client.query(sql1, []);
            if (resR1.isErr()) {
                this.logger.error(`Failed to end all season: ${resR1.error}`);
                return err(resR1.error);
            }

            // Mở mùa hiện tại nếu có
            if (seasonStart !== null) {
                const sql2 = `UPDATE config_ranking
                              SET is_started = true
                              WHERE season = $1
                                AND is_started = false`;
                const resR2 = await client.query(sql2, [seasonStart]);
                if (resR2.isErr()) {
                    this.logger.error(`Failed to start season ${seasonStart}: ${resR2.error}`);
                    return err(resR2.error);
                }
            }
            return ok(true);
        });
    }

    async getLeaderboardLifetime(limit: number): Promise<Result<RankingListWithUid[], ApiError>> {
        const sql = `SELECT uid, user_name, star_core
                     FROM user_ranking_lifetime_2
                     ORDER BY star_core DESC
                     LIMIT $1`;

        const resR = await this.database.query(sql, [limit]);

        if (resR.isErr()) {
            return err(resR.error);
        }

        const rankings: RankingListWithUid[] = resR.value.rows.map(row => ({
            uid: row.uid,
            userName: row.user_name,
            starCore: row.star_core
        }));

        return ok(rankings);
    }

    async getUserRankingLifetime(uid: number): Promise<Result<UserRankingInfo, ApiError>> {
        const sql = `
            SELECT star_core, ranking
            FROM (SELECT uid,
                         star_core,
                         RANK() OVER (ORDER BY star_core DESC) AS ranking
                  FROM user_ranking_lifetime_2) ranked
            WHERE uid = $1
            LIMIT 1
        `;

        const resR = await this.database.query(sql, [uid]);

        // Handle errors or no results found
        if (resR.isErr()) {
            this.logger.warn(`Failed to get user lifetime ranking: ${resR.error}`);
            return ok({starCore: 0, rank: 0});
        }

        if (resR.value.rows.length === 0) {
            this.logger.warn(`Not found user ${uid} in user_ranking_lifetime_2`);
            return ok({starCore: 0, rank: 0});
        }

        const starCore = toNumberOrZero(resR.value.rows[0].star_core);
        const rank = toNumberOrZero(resR.value.rows[0].ranking);

        return ok({starCore, rank});
    }
}
