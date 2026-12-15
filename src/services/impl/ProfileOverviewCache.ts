import IRedisDatabase from "../IRedisDatabase";
import ILogger from "../ILogger";
import RedisKeys from "../../data/RedisKeys";
import {ProfileOverview} from "../../data/CommunityData";

const SEVEN_DAYS_SECONDS = 60 * 60 * 24 * 7;

/**
 * Redis-backed cache for uid -> the community profile's stat row (`ProfileOverview`), used only
 * by the community profile. One shared hash, field = uid, value = JSON.
 *
 * Every method swallows Redis failures and reports them as a miss / false: the cache is an
 * optimisation in front of the streak, balance and playtime tables, never the source of truth.
 */
export default class ProfileOverviewCache {
    private readonly logger: ILogger;
    private readonly cacheTTL = SEVEN_DAYS_SECONDS;

    constructor(private readonly redis: IRedisDatabase, logger: ILogger) {
        this.logger = logger.clone('[ProfileOverviewCache]');
    }

    async get(uid: number): Promise<ProfileOverview | null> {
        try {
            const resR = await this.redis.hashes.readField(RedisKeys.COMMUNITY.OVERVIEW, uid.toString());
            if (resR.isErr()) {
                this.logger.error(`Failed to read cached overview for uid=${uid}: ${resR.error.message}`);
                return null;
            }
            if (!resR.value) {
                return null;
            }
            return this.parse(uid, resR.value);
        } catch (e) {
            this.logger.error(`Error reading cached overview for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    async set(uid: number, overview: ProfileOverview): Promise<boolean> {
        try {
            const resR = await this.redis.hashes.addWithTTL(
                RedisKeys.COMMUNITY.OVERVIEW,
                [uid.toString(), JSON.stringify(overview)],
                this.cacheTTL
            );
            if (resR.isErr()) {
                this.logger.error(`Failed to cache overview for uid=${uid}: ${resR.error.message}`);
                return false;
            }
            return resR.value;
        } catch (e) {
            this.logger.error(`Error caching overview for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    async remove(uid: number): Promise<boolean> {
        try {
            const resR = await this.redis.hashes.remove(RedisKeys.COMMUNITY.OVERVIEW, [uid.toString()]);
            if (resR.isErr()) {
                this.logger.error(`Failed to drop cached overview for uid=${uid}: ${resR.error.message}`);
                return false;
            }
            return resR.value;
        } catch (e) {
            this.logger.error(`Error dropping cached overview for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    private parse(uid: number, raw: string): ProfileOverview | null {
        try {
            const parsed = JSON.parse(raw);
            if (typeof parsed?.streak !== 'number'
                || typeof parsed?.zenPoint !== 'number'
                || typeof parsed?.starCore !== 'number'
                || typeof parsed?.totalPlaytime !== 'number') {
                this.logger.error(`Malformed cached overview for uid=${uid}, treating as a cache miss`);
                return null;
            }
            return {
                streak: parsed.streak,
                zenPoint: parsed.zenPoint,
                starCore: parsed.starCore,
                totalPlaytime: parsed.totalPlaytime,
            };
        } catch (e) {
            this.logger.error(`Failed to parse cached overview for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }
}
