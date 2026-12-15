import ILogger from "../ILogger";
import IDatabaseManager from "../IDatabaseManager";
import UserRewardAdsRepo from "./repo/UserRewardAdsRepo";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../types/Errors";
import {UserRewardAds} from "../../data/UserRewardAdsData";
import {IndexedExpiringMap} from "../../utils/IndexedExpiringMap";
import IUserRewardAdsService from "../IUserRewardAdsService";

const TTL_USER_REWARD_ADS = 5 * 60 * 1000; // 5 minutes

export default class UserRewardAdsService implements IUserRewardAdsService {
    private readonly logger: ILogger;
    private readonly userRewardAdsRepo: UserRewardAdsRepo;
    private readonly cache: IndexedExpiringMap<number, UserRewardAds, string>;
    private useCache = false;

    constructor(private readonly databaseManager: IDatabaseManager, logger: ILogger) {
        this.logger = logger.clone("[UserRewardAdsService]");
        this.userRewardAdsRepo = new UserRewardAdsRepo(this.logger);
        this.cache = new IndexedExpiringMap<number, UserRewardAds, string>(TTL_USER_REWARD_ADS);
    }

    async getUserRewardAds(uid: number): Promise<Result<UserRewardAds, ApiError>> {
        this.logger.info(`Getting user reward ads for uid: ${uid}`);

        // Check cache first
        if (this.useCache) {
            const cachedData = this.cache.get(uid);
            if (cachedData !== undefined) {
                this.logger.info(`Retrieved user reward ads from cache for uid: ${uid}`);
                return ok(cachedData);
            }
        }

        const resR = await this.userRewardAdsRepo.getUserRewardAds(this.databaseManager, uid);
        if (resR.isErr()) {
            return err(resR.error);
        }

        // If no data exists, return default values
        let rewardAds: UserRewardAds;
        if (resR.value === null) {
            rewardAds = {
                fish: 0,
                fishTank: 0,
                landscape: 0,
                diamond: 0,
                meditation: 0,
                lastUpdate: Date.now()
            };
            this.logger.info(`No existing data found, returning default values for uid: ${uid}`);
        } else {
            rewardAds = resR.value;
        }

        // Cache the result
        if (this.useCache) {
            this.cache.set(uid, rewardAds);
        }

        return ok(rewardAds);
    }

    async pushUserRewardAds(uid: number, rewardAds: UserRewardAds): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing user reward ads for uid: ${uid}, data: ${JSON.stringify(rewardAds)}`);

        // Update lastUpdate to current timestamp
        const updatedRewardAds = {
            ...rewardAds,
            lastUpdate: Date.now()
        };

        const resR = await this.userRewardAdsRepo.pushUserRewardAds(this.databaseManager, uid, updatedRewardAds);
        if (resR.isErr()) {
            return err(resR.error);
        }

        // Update cache
        if (this.useCache) {
            this.cache.set(uid, updatedRewardAds);
        }

        this.logger.info(`Successfully pushed user reward ads for uid: ${uid}`);
        return ok(true);
    }
}
