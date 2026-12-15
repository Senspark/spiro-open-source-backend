import ILogger from "../ILogger";
import IDatabaseManager from "../IDatabaseManager";
import IRedisDatabase from "../IRedisDatabase";
import {err, ok, Result} from "neverthrow";
import {ApiError, DataNotFoundError} from "../../types/Errors";
import ISessionService from "../ISessionService";
import {SessionRepo} from "./repo/SessionRepo";
import RedisKeys from "../../data/RedisKeys";
import crypto from "crypto";
import {uuidv7} from "uuidv7";

const TTL_SESSION = 30 * 24 * 60 * 60; // 30 days in seconds

export default class SessionService implements ISessionService {
    private readonly logger: ILogger;
    private readonly sessionRepo: SessionRepo;

    constructor(
        private readonly databaseManager: IDatabaseManager,
        private readonly redis: IRedisDatabase,
        logger: ILogger
    ) {
        this.logger = logger.clone("[SessionService]");
        this.sessionRepo = new SessionRepo(this.logger);
    }

    /**
     * Check if a session is valid by verifying the client secret
     * First checks Redis cache, then falls back to database if not found
     * @param uid User ID
     * @param clientSecret Client secret to validate
     * @returns Result containing true if session is valid, false otherwise
     */
    async checkSession(uid: number, clientSecret: string): Promise<Result<boolean, ApiError>> {
        // Step 1: Check Redis cache first
        const uidStr = uid.toString();
        const cachedSecretR = await this.redis.hashes.readField(
            RedisKeys.SESSIONS.CLIENT_SESSION,
            uidStr
        );

        if (cachedSecretR.isErr()) {
            this.logger.error(`Failed to read from Redis cache: ${cachedSecretR.error.message}`);
            // Continue to database check on Redis error
        } else if (cachedSecretR.value !== undefined) {
            // Found in cache, compare
            const isValid = cachedSecretR.value === clientSecret;
            if (isValid) {
                //this.logger.info(`Session validated from cache for user ${uid}`);
                const ttlResult = await this.redis.hashes.setTTL(
                    RedisKeys.SESSIONS.CLIENT_SESSION,
                    [uidStr],
                    TTL_SESSION
                );
                if (ttlResult.isErr()) {
                    this.logger.error(`Failed to refresh cache TTL for user ${uid}: ${ttlResult.error.message}`);
                    // Don't fail the validation if TTL refresh fails
                }
                return ok(true);
            } else {
                this.logger.warn(`Session validation failed from cache for user ${uid}: client secret mismatch`);
                return ok(false);
            }
        }

        // Step 2: Cache miss or error, check database
        this.logger.info(`Cache miss for user ${uid}, checking database`);
        const dbSecretR = await this.sessionRepo.getClientSecret(uid, this.databaseManager);

        if (dbSecretR.isErr()) {
            this.logger.error(`Failed to get client secret from database: ${dbSecretR.error.message}`);
            return err(dbSecretR.error);
        }

        if (dbSecretR.value === null) {
            this.logger.warn(`No client secret found in database for user ${uid}`);
            return ok(false);
        }

        // Step 3: Compare database value with provided client secret
        const isValid = dbSecretR.value === clientSecret;

        if (isValid) {
            // Step 4: Save to Redis cache with TTL
            this.logger.info(`Session validated from database for user ${uid}, caching...`);
            const cacheResult = await this.redis.hashes.addWithTTL(
                RedisKeys.SESSIONS.CLIENT_SESSION,
                [uidStr, dbSecretR.value],
                TTL_SESSION
            );

            if (cacheResult.isErr()) {
                this.logger.error(`Failed to cache client secret for user ${uid}: ${cacheResult.error.message}`);
                // Don't fail the validation if caching fails
            } else {
                this.logger.info(`Client secret cached for user ${uid} with TTL ${TTL_SESSION}s`);
            }
            return ok(true);
        } else {
            this.logger.warn(`Session validation failed for user ${uid}: client secret mismatch`);
            return ok(false);
        }
    }

