import ILogger from "../../ILogger";
import {IQueryExecutor} from "../../IDatabaseManager";
import {err, ok, Result} from "neverthrow";
import {DatabaseError} from "../../../types/Errors";

export class SessionRepo {

    private logger: ILogger;

    constructor(logger: ILogger) {
        this.logger = logger.clone('SessionRepo');
    }

    /**
     * Get client secret from database by uid
     * @param uid User ID
     * @param client Query executor
     * @returns Result containing client secret or null if not found
     */
    async getClientSecret(
        uid: number,
        client: IQueryExecutor
    ): Promise<Result<string | null, DatabaseError>> {
        this.logger.info(`Getting client secret for user: uid=${uid}`);

        const queryResult = await client.query(
            `SELECT client_secret
             FROM user_data
             WHERE uid = $1`,
            [uid]
        );

        if (queryResult.isErr()) {
            this.logger.error(`Failed to query client secret: ${queryResult.error.message}`);
            return err(queryResult.error);
        }

        if (queryResult.value.rows.length === 0) {
            this.logger.warn(`No client secret found for user ${uid}`);
            return ok(null);
        }

        const clientSecret = queryResult.value.rows[0].client_secret;
        this.logger.info(`Retrieved client secret for user ${uid}`);
        return ok(clientSecret);
    }

    /**
     * Check if Google account can be linked to the user
     * @param email Email address
     * @param googleId Google account ID
     * @param client Query executor
     * @returns Result containing uid if found, null if not found
     */
    async checkGoogleAccountLink(
        email: string,
        googleId: string,
        client: IQueryExecutor
    ): Promise<Result<number | null, DatabaseError>> {
        this.logger.info(`Checking Google account link for email=${email}, googleId=${googleId}`);

        const queryResult = await client.query(
            `SELECT uid
             FROM user_link
             WHERE google_id = $1
               AND email = $2`,
            [googleId, email]
        );

        if (queryResult.isErr()) {
            this.logger.error(`Failed to query Google account link: ${queryResult.error.message}`);
            return err(queryResult.error);
        }

        if (queryResult.value.rows.length === 0) {
            this.logger.info(`No existing link found for googleId=${googleId}, email=${email}`);
            return ok(null);
        }

        const existingUid = queryResult.value.rows[0].uid;
        this.logger.info(`Found existing link: googleId=${googleId}, email=${email}, uid=${existingUid}`);
        return ok(existingUid);
    }

    /**
     * Find the uid that currently owns an email address in user_data.
     * user_data.email is UNIQUE, so this is the constraint that actually blocks a Google
     * login/link. The address can be held by an account linked through another provider -
     * Apple stores it in user_link.apple_email, which is intentionally not unique - so
     * checking user_link alone is not enough.
     * @param email Email address
     * @param client Query executor
     * @returns Result containing the owning uid, or null if the email is free
     */
    async findUidByEmail(
        email: string,
        client: IQueryExecutor
    ): Promise<Result<number | null, DatabaseError>> {
        const queryResult = await client.query(
            `SELECT uid
             FROM user_data
             WHERE email = $1`,
            [email]
        );

        if (queryResult.isErr()) {
            this.logger.error(`Failed to query email owner: ${queryResult.error.message}`);
            return err(queryResult.error);
        }

        if (queryResult.value.rows.length === 0) {
            this.logger.info(`No user_data row owns email=${email}`);
            return ok(null);
        }

        const uid = queryResult.value.rows[0].uid;
        this.logger.info(`email=${email} is already owned by uid=${uid}`);
        return ok(uid);
    }

    /**
     * Check if a uid already has a Google account linked
     * @param uid User ID
     * @param client Query executor
     * @returns Result containing true if uid has a Google account linked, false otherwise
     */
    async checkUidHasGoogleLink(
        uid: number,
        client: IQueryExecutor
    ): Promise<Result<boolean, DatabaseError>> {
        this.logger.info(`Checking if uid=${uid} has Google account linked`);

        const queryResult = await client.query(
            `SELECT uid
             FROM user_link
             WHERE uid = $1
               AND google_id IS NOT NULL
               AND google_id != ''
               AND email IS NOT NULL
               AND email != ''`,
            [uid]
        );

        if (queryResult.isErr()) {
            return err(queryResult.error);
        }

        const hasLink = queryResult.value.rows.length > 0;
        this.logger.info(`uid=${uid} has Google link: ${hasLink}`);
        return ok(hasLink);
    }

