import {err, ok, Result} from 'neverthrow';
import IUserControllerService from '../IUserControllerService';
import IDatabaseManager from '../IDatabaseManager';
import ILogger from '../ILogger';
import IUserPresenceService from '../IUserPresenceService';
import {User, UserLink} from '../../models/User';
import {ApiError, DataNotFoundError} from '../../types/Errors';
import {TokenType} from '../../types/TokenType';
import {IndexedExpiringMap} from '../../utils/IndexedExpiringMap';

/**
 * How long a user stays cached without activity before they are considered logged out.
 * Must stay in sync with the online window in UserPresenceService, which uses the same
 * span to age stale users out of the Redis online index.
 */
const CACHE_TTL_MS = 15 * 60 * 1000;

export default class UserControllerService implements IUserControllerService {
    private readonly logger: ILogger;
    private readonly cache: IndexedExpiringMap<number, User, string>;
    private readonly inFlightFetches = new Map<string, Promise<Result<User, ApiError>>>();

    constructor(
        private readonly databaseManager: IDatabaseManager,
        private readonly presenceService: IUserPresenceService,
        logger: ILogger
    ) {
        this.logger = logger.clone('[USER_CTRL]');
        // 15-minute TTL, 1-minute cleanup interval, with logout callback
        this.cache = new IndexedExpiringMap<number, User, string>(
            CACHE_TTL_MS,
            60 * 1000,
            (uid: number, user: User) => {
                this.handleUserExpiration(uid, user);
            }
        );
    }

    async getUserByGuestName(guestName: string, ipAddress?: string, deviceInfo?: string): Promise<Result<User, ApiError>> {
        // Check cache first
        const cachedUser = this.cache.getBySecondary(guestName);
        if (cachedUser) {
            //this.logger.info(`Cache hit for username: ${guestName}`);
            this.touchPresence(cachedUser.uid);
            return ok(cachedUser);
        }

        // Join an in-flight fetch for this guestName if one is already running, so
        // concurrent requests for the same user don't each hit the database and
        // re-run user_login (which would insert duplicate access log rows).
        const existingFetch = this.inFlightFetches.get(guestName);
        if (existingFetch) {
            //this.logger.info(`Cache miss for username: ${guestName}, joining in-flight database query`);
            return existingFetch;
        }

        // Query database with login tracking
        this.logger.info(`Cache miss for username: ${guestName}, querying database`);
        const fetchPromise = this.fetchUserFromDatabase(guestName, ipAddress, deviceInfo)
            .finally(() => {
                this.inFlightFetches.delete(guestName);
            });
        this.inFlightFetches.set(guestName, fetchPromise);
        return fetchPromise;
    }

    async getUserByUid(uid: number): Promise<Result<User, ApiError>> {
        // Check cache first
        const cachedUser = this.cache.get(uid);
        if (cachedUser) {
            this.logger.info(`Cache hit for uid: ${uid}`);
            this.touchPresence(uid);
            return ok(cachedUser);
        }

        // For uid-based lookup, we need to get the username first, then call getUserByUsername
        // This ensures login tracking still works
        const userQueryR = await this.databaseManager.query(
            'SELECT guest_name FROM user_data WHERE uid = $1',
            [uid]
        );

        if (userQueryR.isErr()) {
            this.logger.error(`Failed to query username for uid: ${userQueryR.error.message}`);
            return err(userQueryR.error);
        }

        if (userQueryR.value.rows.length === 0) {
            return err(new DataNotFoundError(`User not found: uid=${uid}`));
        }

        const guest_name = userQueryR.value.rows[0].guest_name;
        return this.getUserByGuestName(guest_name);
    }

    async getUserLinkByUid(uid: number): Promise<Result<UserLink | null, ApiError>> {
        const linkQueryR = await this.databaseManager.query(
            `SELECT email, google_id, apple_id, apple_email
             FROM user_link
             WHERE uid = $1`,
            [uid]
        );

        if (linkQueryR.isErr()) {
            this.logger.error(`Failed to query user_link for uid=${uid}: ${linkQueryR.error.message}`);
            return err(linkQueryR.error);
        }

        if (linkQueryR.value.rows.length === 0) {
            return ok(null);
        }

        const row = linkQueryR.value.rows[0];
        return ok({
            email: row.email ?? undefined,
            googleId: row.google_id ?? undefined,
            appleId: row.apple_id ?? undefined,
            appleEmail: row.apple_email ?? undefined,
        });
    }

    /**
     * Call this to update the cache to new data in database
     * @param guestName
     * @param ipAddress
     * @param deviceInfo
     */
    async fetchUserFromDatabase(guestName: string, ipAddress?: string, deviceInfo?: string): Promise<Result<User, ApiError>> {
        // Call user_login function which updates last_login_at and logs access
        const loginQueryR = await this.databaseManager.query(
            `SELECT uid, user_name, guest_name, client_secret, created_at, last_login, last_logout 
             FROM user_login($1, $2, $3)`,
            [guestName, ipAddress || null, deviceInfo || null]
        );

        if (loginQueryR.isErr()) {
            this.logger.error(`Failed to call user_login: ${loginQueryR.error.message}`);
            return err(loginQueryR.error);
        }

        if (loginQueryR.value.rows.length === 0) {
            return err(new DataNotFoundError(`User not found: user_name=${guestName}`));
        }

        const loginRow = loginQueryR.value.rows[0];
        const uid = loginRow.uid;

        // Query user balances
        const balanceQueryR = await this.databaseManager.query(
            `SELECT token_type, amount 
             FROM user_balance 
             WHERE uid = $1`,
            [uid]
        );

        if (balanceQueryR.isErr()) {
            this.logger.error(`Failed to query user balances: ${balanceQueryR.error.message}`);
            return err(balanceQueryR.error);
        }

        // Build User object
        const user = this.buildUserFromDatabase(loginRow, balanceQueryR.value.rows);

        // Cache the user
        this.cache.set(user.uid, user, user.guestName);
        this.logger.info(`Cached user: uid=${user.uid}, guestName=${user.userName}`);

        // Publish the login to Redis so presence survives restarts and is visible to other
        // instances/tools. Deliberately not awaited: presence is observability data and must
        // never sit in front of a login - a stalled Redis would otherwise add its command
        // timeout to every cache-miss request.
        this.presenceService.markOnline(user, ipAddress, deviceInfo).then(result => {
            if (result.isErr()) {
                this.logger.error(`Failed to mark uid=${user.uid} online: ${result.error.message}`);
            }
        });

        return ok(user);
    }

