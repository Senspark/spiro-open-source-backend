import IRedisDatabase from "../IRedisDatabase";
import ILogger from "../ILogger";
import RedisKeys from "../../data/RedisKeys";
import {FollowRow} from "../../data/CommunityData";

const FIVE_MINUTES_SECONDS = 60 * 5;

/**
 * Redis-backed cache for uid -> that user's `find_friend` list, as `FollowRow`s: uids, mutual
 * counts and flags only. Names and avatars are attached on every read from their own caches.
 * One shared hash, field = uid, value = JSON.
 *
 * Every method swallows Redis failures and reports them as a miss / false: the cache is an
 * optimisation in front of `user_follows`, never the source of truth.
 *
 * Entries are dropped on the writes that change the list's owner side - their follow, unfollow
 * or dismissal, and somebody following or unfollowing them. Everything else that moves a list
 * (two other users following each other, a new account) is left to the TTL, which is why it
 * is short. It also bounds a reader that built its list just before a write and stored it just
 * after the drop.
 */
export default class SuggestionCache {
    private readonly logger: ILogger;
    private readonly cacheTTL = FIVE_MINUTES_SECONDS;

    constructor(private readonly redis: IRedisDatabase, logger: ILogger) {
        this.logger = logger.clone('[SuggestionCache]');
    }

    async get(uid: number): Promise<FollowRow[] | null> {
        try {
            const resR = await this.redis.hashes.readField(RedisKeys.COMMUNITY.SUGGESTION, uid.toString());
            if (resR.isErr()) {
                this.logger.error(`Failed to read cached suggestions for uid=${uid}: ${resR.error.message}`);
                return null;
            }
            if (!resR.value) {
                return null;
            }
            return this.parse(uid, resR.value);
        } catch (e) {
            this.logger.error(`Error reading cached suggestions for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    async set(uid: number, rows: FollowRow[]): Promise<boolean> {
        try {
            const resR = await this.redis.hashes.addWithTTL(
                RedisKeys.COMMUNITY.SUGGESTION,
                [uid.toString(), JSON.stringify(rows)],
                this.cacheTTL
            );
            if (resR.isErr()) {
                this.logger.error(`Failed to cache suggestions for uid=${uid}: ${resR.error.message}`);
                return false;
            }
            return resR.value;
        } catch (e) {
            this.logger.error(`Error caching suggestions for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    /**
     * Drop several users in one round trip - a follow edge changes the list of both its ends.
     */
    async remove(uids: number[]): Promise<boolean> {
        try {
            const resR = await this.redis.hashes.remove(RedisKeys.COMMUNITY.SUGGESTION, uids.map(uid => uid.toString()));
            if (resR.isErr()) {
                this.logger.error(`Failed to drop cached suggestions for uids=${uids.join(',')}: ${resR.error.message}`);
                return false;
            }
            return resR.value;
        } catch (e) {
            this.logger.error(`Error dropping cached suggestions for uids=${uids.join(',')}: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    private parse(uid: number, raw: string): FollowRow[] | null {
        try {
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed) || !parsed.every(isFollowRow)) {
                this.logger.error(`Malformed cached suggestions for uid=${uid}, treating as a cache miss`);
                return null;
            }
            return parsed.map(row => ({
                uid: row.uid,
                mutualFriends: row.mutualFriends,
                isFollowing: row.isFollowing,
                isFollowMe: row.isFollowMe,
            }));
        } catch (e) {
            this.logger.error(`Failed to parse cached suggestions for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }
}

/* eslint-disable  @typescript-eslint/no-explicit-any */
function isFollowRow(row: any): row is FollowRow {
    return typeof row?.uid === 'number' && typeof row?.mutualFriends === 'number'
        && typeof row?.isFollowing === 'boolean' && typeof row?.isFollowMe === 'boolean';
}
