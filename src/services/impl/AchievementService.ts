import ILogger from "../ILogger";
import IDatabaseManager from "../IDatabaseManager";
import IRedisDatabase from "../IRedisDatabase";
import IAchievementService from "../IAchievementService";
import UserAchievementRepo from "./repo/UserAchievementRepo";
import AchievementCache from "./AchievementCache";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../types/Errors";
import {Achievement} from "../../types/AchievementType";

export default class AchievementService implements IAchievementService {
    private readonly logger: ILogger;
    private readonly userAchievementRepo: UserAchievementRepo;
    private readonly cache: AchievementCache;

    constructor(
        private readonly databaseManager: IDatabaseManager,
        redis: IRedisDatabase,
        logger: ILogger,
    ) {
        this.logger = logger.clone("[AchievementService]");
        this.userAchievementRepo = new UserAchievementRepo(this.logger);
        this.cache = new AchievementCache(redis, this.logger);
    }

    async getAchievement(uid: number): Promise<Result<Achievement | null, ApiError>> {
        this.logger.info(`Getting achievement for uid: ${uid}`);

        const resR = await this.userAchievementRepo.getAchievement(this.databaseManager, uid);
        if (resR.isErr()) {
            return err(resR.error);
        }

        return ok(resR.value);
    }

    async getCommunityAchievement(uid: number): Promise<Result<Achievement | null, ApiError>> {
        const cached = await this.cache.get(uid);
        if (cached.hit) {
            return ok(cached.achievement);
        }

        const resR = await this.userAchievementRepo.getAchievement(this.databaseManager, uid);
        if (resR.isErr()) {
            return err(resR.error);
        }

        await this.cache.set(uid, resR.value);
        return ok(resR.value);
    }

    async pushAchievement(uid: number, achievement: Achievement): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing achievement for uid: ${uid}, data: ${JSON.stringify(achievement)}`);

        const resR = await this.userAchievementRepo.pushAchievement(this.databaseManager, uid, achievement);
        if (resR.isErr()) {
            return err(resR.error);
        }

        await this.refreshCache(uid);

        this.logger.info(`Successfully pushed achievement for uid: ${uid}`);
        return ok(true);
    }

    /**
     * Rewrite the community cache after a push. The payload is a delta (only changed entries,
     * plus tombstones), so the full state is re-read from the database rather than cached as-is.
     * The push itself already succeeded, so a failure here only drops the entry - the next
     * profile view then reads the database.
     */
    private async refreshCache(uid: number): Promise<void> {
        const fullR = await this.userAchievementRepo.getAchievement(this.databaseManager, uid);
        if (fullR.isErr()) {
            this.logger.warn(`Failed to reload achievement for uid=${uid} after push, dropping its cache entry`);
            await this.cache.remove(uid);
            return;
        }
        if (!await this.cache.set(uid, fullR.value)) {
            await this.cache.remove(uid);
        }
    }
}