    /**
     * Link Google account to user
     * @param uid User ID
     * @param email Email address
     * @param googleId Google account ID
     * @param clientSecret Client secret
     * @param lastJwt Fingerprint (last 20 chars) of the verified Google JWT
     * @param client Query executor
     * @returns Result containing the linked data
     */
    async linkGoogleAccount(
        uid: number,
        email: string,
        googleId: string,
        clientSecret: string,
        lastJwt: string,
        client: IQueryExecutor
    ): Promise<Result<any, DatabaseError>> {
        const queryResult = await client.query(
            `SELECT *
             FROM link_google($1, $2, $3, $4, $5)`,
            [uid, googleId, email, clientSecret, lastJwt]
        );

        if (queryResult.isErr()) {
            return err(queryResult.error);
        }

        if (queryResult.value.rows.length === 0) {
            this.logger.error(`login_google function returned no data for uid=${uid}`);
            return err(new DatabaseError('Failed to link Google account'));
        }

        return ok(queryResult.value.rows[0]);
    }

    /**
     * Find uid by Google account credentials (email + google_id)
     * @param email Email address
     * @param googleId Google account ID
     * @param client Query executor
     * @returns Result containing uid if found, null if not found
     */
    async findUidByGoogleAccount(
        email: string,
        googleId: string,
        client: IQueryExecutor
    ): Promise<Result<number | null, DatabaseError>> {
        const queryResult = await client.query(
            `SELECT uid
             FROM user_link
             WHERE email = $1
               AND google_id = $2`,
            [email, googleId]
        );

        if (queryResult.isErr()) {
            return err(queryResult.error);
        }

        if (queryResult.value.rows.length === 0) {
            this.logger.warn(`No uid found for email=${email}, googleId=${googleId}`);
            return ok(null);
        }

        const uid = queryResult.value.rows[0].uid;
        this.logger.info(`Found uid=${uid} for email=${email}, googleId=${googleId}`);
        return ok(uid);
    }

    /**
     * Force login with Google account - updates client secret and links account
     * @param uid User ID
     * @param email Email address
     * @param googleId Google account ID
     * @param newClientSecret New client secret to set
     * @param lastJwt Fingerprint (last 20 chars) of the verified Google JWT
     * @param client Query executor
     * @returns Result containing complete user data (uid, user_name, guest_name, client_secret, google_id, email)
     */
    async forceLoginGoogle(
        uid: number,
        email: string,
        googleId: string,
        newClientSecret: string,
        lastJwt: string,
        client: IQueryExecutor
    ): Promise<Result<any, DatabaseError>> {
        const queryResult = await client.query(
            `SELECT *
             FROM force_login_google($1, $2, $3, $4, $5)`,
            [uid, email, googleId, newClientSecret, lastJwt]
        );

        if (queryResult.isErr()) {
            return err(queryResult.error);
        }

        if (queryResult.value.rows.length === 0) {
            this.logger.error(`force_login_google function returned no data for uid=${uid}`);
            return err(new DatabaseError('Failed to force login Google'));
        }

        this.logger.info(`Successfully force logged in Google for uid=${uid}`);
        return ok(queryResult.value.rows[0]);
    }

    /**
     * Login with Google account - creates new user and links Google account
     * @param guestName Guest name for the new user
     * @param email Email address
     * @param googleId Google account ID
     * @param clientSecret Client secret
     * @param ipAddress IP address
     * @param deviceInfo Device info
     * @param lastJwt Fingerprint (last 20 chars) of the verified Google JWT
     * @param client Query executor
     * @returns Result containing user data (uid, guest_name, google_id, email)
     */
    async loginGoogle(
        guestName: string,
        email: string,
        googleId: string,
        clientSecret: string,
        ipAddress: string | null,
        deviceInfo: string | null,
        lastJwt: string,
        client: IQueryExecutor
    ): Promise<Result<any, DatabaseError>> {
        const queryResult = await client.query(
            `SELECT *
             FROM login_google($1, $2, $3, $4, $5, $6, $7)`,
            [guestName, email, googleId, clientSecret, ipAddress, deviceInfo, lastJwt]
        );

        if (queryResult.isErr()) {
            return err(queryResult.error);
        }

        if (queryResult.value.rows.length === 0) {
            this.logger.error(`login_google function returned no data for guestName=${guestName}`);
            return err(new DatabaseError('Failed to login with Google'));
        }

        this.logger.info(`Successfully logged in with Google: uid=${queryResult.value.rows[0].out_uid}`);
        return ok(queryResult.value.rows[0]);
    }

