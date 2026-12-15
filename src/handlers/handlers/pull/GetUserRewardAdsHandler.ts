import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import IUserRewardAdsService from "../../../services/IUserRewardAdsService";
import {UserRewardAds} from "../../../data/UserRewardAdsData";

export default class GetUserRewardAdsHandler implements ISubHandler<void, UserRewardAds> {
    public readonly requestType = HandlersType.PullUserRewardAds;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly userRewardAdsService: IUserRewardAdsService,
    ) {
        this.logger = logger.clone('[GET_USER_REWARD_ADS]');
    }

    async handle(user: User, payload: undefined): Promise<Result<UserRewardAds, ApiError>> {
        this.logger.info(`Getting user reward ads for user: uid=${user.uid}, username=${user.userName}`);
        return await this.userRewardAdsService.getUserRewardAds(user.uid);
    }

    validatePayload(payload: undefined): Result<void, ApiError> {
        return ok(undefined);
    }
}
