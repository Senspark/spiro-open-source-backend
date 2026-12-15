import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";

/**
 * The community profile's `have_benefit`: whether the user holds a live `user_premium_v2` grant
 * or a `user_subscription` row that is `pending` or `active` (either one is enough). Cached in
 * Redis for the community profile only; `/premium/is_premium_v2` and `/iap/subscription_status`
 * keep reading the database.
 */
export default interface IUserBenefitService {
    /**
     * The user's `have_benefit`, served from the Redis cache first; on a miss read from the
     * database and cached.
     */
    getCommunityHaveBenefit(uid: number): Promise<Result<boolean, ApiError>>;

    /**
     * Drop the user's cached `have_benefit`, so the next profile view re-reads the database.
     * Called after every write to the user's `user_premium_v2` or `user_subscription` rows.
     * Never fails: a Redis error is only logged.
     */
    invalidate(uid: number): Promise<void>;
}
