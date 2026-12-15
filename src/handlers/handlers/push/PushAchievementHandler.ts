import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import IAchievementService from "../../../services/IAchievementService";
import {Achievement} from "../../../types/AchievementType";

export default class PushAchievementHandler implements ISubHandler<Achievement, boolean> {
    public readonly requestType = HandlersType.PushAchievement;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly achievementService: IAchievementService,
    ) {
        this.logger = logger.clone('[PUSH_ACHIEVEMENT]');
    }

    async handle(user: User, payload: Achievement): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing achievement for user: uid=${user.uid}, username=${user.guestName}`);
        return await this.achievementService.pushAchievement(user.uid, payload);
    }

    validatePayload(payload: any): Result<Achievement, ApiError> {
        return ok(payload);
    }
}