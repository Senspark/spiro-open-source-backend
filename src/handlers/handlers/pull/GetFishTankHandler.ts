import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import IFishService from "../../../services/IFishService";
import {UserFishTank} from "../../../data/FishData";

export default class GetFishTankHandler implements ISubHandler<void, UserFishTank[]> {
    public readonly requestType = HandlersType.PullFishTank;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly fishService: IFishService,
    ) {
        this.logger = logger.clone('[GET_FISH_TANK]');
    }

    async handle(user: User, payload: undefined): Promise<Result<UserFishTank[], ApiError>> {
        this.logger.info(`Getting fish tank for user: uid=${user.uid}, username=${user.userName}`);
        return await this.fishService.getFishTank(user.uid);
    }

    validatePayload(payload: undefined): Result<void, ApiError> {
        return ok(undefined);
    }
}
