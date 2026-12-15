import {err, ok, Result} from 'neverthrow';
import ILogger from '../ILogger';
import IRedisDatabase from '../IRedisDatabase';
import IUserPresenceService from '../IUserPresenceService';
import {User} from '../../models/User';
import {UserPresence} from '../../models/UserPresence';
import {ApiError} from '../../types/Errors';
import RedisKeys from '../../data/RedisKeys';

/** How long a presence record survives without any activity. */
const TTL_PRESENCE_SECONDS = 5 * 60 * 60; // 5 hours

/**
 * A user counts as online while their last request is within this window. Kept in sync with
 * the UserControllerService cache TTL, which is what triggers the auto-logout: if a server
 * dies before it can mark users offline, the index still ages them out on its own.
 */
const ONLINE_WINDOW_MS = 15 * 60 * 1000;

/** Minimum gap between two Redis writes for the same user's heartbeat. */
const HEARTBEAT_THROTTLE_MS = 30 * 1000;

/** Guard against the throttle map growing without bound on a long-running process. */
const THROTTLE_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

export default class UserPresenceService implements IUserPresenceService {
    private readonly logger: ILogger;
    /** uid -> epoch ms of the last heartbeat we actually wrote to Redis */
    private readonly lastTouchAt = new Map<number, number>();
    private readonly throttleCleanupTimer: NodeJS.Timeout;

    constructor(
        private readonly redis: IRedisDatabase,
        logger: ILogger
    ) {
        this.logger = logger.clone('[PRESENCE]');
        this.throttleCleanupTimer = setInterval(() => {
            this.cleanupThrottleState();
        }, THROTTLE_CLEANUP_INTERVAL_MS);
    }

    async markOnline(user: User, ipAddress?: string, deviceInfo?: string): Promise<Result<void, ApiError>> {
        const now = Date.now();

        // Keep the original loginAt when the user is already online, so a cache miss
        // mid-session doesn't look like a brand new session.
        const existingR = await this.getPresence(user.uid);
        const existing = existingR.isOk() ? existingR.value : null;
        const loginAt = existing && existing.online ? existing.loginAt : now;

        const presence: UserPresence = {
            uid: user.uid,
            userName: user.userName,
            guestName: user.guestName,
            online: true,
            loginAt,
            lastSeenAt: now,
            logoutAt: undefined,
            device: deviceInfo ?? existing?.device,
            ipAddress: ipAddress ?? existing?.ipAddress
        };

        const writeR = await this.writePresence(presence);
        if (writeR.isErr()) {
            return err(writeR.error);
        }

        const indexR = await this.redis.sortedSets.add(
            RedisKeys.PRESENCE.ONLINE_INDEX,
            [{value: user.uid.toString(), score: now}]
        );
        if (indexR.isErr()) {
            this.logger.error(`Failed to index online user uid=${user.uid}: ${indexR.error.message}`);
            return err(indexR.error);
        }

        this.lastTouchAt.set(user.uid, now);
        this.logger.debug(`Marked online: uid=${user.uid}, guestName=${user.guestName}`);
        return ok(undefined);
    }

    async touch(uid: number): Promise<Result<void, ApiError>> {
        const now = Date.now();

        const lastTouch = this.lastTouchAt.get(uid);
        if (lastTouch !== undefined && now - lastTouch < HEARTBEAT_THROTTLE_MS) {
            return ok(undefined);
        }
        // Reserve the slot before awaiting so concurrent requests don't all write.
        this.lastTouchAt.set(uid, now);

        const indexR = await this.redis.sortedSets.add(
            RedisKeys.PRESENCE.ONLINE_INDEX,
            [{value: uid.toString(), score: now}]
        );
        if (indexR.isErr()) {
            this.logger.error(`Failed to refresh online index for uid=${uid}: ${indexR.error.message}`);
            return err(indexR.error);
        }

        // Refresh the record itself so lastSeenAt and the 1-day TTL stay current. If the record
        // is gone (TTL expired), leave it - the next markOnline rebuilds it from the database.
        const presenceR = await this.getPresence(uid);
        if (presenceR.isErr()) {
            return err(presenceR.error);
        }
        const presence = presenceR.value;
        if (!presence) {
            return ok(undefined);
        }

        return this.writePresence({...presence, online: true, lastSeenAt: now, logoutAt: undefined});
    }

