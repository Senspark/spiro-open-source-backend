import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import {UserRewardAds} from "../../../data/UserRewardAdsData";
import IUserRewardAdsService from "../../../services/IUserRewardAdsService";

export default class PushUserRewardAdsHandler implements ISubHandler<UserRewardAds, boolean> {
    public readonly requestType = HandlersType.PushUserRewardAds;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly userRewardAdsService: IUserRewardAdsService,
    ) {
        this.logger = logger.clone('[PUSH_USER_REWARD_ADS]');
    }

    async handle(user: User, payload: UserRewardAds): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing user reward ads for user: uid=${user.uid}, username=${user.userName}, fish=${payload.fish}, fishTank=${payload.fishTank}, landscape=${payload.landscape}, diamond=${payload.diamond}`);
        return await this.userRewardAdsService.pushUserRewardAds(user.uid, payload);
    }

    validatePayload(payload: UserRewardAds): Result<UserRewardAds, ApiError> {
        return ok(payload);
    }
}