    /**
     * Cache a session in Redis
     * @param uid User ID
     * @param clientSecret Client secret to cache
     * @returns Result containing void on success
     */
    async cacheSession(uid: number, clientSecret: string): Promise<Result<void, ApiError>> {
        this.logger.info(`Caching session for user: uid=${uid}`);

        const uidStr = uid.toString();
        const cacheResult = await this.redis.hashes.addWithTTL(
            RedisKeys.SESSIONS.CLIENT_SESSION,
            [uidStr, clientSecret],
            TTL_SESSION
        );

        if (cacheResult.isErr()) {
            this.logger.error(`Failed to cache session for user ${uid}: ${cacheResult.error.message}`);
            return err(cacheResult.error);
        }

        this.logger.info(`Session cached successfully for user ${uid} with TTL ${TTL_SESSION}s`);
        return ok(undefined);
    }

    /**
     * Check if a Google account (email + googleId) can be linked
     * Verifies that the Google account is not already linked to any user
     * @param email Email address
     * @param googleId Google account ID
     * @returns Result containing true if can be linked, or appropriate error
     */
    async canEmailBeLinked(email: string, googleId: string, selfUid?: number): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Checking if Google account can be linked: email=${email}, googleId=${googleId}`);

        const existingUidR = await this.sessionRepo.checkGoogleAccountLink(email, googleId, this.databaseManager);

        if (existingUidR.isErr()) {
            this.logger.error(`Failed to check Google account link: ${existingUidR.error.message}`);
            return err(existingUidR.error);
        }

        if (existingUidR.value !== null) {
            // Already linked to some user
            this.logger.warn(`Google account already linked to user uid=${existingUidR.value}`);
            return ok(false);
        }

        // The Google link itself is free, but user_data.email is UNIQUE and can already be held
        // by an account linked through another provider (Apple keeps the address in
        // user_link.apple_email, which is not unique). Without this check login_google /
        // link_google would blow up on user_data_email_key.
        const emailOwnerR = await this.sessionRepo.findUidByEmail(email, this.databaseManager);

        if (emailOwnerR.isErr()) {
            this.logger.error(`Failed to check email owner: ${emailOwnerR.error.message}`);
            return err(emailOwnerR.error);
        }

        const emailOwner = emailOwnerR.value;
        if (emailOwner !== null && (selfUid === undefined || Number(emailOwner) !== Number(selfUid))) {
            this.logger.warn(`Email ${email} is already used by uid=${emailOwner}, cannot link to another account`);
            return ok(false);
        }

        // No existing link found, can be linked
        this.logger.info(`Google account is available for linking`);
        return ok(true);
    }

    /**
     * Check if a user can link a Google account
     * Verifies that the user doesn't already have a Google account linked
     * @param uid User ID
     * @returns Result containing true if can be linked, or appropriate error
     */
    async canUidBeLinked(uid: number): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Checking if uid can link Google account: uid=${uid}`);

        const hasGoogleLinkR = await this.sessionRepo.checkUidHasGoogleLink(uid, this.databaseManager);

        if (hasGoogleLinkR.isErr()) {
            this.logger.error(`Failed to check uid Google link: ${hasGoogleLinkR.error.message}`);
            return err(hasGoogleLinkR.error);
        }

        if (hasGoogleLinkR.value) {
            // User already has a Google account linked
            this.logger.warn(`User uid=${uid} already has a Google account linked`);
            return ok(false)
        }

        // User doesn't have a Google account linked
        this.logger.info(`User uid=${uid} can link a Google account`);
        return ok(true);
    }

    /**
     * Check if a Google account can be linked to the user
     * Combines checks from canEmailBeLinked and canUidBeLinked
     * @param email Email address
     * @param googleId Google account ID
     * @param uid User ID to link to
     * @returns Result containing true if can be linked, or appropriate error
     */
    async canBeLinked(email: string, googleId: string, uid: number): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Checking if Google account can be linked: uid=${uid}, email=${email}, googleId=${googleId}`);

        // Check if the email/Google account is available (the email already sitting on this
        // same uid - e.g. linked earlier through Apple - is not a conflict)
        const emailCheckR = await this.canEmailBeLinked(email, googleId, uid);
        if (emailCheckR.isErr()) {
            return err(emailCheckR.error);
        }

        if (!emailCheckR.value) {
            this.logger.info(`This email is already linked to another user, cannot link to uid=${uid}`);
            return ok(false);
        }

        // Check if the uid can link a Google account
        const uidCheckR = await this.canUidBeLinked(uid);
        if (uidCheckR.isErr()) {
            return err(uidCheckR.error);
        }

        if (!uidCheckR.value) {
            this.logger.info(`User uid=${uid} already has a Google account linked, cannot link to email=${email}`);
            return ok(false);
        }

        this.logger.info(`Google account can be linked to uid=${uid}`);
        return ok(true);
    }


    /**
     * Link a Google account to a user
     * @param uid User ID
     * @param email Email address
     * @param googleId Google account ID
     * @param clientSecret Client secret for the linked account
     * @param jwt Verified Google JWT, fingerprint of which is stored for later unlink verification
     * @returns Result containing true on success
     */
    async linkAccount(uid: number, email: string, googleId: string, clientSecret: string, jwt: string): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Linking Google account: uid=${uid}, email=${email}, googleId=${googleId}`);

        const linkResultR = await this.sessionRepo.linkGoogleAccount(uid, email, googleId, clientSecret, this.getJwtFingerprint(jwt), this.databaseManager);

        if (linkResultR.isErr()) {
            this.logger.error(`Failed to link Google account: ${linkResultR.error.message}`);
            return err(linkResultR.error);
        }

        this.logger.info(`Successfully linked Google account for uid=${uid}`);

        // Cache the session
        const cacheResult = await this.cacheSession(uid, clientSecret);
        if (cacheResult.isErr()) {
            this.logger.warn(`Failed to cache session after linking: ${cacheResult.error.message}`);
            // Don't fail the linking if caching fails
        }

        return ok(true);
    }

    /**
     * Force login with Google account - finds uid by email+google_id, generates new client secret,
     * updates database and cache
     * @param email Email address
     * @param googleId Google account ID
     * @param jwt Verified Google JWT, fingerprint of which is stored for later unlink verification
     * @returns Result containing user data (uid, user_name, guest_name, client_secret) on success
     */
    async forceLoginGoogle(email: string, googleId: string, jwt: string): Promise<Result<{
        uid: number;
        user_name: string;
        guest_name: string;
        client_secret: string;
    }, ApiError>> {
        this.logger.info(`Force login with Google account: email=${email}, googleId=${googleId}`);

        // Step 1: Find uid by email and google_id from user_link table
        const uidR = await this.sessionRepo.findUidByGoogleAccount(email, googleId, this.databaseManager);

        if (uidR.isErr()) {
            this.logger.error(`Failed to find uid by Google account: ${uidR.error.message}`);
            return err(uidR.error);
        }

        let uid = uidR.value;

        if (uid === null) {
            // The Google account is not linked yet, but the (JWT-verified) address may already
            // belong to an account linked through another provider - that is the account the
            // login pre-check refused to duplicate, so force login onto it instead of failing.
            const emailOwnerR = await this.sessionRepo.findUidByEmail(email, this.databaseManager);

            if (emailOwnerR.isErr()) {
                this.logger.error(`Failed to find uid by email: ${emailOwnerR.error.message}`);
                return err(emailOwnerR.error);
            }

            uid = emailOwnerR.value;

            if (uid !== null) {
                this.logger.info(`No Google link for email=${email}, falling back to email owner uid=${uid}`);
            }
        }

        if (uid === null) {
            this.logger.warn(`No user found for email=${email}, googleId=${googleId}`);
            return err(new DataNotFoundError('Google account not linked to any user'));
        }

        this.logger.info(`Found uid=${uid} for Google account`);

        // Step 2: Generate new client secret
        const newClientSecret = this.generateClientSecret();
        this.logger.info(`Generated new client secret for uid=${uid}`);

        // Step 3: Call database function force_login_google (returns complete user data)
        const forceLoginR = await this.sessionRepo.forceLoginGoogle(
            uid,
            email,
            googleId,
            newClientSecret,
            this.getJwtFingerprint(jwt),
            this.databaseManager
        );

        if (forceLoginR.isErr()) {
            this.logger.error(`Failed to force login Google: ${forceLoginR.error.message}`);
            return err(forceLoginR.error);
        }

        const userData = forceLoginR.value;
        this.logger.info(`Database updated successfully for uid=${uid}`);

        // Step 4: Update cache with new client secret
        const cacheResult = await this.cacheSession(uid, newClientSecret);
        if (cacheResult.isErr()) {
            this.logger.warn(`Failed to cache session after force login: ${cacheResult.error.message}`);
            // Don't fail the operation if caching fails
        } else {
            this.logger.info(`Cache updated successfully for uid=${uid}`);
        }

        this.logger.info(`Force login Google completed successfully for uid=${uid}`);

        // Return data directly from database function
        return ok({
            uid: userData.out_uid,
            user_name: userData.out_user_name,
            guest_name: userData.out_guest_name,
            client_secret: userData.out_client_secret
        });
    }

    /**
     * Login with Google account - creates new user with UUID v7 guest name and links Google account
     * Note: The caller should check canEmailBeLinked before calling this method
     * @param email Email address
     * @param googleId Google account ID
     * @param ipAddress IP address (optional)
     * @param deviceInfo Device info (optional)
     * @param jwt Verified Google JWT, fingerprint of which is stored for later unlink verification
     * @returns Result containing user data with uid, guest_name, google_id, email, and client_secret
     */
    async loginGoogle(
        email: string,
        googleId: string,
        ipAddress: string | undefined,
        deviceInfo: string | undefined,
        jwt: string
    ): Promise<Result<{
        uid: number;
        guest_name: string;
        user_name: string;
        google_id: string;
        email: string;
        client_secret: string;
    }, ApiError>> {
        this.logger.info(`Login with Google: email=${email}, googleId=${googleId}`);

        // Step 1: Generate UUID v7 for guest name
        const guestName = `guest_${uuidv7()}`;
        this.logger.info(`Generated guest name: ${guestName}`);

        // Step 2: Generate client secret
        const clientSecret = this.generateClientSecret();
        this.logger.info(`Generated client secret for new user`);

        // Step 3: Call database function to register and link
        const loginResultR = await this.sessionRepo.loginGoogle(
            guestName,
            email,
            googleId,
            clientSecret,
            ipAddress || null,
            deviceInfo || null,
            this.getJwtFingerprint(jwt),
            this.databaseManager
        );

        if (loginResultR.isErr()) {
            this.logger.error(`Failed to login with Google: ${loginResultR.error.message}`);
            return err(loginResultR.error);
        }

        const userData = loginResultR.value;
        const uid = userData.out_uid;

        this.logger.info(`Successfully logged in with Google: uid=${uid}, guestName=${guestName}`);

        // Step 4: Cache the session
        const cacheResult = await this.cacheSession(uid, clientSecret);
        if (cacheResult.isErr()) {
            this.logger.warn(`Failed to cache session after Google login: ${cacheResult.error.message}`);
            // Don't fail the operation if caching fails
        } else {
            this.logger.info(`Cache updated successfully for uid=${uid}`);
        }

        // Return user data
        return ok({
            uid: userData.out_uid,
            user_name: userData.out_user_name,
            guest_name: userData.out_guest_name,
            google_id: userData.out_google_id,
            email: userData.out_email,
            client_secret: clientSecret
        });
    }

    /**
     * Check if a Google account can be unlinked from the user
     * Verifies that the user has the specified Google account linked
     * @param uid User ID
     * @param email Email address
     * @param googleId Google account ID
     * @param jwt Google JWT sent by the client; its fingerprint is compared against the stored value
     * @returns Result containing true if can be unlinked, false otherwise
     */
    async canBeUnlinked(uid: number, email: string, googleId: string, jwt: string): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Checking if Google account can be unlinked: uid=${uid}, email=${email}, googleId=${googleId}`);

        const checkResultR = await this.sessionRepo.checkCanUnlink(uid, email, googleId, this.getJwtFingerprint(jwt), this.databaseManager);

        if (checkResultR.isErr()) {
            this.logger.error(`Failed to check if account can be unlinked: ${checkResultR.error.message}`);
            return err(checkResultR.error);
        }

        if (!checkResultR.value) {
            this.logger.warn(`Google account cannot be unlinked for uid=${uid} - credentials do not match`);
            return ok(false);
        }

        this.logger.info(`Google account can be unlinked for uid=${uid}`);
        return ok(true);
    }

    /**
     * Unlink Google account from user
     * @param uid User ID
     * @returns Result containing true on success
     */
    async unlinkAccount(uid: number): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Unlinking Google account: uid=${uid}`);

        const unlinkResultR = await this.sessionRepo.unlinkGoogleAccount(uid, this.databaseManager);

        if (unlinkResultR.isErr()) {
            this.logger.error(`Failed to unlink Google account: ${unlinkResultR.error.message}`);
            return err(unlinkResultR.error);
        }

        this.logger.info(`Successfully unlinked Google account for uid=${uid}`);

        // Clear the cached session
        const uidStr = uid.toString();
        const clearCacheResult = await this.redis.hashes.remove(
            RedisKeys.SESSIONS.CLIENT_SESSION,
            [uidStr]
        );

        if (clearCacheResult.isErr()) {
            this.logger.warn(`Failed to clear cache after unlinking: ${clearCacheResult.error.message}`);
            // Don't fail the unlinking if cache clearing fails
        } else {
            this.logger.info(`Cache cleared successfully for uid=${uid}`);
        }

        return ok(true);
    }

    /**
     * Check if an Apple account (apple_id) can be linked
     * Verifies that the Apple account is not already linked to any user
     * @param appleId Apple account ID
     * @returns Result containing true if can be linked, or appropriate error
     */
    async canAppleIdBeLinked(appleId: string): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Checking if Apple account can be linked: appleId=${appleId}`);

        const existingUidR = await this.sessionRepo.checkAppleAccountLink(appleId, this.databaseManager);

        if (existingUidR.isErr()) {
            this.logger.error(`Failed to check Apple account link: ${existingUidR.error.message}`);
            return err(existingUidR.error);
        }

        if (existingUidR.value === null) {
            // No existing link found, can be linked
            this.logger.info(`Apple account is available for linking`);
            return ok(true);
        }

        // Already linked to some user
        this.logger.warn(`Apple account already linked to user uid=${existingUidR.value}`);
        return ok(false);
    }

    /**
     * Check if a user can link an Apple account
     * Verifies that the user doesn't already have an Apple account linked
     * @param uid User ID
     * @returns Result containing true if can be linked, or appropriate error
     */
    async canUidBeLinkedToApple(uid: number): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Checking if uid can link Apple account: uid=${uid}`);

        const hasAppleLinkR = await this.sessionRepo.checkUidHasAppleLink(uid, this.databaseManager);

        if (hasAppleLinkR.isErr()) {
            this.logger.error(`Failed to check uid Apple link: ${hasAppleLinkR.error.message}`);
            return err(hasAppleLinkR.error);
        }

        if (hasAppleLinkR.value) {
            // User already has an Apple account linked
            this.logger.warn(`User uid=${uid} already has an Apple account linked`);
            return ok(false)
        }

        // User doesn't have an Apple account linked
        this.logger.info(`User uid=${uid} can link an Apple account`);
        return ok(true);
    }

    /**
     * Check if an Apple account can be linked to the user
     * Combines checks from canAppleIdBeLinked and canUidBeLinkedToApple
     * @param appleId Apple account ID
     * @param uid User ID to link to
     * @returns Result containing true if can be linked, or appropriate error
     */
    async canAppleBeLinked(appleId: string, uid: number): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Checking if Apple account can be linked: uid=${uid}, appleId=${appleId}`);

        // Check if the Apple account is available
        const appleIdCheckR = await this.canAppleIdBeLinked(appleId);
        if (appleIdCheckR.isErr()) {
            return err(appleIdCheckR.error);
        }

        if (!appleIdCheckR.value) {
            this.logger.info(`This Apple account is already linked to another user, cannot link to uid=${uid}`);
            return ok(false);
        }

        // Check if the uid can link an Apple account
        const uidCheckR = await this.canUidBeLinkedToApple(uid);
        if (uidCheckR.isErr()) {
            return err(uidCheckR.error);
        }

        if (!uidCheckR.value) {
            this.logger.info(`User uid=${uid} already has an Apple account linked, cannot link to appleId=${appleId}`);
            return ok(false);
        }

        this.logger.info(`Apple account can be linked to uid=${uid}`);
        return ok(true);
    }

    /**
     * Link an Apple account to a user
     * @param uid User ID
     * @param appleId Apple account ID
     * @param email Email address from Apple, if supplied
     * @param fullName Full name from Apple, if supplied
     * @param clientSecret Client secret for the linked account
     * @param identityToken Verified Apple identity token, fingerprint of which is stored for later unlink verification
     * @returns Result containing true on success
     */
    async linkAppleAccount(uid: number, appleId: string, email: string | undefined, fullName: string | undefined, clientSecret: string, identityToken: string): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Linking Apple account: uid=${uid}, appleId=${appleId}`);

        const linkResultR = await this.sessionRepo.linkAppleAccount(
            uid,
            appleId,
            email || null,
            fullName || null,
            clientSecret,
            this.getJwtFingerprint(identityToken),
            this.databaseManager
        );

        if (linkResultR.isErr()) {
            this.logger.error(`Failed to link Apple account: ${linkResultR.error.message}`);
            return err(linkResultR.error);
        }

        this.logger.info(`Successfully linked Apple account for uid=${uid}`);

        // Cache the session
        const cacheResult = await this.cacheSession(uid, clientSecret);
        if (cacheResult.isErr()) {
            this.logger.warn(`Failed to cache session after linking: ${cacheResult.error.message}`);
            // Don't fail the linking if caching fails
        }

        return ok(true);
    }

    /**
     * Force login with Apple account - finds uid by apple_id, generates new client secret,
     * updates database and cache
     * @param appleId Apple account ID
     * @param email Email address from Apple, if supplied
     * @param fullName Full name from Apple, if supplied
     * @param identityToken Verified Apple identity token, fingerprint of which is stored for later unlink verification
     * @returns Result containing user data (uid, user_name, guest_name, client_secret) on success
     */
    async forceLoginApple(appleId: string, email: string | undefined, fullName: string | undefined, identityToken: string): Promise<Result<{
        uid: number;
        user_name: string;
        guest_name: string;
        client_secret: string;
    }, ApiError>> {
        this.logger.info(`Force login with Apple account: appleId=${appleId}`);

        // Step 1: Find uid by apple_id from user_link table
        const uidR = await this.sessionRepo.findUidByAppleId(appleId, this.databaseManager);

        if (uidR.isErr()) {
            this.logger.error(`Failed to find uid by Apple account: ${uidR.error.message}`);
            return err(uidR.error);
        }

        if (uidR.value === null) {
            this.logger.warn(`No user found for appleId=${appleId}`);
            return err(new DataNotFoundError('Apple account not linked to any user'));
        }

        const uid = uidR.value;
        this.logger.info(`Found uid=${uid} for Apple account`);

        // Step 2: Generate new client secret
        const newClientSecret = this.generateClientSecret();
        this.logger.info(`Generated new client secret for uid=${uid}`);

        // Step 3: Call database function force_login_apple (returns complete user data)
        const forceLoginR = await this.sessionRepo.forceLoginApple(
            uid,
            appleId,
            email || null,
            fullName || null,
            newClientSecret,
            this.getJwtFingerprint(identityToken),
            this.databaseManager
        );

        if (forceLoginR.isErr()) {
            this.logger.error(`Failed to force login Apple: ${forceLoginR.error.message}`);
            return err(forceLoginR.error);
        }

        const userData = forceLoginR.value;
        this.logger.info(`Database updated successfully for uid=${uid}`);

        // Step 4: Update cache with new client secret
        const cacheResult = await this.cacheSession(uid, newClientSecret);
        if (cacheResult.isErr()) {
            this.logger.warn(`Failed to cache session after force login: ${cacheResult.error.message}`);
            // Don't fail the operation if caching fails
        } else {
            this.logger.info(`Cache updated successfully for uid=${uid}`);
        }

        this.logger.info(`Force login Apple completed successfully for uid=${uid}`);

        // Return data directly from database function
        return ok({
            uid: userData.out_uid,
            user_name: userData.out_user_name,
            guest_name: userData.out_guest_name,
            client_secret: userData.out_client_secret
        });
    }

    /**
     * Login with Apple account - creates new user with UUID v7 guest name and links Apple account
     * Note: The caller should check canAppleIdBeLinked before calling this method
     * @param appleId Apple account ID
     * @param email Email address from Apple, if supplied
     * @param fullName Full name from Apple, if supplied
     * @param ipAddress IP address (optional)
     * @param deviceInfo Device info (optional)
     * @param identityToken Verified Apple identity token, fingerprint of which is stored for later unlink verification
     * @returns Result containing user data with uid, guest_name, apple_id, email, and client_secret
     */
    async loginApple(
        appleId: string,
        email: string | undefined,
        fullName: string | undefined,
        ipAddress: string | undefined,
        deviceInfo: string | undefined,
        identityToken: string
    ): Promise<Result<{
        uid: number;
        guest_name: string;
        user_name: string;
        apple_id: string;
        email: string | null;
        client_secret: string;
    }, ApiError>> {
        this.logger.info(`Login with Apple: appleId=${appleId}`);

        // Step 1: Generate UUID v7 for guest name
        const guestName = `guest_${uuidv7()}`;
        this.logger.info(`Generated guest name: ${guestName}`);

        // Step 2: Generate client secret
        const clientSecret = this.generateClientSecret();
        this.logger.info(`Generated client secret for new user`);

        // Step 3: Call database function to register and link
        const loginResultR = await this.sessionRepo.loginApple(
            guestName,
            appleId,
            email || null,
            fullName || null,
            clientSecret,
            ipAddress || null,
            deviceInfo || null,
            this.getJwtFingerprint(identityToken),
            this.databaseManager
        );

        if (loginResultR.isErr()) {
            this.logger.error(`Failed to login with Apple: ${loginResultR.error.message}`);
            return err(loginResultR.error);
        }

        const userData = loginResultR.value;
        const uid = userData.out_uid;

        this.logger.info(`Successfully logged in with Apple: uid=${uid}, guestName=${guestName}`);

        // Step 4: Cache the session
        const cacheResult = await this.cacheSession(uid, clientSecret);
        if (cacheResult.isErr()) {
            this.logger.warn(`Failed to cache session after Apple login: ${cacheResult.error.message}`);
            // Don't fail the operation if caching fails
        } else {
            this.logger.info(`Cache updated successfully for uid=${uid}`);
        }

        // Return user data
        return ok({
            uid: userData.out_uid,
            user_name: userData.out_user_name,
            guest_name: userData.out_guest_name,
            apple_id: userData.out_apple_id,
            email: userData.out_email,
            client_secret: clientSecret
        });
    }

    /**
     * Check if an Apple account can be unlinked from the user
     * Verifies that the user has the specified Apple account linked
     * @param uid User ID
     * @param appleId Apple account ID
     * @param identityToken Apple identity token sent by the client; its fingerprint is compared against the stored value
     * @returns Result containing true if can be unlinked, false otherwise
     */
    async canAppleBeUnlinked(uid: number, appleId: string, identityToken: string): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Checking if Apple account can be unlinked: uid=${uid}, appleId=${appleId}`);

        const checkResultR = await this.sessionRepo.checkCanUnlinkApple(uid, appleId, this.getJwtFingerprint(identityToken), this.databaseManager);

        if (checkResultR.isErr()) {
            this.logger.error(`Failed to check if account can be unlinked: ${checkResultR.error.message}`);
            return err(checkResultR.error);
        }

        if (!checkResultR.value) {
            this.logger.warn(`Apple account cannot be unlinked for uid=${uid} - credentials do not match`);
            return ok(false);
        }

        this.logger.info(`Apple account can be unlinked for uid=${uid}`);
        return ok(true);
    }

    /**
     * Unlink Apple account from user
     * @param uid User ID
     * @returns Result containing true on success
     */
    async unlinkAppleAccount(uid: number): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Unlinking Apple account: uid=${uid}`);

        const unlinkResultR = await this.sessionRepo.unlinkAppleAccount(uid, this.databaseManager);

        if (unlinkResultR.isErr()) {
            this.logger.error(`Failed to unlink Apple account: ${unlinkResultR.error.message}`);
            return err(unlinkResultR.error);
        }

        this.logger.info(`Successfully unlinked Apple account for uid=${uid}`);

        // Clear the cached session
        const uidStr = uid.toString();
        const clearCacheResult = await this.redis.hashes.remove(
            RedisKeys.SESSIONS.CLIENT_SESSION,
            [uidStr]
        );

        if (clearCacheResult.isErr()) {
            this.logger.warn(`Failed to clear cache after unlinking: ${clearCacheResult.error.message}`);
            // Don't fail the unlinking if cache clearing fails
        } else {
            this.logger.info(`Cache cleared successfully for uid=${uid}`);
        }

        return ok(true);
    }

    /**
     * Generate cryptographically secure client secret
     * @returns 256-bit hex string
     */
    private generateClientSecret(): string {
        return crypto.randomBytes(32).toString('hex');
    }

    /**
     * Derive the fingerprint stored in user_link.last_jwt/last_apple_jwt - the last 20 characters of the JWT
     * @param jwt Raw Google JWT or Apple identity token
     * @returns Last 20 characters of the trimmed JWT
     */
    private getJwtFingerprint(jwt: string): string {
        return jwt.trim().slice(-20);
    }
}