    async logoutUser(uid: number): Promise<Result<void, ApiError>> {
        this.logger.info(`Manually logging out user: uid=${uid}`);

        // Call user_logout SQL function
        const logoutResult = await this.callUserLogout(uid);
        if (logoutResult.isErr()) {
            return logoutResult;
        }

        // Remove from cache without firing the expiration callback - we just did the logout,
        // and letting the callback run would call user_logout() a second time.
        this.cache.delete(uid, false);

        const presenceR = await this.presenceService.markOffline(uid);
        if (presenceR.isErr()) {
            this.logger.error(`Failed to mark uid=${uid} offline: ${presenceR.error.message}`);
        }

        return ok(undefined);
    }

    updateCachedUserName(uid: number, userName: string): void {
        const cachedUser = this.cache.get(uid);
        if (cachedUser) {
            cachedUser.userName = userName;
            this.logger.info(`Updated cached userName for uid=${uid} to ${userName}`);
        }

        this.presenceService.updateUserName(uid, userName).then(result => {
            if (result.isErr()) {
                this.logger.error(`Failed to update presence userName for uid=${uid}: ${result.error.message}`);
            }
        });
    }

    async shutdown(): Promise<void> {
        this.logger.info('Shutting down UserControllerService');

        // Close out every still-cached user. Without this, an in-memory-only auto-logout
        // means a restart leaves last_logout stale and access log rows open forever.
        const uids = this.cache.keys();
        this.cache.destroy();

        if (uids.length === 0) {
            return;
        }

        this.logger.info(`Logging out ${uids.length} cached users before shutdown`);

        const logoutResults = await Promise.all(uids.map(uid => this.callUserLogout(uid)));
        const failed = logoutResults.filter(r => r.isErr()).length;
        if (failed > 0) {
            this.logger.error(`Failed to log out ${failed}/${uids.length} users during shutdown`);
        }
    }

    destroy(): void {
        this.logger.info('Destroying UserControllerService');
        this.cache.destroy();
    }

    private buildUserFromDatabase(userRow: any, balanceRows: any[]): User {
        // Build balances map
        const balances = new Map<TokenType, number>();
        for (const row of balanceRows) {
            balances.set(row.token_type as TokenType, Number(row.amount));
        }

        // Ensure all token types have a balance (default to 0)
        for (const tokenType of Object.values(TokenType)) {
            if (!balances.has(tokenType)) {
                balances.set(tokenType, 0);
            }
        }

        return {
            // pg hands back BIGINT columns as strings, so this has to be coerced: User.uid
            // is declared `number` and callers compare it with === (and use it as a cache key).
            uid: Number(userRow.uid),
            userName: userRow.user_name || userRow.guest_name,
            guestName: userRow.guest_name,
            createdAt: new Date(userRow.created_at),
            lastLoginAt: userRow.last_login ? new Date(userRow.last_login) : undefined,
            lastLogoutAt: userRow.last_logout ? new Date(userRow.last_logout) : undefined,
            clientSecret: userRow.client_secret || ''
        };
    }

    /**
     * Handle automatic user expiration from cache
     */
    private handleUserExpiration(uid: number, user: User): void {
        this.logger.info(`User cache expired, logging out: uid=${uid}, username=${user.userName}`);

        // Call user_logout SQL function asynchronously (fire and forget)
        this.callUserLogout(uid).then(result => {
            if (result.isErr()) {
                this.logger.error(`Failed to logout expired user uid=${uid}: ${result.error.message}`);
            } else {
                this.logger.debug(`Successfully logged out expired user: uid=${uid}`);
            }
        });

        this.presenceService.markOffline(uid).then(result => {
            if (result.isErr()) {
                this.logger.error(`Failed to mark expired user uid=${uid} offline: ${result.error.message}`);
            }
        });
    }

    /**
     * Heartbeat for a user served from cache. Fire-and-forget and throttled inside the
     * presence service, so this stays cheap on the hot request path.
     */
    private touchPresence(uid: number): void {
        this.presenceService.touch(uid).then(result => {
            if (result.isErr()) {
                this.logger.error(`Failed to refresh presence for uid=${uid}: ${result.error.message}`);
            }
        });
    }

    /**
     * Call the user_logout SQL function
     */
    private async callUserLogout(uid: number): Promise<Result<void, ApiError>> {
        const logoutQueryR = await this.databaseManager.query(
            'SELECT user_logout($1)',
            [uid]
        );

        if (logoutQueryR.isErr()) {
            this.logger.error(`Failed to call user_logout for uid=${uid}: ${logoutQueryR.error.message}`);
            return err(logoutQueryR.error);
        }

        this.logger.debug(`Successfully logged out user: uid=${uid}`);
        return ok(undefined);
    }
}