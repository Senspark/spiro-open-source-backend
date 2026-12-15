import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";
import {UserSpiritLevel} from "../types/UserSpiritLevel";
import {Activity, UserStreak} from "../types/StreakTypes";


export default interface IUserGameDataService {
    /**
     * Get a user's spirit level information
     * @param uid The user ID
     */
    getSpiritLevel(uid: number): Promise<Result<UserSpiritLevel, ApiError>>;

    /**
     * Update a user's spirit level information
     * @param uid The user ID
     * @param data The spirit level data to save
     */
    pushSpiritLevel(uid: number, data: UserSpiritLevel): Promise<Result<void, ApiError>>;

    /**
     * Get a user's streak information for a specific activity
     * @param uid The user ID
     * @param type The activity type
     */
    getUserStreak(uid: number, type: Activity): Promise<Result<UserStreak, ApiError>>;

    /**
     * Update a user's streak information
     * @param uid The user ID
     * @param streak The streak data to save
     */
    pushUserStreak(uid: number, streak: UserStreak): Promise<Result<void, ApiError>>;

    /**
     * Get all user's streaks for all activity types
     * @param uid The user ID
     */
    getUserAllStreaks(uid: number): Promise<Result<UserStreak[], ApiError>>;

    /**
     * Get user's playtime
     * @param uid The user ID
     */
    getUserPLaytime(uid: number): Promise<Result<number, ApiError>>;

    /**
     * Add a delta to a user's playtime, stacking on top of the current server value.
     * @param uid The user ID
     * @param delta The amount of playtime to add
     * @returns The new total playtime
     */
    addUserPlaytime(uid: number, delta: number): Promise<Result<number, ApiError>>;
}
