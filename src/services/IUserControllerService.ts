import {Result} from 'neverthrow';
import {User, UserLink} from '../models/User';
import {ApiError} from '../types/Errors';

/**
 * Service for managing and retrieving User instances with caching.
 */
export default interface IUserControllerService {
    /**
     * Get user by username (for external API requests)
     * Triggers user_login() which updates last_login_at and logs access
     */
    getUserByGuestName(guestName: string, ipAddress?: string, deviceInfo?: string): Promise<Result<User, ApiError>>;

    /**
     * Get user by uid (for internal API usage)
     */
    getUserByUid(uid: number): Promise<Result<User, ApiError>>;

    /**
     * Linked-account identity fields (email, google_id, apple_id, apple_email) from user_link.
     * Returns null when the user has no user_link row (never linked an account).
     */
    getUserLinkByUid(uid: number): Promise<Result<UserLink | null, ApiError>>;

    /**
     * Call this to update the cache to new data in database
     * @param guestName
     * @param ipAddress
     * @param deviceInfo
     */
    fetchUserFromDatabase(guestName: string, ipAddress?: string, deviceInfo?: string): Promise<Result<User, ApiError>>

    /**
     * Manually logout a user by uid (calls user_logout SQL function and removes from cache)
     */
    logoutUser(uid: number): Promise<Result<void, ApiError>>;

    /**
     * Patch the userName on a cached User in place (and its Redis presence record) after a
     * rename, so callers don't keep seeing the old name for the rest of the cache TTL.
     * No-op when the user isn't currently cached - the next fetch will read the new name
     * from the database anyway.
     */
    updateCachedUserName(uid: number, userName: string): void;

    /**
     * Graceful shutdown: logs out every still-cached user (database + Redis presence) and
     * then releases resources. Prefer this over destroy() so a restart doesn't leave users
     * stuck as "logged in" forever.
     */
    shutdown(): Promise<void>;

    /**
     * Clean up resources (timers, cache, etc.) without logging anyone out.
     */
    destroy(): void;
}