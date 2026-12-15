import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import pg from 'pg';
import {err, ok, Result} from 'neverthrow';
import FollowRepo from '../../src/services/impl/repo/FollowRepo';
import {IQueryExecutor} from '../../src/services/IDatabaseManager';
import {DatabaseError} from '../../src/types/Errors';
import {FollowCursor, FollowListRow, FollowRow, SearchCursor, SearchMatch, SearchRow} from '../../src/data/CommunityData';
import {borrowExistingUsers, releaseExistingUsers} from './existingUsers';

const POSTGRES = process.env.POSTGRES_CONNECTION_STRING ?? 'postgres://postgres:123456@localhost:5432/spiro';

/**
 * A limit past the size of `user_data`, for suggestNewUsers: the fixtures are borrowed
 * existing accounts, not the newest ones, so they only show up when the whole table is listed.
 */
const EVERYONE = 1_000_000;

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
 * Minimal IQueryExecutor over a pool we own, so the test can close it at the end.
 */
class PoolExecutor implements IQueryExecutor {
    constructor(private readonly pool: pg.Pool) {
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
}

let pool: pg.Pool;
let executor: PoolExecutor;
let repo: FollowRepo;

/** fixture name -> uid of the existing account borrowed for it. */
const uids = new Map<string, number>();

const uid = (name: string): number => {
    const value = uids.get(name);
    if (value === undefined) throw new Error(`No fixture user '${name}'`);
    return value;
};

const rowFor = <T extends FollowRow>(rows: T[], name: string): T | undefined =>
    rows.find(row => row.uid === uid(name));

/** Fixture names of a page's rows, in page order - so a failing assertion shows names, not uids. */
const namesOf = (rows: FollowRow[]): string[] => rows.map(row => {
    for (const [name, id] of uids) {
        if (id === row.uid) return name;
    }
    throw new Error(`uid ${row.uid} is not a fixture user`);
});

/** The keyset position of a page's last row - what the service turns into a cursor. */
const after = (rows: FollowListRow[]): FollowCursor => {
    const last = rows[rows.length - 1];
    return {followedAt: last.followedAt, uid: last.uid};
};

/** One page of `owner`'s following list, as `me` sees it. */
const followingPage = async (owner: string, limit: number, cursor: FollowCursor | null): Promise<FollowListRow[]> =>
    (await repo.getFollowing(executor, uid(owner), uid('me'), limit, cursor))._unsafeUnwrap();

/** One page of `owner`'s follower list, as `me` sees it. */
const followersPage = async (owner: string, limit: number, cursor: FollowCursor | null): Promise<FollowListRow[]> =>
    (await repo.getFollowers(executor, uid(owner), uid('me'), limit, cursor))._unsafeUnwrap();

/**
 * Every page of one of `owner`'s lists, `limit` rows at a time, as fixture names. Gives up
 * after a few pages, so a cursor that stops advancing fails the test instead of hanging it.
 */
async function pageThrough(list: 'following' | 'followers', owner: string, limit: number): Promise<string[][]> {
    const loadPage = list === 'following' ? followingPage : followersPage;
    const pages: string[][] = [];
    let cursor: FollowCursor | null = null;
    for (let i = 0; i < 20; i++) {
        const rows = await loadPage(owner, limit, cursor);
        if (rows.length === 0) {
            return pages;
        }
        pages.push(namesOf(rows));
        cursor = after(rows);
    }
    throw new Error(`${owner}'s ${list} list never ran out of pages: ${JSON.stringify(pages)}`);
}

async function addEdge(follower: string, followee: string): Promise<void> {
    await pool.query(
        `INSERT INTO user_follows (follower_id, followee_id)
         VALUES ($1, $2)
         ON CONFLICT DO NOTHING`,
        [uid(follower), uid(followee)]
    );
}

async function removeEdge(follower: string, followee: string): Promise<void> {
    await pool.query(
        `DELETE
         FROM user_follows
         WHERE follower_id = $1
           AND followee_id = $2`,
        [uid(follower), uid(followee)]
    );
}

/** One statement per edge, in order, so each edge gets its own created_at and the last is the newest. */
async function addEdgesInOrder(edges: [follower: string, followee: string][]): Promise<void> {
    for (const [follower, followee] of edges) {
        await addEdge(follower, followee);
    }
}

/**
 * Fixtures for the paging tests, one group per test: the list owner, then the users that end
 * up in its list. No edges until that test builds them, away from the graph in beforeAll.
 */
const PAGING_USERS = [
    'skipper', 'sk0', 'sk1', 'sk2', 'sk3', 'sk4',       // following: unfollow between page loads
    'repeater', 'rp0', 'rp1', 'rp2', 'rp3', 'rp4',      // following: new follow between page loads
    'anchor', 'an0', 'an1', 'an2', 'an3', 'an4',        // following: the cursor's own row is unfollowed
    'refollower', 'rf0', 'rf1', 'rf2', 'rf3', 'rf4',    // following: an already-shown user is re-followed
    'tie', 't0', 't1', 't2', 't3', 't4',                // following: created_at ties
    'popular', 'po0', 'po1', 'po2', 'po3', 'po4',        // followers: unfollow between page loads
    'trending', 'tr0', 'tr1', 'tr2', 'tr3', 'tr4',      // followers: new follow between page loads
    'tie_star', 'ts0', 'ts1', 'ts2', 'ts3', 'ts4',      // followers: created_at ties
];

/** Every fixture user: the paging groups, the graph below, and the dismissSuggestion users. */
const FIXTURES = [
    ...PAGING_USERS,
    'me', 'target', 'z1', 'z2', 'z3', 'friend', 'solo',
    'dismisser', 'hub', 'bridged', 'fresh',
];

async function cleanup(): Promise<void> {
    await releaseExistingUsers(pool, [...uids.values()]);
}

describe('FollowRepo (real database)', () => {
    /**
     * The fixture graph. `me` is the caller in every assertion below.
     *
     *   me -> target                 (so target shows up in my following list)
     *   me -> z1,   target -> z1     branch A: we follow the same person
     *   z2 -> me,   z2 -> target     branch B: the same person follows us both
     *   me -> z3,   target -> z3,
     *   z3 -> me,   z3 -> target     both branches at once -> must count once
     *   me -> friend                 someone with no bridge to target
     *   solo                         no edges at all
     *
     * So mutual(me, target) = |{z1, z2, z3}| = 3.
     *
     * The paging tests use their own users (PAGING_USERS) and build their own edges.
     * Every fixture is an existing account with no follow edges yet - tests never create users.
     */
    beforeAll(async () => {
        pool = new pg.Pool({connectionString: POSTGRES});
        executor = new PoolExecutor(pool);
        repo = new FollowRepo(silentLogger);

        const borrowed = await borrowExistingUsers(pool, FIXTURES.length);
        FIXTURES.forEach((name, i) => uids.set(name, borrowed[i].uid));

        // Inserted one at a time, in this order, so created_at ordering is deterministic.
        await addEdge('me', 'target');
        await addEdge('me', 'z1');
        await addEdge('target', 'z1');
        await addEdge('z2', 'me');
        await addEdge('z2', 'target');
        await addEdge('me', 'z3');
        await addEdge('target', 'z3');
        await addEdge('z3', 'me');
        await addEdge('z3', 'target');
        await addEdge('me', 'friend');
    });

    afterAll(async () => {
        await cleanup();
        await pool.end();
    });

    describe('countMutualFriends', () => {
        it('counts both bridge directions, and a user on both bridges only once', async () => {
            const res = await repo.countMutualFriends(executor, uid('me'), uid('target'));
            expect(res.isOk()).toBe(true);
            expect(res._unsafeUnwrap()).toBe(3);
        });

        it('is 0 for a user with no edges at all', async () => {
            const res = await repo.countMutualFriends(executor, uid('me'), uid('solo'));
            expect(res.isOk()).toBe(true);
            expect(res._unsafeUnwrap()).toBe(0);
        });

        it('is symmetric', async () => {
            const forward = await repo.countMutualFriends(executor, uid('me'), uid('target'));
            const backward = await repo.countMutualFriends(executor, uid('target'), uid('me'));
            expect(forward._unsafeUnwrap()).toBe(backward._unsafeUnwrap());
        });

        it('is 0 between a user and themselves, however big their network', async () => {
            const res = await repo.countMutualFriends(executor, uid('me'), uid('me'));
            expect(res._unsafeUnwrap()).toBe(0);
        });
    });

    describe('getRelationship', () => {
        it('answers with the same count and flags as the single-purpose lookups, each way', async () => {
            for (const [a, b] of [['me', 'target'], ['target', 'me'], ['me', 'friend'], ['me', 'z2'], ['me', 'solo']] as const) {
                const relation = (await repo.getRelationship(executor, uid(a), uid(b)))._unsafeUnwrap();
                expect(relation).toEqual({
                    uid: uid(b),
                    mutualFriends: (await repo.countMutualFriends(executor, uid(a), uid(b)))._unsafeUnwrap(),
                    isFollowing: (await repo.isFollowing(executor, uid(a), uid(b)))._unsafeUnwrap(),
                    isFollowMe: (await repo.isFollowing(executor, uid(b), uid(a)))._unsafeUnwrap(),
                });
            }
        });

        it('counts the mutual friends of me and target', async () => {
            const relation = (await repo.getRelationship(executor, uid('me'), uid('target')))._unsafeUnwrap();
            expect(relation).toEqual({uid: uid('target'), mutualFriends: 3, isFollowing: true, isFollowMe: false});
        });

        it('is all zero between a user and themselves', async () => {
            const relation = (await repo.getRelationship(executor, uid('me'), uid('me')))._unsafeUnwrap();
            expect(relation).toEqual({uid: uid('me'), mutualFriends: 0, isFollowing: false, isFollowMe: false});
        });
    });

    describe('counts', () => {
        it('counts following and followers', async () => {
            const following = await repo.countFollowing(executor, uid('me'));
            const followers = await repo.countFollowers(executor, uid('me'));
            // me -> target, z1, z3, friend
            expect(following._unsafeUnwrap()).toBe(4);
            // z2 -> me, z3 -> me
            expect(followers._unsafeUnwrap()).toBe(2);
        });

        it('counts both in one query, the same numbers', async () => {
            expect((await repo.countFollows(executor, uid('me')))._unsafeUnwrap()).toEqual({following: 4, follower: 2});
            expect((await repo.countFollows(executor, uid('solo')))._unsafeUnwrap()).toEqual({following: 0, follower: 0});
        });
    });

    describe('getFollowing', () => {
        it('returns the page newest first with per-row mutual counts and flags', async () => {
            const res = await repo.getFollowing(executor, uid('me'), uid('me'), 50, null);
            expect(res.isOk()).toBe(true);
            const rows = res._unsafeUnwrap();

            expect(rows.map(r => r.uid)).toEqual([uid('friend'), uid('z3'), uid('z1'), uid('target')]);

            const target = rowFor(rows, 'target')!;
            expect(target.mutualFriends).toBe(3);
            expect(target.isFollowing).toBe(true);   // me -> target
            expect(target.isFollowMe).toBe(false);   // target does not follow me back

            const z3 = rowFor(rows, 'z3')!;
            expect(z3.isFollowing).toBe(true);
            expect(z3.isFollowMe).toBe(true);        // z3 -> me

            const friend = rowFor(rows, 'friend')!;
            expect(friend.mutualFriends).toBe(0);
            expect(friend.isFollowMe).toBe(false);
        });

        it('computes mutual counts relative to the caller, not to the profile being viewed', async () => {
            // Viewing target's following list as me: target follows z1 and z3, and the
            // mutual count on each row is between *me* and that row's user.
            const res = await repo.getFollowing(executor, uid('target'), uid('me'), 50, null);
            const rows = res._unsafeUnwrap();

            expect(rows.map(r => r.uid).sort()).toEqual([uid('z1'), uid('z3')].sort());
            // me and z1 both follow nobody in common... except: z1 follows nobody, and
            // z3 follows me, so me<->z1 has no bridge.
            expect(rowFor(rows, 'z1')!.mutualFriends).toBe(0);
            expect(rowFor(rows, 'z1')!.isFollowing).toBe(true);
            expect(rowFor(rows, 'z1')!.isFollowMe).toBe(false);
            // z3 -> target and me -> target, so target itself bridges me and z3.
            expect(rowFor(rows, 'z3')!.mutualFriends).toBe(1);
            expect(rowFor(rows, 'z3')!.isFollowMe).toBe(true);
        });

        it('pages by keyset, newest first, each page starting after the previous one', async () => {
            const first = (await repo.getFollowing(executor, uid('me'), uid('me'), 2, null))._unsafeUnwrap();
            const second = (await repo.getFollowing(executor, uid('me'), uid('me'), 2, after(first)))._unsafeUnwrap();
            const third = (await repo.getFollowing(executor, uid('me'), uid('me'), 2, after(second)))._unsafeUnwrap();
            expect(first.map(r => r.uid)).toEqual([uid('friend'), uid('z3')]);
            expect(second.map(r => r.uid)).toEqual([uid('z1'), uid('target')]);
            expect(third).toEqual([]);
        });

        it('carries followed_at exact to the microsecond, as the stored created_at', async () => {
            const rows = (await repo.getFollowing(executor, uid('me'), uid('me'), 50, null))._unsafeUnwrap();
            const stored = await pool.query(
                `SELECT followee_id, created_at = $2::timestamptz AS same
                 FROM user_follows
                 WHERE follower_id = $1
                   AND followee_id = $3`,
                [uid('me'), rows[0].followedAt, rows[0].uid]
            );

            for (const row of rows) {
                expect(row.followedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
            }
            expect(stored.rows[0].same).toBe(true);
        });

        it('does not skip a row after an unfollow between page loads', async () => {
            await addEdgesInOrder(['sk0', 'sk1', 'sk2', 'sk3', 'sk4'].map(name => ['skipper', name]));
            const first = await followingPage('skipper', 2, null);
            expect(namesOf(first)).toEqual(['sk4', 'sk3']);

            // Unfollow a row the client is already showing. OFFSET 2 would now return
            // [sk1, sk0], and sk2 would never be shown.
            await removeEdge('skipper', 'sk4');

            const second = await followingPage('skipper', 2, after(first));
            expect(namesOf(second)).toEqual(['sk2', 'sk1']);
        });

        it('does not repeat a row after a new follow between page loads', async () => {
            await addEdgesInOrder(['rp0', 'rp1', 'rp2', 'rp3'].map(name => ['repeater', name]));
            const first = await followingPage('repeater', 2, null);
            expect(namesOf(first)).toEqual(['rp3', 'rp2']);

            // A new follow lands at the top. OFFSET 2 would now return [rp2, rp1], showing
            // rp2 a second time.
            await addEdge('repeater', 'rp4');

            const second = await followingPage('repeater', 2, after(first));
            const third = await followingPage('repeater', 2, after(second));
            expect(namesOf(second)).toEqual(['rp1', 'rp0']);
            expect(third).toEqual([]);
        });

        it('keeps its place when the row the cursor points at is unfollowed', async () => {
            await addEdgesInOrder(['an0', 'an1', 'an2', 'an3', 'an4'].map(name => ['anchor', name]));
            const first = await followingPage('anchor', 2, null);
            expect(namesOf(first)).toEqual(['an4', 'an3']);

            // The cursor holds an3's position (created_at, uid), not a reference to its row,
            // so the row going away changes nothing. OFFSET 2 would now return [an1, an0] and
            // skip an2.
            await removeEdge('anchor', 'an3');

            const second = await followingPage('anchor', 2, after(first));
            const third = await followingPage('anchor', 2, after(second));
            expect(namesOf(second)).toEqual(['an2', 'an1']);
            expect(namesOf(third)).toEqual(['an0']);
        });

        it('moves a re-followed user to the top without showing them again on a later page', async () => {
            await addEdgesInOrder(['rf0', 'rf1', 'rf2', 'rf3', 'rf4'].map(name => ['refollower', name]));
            const first = await followingPage('refollower', 3, null);
            expect(namesOf(first)).toEqual(['rf4', 'rf3', 'rf2']);

            // Unfollow and follow again a user the client is already showing. The new edge is
            // newer than the cursor, so the pages after it do not include rf3 a second time.
            await removeEdge('refollower', 'rf3');
            await addEdge('refollower', 'rf3');

            const second = await followingPage('refollower', 3, after(first));
            const third = await followingPage('refollower', 3, after(second));
            expect(namesOf(second)).toEqual(['rf1', 'rf0']);
            expect(third).toEqual([]);

            // Reloading from the first page shows rf3 as the newest follow.
            expect(namesOf(await followingPage('refollower', 3, null))).toEqual(['rf3', 'rf4', 'rf2']);
        });

        it('breaks created_at ties by uid, so edges inserted together still page cleanly', async () => {
            // One statement: all five edges share the same created_at.
            await pool.query(
                `INSERT INTO user_follows (follower_id, followee_id)
                 SELECT $1, uid FROM user_data WHERE uid = ANY ($2::bigint[])`,
                [uid('tie'), ['t0', 't1', 't2', 't3', 't4'].map(uid)]
            );

            const pages = await pageThrough('following', 'tie', 2);

            const expected = ['t0', 't1', 't2', 't3', 't4'].sort((a, b) => uid(b) - uid(a));
            expect(pages.map(page => page.length)).toEqual([2, 2, 1]);
            expect(pages.flat()).toEqual(expected);
        });

        it('returns an empty page for a user who follows nobody', async () => {
            const res = await repo.getFollowing(executor, uid('solo'), uid('me'), 50, null);
            expect(res._unsafeUnwrap()).toEqual([]);
        });
    });

    describe('getFollowers', () => {
        it('returns who follows the target, newest first, with flags relative to the caller', async () => {
            const res = await repo.getFollowers(executor, uid('target'), uid('me'), 50, null);
            const rows = res._unsafeUnwrap();

            expect(rows.map(r => r.uid)).toEqual([uid('z3'), uid('z2'), uid('me')]);

            const z2 = rowFor(rows, 'z2')!;
            expect(z2.isFollowing).toBe(false);      // I don't follow z2
            expect(z2.isFollowMe).toBe(true);        // z2 -> me

            const me = rowFor(rows, 'me')!;
            expect(me.isFollowing).toBe(false);      // no self-follow edge can exist
            expect(me.isFollowMe).toBe(false);
            // Not the size of my network: the caller's own row never counts mutual friends.
            expect(me.mutualFriends).toBe(0);
        });

        it('pages by keyset like getFollowing', async () => {
            const first = await followersPage('target', 2, null);
            const second = await followersPage('target', 2, after(first));
            expect(namesOf(first)).toEqual(['z3', 'z2']);
            expect(namesOf(second)).toEqual(['me']);
        });

        it('does not skip a row after an unfollow between page loads', async () => {
            await addEdgesInOrder(['po0', 'po1', 'po2', 'po3', 'po4'].map(name => [name, 'popular']));
            const first = await followersPage('popular', 2, null);
            expect(namesOf(first)).toEqual(['po4', 'po3']);

            // A follower the client is already showing unfollows. OFFSET 2 would now return
            // [po1, po0], and po2 would never be shown.
            await removeEdge('po4', 'popular');

            const second = await followersPage('popular', 2, after(first));
            expect(namesOf(second)).toEqual(['po2', 'po1']);
        });

        it('does not repeat a row after a new follow between page loads', async () => {
            await addEdgesInOrder(['tr0', 'tr1', 'tr2', 'tr3'].map(name => [name, 'trending']));
            const first = await followersPage('trending', 2, null);
            expect(namesOf(first)).toEqual(['tr3', 'tr2']);

            // A new follower lands at the top. OFFSET 2 would now return [tr2, tr1], showing
            // tr2 a second time.
            await addEdge('tr4', 'trending');

            const second = await followersPage('trending', 2, after(first));
            const third = await followersPage('trending', 2, after(second));
            expect(namesOf(second)).toEqual(['tr1', 'tr0']);
            expect(third).toEqual([]);
        });

        it('breaks created_at ties by uid, so edges inserted together still page cleanly', async () => {
            // One statement: all five edges share the same created_at.
            await pool.query(
                `INSERT INTO user_follows (follower_id, followee_id)
                 SELECT uid, $1 FROM user_data WHERE uid = ANY ($2::bigint[])`,
                [uid('tie_star'), ['ts0', 'ts1', 'ts2', 'ts3', 'ts4'].map(uid)]
            );

            const pages = await pageThrough('followers', 'tie_star', 2);

            const expected = ['ts0', 'ts1', 'ts2', 'ts3', 'ts4'].sort((a, b) => uid(b) - uid(a));
            expect(pages.map(page => page.length)).toEqual([2, 2, 1]);
            expect(pages.flat()).toEqual(expected);
        });
    });

    describe('suggestUsers', () => {
        it('ranks bridged users by mutual friends and excludes me and everyone I follow', async () => {
            const res = await repo.suggestUsers(executor, uid('me'), 50);
            const rows = res._unsafeUnwrap();
            const suggested = rows.map(r => r.uid);

            expect(suggested).not.toContain(uid('me'));
            // Everyone I already follow is filtered out.
            for (const followed of ['target', 'z1', 'z3', 'friend']) {
                expect(suggested).not.toContain(uid(followed));
            }
            // z2 follows me and follows target (whom I follow), so it is bridged.
            expect(suggested).toContain(uid('z2'));
            expect(rowFor(rows, 'z2')!.isFollowing).toBe(false);
            expect(rowFor(rows, 'z2')!.isFollowMe).toBe(true);
            expect(rowFor(rows, 'z2')!.mutualFriends).toBeGreaterThan(0);

            // Ranked by mutual friends, descending.
            const counts = rows.map(r => r.mutualFriends);
            expect(counts).toEqual([...counts].sort((a, b) => b - a));
        });

        it('returns nothing for a user with no edges at all', async () => {
            const res = await repo.suggestUsers(executor, uid('solo'), 50);
            expect(res._unsafeUnwrap()).toEqual([]);
        });
    });

    describe('suggestNewUsers', () => {
        it('falls back to accounts I do not follow, skipping me and the excluded uids', async () => {
            const res = await repo.suggestNewUsers(executor, uid('solo'), EVERYONE, [uid('z1')]);
            const suggested = res._unsafeUnwrap().map(r => r.uid);

            expect(suggested).not.toContain(uid('solo'));
            expect(suggested).not.toContain(uid('z1'));
            expect(suggested).toContain(uid('me'));
            expect(res._unsafeUnwrap().every(r => r.mutualFriends === 0)).toBe(true);
            expect(res._unsafeUnwrap().every(r => !r.isFollowing)).toBe(true);
        });

        it('excludes people I already follow', async () => {
            const res = await repo.suggestNewUsers(executor, uid('me'), EVERYONE, []);
            const suggested = res._unsafeUnwrap().map(r => r.uid);
            for (const followed of ['target', 'z1', 'z3', 'friend']) {
                expect(suggested).not.toContain(uid(followed));
            }
            expect(suggested).toContain(uid('z2'));
        });
    });

    describe('searchUsers', () => {
        // Read-only: the names searched for are the ones the borrowed accounts already have.
        const userNameOf = async (name: string): Promise<string> =>
            (await pool.query(`SELECT user_name FROM user_data WHERE uid = $1`, [uid(name)])).rows[0].user_name;

        const search = async (keyword: string, limit: number, cursor: SearchCursor | null = null): Promise<SearchRow[]> =>
            (await repo.searchUsers(executor, uid('me'), keyword, limit, cursor))._unsafeUnwrap();

        const matchOf = (nameKey: string, keyword: string): SearchMatch =>
            nameKey === keyword ? SearchMatch.Exact
                : nameKey.startsWith(keyword) ? SearchMatch.StartsWith
                    : SearchMatch.Contains;

        it('finds a user by name whatever the case, with the mutual count and flags relative to me', async () => {
            const name = await userNameOf('target');

            for (const keyword of [name.toUpperCase(), name.toLowerCase()]) {
                const rows = await search(keyword, EVERYONE);
                expect(rowFor(rows, 'target')).toEqual({
                    uid: uid('target'),
                    match: SearchMatch.Exact,
                    nameKey: name.toLowerCase(),
                    mutualFriends: 3,
                    isFollowing: true,
                    isFollowMe: false,
                });
            }
        });

        it('reports a user who follows me but whom I do not follow', async () => {
            const rows = await search(await userNameOf('z2'), EVERYONE);
            expect(rowFor(rows, 'z2')).toMatchObject({match: SearchMatch.Exact, isFollowing: false, isFollowMe: true});
        });

        it('never returns the caller, even for their own name', async () => {
            const rows = await search(await userNameOf('me'), EVERYONE);
            expect(rows.map(row => row.uid)).not.toContain(uid('me'));
        });

        it('lists exact matches, then names starting with the keyword, then names containing it', async () => {
            const name = (await userNameOf('target')).toLowerCase();
            // The whole name, its start and its middle: between them every group shows up.
            for (const keyword of [name, name.slice(0, 3), name.slice(1, 4)]) {
                const rows = await search(keyword, EVERYONE);

                expect(rows.map(row => row.uid)).toContain(uid('target'));
                for (const row of rows) {
                    expect(row.nameKey).toContain(keyword);
                    expect(row.match).toBe(matchOf(row.nameKey, keyword));
                }
                const ranks = rows.map(row => row.match);
                expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
            }
        });

        it('pages by keyset: the pages chained together are the whole list, nobody twice', async () => {
            const keyword = (await userNameOf('target')).toLowerCase().slice(0, 1);
            const everyone = (await search(keyword, EVERYONE)).map(row => row.uid);
            const limit = Math.max(1, Math.ceil(everyone.length / 5));

            const paged: number[] = [];
            let cursor: SearchCursor | null = null;
            for (let i = 0; i < 10; i++) {
                const rows = await search(keyword, limit, cursor);
                if (rows.length === 0) break;
                paged.push(...rows.map(row => row.uid));
                const last = rows[rows.length - 1];
                cursor = {match: last.match, nameKey: last.nameKey, uid: last.uid};
            }

            expect(paged).toEqual(everyone);
            expect(new Set(paged).size).toBe(paged.length);
        });

        it('counts every user matching the keyword: the search over all its pages, plus the caller when they match', async () => {
            const myName = await userNameOf('me');
            const targetName = await userNameOf('target');
            for (const keyword of [myName, targetName.toUpperCase(), targetName.toLowerCase().slice(0, 1), '%']) {
                const total = (await repo.countSearchUsers(executor, keyword))._unsafeUnwrap();
                const isMe = (await repo.isSearchMatch(executor, uid('me'), keyword))._unsafeUnwrap();
                expect(total).toBe((await search(keyword, EVERYONE)).length + (isMe ? 1 : 0));
            }
        });

        it('says whether a user own name matches the keyword, whatever the case', async () => {
            const myName = await userNameOf('me');
            const isMatch = async (who: number, keyword: string): Promise<boolean> =>
                (await repo.isSearchMatch(executor, who, keyword))._unsafeUnwrap();

            expect(await isMatch(uid('me'), myName.toUpperCase())).toBe(true);
            expect(await isMatch(uid('me'), myName.toLowerCase().slice(1, 4))).toBe(true);
            expect(await isMatch(uid('me'), `${myName}|no-such-name`)).toBe(false);
            // No such user: nothing to match.
            expect(await isMatch(-1, myName)).toBe(false);
        });

        it('treats % and _ as ordinary characters, not wildcards', async () => {
            for (const keyword of ['%', '_']) {
                for (const row of await search(keyword, EVERYONE)) {
                    expect(row.nameKey).toContain(keyword);
                }
            }
        });

        it('returns nothing for a keyword no name contains', async () => {
            expect(await search('\u0001no-such-name\u0001', EVERYONE)).toEqual([]);
            expect((await repo.countSearchUsers(executor, '\u0001no-such-name\u0001'))._unsafeUnwrap()).toBe(0);
        });
    });

    describe('dismissSuggestion', () => {
        // Own users, so dismissing never changes what the suggestion tests above see:
        // dismisser -> hub <- bridged, so `bridged` is a bridged suggestion for `dismisser`.
        beforeAll(async () => {
            await addEdge('dismisser', 'hub');
            await addEdge('bridged', 'hub');
        });

        const suggested = async (): Promise<number[]> =>
            (await repo.suggestUsers(executor, uid('dismisser'), 50))._unsafeUnwrap().map(r => r.uid);
        const newest = async (): Promise<number[]> =>
            (await repo.suggestNewUsers(executor, uid('dismisser'), EVERYONE, []))._unsafeUnwrap().map(r => r.uid);

        it('removes a bridged user from suggestUsers', async () => {
            expect(await suggested()).toContain(uid('bridged'));

            expect((await repo.dismissSuggestion(executor, uid('dismisser'), uid('bridged'))).isOk()).toBe(true);

            expect(await suggested()).not.toContain(uid('bridged'));
            expect(await newest()).not.toContain(uid('bridged'));
        });

        it('removes a new account from the suggestNewUsers fallback', async () => {
            expect(await newest()).toContain(uid('fresh'));

            expect((await repo.dismissSuggestion(executor, uid('dismisser'), uid('fresh'))).isOk()).toBe(true);

            expect(await newest()).not.toContain(uid('fresh'));
        });

        it('only hides the user from the one who dismissed them', async () => {
            const res = await repo.suggestNewUsers(executor, uid('hub'), EVERYONE, []);
            expect(res._unsafeUnwrap().map(r => r.uid)).toContain(uid('fresh'));
        });

        it('is idempotent', async () => {
            expect((await repo.dismissSuggestion(executor, uid('dismisser'), uid('fresh'))).isOk()).toBe(true);
        });

        it('reports a database error instead of throwing when dismissing yourself', async () => {
            // The CHECK constraint rejects a self-dismissal.
            const res = await repo.dismissSuggestion(executor, uid('dismisser'), uid('dismisser'));
            expect(res.isErr()).toBe(true);
        });
    });

    describe('follow / unfollow', () => {
        it('is idempotent in both directions', async () => {
            const me = uid('me');
            const solo = uid('solo');

            expect((await repo.follow(executor, me, solo)).isOk()).toBe(true);
            expect((await repo.follow(executor, me, solo)).isOk()).toBe(true);
            expect((await repo.isFollowing(executor, me, solo))._unsafeUnwrap()).toBe(true);

            expect((await repo.unfollow(executor, me, solo)).isOk()).toBe(true);
            expect((await repo.unfollow(executor, me, solo)).isOk()).toBe(true);
            expect((await repo.isFollowing(executor, me, solo))._unsafeUnwrap()).toBe(false);
        });

        it('reports a database error instead of throwing when the edge is invalid', async () => {
            // The CHECK constraint rejects a self-follow.
            const res = await repo.follow(executor, uid('me'), uid('me'));
            expect(res.isErr()).toBe(true);
        });
    });
});
