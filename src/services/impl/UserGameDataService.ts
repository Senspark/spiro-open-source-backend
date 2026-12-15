import ILogger from "../ILogger";
import IDatabaseManager from "../IDatabaseManager";
import {Result} from "neverthrow";
import {ApiError} from "../../types/Errors";
import IUserGameDataService from "../IUserGameDataService";
import {UserSpiritLevel} from "../../types/UserSpiritLevel";
import UserGameDataRepo from "./repo/UserGameDataRepo";
import {Activity, UserStreak} from "../../types/StreakTypes";
import IProfileOverviewService from "../IProfileOverviewService";

export default class UserGameDataService implements IUserGameDataService {
    private readonly logger: ILogger;
    private readonly userGameDataRepo: UserGameDataRepo;

    constructor(
        private readonly databaseManager: IDatabaseManager,
        private readonly profileOverviewService: IProfileOverviewService,
        logger: ILogger,
    ) {
        this.logger = logger.clone("[UserGameDataService]");
        this.userGameDataRepo = new UserGameDataRepo(this.logger);
    }

    async getSpiritLevel(uid: number): Promise<Result<UserSpiritLevel, ApiError>> {
        this.logger.info(`Getting spirit level for user ${uid}`);

        return await this.userGameDataRepo.getSpiritLevel(uid, this.databaseManager);
    }

    async pushSpiritLevel(uid: number, data: UserSpiritLevel): Promise<Result<void, ApiError>> {
        this.logger.info(`Pushing spirit level for user ${uid}: ${JSON.stringify(data)}`);

        return await this.userGameDataRepo.pushSpiritLevel(uid, data, this.databaseManager);
    }

    async getUserStreak(uid: number, type: Activity): Promise<Result<UserStreak, ApiError>> {
        this.logger.info(`Getting streak for user ${uid} and activity ${type}`);

        return await this.userGameDataRepo.getUserStreak(uid, type, this.databaseManager);
    }

    async pushUserStreak(uid: number, streak: UserStreak): Promise<Result<void, ApiError>> {
        this.logger.info(`Pushing streak for user ${uid}: ${JSON.stringify(streak)}`);

        const resR = await this.userGameDataRepo.pushUserStreak(uid, streak, this.databaseManager);
        // Only the meditation streak is shown on the community profile.
        if (resR.isOk() && streak.type === 'meditation') {
            await this.profileOverviewService.invalidate(uid);
        }
        return resR;
    }

    async getUserAllStreaks(uid: number): Promise<Result<UserStreak[], ApiError>> {
        this.logger.info(`Getting all streaks for user ${uid}`);

        return await this.userGameDataRepo.getUserAllStreaks(uid, this.databaseManager);
    }

    async getUserPLaytime(uid: number): Promise<Result<number, ApiError>> {
        this.logger.info(`Getting playtime for user ${uid}`);

        return await this.userGameDataRepo.getUserPlaytime(uid, this.databaseManager);
    }

    async addUserPlaytime(uid: number, delta: number): Promise<Result<number, ApiError>> {
        this.logger.info(`Adding playtime delta for user ${uid}: ${delta}`);

        const resR = await this.userGameDataRepo.addUserPlaytime(uid, delta, this.databaseManager);
        if (resR.isOk()) {
            await this.profileOverviewService.invalidate(uid);
        }
        return resR;
    }
}
