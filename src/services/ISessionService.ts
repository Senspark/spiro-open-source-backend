import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";

export default interface ISessionService {
    /**
     * Check if a session is valid by verifying the client secret
     * @param uid User ID
     * @param clientSecret Client secret to validate
     * @returns Result containing true if session is valid, false otherwise
     */
    checkSession(uid: number, clientSecret: string): Promise<Result<boolean, ApiError>>;

    /**
     * Cache a session in Redis
     * @param uid User ID
     * @param clientSecret Client secret to cache
     * @returns Result containing void on success
     */
    cacheSession(uid: number, clientSecret: string): Promise<Result<void, ApiError>>;

    /**
     * Check if a Google account (email + googleId) can be linked
     * Verifies that the Google account is not already linked to any user, and that the email
     * is not already owned by another account (user_data.email is UNIQUE, and the address can
     * have been claimed through another provider such as Apple)
     * @param email Email address
     * @param googleId Google account ID
     * @param selfUid Optional uid the account would be linked to; the email already belonging to
     *                this uid is not treated as a conflict
     * @returns Result containing true if can be linked, or appropriate error
     */
    canEmailBeLinked(email: string, googleId: string, selfUid?: number): Promise<Result<boolean, ApiError>>;

    /**
     * Check if a user can link a Google account
     * Verifies that the user doesn't already have a Google account linked
     * @param uid User ID
     * @returns Result containing true if can be linked, or appropriate error
     */
    canUidBeLinked(uid: number): Promise<Result<boolean, ApiError>>;

    /**
     * Check if a Google account can be linked to the user
     * Combines checks from canEmailBeLinked and canUidBeLinked
     * @param email Email address
     * @param googleId Google account ID
     * @param uid User ID
     * @returns Result containing true if can be linked, or appropriate error
     */
    canBeLinked(email: string, googleId: string, uid: number): Promise<Result<boolean, ApiError>>;

    /**
     * Link a Google account to a user
     * @param uid User ID
     * @param email Email address
     * @param googleId Google account ID
     * @param clientSecret Client secret for the linked account
     * @param jwt Verified Google JWT, fingerprint of which is stored for later unlink verification
     * @returns Result containing true on success
     */
    linkAccount(uid: number, email: string, googleId: string, clientSecret: string, jwt: string): Promise<Result<boolean, ApiError>>;

    /**
     * Force login with Google account - finds uid by email+google_id, generates new client secret,
     * updates database and cache
     * @param email Email address
     * @param googleId Google account ID
     * @param jwt Verified Google JWT, fingerprint of which is stored for later unlink verification
     * @returns Result containing user data (uid, user_name, guest_name, client_secret) on success
     */
    forceLoginGoogle(email: string, googleId: string, jwt: string): Promise<Result<{
        uid: number;
        user_name: string;
        guest_name: string;
        client_secret: string;
    }, ApiError>>;

    /**
     * Login with Google account - creates new user with UUID v7 guest name and links Google account
     * Note: The caller should check canEmailBeLinked before calling this method to determine if
     * the email is already linked to another user (and handle that case with forceLoginGoogle)
     * @param email Email address
     * @param googleId Google account ID
     * @param ipAddress IP address
     * @param deviceInfo Device info
     * @param jwt Verified Google JWT, fingerprint of which is stored for later unlink verification
     * @returns Result containing user data (uid, guest_name, google_id, email, client_secret) on success
     */
    loginGoogle(email: string, googleId: string, ipAddress: string | undefined, deviceInfo: string | undefined, jwt: string): Promise<Result<{
        uid: number;
        guest_name: string;
        user_name: string;
        google_id: string;
        email: string;
        client_secret: string;
    }, ApiError>>;

    /**
     * Check if a Google account can be unlinked from the user
     * Verifies that the user has the specified Google account linked and that the provided
     * jwt fingerprint matches the one stored from the last successful Google verification
     * @param uid User ID
     * @param email Email address
     * @param googleId Google account ID
     * @param jwt Google JWT sent by the client; its fingerprint is compared against the stored value
     * @returns Result containing true if can be unlinked, false otherwise
     */
    canBeUnlinked(uid: number, email: string, googleId: string, jwt: string): Promise<Result<boolean, ApiError>>;

