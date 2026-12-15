/**
 * Snapshot of a user's online state, as stored in Redis.
 * Pure data type representing a user's presence record stored in Redis.
 */
export type UserPresence = {
    uid: number;
    userName: string;
    guestName: string;
    /** true while the user is considered online (last seen within the online window) */
    online: boolean;
    /** epoch ms of the login that started the current (or most recent) session */
    loginAt: number;
    /** epoch ms of the last authenticated request seen for this user */
    lastSeenAt: number;
    /** epoch ms of the logout that ended the most recent session, undefined while online */
    logoutAt?: number;
    device?: string;
    ipAddress?: string;
};
