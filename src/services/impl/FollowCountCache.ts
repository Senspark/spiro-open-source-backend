import IRedisDatabase from "../IRedisDatabase";
import ILogger from "../ILogger";
import RedisKeys from "../../data/RedisKeys";
import {FollowCounts} from "../../data/CommunityData";

const ONE_HOUR_SECONDS = 60 * 60;

/**
 * Redis-backed cache for uid -> `FollowCounts`, the totals of a user's two follow lists. One
 * shared hash, field = uid, value = JSON.
 *
 * Every method swallows Redis failures and reports them as a miss / false: the cache is an
 * optimisation in front of `user_follows`, never the source of truth.
 *
 * The TTL is short on purpose. Entries are dropped on every follow / unfollow, but a reader
 * that counted just before the write can still store its old count just after the drop, and
 * `user_follows` rows can also go without the server (a deleted account cascades). The TTL is
 * what bounds how long such an entry lives.
 */
export default class FollowCountCache {
    private readonly logger: ILogger;
    private readonly cacheTTL = ONE_HOUR_SECONDS;

    constructor(private readonly redis: IRedisDatabase, logger: ILogger) {
        this.logger = logger.clone('[FollowCountCache]');
    }

    async get(uid: number): Promise<FollowCounts | null> {
        try {
            const resR = await this.redis.hashes.readField(RedisKeys.COMMUNITY.FOLLOW_COUNT, uid.toString());
            if (resR.isErr()) {
                this.logger.error(`Failed to read cached follow counts for uid=${uid}: ${resR.error.message}`);
                return null;
            }
            if (!resR.value) {
                return null;
            }
            return this.parse(uid, resR.value);
        } catch (e) {
            this.logger.error(`Error reading cached follow counts for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    async set(uid: number, counts: FollowCounts): Promise<boolean> {
        try {
            const resR = await this.redis.hashes.addWithTTL(
                RedisKeys.COMMUNITY.FOLLOW_COUNT,
                [uid.toString(), JSON.stringify(counts)],
                this.cacheTTL
            );
            if (resR.isErr()) {
                this.logger.error(`Failed to cache follow counts for uid=${uid}: ${resR.error.message}`);
                return false;
            }
            return resR.value;
        } catch (e) {
            this.logger.error(`Error caching follow counts for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    /**
     * Drop several users in one round trip - a follow edge changes a count of both its ends.
     */
    async remove(uids: number[]): Promise<boolean> {
        try {
            const resR = await this.redis.hashes.remove(RedisKeys.COMMUNITY.FOLLOW_COUNT, uids.map(uid => uid.toString()));
            if (resR.isErr()) {
                this.logger.error(`Failed to drop cached follow counts for uids=${uids.join(',')}: ${resR.error.message}`);
                return false;
            }
            return resR.value;
        } catch (e) {
            this.logger.error(`Error dropping cached follow counts for uids=${uids.join(',')}: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    private parse(uid: number, raw: string): FollowCounts | null {
        try {
            const parsed = JSON.parse(raw);
            if (typeof parsed?.following !== 'number' || typeof parsed?.follower !== 'number') {
                this.logger.error(`Malformed cached follow counts for uid=${uid}, treating as a cache miss`);
                return null;
            }
            return {following: parsed.following, follower: parsed.follower};
        } catch (e) {
            this.logger.error(`Failed to parse cached follow counts for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }
}
