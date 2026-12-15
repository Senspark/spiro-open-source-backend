import IRedisDatabase from "../IRedisDatabase";
import ILogger from "../ILogger";
import RedisKeys from "../../data/RedisKeys";

const FIVE_MINUTES_SECONDS = 60 * 5;

const ASCII_ONLY = /^[\x00-\x7F]*$/;
const COUNT = /^\d+$/;

/**
 * Redis-backed cache for search keyword -> how many users' `user_name` contains it, over every
 * user (see `FollowRepo.countSearchUsers`). One shared hash, field = keyword, value = the count.
 * The count does not depend on who searches or on the page asked for, so one entry serves them all.
 *
 * Every method swallows Redis failures and reports them as a miss / false: the cache is an
 * optimisation in front of `user_data`, never the source of truth.
 *
 * A new or changed `user_name` can change the count of any keyword it contains, so the whole
 * hash is deleted on such a write (`clear`) rather than one field. The short TTL bounds what
 * that cannot reach - a name written without the server - and how many keywords pile up.
 */
export default class SearchTotalCache {
    private readonly logger: ILogger;
    private readonly cacheTTL = FIVE_MINUTES_SECONDS;

    constructor(private readonly redis: IRedisDatabase, logger: ILogger) {
        this.logger = logger.clone('[SearchTotalCache]');
    }

    async get(keyword: string): Promise<number | null> {
        try {
            const resR = await this.redis.hashes.readField(RedisKeys.COMMUNITY.SEARCH_TOTAL, fieldOf(keyword));
            if (resR.isErr()) {
                this.logger.error(`Failed to read cached search total for '${keyword}': ${resR.error.message}`);
                return null;
            }
            if (!resR.value) {
                return null;
            }
            if (!COUNT.test(resR.value)) {
                this.logger.error(`Malformed cached search total for '${keyword}', treating as a cache miss`);
                return null;
            }
            return Number(resR.value);
        } catch (e) {
            this.logger.error(`Error reading cached search total for '${keyword}': ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    async set(keyword: string, total: number): Promise<boolean> {
        try {
            const resR = await this.redis.hashes.addWithTTL(
                RedisKeys.COMMUNITY.SEARCH_TOTAL,
                [fieldOf(keyword), total.toString()],
                this.cacheTTL
            );
            if (resR.isErr()) {
                this.logger.error(`Failed to cache search total for '${keyword}': ${resR.error.message}`);
                return false;
            }
            return resR.value;
        } catch (e) {
            this.logger.error(`Error caching search total for '${keyword}': ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    /**
     * Forget every keyword's count.
     */
    async clear(): Promise<boolean> {
        try {
            const resR = await this.redis.fields.del(RedisKeys.COMMUNITY.SEARCH_TOTAL);
            if (resR.isErr()) {
                this.logger.error(`Failed to clear cached search totals: ${resR.error.message}`);
                return false;
            }
            return true;
        } catch (e) {
            this.logger.error(`Error clearing cached search totals: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }
}

/**
 * The hash field of a keyword. The search ignores case, so "Bob" and "bob" share an entry -
 * but only for an all-ASCII keyword, where JS lower-cases exactly like the database. Any other
 * keyword is kept as typed: the two do not agree on every character, and a field the database
 * would not consider the same search must not answer for it.
 */
function fieldOf(keyword: string): string {
    return ASCII_ONLY.test(keyword) ? keyword.toLowerCase() : keyword;
}