    /**
     * Check if a Google account can be unlinked from the user
     * @param uid User ID
     * @param email Email address
     * @param googleId Google account ID
     * @param jwtFingerprint Fingerprint (last 20 chars) of the Google JWT to compare against the stored value
     * @param client Query executor
     * @returns Result containing true if the user has this Google account linked, false otherwise
     */
    async checkCanUnlink(
        uid: number,
        email: string,
        googleId: string,
        jwtFingerprint: string,
        client: IQueryExecutor
    ): Promise<Result<boolean, DatabaseError>> {
        this.logger.info(`Checking if uid=${uid} can unlink Google account: email=${email}, googleId=${googleId}`);

        const queryResult = await client.query(
            `SELECT uid
             FROM user_link
             WHERE uid = $1
               AND email = $2
               AND google_id = $3
               AND last_jwt = $4`,
            [uid, email, googleId, jwtFingerprint]
        );

        if (queryResult.isErr()) {
            return err(queryResult.error);
        }

        const canUnlink = queryResult.value.rows.length > 0;
        this.logger.info(`uid=${uid} can unlink Google account: ${canUnlink}`);
        return ok(canUnlink);
    }

    /**
     * Unlink Google account from user
     * @param uid User ID
     * @param client Query executor
     * @returns Result containing void on success
     */
    async unlinkGoogleAccount(
        uid: number,
        client: IQueryExecutor
    ): Promise<Result<void, DatabaseError>> {
        const queryResult = await client.query(
            `SELECT un_link_google($1)`,
            [uid]
        );

        if (queryResult.isErr()) {
            return err(queryResult.error);
        }

        return ok(undefined);
    }

    /**
     * Check if Apple account can be linked to the user
     * @param appleId Apple account ID
     * @param client Query executor
     * @returns Result containing uid if found, null if not found
     */
    async checkAppleAccountLink(
        appleId: string,
        client: IQueryExecutor
    ): Promise<Result<number | null, DatabaseError>> {
        this.logger.info(`Checking Apple account link for appleId=${appleId}`);

        const queryResult = await client.query(
            `SELECT uid
             FROM user_link
             WHERE apple_id = $1`,
            [appleId]
        );

        if (queryResult.isErr()) {
            this.logger.error(`Failed to query Apple account link: ${queryResult.error.message}`);
            return err(queryResult.error);
        }

        if (queryResult.value.rows.length === 0) {
            this.logger.info(`No existing link found for appleId=${appleId}`);
            return ok(null);
        }

        const existingUid = queryResult.value.rows[0].uid;
        this.logger.info(`Found existing link: appleId=${appleId}, uid=${existingUid}`);
        return ok(existingUid);
    }

    /**
     * Check if a uid already has an Apple account linked
     * @param uid User ID
     * @param client Query executor
     * @returns Result containing true if uid has an Apple account linked, false otherwise
     */
    async checkUidHasAppleLink(
        uid: number,
        client: IQueryExecutor
    ): Promise<Result<boolean, DatabaseError>> {
        this.logger.info(`Checking if uid=${uid} has Apple account linked`);

        const queryResult = await client.query(
            `SELECT uid
             FROM user_link
             WHERE uid = $1
               AND apple_id IS NOT NULL
               AND apple_id != ''`,
            [uid]
        );

        if (queryResult.isErr()) {
            return err(queryResult.error);
        }

        const hasLink = queryResult.value.rows.length > 0;
        this.logger.info(`uid=${uid} has Apple link: ${hasLink}`);
        return ok(hasLink);
    }

    /**
     * Link Apple account to user
     * @param uid User ID
     * @param appleId Apple account ID
     * @param email Email address from Apple, if supplied (nullable)
     * @param fullName Full name from Apple, if supplied (nullable)
     * @param clientSecret Client secret
     * @param lastAppleJwt Fingerprint (last 20 chars) of the verified Apple identity token
     * @param client Query executor
     * @returns Result containing the linked data
     */
    async linkAppleAccount(
        uid: number,
        appleId: string,
        email: string | null,
        fullName: string | null,
        clientSecret: string,
        lastAppleJwt: string,
        client: IQueryExecutor
    ): Promise<Result<any, DatabaseError>> {
        const queryResult = await client.query(
            `SELECT *
             FROM link_apple($1, $2, $3, $4, $5, $6)`,
            [uid, appleId, email, fullName, clientSecret, lastAppleJwt]
        );

        if (queryResult.isErr()) {
            return err(queryResult.error);
        }

        if (queryResult.value.rows.length === 0) {
            this.logger.error(`link_apple function returned no data for uid=${uid}`);
            return err(new DatabaseError('Failed to link Apple account'));
        }

        return ok(queryResult.value.rows[0]);
    }

    /**
     * Find uid by Apple account identifier (apple_id)
     * @param appleId Apple account ID
     * @param client Query executor
     * @returns Result containing uid if found, null if not found
     */
    async findUidByAppleId(
        appleId: string,
        client: IQueryExecutor
    ): Promise<Result<number | null, DatabaseError>> {
        const queryResult = await client.query(
            `SELECT uid
             FROM user_link
             WHERE apple_id = $1`,
            [appleId]
        );

        if (queryResult.isErr()) {
            return err(queryResult.error);
        }

        if (queryResult.value.rows.length === 0) {
            this.logger.warn(`No uid found for appleId=${appleId}`);
            return ok(null);
        }

        const uid = queryResult.value.rows[0].uid;
        this.logger.info(`Found uid=${uid} for appleId=${appleId}`);
        return ok(uid);
    }

