import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";
import {UserRewardAds} from "../data/UserRewardAdsData";

export default interface IUserRewardAdsService {
    /**
     * Get user reward ads data for a user
     * @param uid User ID
     */
    getUserRewardAds(uid: number): Promise<Result<UserRewardAds, ApiError>>;

    /**
     * Update or create user reward ads data for a user
     * @param uid User ID
     * @param rewardAds Reward ads data to update or create
     */
    pushUserRewardAds(uid: number, rewardAds: UserRewardAds): Promise<Result<boolean, ApiError>>;
}
