import ILogger from "../ILogger";
import IDatabaseManager from "../IDatabaseManager";
import ITutorialService from "../ITutorialService";
import UserTutorialRepo from "./repo/UserTutorialRepo";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../types/Errors";
import {Tutorial} from "../../types/TutorialType";

export default class TutorialService implements ITutorialService {
    private readonly logger: ILogger;
    private readonly userTutorialRepo: UserTutorialRepo;

    constructor(
        private readonly databaseManager: IDatabaseManager,
        logger: ILogger,
    ) {
        this.logger = logger.clone("[TutorialService]");
        this.userTutorialRepo = new UserTutorialRepo(this.logger);
    }

    async getTutorial(uid: number): Promise<Result<Tutorial | null, ApiError>> {
        this.logger.info(`Getting tutorial for uid: ${uid}`);

        const resR = await this.userTutorialRepo.getTutorial(this.databaseManager, uid);
        if (resR.isErr()) {
            return err(resR.error);
        }

        return ok(resR.value);
    }

    async pushTutorial(uid: number, tutorial: Tutorial): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing tutorial for uid: ${uid}, data: ${JSON.stringify(tutorial)}`);

        const resR = await this.userTutorialRepo.pushTutorial(this.databaseManager, uid, tutorial);
        if (resR.isErr()) {
            return err(resR.error);
        }

        this.logger.info(`Successfully pushed tutorial for uid: ${uid}`);
        return ok(true);
    }
}
