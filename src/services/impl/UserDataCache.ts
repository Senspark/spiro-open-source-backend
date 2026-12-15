import IRedisDatabase from "../IRedisDatabase";
import ILogger from "../ILogger";
import RedisKeys from "../../data/RedisKeys";
import {UserData} from "../../data/UserData";

const SEVEN_DAYS_SECONDS = 60 * 60 * 24 * 7;

/**
 * Redis-backed cache for uid -> UserData. One shared hash, field = uid, value = JSON.
 *
 * Every method swallows Redis failures and reports them as "not cached" / false:
 * the cache is an optimisation in front of user_data, never the source of truth,
 * so a Redis hiccup must degrade into a database read, not into a failed request.
 */
export default class UserDataCache {
    private readonly logger: ILogger;
    private readonly cacheTTL = SEVEN_DAYS_SECONDS;

    constructor(private readonly redis: IRedisDatabase, logger: ILogger) {
        this.logger = logger.clone('[UserDataCache]');
    }

    async get(uid: number): Promise<UserData | null> {
        try {
            const resR = await this.redis.hashes.readField(RedisKeys.USER_DATA.IDENTITY, uid.toString());
            if (resR.isErr()) {
                this.logger.error(`Failed to read cached UserData for uid=${uid}: ${resR.error.message}`);
                return null;
            }
            if (!resR.value) {
                return null;
            }
            return this.parse(uid, resR.value);
        } catch (e) {
            this.logger.error(`Error reading cached UserData for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    /**
     * Batch variant of `get` - one Redis round trip for a whole page of uids.
     * Uids that are not cached are simply absent from the returned map.
     */
    async getMany(uids: number[]): Promise<Map<number, UserData>> {
        const found = new Map<number, UserData>();
        if (uids.length === 0) {
            return found;
        }
        try {
            const resR = await this.redis.hashes.readFields(
                RedisKeys.USER_DATA.IDENTITY,
                uids.map(uid => uid.toString())
            );
            if (resR.isErr()) {
                this.logger.error(`Failed to read ${uids.length} cached UserData entries: ${resR.error.message}`);
                return found;
            }
            resR.value.forEach((raw, i) => {
                if (!raw) {
                    return;
                }
                const parsed = this.parse(uids[i], raw);
                if (parsed) {
                    found.set(uids[i], parsed);
                }
            });
            return found;
        } catch (e) {
            this.logger.error(`Error reading ${uids.length} cached UserData entries: ${e instanceof Error ? e.message : String(e)}`);
            return found;
        }
    }

    async set(userData: UserData): Promise<boolean> {
        try {
            const resR = await this.redis.hashes.addWithTTL(
                RedisKeys.USER_DATA.IDENTITY,
                [userData.uid.toString(), JSON.stringify(userData)],
                this.cacheTTL
            );
            if (resR.isErr()) {
                this.logger.error(`Failed to cache UserData for uid=${userData.uid}: ${resR.error.message}`);
                return false;
            }
            return resR.value;
        } catch (e) {
            this.logger.error(`Error caching UserData for uid=${userData.uid}: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    async remove(uid: number): Promise<boolean> {
        try {
            const resR = await this.redis.hashes.remove(RedisKeys.USER_DATA.IDENTITY, [uid.toString()]);
            if (resR.isErr()) {
                this.logger.error(`Failed to drop cached UserData for uid=${uid}: ${resR.error.message}`);
                return false;
            }
            return resR.value;
        } catch (e) {
            this.logger.error(`Error dropping cached UserData for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    private parse(uid: number, raw: string): UserData | null {
        try {
            const parsed = JSON.parse(raw);
            if (typeof parsed?.uid !== 'number' || typeof parsed?.userName !== 'string' || typeof parsed?.guestName !== 'string') {
                this.logger.error(`Malformed cached UserData for uid=${uid}, treating as a cache miss`);
                return null;
            }
            return {uid: parsed.uid, userName: parsed.userName, guestName: parsed.guestName};
        } catch (e) {
            this.logger.error(`Failed to parse cached UserData for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }
}