    async updateUserName(uid: number, userName: string): Promise<Result<void, ApiError>> {
        const presenceR = await this.getPresence(uid);
        if (presenceR.isErr()) {
            return err(presenceR.error);
        }
        const presence = presenceR.value;
        if (!presence) {
            return ok(undefined);
        }

        return this.writePresence({...presence, userName});
    }

    async markOffline(uid: number): Promise<Result<void, ApiError>> {
        const now = Date.now();

        const removeR = await this.redis.sortedSets.remove(RedisKeys.PRESENCE.ONLINE_INDEX, [uid.toString()]);
        if (removeR.isErr()) {
            this.logger.error(`Failed to remove uid=${uid} from online index: ${removeR.error.message}`);
            return err(removeR.error);
        }

        this.lastTouchAt.delete(uid);

        // Keep the record around (until its TTL) with online=false so the last session
        // stays inspectable - only the index drives "who is online".
        const presenceR = await this.getPresence(uid);
        if (presenceR.isErr()) {
            return err(presenceR.error);
        }
        const presence = presenceR.value;
        if (!presence) {
            this.logger.debug(`No presence record to close for uid=${uid}`);
            return ok(undefined);
        }

        const writeR = await this.writePresence({...presence, online: false, logoutAt: now});
        if (writeR.isOk()) {
            this.logger.debug(`Marked offline: uid=${uid}`);
        }
        return writeR;
    }

    async clearAll(): Promise<Result<void, ApiError>> {
        const indexR = await this.redis.fields.del(RedisKeys.PRESENCE.ONLINE_INDEX);
        if (indexR.isErr()) {
            this.logger.error(`Failed to clear online index: ${indexR.error.message}`);
            return err(indexR.error);
        }

        const usersR = await this.redis.fields.del(RedisKeys.PRESENCE.USERS);
        if (usersR.isErr()) {
            this.logger.error(`Failed to clear presence records: ${usersR.error.message}`);
            return err(usersR.error);
        }

        this.lastTouchAt.clear();
        this.logger.info('Cleared presence cache on startup');
        return ok(undefined);
    }

    async getPresence(uid: number): Promise<Result<UserPresence | null, ApiError>> {
        const rawR = await this.redis.hashes.readField(RedisKeys.PRESENCE.USERS, uid.toString());
        if (rawR.isErr()) {
            this.logger.error(`Failed to read presence for uid=${uid}: ${rawR.error.message}`);
            return err(rawR.error);
        }
        return ok(this.parsePresence(rawR.value ?? null, uid));
    }

    async filterOnline(uids: number[]): Promise<Result<Set<number>, ApiError>> {
        const online = new Set<number>();
        const unique = [...new Set(uids)];
        if (unique.length === 0) {
            return ok(online);
        }

        const rawR = await this.redis.hashes.readFields(RedisKeys.PRESENCE.USERS, unique.map(uid => uid.toString()));
        if (rawR.isErr()) {
            this.logger.error(`Failed to read ${unique.length} presence records: ${rawR.error.message}`);
            return err(rawR.error);
        }

        rawR.value.forEach((raw, i) => {
            if (this.parsePresence(raw ?? null, unique[i])?.online) {
                online.add(unique[i]);
            }
        });
        return ok(online);
    }

    async getOnlineCount(): Promise<Result<number, ApiError>> {
        const pruneR = await this.pruneStaleIndexEntries();
        if (pruneR.isErr()) {
            return err(pruneR.error);
        }

        const countR = await this.redis.sortedSets.countByScore(
            RedisKeys.PRESENCE.ONLINE_INDEX,
            this.onlineSince(),
            Number.POSITIVE_INFINITY
        );
        if (countR.isErr()) {
            this.logger.error(`Failed to count online users: ${countR.error.message}`);
            return err(countR.error);
        }
        return ok(countR.value);
    }

