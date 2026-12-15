import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import IFishService from "../../../services/IFishService";
import {UserFish} from "../../../data/FishData";

export default class GetFishHandler implements ISubHandler<void, UserFish[]> {
    public readonly requestType = HandlersType.PullFish;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly fishService: IFishService,
    ) {
        this.logger = logger.clone('[GET_FISH]');
    }

    async handle(user: User, payload: undefined): Promise<Result<UserFish[], ApiError>> {
        this.logger.info(`Getting fish for user: uid=${user.uid}, username=${user.userName}`);
        return await this.fishService.getFish(user.uid);
    }

    validatePayload(payload: undefined): Result<void, ApiError> {
        return ok(undefined);
    }
}
