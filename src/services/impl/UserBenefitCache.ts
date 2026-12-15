import IRedisDatabase from "../IRedisDatabase";
import ILogger from "../ILogger";
import RedisKeys from "../../data/RedisKeys";

const HAVE_BENEFIT = '1';
const NO_BENEFIT = '0';

/**
 * Redis-backed cache for uid -> `have_benefit`, used only by the community profile. One shared
 * hash, field = uid, value = "1" / "0". The TTL is chosen per entry by the caller.
 *
 * Every method swallows Redis failures and reports them as a miss / false: the cache is an
 * optimisation in front of `user_premium_v2` and `user_subscription`, never the source of truth.
 */
export default class UserBenefitCache {
    private readonly logger: ILogger;

    constructor(private readonly redis: IRedisDatabase, logger: ILogger) {
        this.logger = logger.clone('[UserBenefitCache]');
    }

    async get(uid: number): Promise<boolean | null> {
        try {
            const resR = await this.redis.hashes.readField(RedisKeys.COMMUNITY.HAVE_BENEFIT, uid.toString());
            if (resR.isErr()) {
                this.logger.error(`Failed to read cached benefit for uid=${uid}: ${resR.error.message}`);
                return null;
            }
            if (resR.value === HAVE_BENEFIT) {
                return true;
            }
            if (resR.value === NO_BENEFIT) {
                return false;
            }
            if (resR.value) {
                this.logger.error(`Malformed cached benefit for uid=${uid}, treating as a cache miss`);
            }
            return null;
        } catch (e) {
            this.logger.error(`Error reading cached benefit for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    async set(uid: number, haveBenefit: boolean, ttlSeconds: number): Promise<boolean> {
        try {
            const resR = await this.redis.hashes.addWithTTL(
                RedisKeys.COMMUNITY.HAVE_BENEFIT,
                [uid.toString(), haveBenefit ? HAVE_BENEFIT : NO_BENEFIT],
                ttlSeconds
            );
            if (resR.isErr()) {
                this.logger.error(`Failed to cache benefit for uid=${uid}: ${resR.error.message}`);
                return false;
            }
            return resR.value;
        } catch (e) {
            this.logger.error(`Error caching benefit for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    async remove(uid: number): Promise<boolean> {
        try {
            const resR = await this.redis.hashes.remove(RedisKeys.COMMUNITY.HAVE_BENEFIT, [uid.toString()]);
            if (resR.isErr()) {
                this.logger.error(`Failed to drop cached benefit for uid=${uid}: ${resR.error.message}`);
                return false;
            }
            return resR.value;
        } catch (e) {
            this.logger.error(`Error dropping cached benefit for uid=${uid}: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }
}
