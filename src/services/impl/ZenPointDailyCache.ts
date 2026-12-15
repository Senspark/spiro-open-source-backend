import IRedisDatabase from "../IRedisDatabase";
import ILogger from "../ILogger";
import RedisKeys from "../../data/RedisKeys";
import {DailyZenPoint} from "../../data/CommunityData";

const ONE_DAY_SECONDS = 60 * 60 * 24;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Redis-backed cache for uid -> the user's recent `user_zenpoint_daily` rows, used by the
 * community profile's `weekly_progress` and by `my_daily_zenpoint`. One shared hash,
 * field = uid, value = JSON array of `DailyZenPoint`.
 *
 * What is cached is the rows the user has, not the 7-day window: the window is laid over them
 * on every read, so an entry stays right when the UTC day rolls over.
 *
 * Every method swallows Redis failures and reports them as a miss / false: the cache is an
 * optimisation in front of `user_zenpoint_daily`, never the source of truth.
 */
export default class ZenPointDailyCache {
    private readonly logger: ILogger;
    private readonly cacheTTL = ONE_DAY_SECONDS;

    constructor(private readonly redis: IRedisDatabase, logger: ILogger) {
        this.logger = logger.clone('[ZenPointDailyCache]');
    }

    async get(uid: number): Promise<DailyZenPoint[] | null> {
        try {
            const resR = await this.redis.hashes.readField(RedisKeys.COMMUNITY.ZENPOINT_DAILY, uid.toString());
            if (resR.isErr()) {
                this.logger.error(`Failed to read cached daily zen points for uid=${uid}: ${resR.error.message}`);
                return null;
            }
            if (!resR.value) {
                return null;
            }
            return this.parse(uid, resR.value);
        } catch (e) {
            this.logger.error(`Error reading cached daily zen points for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    async set(uid: number, rows: DailyZenPoint[]): Promise<boolean> {
        try {
            const resR = await this.redis.hashes.addWithTTL(
                RedisKeys.COMMUNITY.ZENPOINT_DAILY,
                [uid.toString(), JSON.stringify(rows)],
                this.cacheTTL
            );
            if (resR.isErr()) {
                this.logger.error(`Failed to cache daily zen points for uid=${uid}: ${resR.error.message}`);
                return false;
            }
            return resR.value;
        } catch (e) {
            this.logger.error(`Error caching daily zen points for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    async remove(uid: number): Promise<boolean> {
        try {
            const resR = await this.redis.hashes.remove(RedisKeys.COMMUNITY.ZENPOINT_DAILY, [uid.toString()]);
            if (resR.isErr()) {
                this.logger.error(`Failed to drop cached daily zen points for uid=${uid}: ${resR.error.message}`);
                return false;
            }
            return resR.value;
        } catch (e) {
            this.logger.error(`Error dropping cached daily zen points for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    private parse(uid: number, raw: string): DailyZenPoint[] | null {
        try {
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)
                || parsed.some(row => typeof row?.date !== 'string' || !DATE.test(row.date) || typeof row?.zenPoint !== 'number')) {
                this.logger.error(`Malformed cached daily zen points for uid=${uid}, treating as a cache miss`);
                return null;
            }
            return parsed.map(row => ({date: row.date, zenPoint: row.zenPoint}));
        } catch (e) {
            this.logger.error(`Failed to parse cached daily zen points for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }
}
