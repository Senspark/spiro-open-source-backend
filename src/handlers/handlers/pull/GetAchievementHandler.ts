import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import IAchievementService from "../../../services/IAchievementService";
import {Achievement} from "../../../types/AchievementType";

export default class GetAchievementHandler implements ISubHandler<void, Achievement | null> {
    public readonly requestType = HandlersType.PullAchievement;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly achievementService: IAchievementService,
    ) {
        this.logger = logger.clone('[GET_ACHIEVEMENT]');
    }

    async handle(user: User, payload: undefined): Promise<Result<Achievement | null, ApiError>> {
        this.logger.info(`Getting achievement for user: uid=${user.uid}, username=${user.guestName}`);
        return await this.achievementService.getAchievement(user.uid);
    }

    validatePayload(payload: any): Result<void, ApiError> {
        return ok(undefined);
    }
}