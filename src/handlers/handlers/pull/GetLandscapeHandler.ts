import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import IFishService from "../../../services/IFishService";
import {UserLandscape} from "../../../data/FishData";

export default class GetLandscapeHandler implements ISubHandler<void, UserLandscape[]> {
    public readonly requestType = HandlersType.PullLandscape;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly fishService: IFishService,
    ) {
        this.logger = logger.clone('[GET_LANDSCAPE]');
    }

    async handle(user: User, payload: undefined): Promise<Result<UserLandscape[], ApiError>> {
        this.logger.info(`Getting landscape for user: uid=${user.uid}, username=${user.userName}`);
        return await this.fishService.getLandscape(user.uid);
    }

    validatePayload(payload: undefined): Result<void, ApiError> {
        return ok(undefined);
    }
}
