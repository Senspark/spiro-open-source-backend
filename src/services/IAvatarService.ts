import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";
import {Avatar} from "../types/AvatarType";

export default interface IAvatarService {
    /**
     * Warm up the avatar cache from the database. Intended to be called once on
     * server startup, before any push/pull avatar requests are served.
     */
    initialize(): Promise<boolean>;

    /**
     * Get avatar data for a user, returned as a dash-separated string of all fields
     * Get directly from database
     * Format: body-glasses-beard-emotion-hair-hat-clothesColor-skinColor-beardColor-hairColor-hatColor-glassesColor-backgroundColor
     * @param uid User ID
     * @param userName
     */
    getAvatar(uid: number, userName: string): Promise<Result<string | null, ApiError>>;

    /**
     * Save (upsert) avatar data for a user
     * @param uid User ID
     * @param userName
     * @param avatar Avatar data to save
     */
    pushAvatar(uid: number, userName: string, avatar: Avatar): Promise<Result<boolean, ApiError>>;


    /**
     * Get cached avatar data for a user, if available. Returns null if no cache exists.
     * @param uid
     */
    getCachedAvatar(uid: number): Promise<string | null>;

    /**
     * Avatar strings (same format as getAvatar) for many users at once: one cache round trip,
     * then a single database query for the misses, which are cached on the way out.
     * Every requested uid is in the map; the value is null when that user never saved an avatar.
     * @param uids
     */
    getAvatarsBatch(uids: number[]): Promise<Result<Map<number, string | null>, ApiError>>;
}

