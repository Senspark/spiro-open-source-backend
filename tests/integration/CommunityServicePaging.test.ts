import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import pg from 'pg';
import {err, ok, Result} from 'neverthrow';
import CommunityService from '../../src/services/impl/CommunityService';
import UserDataRepo from '../../src/services/impl/repo/UserDataRepo';
import IDatabaseManager from '../../src/services/IDatabaseManager';
import IUserDataService from '../../src/services/IUserDataService';
import {ApiError, DatabaseError} from '../../src/types/Errors';
import {CommunityUser} from '../../src/data/CommunityData';
import {UserData} from '../../src/data/UserData';
import {borrowExistingUsers, ExistingUser, releaseExistingUsers} from './existingUsers';

const POSTGRES = process.env.POSTGRES_CONNECTION_STRING ?? 'postgres://postgres:123456@localhost:5432/spiro';

/** CommunityService's page size. The list below is three pages long: 50, 50, 10. */
const PAGE_SIZE = 50;
const FOLLOWEES = Array.from({length: 2 * PAGE_SIZE + 10}, (_, i) => `f${i}`);

const silentLogger: any = {
    clone: () => silentLogger,
    info: () => {
    },
    infos: () => {
    },
    warn: () => {
    },
    warns: () => {
    },
    error: () => {
    },
    errors: () => {
    },
    debug: () => {
    },
    debugs: () => {
    },
};

/**
 * IDatabaseManager over a pool the test owns, so it can close it at the end.
 * CommunityService only ever hands the manager to FollowRepo as a query executor.
 */
class PoolDatabase implements IDatabaseManager {
    constructor(private readonly pool: pg.Pool) {
    }

    async testConnection(): Promise<boolean> {
        return true;
    }

    // Mirrors DatabaseManager: a failing query is an `err`, never a thrown exception.
    async query(sql: string, params: any[]): Promise<Result<pg.QueryResult, DatabaseError>> {
        try {
            return ok(await this.pool.query(sql, params));
        } catch (e) {
            return err(new DatabaseError(e));
        }
    }

    async queryBatch(queries: Array<{ sql: string, params: any[] }>): Promise<Result<pg.QueryResult[], DatabaseError>> {
        try {
            const results: pg.QueryResult[] = [];
            for (const q of queries) {
                results.push(await this.pool.query(q.sql, q.params));
            }
            return ok(results);
        } catch (e) {
            return err(new DatabaseError(e));
        }
    }

    async executeInTransaction<T>(): Promise<Result<T, DatabaseError>> {
        // Not used by CommunityService - fail loudly rather than run without a transaction.
        return err(new DatabaseError('executeInTransaction is not available in this test'));
    }
}

/**
 * IUserDataService straight over `user_data`, without the Redis cache: this test is about
 * paging, and the cache only short-circuits these same lookups.
 */
class UncachedUserDataService implements IUserDataService {
    private readonly repo = new UserDataRepo(silentLogger);

    constructor(private readonly database: IDatabaseManager) {
    }

    getUserData(uid: number): Promise<Result<UserData | null, ApiError>> {
        return this.repo.getUserData(this.database, uid);
    }

    async getUserDataBatch(uids: number[]): Promise<Result<Map<number, UserData>, ApiError>> {
        const rowsR = await this.repo.getUserDataByUids(this.database, uids);
        return rowsR.map(rows => new Map(rows.map(row => [row.uid, row])));
    }

    getUserDataByGuestName(guestName: string): Promise<Result<UserData | null, ApiError>> {
        return this.repo.getUserDataByGuestName(this.database, guestName);
    }

    async updateUserName(): Promise<void> {
    }

    async invalidate(): Promise<void> {
    }
}

let pool: pg.Pool;
let service: CommunityService;

/** Fixture names, each mapped to an existing account borrowed for the run. */
const FIXTURES = ['owner', 'newcomer', ...FOLLOWEES];

/** fixture name -> existing account */
const users = new Map<string, ExistingUser>();

const user = (name: string): ExistingUser => {
    const value = users.get(name);
    if (value === undefined) throw new Error(`No fixture user '${name}'`);
    return value;
};

const uid = (name: string): number => user(name).uid;

const guestName = (name: string): string => user(name).guestName;