    async getOnlineUids(): Promise<Result<number[], ApiError>> {
        const pruneR = await this.pruneStaleIndexEntries();
        if (pruneR.isErr()) {
            return err(pruneR.error);
        }

        const membersR = await this.redis.sortedSets.rangeByScore(
            RedisKeys.PRESENCE.ONLINE_INDEX,
            this.onlineSince(),
            Number.POSITIVE_INFINITY
        );
        if (membersR.isErr()) {
            this.logger.error(`Failed to list online users: ${membersR.error.message}`);
            return err(membersR.error);
        }

        return ok(membersR.value.map(m => Number(m)).filter(uid => Number.isFinite(uid)));
    }

    async getOnlineUsers(limit?: number): Promise<Result<UserPresence[], ApiError>> {
        const uidsR = await this.getOnlineUids();
        if (uidsR.isErr()) {
            return err(uidsR.error);
        }

        const uids = limit !== undefined ? uidsR.value.slice(0, limit) : uidsR.value;
        if (uids.length === 0) {
            return ok([]);
        }

        const rawR = await this.redis.hashes.readFields(RedisKeys.PRESENCE.USERS, uids.map(uid => uid.toString()));
        if (rawR.isErr()) {
            this.logger.error(`Failed to read ${uids.length} presence records: ${rawR.error.message}`);
            return err(rawR.error);
        }

        const presences: UserPresence[] = [];
        rawR.value.forEach((raw, i) => {
            const presence = this.parsePresence(raw ?? null, uids[i]);
            if (presence) {
                presences.push(presence);
            }
        });
        return ok(presences);
    }

    destroy(): void {
        clearInterval(this.throttleCleanupTimer);
        this.lastTouchAt.clear();
    }

    private async writePresence(presence: UserPresence): Promise<Result<void, ApiError>> {
        const writeR = await this.redis.hashes.addWithTTL(
            RedisKeys.PRESENCE.USERS,
            [presence.uid.toString(), JSON.stringify(presence)],
            TTL_PRESENCE_SECONDS
        );
        if (writeR.isErr()) {
            this.logger.error(`Failed to write presence for uid=${presence.uid}: ${writeR.error.message}`);
            return err(writeR.error);
        }
        return ok(undefined);
    }

    private parsePresence(raw: string | null, uid: number): UserPresence | null {
        if (!raw) {
            return null;
        }
        try {
            const parsed = JSON.parse(raw) as UserPresence;
            // A record can be stale-online if the process that owned it died before
            // marking it offline - report it the same way the index does.
            return {...parsed, online: parsed.online && parsed.lastSeenAt >= this.onlineSince()};
        } catch (error) {
            this.logger.error(`Corrupt presence record for uid=${uid}, ignoring: ${error}`);
            return null;
        }
    }

    /** Oldest lastSeenAt that still counts as online. */
    private onlineSince(): number {
        return Date.now() - ONLINE_WINDOW_MS;
    }

    /**
     * Drop index entries older than the online window. Normally the auto-logout already
     * removed them; this covers users whose server crashed or was killed mid-session.
     */
    private async pruneStaleIndexEntries(): Promise<Result<void, ApiError>> {
        const pruneR = await this.redis.sortedSets.removeByScore(
            RedisKeys.PRESENCE.ONLINE_INDEX,
            Number.NEGATIVE_INFINITY,
            this.onlineSince()
        );
        if (pruneR.isErr()) {
            this.logger.error(`Failed to prune stale online entries: ${pruneR.error.message}`);
            return err(pruneR.error);
        }
        if (pruneR.value > 0) {
            this.logger.info(`Pruned ${pruneR.value} stale entries from the online index`);
        }
        return ok(undefined);
    }

    private cleanupThrottleState(): void {
        const cutoff = this.onlineSince();
        for (const [uid, at] of this.lastTouchAt.entries()) {
            if (at < cutoff) {
                this.lastTouchAt.delete(uid);
            }
        }
    }
}
