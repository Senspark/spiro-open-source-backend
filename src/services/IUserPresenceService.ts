import {Result} from 'neverthrow';
import {User} from '../models/User';
import {UserPresence} from '../models/UserPresence';
import {ApiError} from '../types/Errors';

/**
 * Tracks which users are currently online, in Redis, so that presence survives a
 * server restart and is shared across instances (the in-process user cache is neither).
 *
 * Written by UserControllerService, which owns the login/logout lifecycle. Read by any
 * tool that wants to list online users - either through this interface or straight from
 * Redis using `RedisKeys.PRESENCE`.
 */
export default interface IUserPresenceService {
    /**
     * Record a login: refreshes the presence record, starts a new session window
     * and puts the user into the online index.
     */
    markOnline(user: User, ipAddress?: string, deviceInfo?: string): Promise<Result<void, ApiError>>;

    /**
     * Heartbeat for an already-online user - bumps lastSeenAt so the user does not
     * drift out of the online window while they keep playing.
     *
     * Throttled internally, so this is cheap to call on every authenticated request.
     */
    touch(uid: number): Promise<Result<void, ApiError>>;

    /**
     * Record a logout: stamps logoutAt, flips `online` to false and drops the user
     * from the online index. The presence record itself is kept until its TTL expires
     * so the last session stays inspectable.
     */
    markOffline(uid: number): Promise<Result<void, ApiError>>;

    /** Presence record for one user, or null when nothing is cached (TTL expired / never seen). */
    getPresence(uid: number): Promise<Result<UserPresence | null, ApiError>>;

    /**
     * Patch the userName on an existing presence record (e.g. after a rename), without
     * touching online/lastSeenAt. No-op when there is no record to update.
     */
    updateUserName(uid: number, userName: string): Promise<Result<void, ApiError>>;

    /**
     * Which of `uids` are online right now, in one round trip - for a page of users that
     * each need an online flag. A uid with no presence record is simply not in the set.
     */
    filterOnline(uids: number[]): Promise<Result<Set<number>, ApiError>>;

    /** How many users are currently online. */
    getOnlineCount(): Promise<Result<number, ApiError>>;

    /** uids of the users currently online, oldest lastSeenAt first. */
    getOnlineUids(): Promise<Result<number[], ApiError>>;

    /**
     * Full presence records for the users currently online, oldest lastSeenAt first.
     * uids whose presence record has expired are skipped.
     */
    getOnlineUsers(limit?: number): Promise<Result<UserPresence[], ApiError>>;

    /**
     * Wipe every presence record and the online index. Call once on server startup instead
     * of trying to mark users offline on shutdown/crash - a dead process can't run cleanup
     * code anyway, so starting from a clean slate is simpler and just as correct.
     */
    clearAll(): Promise<Result<void, ApiError>>;

    /** Clean up resources (throttle state). */
    destroy(): void;
}
