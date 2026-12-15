import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";
import {Achievement} from "../types/AchievementType";

export default interface IAchievementService {
    /**
     * The user's achievement, always read from the database (the user's own `user_achievement` pull).
     */
    getAchievement(uid: number): Promise<Result<Achievement | null, ApiError>>;

    /**
     * Same result as `getAchievement`, for the community profile: served from the Redis cache
     * first, and on a miss read from the database and cached. null when the user has none.
     */
    getCommunityAchievement(uid: number): Promise<Result<Achievement | null, ApiError>>;

    /**
     * Save a delta push, then rewrite the user's community cache entry from the database.
     */
    pushAchievement(uid: number, achievement: Achievement): Promise<Result<boolean, ApiError>>;
}