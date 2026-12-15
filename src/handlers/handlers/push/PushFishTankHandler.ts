import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import IFishService from "../../../services/IFishService";
import {UserFishTank} from "../../../data/FishData";

export default class PushFishTankHandler implements ISubHandler<UserFishTank[], boolean> {
    public readonly requestType = HandlersType.PushFishTank;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly fishService: IFishService,
    ) {
        this.logger = logger.clone('[PUSH_FISH_TANK]');
    }

    async handle(user: User, payload: UserFishTank[]): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing fish tanks for user: uid=${user.uid}, username=${user.userName}, tankCount=${payload.length}`);
        return await this.fishService.pushFishTank(user.uid, payload);
    }

    validatePayload(payload: UserFishTank[]): Result<UserFishTank[], ApiError> {
        return ok(payload);
    }
}