    /**
     * Force login with Apple account - updates client secret and links account
     * @param uid User ID
     * @param appleId Apple account ID
     * @param email Email address from Apple, if supplied (nullable)
     * @param fullName Full name from Apple, if supplied (nullable)
     * @param newClientSecret New client secret to set
     * @param lastAppleJwt Fingerprint (last 20 chars) of the verified Apple identity token
     * @param client Query executor
     * @returns Result containing complete user data (uid, user_name, guest_name, client_secret, apple_id, email)
     */
    async forceLoginApple(
        uid: number,
        appleId: string,
        email: string | null,
        fullName: string | null,
        newClientSecret: string,
        lastAppleJwt: string,
        client: IQueryExecutor
    ): Promise<Result<any, DatabaseError>> {
        const queryResult = await client.query(
            `SELECT *
             FROM force_login_apple($1, $2, $3, $4, $5, $6)`,
            [uid, email, appleId, fullName, newClientSecret, lastAppleJwt]
        );

        if (queryResult.isErr()) {
            return err(queryResult.error);
        }

        if (queryResult.value.rows.length === 0) {
            this.logger.error(`force_login_apple function returned no data for uid=${uid}`);
            return err(new DatabaseError('Failed to force login Apple'));
        }

        this.logger.info(`Successfully force logged in Apple for uid=${uid}`);
        return ok(queryResult.value.rows[0]);
    }

    /**
     * Login with Apple account - creates new user and links Apple account
     * @param guestName Guest name for the new user
     * @param appleId Apple account ID
     * @param email Email address from Apple, if supplied (nullable)
     * @param fullName Full name from Apple, if supplied (nullable)
     * @param clientSecret Client secret
     * @param ipAddress IP address
     * @param deviceInfo Device info
     * @param lastAppleJwt Fingerprint (last 20 chars) of the verified Apple identity token
     * @param client Query executor
     * @returns Result containing user data (uid, guest_name, user_name, apple_id, email, full_name)
     */
    async loginApple(
        guestName: string,
        appleId: string,
        email: string | null,
        fullName: string | null,
        clientSecret: string,
        ipAddress: string | null,
        deviceInfo: string | null,
        lastAppleJwt: string,
        client: IQueryExecutor
    ): Promise<Result<any, DatabaseError>> {
        const queryResult = await client.query(
            `SELECT *
             FROM login_apple($1, $2, $3, $4, $5, $6, $7, $8)`,
            [guestName, email, appleId, fullName, clientSecret, ipAddress, deviceInfo, lastAppleJwt]
        );

        if (queryResult.isErr()) {
            return err(queryResult.error);
        }

        if (queryResult.value.rows.length === 0) {
            this.logger.error(`login_apple function returned no data for guestName=${guestName}`);
            return err(new DatabaseError('Failed to login with Apple'));
        }

        this.logger.info(`Successfully logged in with Apple: uid=${queryResult.value.rows[0].out_uid}`);
        return ok(queryResult.value.rows[0]);
    }

    /**
     * Check if an Apple account can be unlinked from the user
     * @param uid User ID
     * @param appleId Apple account ID
     * @param jwtFingerprint Fingerprint (last 20 chars) of the Apple identity token to compare against the stored value
     * @param client Query executor
     * @returns Result containing true if the user has this Apple account linked, false otherwise
     */
    async checkCanUnlinkApple(
        uid: number,
        appleId: string,
        jwtFingerprint: string,
        client: IQueryExecutor
    ): Promise<Result<boolean, DatabaseError>> {
        this.logger.info(`Checking if uid=${uid} can unlink Apple account: appleId=${appleId}`);

        const queryResult = await client.query(
            `SELECT uid
             FROM user_link
             WHERE uid = $1
               AND apple_id = $2
               AND last_apple_jwt = $3`,
            [uid, appleId, jwtFingerprint]
        );

        if (queryResult.isErr()) {
            return err(queryResult.error);
        }

        const canUnlink = queryResult.value.rows.length > 0;
        this.logger.info(`uid=${uid} can unlink Apple account: ${canUnlink}`);
        return ok(canUnlink);
    }

    /**
     * Unlink Apple account from user
     * @param uid User ID
     * @param client Query executor
     * @returns Result containing void on success
     */
    async unlinkAppleAccount(
        uid: number,
        client: IQueryExecutor
    ): Promise<Result<void, DatabaseError>> {
        const queryResult = await client.query(
            `SELECT un_link_apple($1)`,
            [uid]
        );

        if (queryResult.isErr()) {
            return err(queryResult.error);
        }

        return ok(undefined);
    }
}

