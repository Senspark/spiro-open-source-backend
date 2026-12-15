import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import IFishService from "../../../services/IFishService";
import {UserLandscape} from "../../../data/FishData";

export default class PushLandscapeHandler implements ISubHandler<UserLandscape[], boolean> {
    public readonly requestType = HandlersType.PushLandscape;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly fishService: IFishService,
    ) {
        this.logger = logger.clone('[PUSH_LANDSCAPE]');
    }

    async handle(user: User, payload: UserLandscape[]): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing landscapes for user: uid=${user.uid}, username=${user.userName}, landscapeCount=${payload.length}`);
        return await this.fishService.pushLandscape(user.uid, payload);
    }

    validatePayload(payload: UserLandscape[]): Result<UserLandscape[], ApiError> {
        return ok(payload);
    }
}
