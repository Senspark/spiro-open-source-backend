import ILogger from "../ILogger";
import IDatabaseManager from "../IDatabaseManager";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../types/Errors";
import {ManualData} from "../../data/ManualData";
import IManualDataService from "../IManualDataService";
import UserManualDataRepo from "./repo/UserManualDataRepo";

export default class ManualDataService implements IManualDataService {
    private readonly logger: ILogger;
    private readonly repo: UserManualDataRepo;

    constructor(private readonly databaseManager: IDatabaseManager, logger: ILogger) {
        this.logger = logger.clone("[ManualDataService]");
        this.repo = new UserManualDataRepo(this.logger);
    }

    async getManualData(uid: number): Promise<Result<ManualData | null, ApiError>> {
        this.logger.info(`Getting manual data for uid: ${uid}`);
        const resR = await this.repo.getManualData(this.databaseManager, uid);
        if (resR.isErr()) {
            return err(resR.error);
        }
        return ok(resR.value);
    }

    async pushManualData(uid: number, data: ManualData): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing manual data for uid: ${uid}`);
        const resR = await this.repo.pushManualData(this.databaseManager, uid, data);
        if (resR.isErr()) {
            return err(resR.error);
        }
        return ok(true);
    }
}
