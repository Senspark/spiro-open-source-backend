import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";
import {UserData} from "../data/UserData";

/**
 * Read-only uid -> UserData lookup, cached in Redis.
 *
 * Deliberately separate from IUserControllerService: that one owns the *logged-in*
 * user (session, presence, login side effects) and is only correct for the caller's
 * own account. This one answers "who is uid N?" for any uid - no session, no login,
 * no side effects - which is what list/feed style features need.
 */
export default interface IUserDataService {
    /**
     * Get the identity record for a uid: Redis first, falling back to the
     * `user_data` table and caching the result.
     * @returns the UserData, or null when no such user exists
     */
    getUserData(uid: number): Promise<Result<UserData | null, ApiError>>;

    /**
     * Batch variant of `getUserData`: one Redis round trip for the whole set, then a
     * single `user_data` query for whatever was not cached. Use this instead of looping
     * `getUserData` over a page of rows.
     * @returns a map keyed by uid; uids with no `user_data` row are absent from it
     */
    getUserDataBatch(uids: number[]): Promise<Result<Map<number, UserData>, ApiError>>;

    /**
     * Resolve a public `guest_name` to its identity record.
     *
     * Unlike `IUserControllerService.getUserByGuestName` this has no login side effects,
     * so it is the correct way to look up somebody who is *not* the caller.
     * @returns the UserData, or null when no such user exists
     */
    getUserDataByGuestName(guestName: string): Promise<Result<UserData | null, ApiError>>;

    /**
     * Keep the cache correct after a rename. Call this right after `user_data.user_name`
     * has been updated, so the next lookup sees the new name instead of the cached one.
     */
    updateUserName(uid: number, userName: string): Promise<void>;

    /**
     * Drop the cached entry for a uid; the next lookup re-reads the database.
     */
    invalidate(uid: number): Promise<void>;
}
