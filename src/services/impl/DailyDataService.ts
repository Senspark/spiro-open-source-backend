import ILogger from "../ILogger";
import IDatabaseManager from "../IDatabaseManager";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../types/Errors";
import {DailyData} from "../../data/DailyData";
import IDailyDataService from "../IDailyDataService";
import UserDailyDataRepo from "./repo/UserDailyDataRepo";

export default class DailyDataService implements IDailyDataService {
    private readonly logger: ILogger;
    private readonly repo: UserDailyDataRepo;

    constructor(private readonly databaseManager: IDatabaseManager, logger: ILogger) {
        this.logger = logger.clone("[DailyDataService]");
        this.repo = new UserDailyDataRepo(this.logger);
    }

    async getDailyData(uid: number): Promise<Result<DailyData | null, ApiError>> {
        this.logger.info(`Getting daily data for uid: ${uid}`);
        const resR = await this.repo.getDailyData(this.databaseManager, uid);
        if (resR.isErr()) {
            return err(resR.error);
        }
        return ok(resR.value);
    }

    async pushDailyData(uid: number, data: DailyData): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing daily data for uid: ${uid}`);
        const resR = await this.repo.pushDailyData(this.databaseManager, uid, data);
        if (resR.isErr()) {
            return err(resR.error);
        }
        return ok(true);
    }
}