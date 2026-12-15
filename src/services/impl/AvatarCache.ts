import IRedisDatabase from "../IRedisDatabase";
import ILogger from "../ILogger";
import RedisKeys from "../../data/RedisKeys";

const TWO_MONTHS_SECONDS = 60 * 60 * 24 * 30 * 2; // 2 months

export default class AvatarCache {
    private readonly redis: IRedisDatabase;
    private readonly logger: ILogger;
    private readonly cacheTTL = TWO_MONTHS_SECONDS;

    constructor(redis: IRedisDatabase, logger: ILogger) {
        this.redis = redis;
        this.logger = logger.clone("[AvatarCache]");
    }

    /**
     * Cache the avatar string for a given uid
     * @param uid
     * @param avatarString The serialized avatar string
     */
    async cacheAvatar(uid: number, avatarString: string): Promise<boolean> {
        try {
            const uidStr = uid.toString();
            const result = await this.redis.hashes.add(
                RedisKeys.SESSIONS.AVATAR,
                [uidStr, avatarString]
            );

            if (result.isErr()) {
                this.logger.error(`Failed to cache avatar for uid ${uid}: ${result.error.message}`);
                return false;
            }

            this.logger.info(`Avatar cached for uid ${uid} with TTL ${this.cacheTTL}s`);
            return result.value;
        } catch (e) {
            this.logger.error(`Error caching avatar for uid ${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    /**
     * Cache avatar strings for many users at once (single Redis round trip)
     * @param entries Map of uid -> serialized avatar string
     */
    async cacheAvatars(entries: Map<number, string>): Promise<boolean> {
        if (entries.size === 0) {
            return true;
        }

        try {
            const uidEntries = new Map<string, string>();
            for (const [uid, avatarString] of entries) {
                uidEntries.set(uid.toString(), avatarString);
            }

            const result = await this.redis.hashes.add(RedisKeys.SESSIONS.AVATAR, uidEntries);

            if (result.isErr()) {
                this.logger.error(`Failed to bulk cache avatars: ${result.error.message}`);
                return false;
            }

            this.logger.info(`Bulk cached ${entries.size} avatars`);
            return result.value;
        } catch (e) {
            this.logger.error(`Error bulk caching avatars: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    /**
     * Get the cached avatar strings for many users at once (single HMGET round trip)
     * @returns Map of uid -> avatar string, holding only the uids that were cached. A Redis
     * failure returns an empty map, so every uid is treated as a miss.
     * @param uids
     */
    async getCacheAvatars(uids: number[]): Promise<Map<number, string>> {
        const avatars = new Map<number, string>();
        if (uids.length === 0) {
            return avatars;
        }

        try {
            const result = await this.redis.hashes.readFields(
                RedisKeys.SESSIONS.AVATAR,
                uids.map(uid => uid.toString())
            );

            if (result.isErr()) {
                this.logger.error(`Failed to get cached avatars for ${uids.length} uids: ${result.error.message}`);
                return avatars;
            }

            result.value.forEach((data, i) => {
                if (data) {
                    avatars.set(uids[i], data);
                }
            });
            return avatars;
        } catch (e) {
            this.logger.error(`Error reading cached avatars for ${uids.length} uids: ${e instanceof Error ? e.message : String(e)}`);
            return avatars;
        }
    }

    /**
     * Get the cached avatar string for a given uid
     * @returns The cached avatar string, or null if not cached
     * @param uid
     */
    async getCacheAvatar(uid: number): Promise<string | null> {
        try {
            const uidStr = uid.toString();
            const result = await this.redis.hashes.readField(RedisKeys.SESSIONS.AVATAR, uidStr);

            if (result.isErr()) {
                this.logger.error(`Failed to get cached avatar for uid ${uid}: ${result.error.message}`);
                return null;
            }

            const data = result.value;
            if (!data) {
                return null;
            }

            //this.logger.info(`Cache hit for avatar uid ${uid}`);
            return data;
        } catch (e) {
            this.logger.error(`Error reading cached avatar for uid ${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }
}

