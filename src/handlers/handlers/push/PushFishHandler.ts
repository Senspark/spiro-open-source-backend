import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import IFishService from "../../../services/IFishService";
import {UserFish} from "../../../data/FishData";

export default class PushFishHandler implements ISubHandler<UserFish[], boolean> {
    public readonly requestType = HandlersType.PushFish;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly fishService: IFishService,
    ) {
        this.logger = logger.clone('[PUSH_FISH]');
    }

    async handle(user: User, payload: UserFish[]): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing fish for user: uid=${user.uid}, username=${user.userName}, fishCount=${payload.length}`);
        return await this.fishService.pushFish(user.uid, payload);
    }

    validatePayload(payload: UserFish[]): Result<UserFish[], ApiError> {
        return ok(payload);
    }
}

