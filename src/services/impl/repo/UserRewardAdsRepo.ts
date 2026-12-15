import ILogger from "../../ILogger";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import {IQueryExecutor} from "../../IDatabaseManager";
import {UserRewardAds} from "../../../data/UserRewardAdsData";

export default class UserRewardAdsRepo {
    constructor(private readonly logger: ILogger) {
    }

    async getUserRewardAds(executor: IQueryExecutor, uid: number): Promise<Result<UserRewardAds | null, ApiError>> {
        const sql = `SELECT COALESCE(fish, 0)                      as fish,
                            COALESCE(fish_tank, 0)                 as fish_tank,
                            COALESCE(landscape, 0)                 as landscape,
                            COALESCE(diamond, 0)                   as diamond,
                            COALESCE(meditation, 0)                as meditation,
                            EXTRACT(EPOCH FROM last_update) * 1000 as last_update
                     FROM user_reward_ads
                     WHERE uid = $1;`;
        const resR = await executor.query(sql, [uid]);
        if (resR.isErr()) {
            this.logger.error(`Failed to get user reward ads for uid ${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        if (resR.value.rows.length === 0) {
            this.logger.info(`No reward ads data found for uid: ${uid}`);
            return ok(null);
        }

        const row = resR.value.rows[0] as any;
        const rewardAds: UserRewardAds = {
            fish: Number(row.fish),
            fishTank: Number(row.fish_tank),
            landscape: Number(row.landscape),
            diamond: Number(row.diamond),
            meditation: Number(row.meditation),
            lastUpdate: Number(row.last_update)
        };

        this.logger.info(`Retrieved user reward ads for uid ${uid}: ${JSON.stringify(rewardAds)}`);
        return ok(rewardAds);
    }

    async pushUserRewardAds(executor: IQueryExecutor, uid: number, rewardAds: UserRewardAds): Promise<Result<boolean, ApiError>> {
        const sql = `INSERT INTO user_reward_ads (uid, fish, fish_tank, landscape, diamond, last_update)
                     VALUES ($1, COALESCE($2, 0), COALESCE($3, 0), COALESCE($4, 0), COALESCE($5, 0), $6)
                     ON CONFLICT (uid)
                         DO UPDATE SET fish        = COALESCE(EXCLUDED.fish, 0),
                                       fish_tank   = COALESCE(EXCLUDED.fish_tank, 0),
                                       landscape   = COALESCE(EXCLUDED.landscape, 0),
                                       diamond     = COALESCE(EXCLUDED.diamond, 0),
                                       last_update = EXCLUDED.last_update;`;

        const resR = await executor.query(sql, [
            uid,
            rewardAds.fish,
            rewardAds.fishTank,
            rewardAds.landscape,
            rewardAds.diamond,
            rewardAds.lastUpdate ? new Date(rewardAds.lastUpdate).toISOString() : null
        ]);

        if (resR.isErr()) {
            this.logger.error(`Failed to push user reward ads for uid ${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        return ok(true);
    }
}
