import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";

/**
 * User service for managing user profile operations
 */
export default interface IUserService {
    /**
     * Change username for a user
     * @param uid User ID
     * @param newUserName New username to set
     * @returns Result containing updated user data on success
     */
    changeName(uid: number, newUserName: string): Promise<Result<boolean, ApiError>>;

    /**
     * Check if a user is premium under the v2 (expiry-aware) rules
     */
    isPremiumV2(uid: number): Promise<Result<boolean, ApiError>>;
}