/** Fixture names of a page, in page order. */
const namesOf = (page: CommunityUser[]): string[] => page.map(row => {
    for (const [name, value] of users) {
        if (value.uid === row.uid) return name;
    }
    throw new Error(`uid ${row.uid} is not a fixture user`);
});

async function cleanup(): Promise<void> {
    await releaseExistingUsers(pool, [...users.values()].map(value => value.uid));
}

/**
 * The whole chain a client drives: the service hands out a cursor string, the client sends
 * it back, the service decodes it and the SQL pages from it. FollowRepo's own tests cover
 * the keyset queries with a cursor object; this covers the strings in between.
 */
describe('CommunityService follow list paging (real database)', () => {
    /**
     * `owner` follows f0 .. f109, one statement each and in that order, so f109 is the newest
     * follow. `newcomer` is only followed during the test. All of them are existing accounts
     * with no follow edges yet - tests never create users.
     */
    beforeAll(async () => {
        pool = new pg.Pool({connectionString: POSTGRES});
        const database = new PoolDatabase(pool);
        // Paging does not depend on avatars, so every row is reported as having none.
        const noAvatars = {getAvatarsBatch: async (uids: number[]) => ok(new Map(uids.map(uid => [uid, null])))} as any;
        // A Redis that never holds anything: the test changes user_follows behind the service's
        // back, so every total has to be counted, as it is on a cache miss.
        const noRedis = {
            hashes: {
                readField: async () => ok(undefined),
                addWithTTL: async () => ok(true),
                remove: async () => ok(true),
            },
            fields: {del: async () => ok(undefined), setWithTTL: async () => ok(true)},
        } as any;
        service = new CommunityService(database, noRedis, new UncachedUserDataService(database), noAvatars, {} as any, {} as any, {} as any, silentLogger);

        const borrowed = await borrowExistingUsers(pool, FIXTURES.length);
        FIXTURES.forEach((name, i) => users.set(name, borrowed[i]));
        for (const name of FOLLOWEES) {
            await pool.query(
                `INSERT INTO user_follows (follower_id, followee_id)
                 VALUES ($1, $2)`,
                [uid('owner'), uid(name)]
            );
        }
    });

    afterAll(async () => {
        await cleanup();
        await pool.end();
    });

    it('walks the whole list with the cursors it hands out, while the list changes between page loads', async () => {
        const shown: string[] = [];

        const first = (await service.getFollowData(uid('owner'), null, null, null))._unsafeUnwrap();
        shown.push(...namesOf(first.following));
        expect(first.following).toHaveLength(PAGE_SIZE);
        expect(first.hasMoreFollowing).toBe(true);
        expect(first.nextFollowingCursor).toMatch(/^[A-Za-z0-9_-]+$/);

        // A new follow lands above everything already shown. Paging by OFFSET would now start
        // page 2 one row early and show f60 a second time.
        expect((await service.followUser(uid('owner'), guestName('newcomer')))._unsafeUnwrap()).toBe(true);

        const second = (await service.getFollowData(uid('owner'), null, first.nextFollowingCursor, null))._unsafeUnwrap();
        shown.push(...namesOf(second.following));
        expect(second.following).toHaveLength(PAGE_SIZE);
        expect(second.hasMoreFollowing).toBe(true);

        // Unfollow somebody page 1 already showed. Paging by OFFSET would now start page 3 one
        // row late and never show f10.
        expect((await service.unfollowUser(uid('owner'), guestName('f100')))._unsafeUnwrap()).toBe(false);

        const third = (await service.getFollowData(uid('owner'), null, second.nextFollowingCursor, null))._unsafeUnwrap();
        shown.push(...namesOf(third.following));
        expect(third.hasMoreFollowing).toBe(false);
        expect(third.nextFollowingCursor).toBeNull();

        // Everybody followed when paging started, exactly once, newest first. The newcomer is
        // newer than page 1, so the later pages leave them out.
        expect(shown).toEqual([...FOLLOWEES].reverse());
        // The totals are current, though: + newcomer - f100.
        expect(third.followingTotal).toBe(FOLLOWEES.length);

        // Reloading from the first page brings the newcomer in at the top.
        const reloaded = (await service.getFollowData(uid('owner'), null, null, null))._unsafeUnwrap();
        expect(namesOf(reloaded.following).slice(0, 2)).toEqual(['newcomer', 'f109']);
    });
});
