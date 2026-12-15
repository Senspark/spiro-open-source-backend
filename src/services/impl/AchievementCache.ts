import IRedisDatabase from "../IRedisDatabase";
import ILogger from "../ILogger";
import RedisKeys from "../../data/RedisKeys";
import {Achievement} from "../../types/AchievementType";

const SEVEN_DAYS_SECONDS = 60 * 60 * 24 * 7;

/** What a read found: `hit` false is a miss; a hit may hold null (the user has no achievement yet). */
export type CachedAchievement = { hit: true; achievement: Achievement | null } | { hit: false };

/**
 * Redis-backed cache for uid -> the full Achievement (the `getAchievement` shape), used only by
 * the community profile. One shared hash, field = uid, value = JSON (`"null"` for a user with no
 * achievement, so they don't cost a database read every time).
 *
 * Every method swallows Redis failures and reports them as a miss / false: the cache is an
 * optimisation in front of the achievement tables, never the source of truth.
 */
export default class AchievementCache {
    private readonly logger: ILogger;
    private readonly cacheTTL = SEVEN_DAYS_SECONDS;

    constructor(private readonly redis: IRedisDatabase, logger: ILogger) {
        this.logger = logger.clone('[AchievementCache]');
    }

    async get(uid: number): Promise<CachedAchievement> {
        try {
            const resR = await this.redis.hashes.readField(RedisKeys.ACHIEVEMENT.COMMUNITY, uid.toString());
            if (resR.isErr()) {
                this.logger.error(`Failed to read cached achievement for uid=${uid}: ${resR.error.message}`);
                return {hit: false};
            }
            if (!resR.value) {
                return {hit: false};
            }
            return this.parse(uid, resR.value);
        } catch (e) {
            this.logger.error(`Error reading cached achievement for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return {hit: false};
        }
    }

    /** Cache the user's full achievement, overriding whatever was cached for that uid. */
    async set(uid: number, achievement: Achievement | null): Promise<boolean> {
        try {
            const resR = await this.redis.hashes.addWithTTL(
                RedisKeys.ACHIEVEMENT.COMMUNITY,
                [uid.toString(), JSON.stringify(achievement)],
                this.cacheTTL
            );
            if (resR.isErr()) {
                this.logger.error(`Failed to cache achievement for uid=${uid}: ${resR.error.message}`);
                return false;
            }
            return resR.value;
        } catch (e) {
            this.logger.error(`Error caching achievement for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    async remove(uid: number): Promise<boolean> {
        try {
            const resR = await this.redis.hashes.remove(RedisKeys.ACHIEVEMENT.COMMUNITY, [uid.toString()]);
            if (resR.isErr()) {
                this.logger.error(`Failed to drop cached achievement for uid=${uid}: ${resR.error.message}`);
                return false;
            }
            return resR.value;
        } catch (e) {
            this.logger.error(`Error dropping cached achievement for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    private parse(uid: number, raw: string): CachedAchievement {
        try {
            const parsed = JSON.parse(raw);
            if (parsed === null) {
                return {hit: true, achievement: null};
            }
            if (!Array.isArray(parsed?.personalBests) || !Array.isArray(parsed?.rewards)) {
                this.logger.error(`Malformed cached achievement for uid=${uid}, treating as a cache miss`);
                return {hit: false};
            }
            return {hit: true, achievement: {personalBests: parsed.personalBests, rewards: parsed.rewards}};
        } catch (e) {
            this.logger.error(`Failed to parse cached achievement for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return {hit: false};
        }
    }
}
