import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";
import {DailyZenPoint, ProfileOverview} from "../data/CommunityData";

/**
 * The community profile's stat row (meditation streak, ZEN_POINT / STAR_CORE balances, playtime),
 * cached in Redis for the community profile only. Every other feature keeps reading those values
 * from the database through IUserGameDataService / IUserBalanceService.
 */
export default interface IProfileOverviewService {
    /**
     * The user's overview, served from the Redis cache first; on a miss read from the database
     * and cached. Every value is a whole number, 0 when the user has no data yet.
     */
    getCommunityOverview(uid: number): Promise<Result<ProfileOverview, ApiError>>;

    /**
     * Zen points the user earned on each of the last 7 UTC days (`user_zenpoint_daily`): always
     * 7 entries, oldest first and today last, 0 for a day with no earnings. The rows are served
     * from the Redis cache first; on a miss read from the database and cached.
     */
    getWeeklyZenPoint(uid: number): Promise<Result<DailyZenPoint[], ApiError>>;

    /**
     * Drop the user's cached overview and daily zen points, so the next read goes to the
     * database. Called after every successful write to the meditation streak, the balances or
     * the playtime. Never fails: a Redis error is only logged.
     */
    invalidate(uid: number): Promise<void>;
}