    /**
     * Unlink Google account from user
     * @param uid User ID
     * @returns Result containing true on success
     */
    unlinkAccount(uid: number): Promise<Result<boolean, ApiError>>;

    /**
     * Check if an Apple account (apple_id) can be linked
     * Verifies that the Apple account is not already linked to any user.
     * Unlike Google, this is keyed on apple_id alone since email is frequently absent.
     * @param appleId Apple account ID (JWT 'sub' claim)
     * @returns Result containing true if can be linked, or appropriate error
     */
    canAppleIdBeLinked(appleId: string): Promise<Result<boolean, ApiError>>;

    /**
     * Check if a user can link an Apple account
     * Verifies that the user doesn't already have an Apple account linked
     * @param uid User ID
     * @returns Result containing true if can be linked, or appropriate error
     */
    canUidBeLinkedToApple(uid: number): Promise<Result<boolean, ApiError>>;

    /**
     * Check if an Apple account can be linked to the user
     * Combines checks from canAppleIdBeLinked and canUidBeLinkedToApple
     * @param appleId Apple account ID
     * @param uid User ID
     * @returns Result containing true if can be linked, or appropriate error
     */
    canAppleBeLinked(appleId: string, uid: number): Promise<Result<boolean, ApiError>>;

    /**
     * Link an Apple account to a user
     * @param uid User ID
     * @param appleId Apple account ID
     * @param email Email address from Apple, if supplied (often absent after first authorization)
     * @param fullName Full name from Apple, if supplied (often absent after first authorization)
     * @param clientSecret Client secret for the linked account
     * @param identityToken Verified Apple identity token, fingerprint of which is stored for later unlink verification
     * @returns Result containing true on success
     */
    linkAppleAccount(uid: number, appleId: string, email: string | undefined, fullName: string | undefined, clientSecret: string, identityToken: string): Promise<Result<boolean, ApiError>>;

    /**
     * Force login with Apple account - finds uid by apple_id, generates new client secret,
     * updates database and cache
     * @param appleId Apple account ID
     * @param email Email address from Apple, if supplied
     * @param fullName Full name from Apple, if supplied
     * @param identityToken Verified Apple identity token, fingerprint of which is stored for later unlink verification
     * @returns Result containing user data (uid, user_name, guest_name, client_secret) on success
     */
    forceLoginApple(appleId: string, email: string | undefined, fullName: string | undefined, identityToken: string): Promise<Result<{
        uid: number;
        user_name: string;
        guest_name: string;
        client_secret: string;
    }, ApiError>>;

    /**
     * Login with Apple account - creates new user with UUID v7 guest name and links Apple account
     * Note: The caller should check canAppleIdBeLinked before calling this method to determine if
     * the apple_id is already linked to another user (and handle that case with forceLoginApple)
     * @param appleId Apple account ID
     * @param email Email address from Apple, if supplied
     * @param fullName Full name from Apple, if supplied
     * @param ipAddress IP address
     * @param deviceInfo Device info
     * @param identityToken Verified Apple identity token, fingerprint of which is stored for later unlink verification
     * @returns Result containing user data (uid, guest_name, apple_id, email, client_secret) on success
     */
    loginApple(appleId: string, email: string | undefined, fullName: string | undefined, ipAddress: string | undefined, deviceInfo: string | undefined, identityToken: string): Promise<Result<{
        uid: number;
        guest_name: string;
        user_name: string;
        apple_id: string;
        email: string | null;
        client_secret: string;
    }, ApiError>>;

    /**
     * Check if an Apple account can be unlinked from the user
     * Verifies that the user has the specified Apple account linked and that the provided
     * identity token fingerprint matches the one stored from the last successful Apple verification
     * @param uid User ID
     * @param appleId Apple account ID
     * @param identityToken Apple identity token sent by the client; its fingerprint is compared against the stored value
     * @returns Result containing true if can be unlinked, false otherwise
     */
    canAppleBeUnlinked(uid: number, appleId: string, identityToken: string): Promise<Result<boolean, ApiError>>;

    /**
     * Unlink Apple account from user
     * @param uid User ID
     * @returns Result containing true on success
     */
    unlinkAppleAccount(uid: number): Promise<Result<boolean, ApiError>>;
}

