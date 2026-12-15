import ILogger from "../ILogger";
import IDatabaseManager from "../IDatabaseManager";
import IRedisDatabase from "../IRedisDatabase";
import IUserBenefitService from "../IUserBenefitService";
import UserBenefitRepo, {UserBenefitSources} from "./repo/UserBenefitRepo";
import UserBenefitCache from "./UserBenefitCache";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../types/Errors";

/**
 * How long a cached `have_benefit` lives. Every write the server makes to the two tables drops
 * the entry anyway; the TTL only bounds how stale an edit made straight in the database can get.
 */
const ONE_HOUR_SECONDS = 60 * 60;

export default class UserBenefitService implements IUserBenefitService {
    private readonly logger: ILogger;
    private readonly repo: UserBenefitRepo;
    private readonly cache: UserBenefitCache;

    constructor(
        private readonly databaseManager: IDatabaseManager,
        redis: IRedisDatabase,
        logger: ILogger,
    ) {
        this.logger = logger.clone("[UserBenefitService]");
        this.repo = new UserBenefitRepo(this.logger);
        this.cache = new UserBenefitCache(redis, this.logger);
    }

    async getCommunityHaveBenefit(uid: number): Promise<Result<boolean, ApiError>> {
        const cached = await this.cache.get(uid);
        if (cached !== null) {
            return ok(cached);
        }

        const sourcesR = await this.repo.getBenefitSources(uid, this.databaseManager);
        if (sourcesR.isErr()) {
            return err(sourcesR.error);
        }
        const sources = sourcesR.value;
        const haveBenefit = sources.hasSubscription || sources.hasPremium;

        await this.cache.set(uid, haveBenefit, cacheTtlSeconds(sources, Date.now()));
        return ok(haveBenefit);
    }

    async invalidate(uid: number): Promise<void> {
        await this.cache.remove(uid);
    }
}

/**
 * When the benefit rests only on a dated premium grant, the entry must not outlive that grant:
 * nothing writes to the database when `expired_date` passes, so nothing would drop it.
 */
function cacheTtlSeconds(sources: UserBenefitSources, nowMs: number): number {
    if (sources.hasSubscription || !sources.hasPremium || !sources.premiumExpiresAt) {
        return ONE_HOUR_SECONDS;
    }
    const untilExpirySeconds = Math.ceil((sources.premiumExpiresAt.getTime() - nowMs) / 1000);
    return Math.max(1, Math.min(ONE_HOUR_SECONDS, untilExpirySeconds));
}
