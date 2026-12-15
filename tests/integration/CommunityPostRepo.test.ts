import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import pg from 'pg';
import {err, ok, Result} from 'neverthrow';
import CommunityPostRepo, {POST_LIFETIME_DAYS} from '../../src/services/impl/repo/CommunityPostRepo';
import FollowRepo from '../../src/services/impl/repo/FollowRepo';
import {IQueryExecutor} from '../../src/services/IDatabaseManager';
import {DatabaseError} from '../../src/types/Errors';
import {FeedGroup, NEW_FOLLOWER_POST_TYPE, PostRow} from '../../src/data/CommunityPostData';
import {borrowExistingUsers, releaseExistingUsers} from './existingUsers';

const POSTGRES = process.env.POSTGRES_CONNECTION_STRING ?? 'postgres://postgres:123456@localhost:5432/spiro';

/** A limit past anything the feed can hold, to read it in one go. */
const EVERYTHING = 1_000_000;

/** A post of the feed as the service puts it together: where it stands, and what it shows. */
type FeedRow = PostRow & { group: FeedGroup };

const silentLogger: any = {
    clone: () => silentLogger,
    info: () => {
    },
    warn: () => {
    },
    error: () => {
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

/**
 * The fixture accounts, all borrowed (tests never create users):
 *  - `me`        the caller
 *  - `fresh`     I just followed them; they do not follow me
 *  - `mutual`    we follow each other: my only friend
 *  - `follower`  follows me; I do not follow them
 *  - `stranger`  no edge to me
 *  - `popular`   no edge to me
 */
const USERS = ['me', 'fresh', 'mutual', 'follower', 'stranger', 'popular'];

let pool: pg.Pool;
let executor: PoolExecutor;
let repo: CommunityPostRepo;
let followRepo: FollowRepo;

const uids = new Map<string, number>();
/** label -> post_id of every post the test made, so only those are asserted on and deleted. */
const posts = new Map<string, number>();

const uid = (name: string): number => {
    const value = uids.get(name);
    if (value === undefined) throw new Error(`No fixture user '${name}'`);
    return value;
};

const post = (label: string): number => {
    const value = posts.get(label);
    if (value === undefined) throw new Error(`No fixture post '${label}'`);
    return value;
};

async function createPost(label: string, author: string): Promise<number> {
    const row = (await repo.createPost(executor, uid(author), 'TestGoal', `text of ${label}`))._unsafeUnwrap();
    posts.set(label, row.postId);
    return row.postId;
}

async function addEdge(follower: string, followee: string, daysAgo: number): Promise<void> {
    await pool.query(
        `INSERT INTO user_follows (follower_id, followee_id, created_at)
         VALUES ($1, $2, NOW() - make_interval(days => $3::int))`,
        [uid(follower), uid(followee), daysAgo]
    );
}

/** The test's own posts of a feed page, as labels - other posts in the database are ignored. */
const labelsOf = (rows: FeedRow[]): string[] => {
    const byId = new Map([...posts].map(([label, id]) => [id, label]));
    return rows.filter(row => byId.has(row.postId)).map(row => byId.get(row.postId)!);
};

const rowFor = (rows: FeedRow[], label: string): FeedRow => {
    const row = rows.find(r => r.postId === post(label));
    if (!row) throw new Error(`Post '${label}' is not in the feed`);
    return row;
};

/** The whole feed of `viewer`, in feed order: its entries, each with the post read for that viewer. */
const feedOf = async (viewer: string): Promise<FeedRow[]> => {
    const {entries} = (await repo.getFeedEntries(executor, uid(viewer), EVERYTHING, null))._unsafeUnwrap();
    const rows = (await repo.getPosts(executor, uid(viewer), entries.map(entry => entry.postId)))._unsafeUnwrap();
    const byId = new Map(rows.map(row => [row.postId, row]));
    // An entry with no post would be the two queries disagreeing on what the viewer may see.
    return entries.map(entry => {
        const row = byId.get(entry.postId);
        if (!row) throw new Error(`Post ${entry.postId} is listed for '${viewer}' but cannot be read`);
        return {...row, group: entry.group};
    });
};

beforeAll(async () => {
    pool = new pg.Pool({connectionString: POSTGRES});
    executor = new PoolExecutor(pool);
    repo = new CommunityPostRepo(silentLogger);
    followRepo = new FollowRepo(silentLogger);

    const borrowed = await borrowExistingUsers(pool, USERS.length);
    USERS.forEach((name, i) => uids.set(name, borrowed[i].uid));

    await addEdge('me', 'fresh', 0);
    await addEdge('me', 'mutual', 30);
    await addEdge('mutual', 'me', 30);
    await addEdge('follower', 'me', 0);

    // Created in this order, so a later label is always the newer post.
    await createPost('mine1', 'me');
    await createPost('fresh1', 'fresh');
    await createPost('fresh2', 'fresh');
    await createPost('fresh3', 'fresh');
    await createPost('mutual1', 'mutual');
    await createPost('follower1', 'follower');
    await createPost('stranger1', 'stranger');
    await createPost('popular1', 'popular');
    await createPost('popular2', 'popular');
    await createPost('mine2', 'me');
});

afterAll(async () => {
    // Likes, comments and used priority slots go with their post (ON DELETE CASCADE).
    await pool.query(`DELETE FROM user_community_post WHERE post_id = ANY ($1::bigint[])`, [[...posts.values()]]);
    await releaseExistingUsers(pool, [...uids.values()]);
    await pool.end();
});

describe('CommunityPostRepo likes', () => {
    it('counts a like once however often it is sent', async () => {
        expect((await repo.like(executor, post('mine1'), uid('mutual')))._unsafeUnwrap()).toEqual({isLiked: true, likeCount: 1});
        expect((await repo.like(executor, post('mine1'), uid('mutual')))._unsafeUnwrap()).toEqual({isLiked: true, likeCount: 1});
        expect((await repo.like(executor, post('mine1'), uid('stranger')))._unsafeUnwrap()).toEqual({isLiked: true, likeCount: 2});
    });

    it('takes a like back once however often it is sent', async () => {
        expect((await repo.like(executor, post('popular1'), uid('me')))._unsafeUnwrap()).toEqual({isLiked: true, likeCount: 1});
        expect((await repo.unlike(executor, post('popular1'), uid('me')))._unsafeUnwrap()).toEqual({isLiked: false, likeCount: 0});
        expect((await repo.unlike(executor, post('popular1'), uid('me')))._unsafeUnwrap()).toEqual({isLiked: false, likeCount: 0});
    });

    it('answers null for a post that does not exist', async () => {
        expect((await repo.like(executor, 2_000_000_000, uid('me')))._unsafeUnwrap()).toBeNull();
        expect((await repo.unlike(executor, 2_000_000_000, uid('me')))._unsafeUnwrap()).toBeNull();
    });
});

describe('CommunityPostRepo comments', () => {
    it('lets a friend comment - somebody I follow who follows me back - and the author too', async () => {
        const fromFriend = (await repo.addComment(executor, post('mine1'), uid('mutual'), 'nice'))._unsafeUnwrap();
        expect(fromFriend.postFound).toBe(true);
        expect(fromFriend.comment).toMatchObject({uid: uid('mutual'), content: 'nice'});
        expect(fromFriend.commentCount).toBe(1);

        const toFriend = (await repo.addComment(executor, post('mutual1'), uid('me'), 'hello'))._unsafeUnwrap();
        expect(toFriend.comment).toMatchObject({uid: uid('me'), content: 'hello'});

        const own = (await repo.addComment(executor, post('mine1'), uid('me'), 'thanks'))._unsafeUnwrap();
        expect(own.comment).toMatchObject({uid: uid('me'), content: 'thanks'});
        expect(own.commentCount).toBe(2);
    });

    it('refuses a comment across a one-way follow or no follow at all, and writes nothing', async () => {
        const refused = {postFound: true, comment: null, commentCount: 0};
        // follower follows me, I do not follow back - refused in both directions.
        expect((await repo.addComment(executor, post('mine1'), uid('follower'), 'hi'))._unsafeUnwrap()).toEqual(refused);
        expect((await repo.addComment(executor, post('follower1'), uid('me'), 'hi'))._unsafeUnwrap()).toEqual(refused);
        // I follow fresh, they do not follow back.
        expect((await repo.addComment(executor, post('fresh1'), uid('me'), 'hi'))._unsafeUnwrap()).toEqual(refused);
        expect((await repo.addComment(executor, post('mine1'), uid('stranger'), 'hi'))._unsafeUnwrap()).toEqual(refused);

        const count = await pool.query(`SELECT comment_count FROM user_community_post WHERE post_id = $1`, [post('mine1')]);
        expect(count.rows[0].comment_count).toBe(2);
    });

    it('reports a missing post', async () => {
        const missing = (await repo.addComment(executor, 2_000_000_000, uid('me'), 'hi'))._unsafeUnwrap();
        expect(missing).toEqual({postFound: false, comment: null, commentCount: 0});
    });

    it('pages comments newest first without repeating one', async () => {
        const first = (await repo.getComments(executor, post('mine1'), 1, null))._unsafeUnwrap();
        expect(first.map(c => c.content)).toEqual(['thanks']);
        const second = (await repo.getComments(executor, post('mine1'), 1, first[0].commentId))._unsafeUnwrap();
        expect(second.map(c => c.content)).toEqual(['nice']);
        const third = (await repo.getComments(executor, post('mine1'), 1, second[0].commentId))._unsafeUnwrap();
        expect(third).toEqual([]);
    });

    // By now `mine1` was liked by mutual then stranger, and commented by mutual ('nice') then
    // me ('thanks'); `mutual1` has one comment, from me; `fresh1` has nothing.
    it('previews who liked and commented first, and the first comment, for several posts at once', async () => {
        // A second comment of mutual: they are still listed once, at their first comment.
        (await repo.addComment(executor, post('mutual1'), uid('mutual'), 'hey'))._unsafeUnwrap();
        (await repo.addComment(executor, post('mutual1'), uid('me'), 'again'))._unsafeUnwrap();

        const ids = [post('mine1'), post('mutual1'), post('fresh1')];
        const previews = (await repo.getPostPreviews(executor, ids, 3))._unsafeUnwrap();
        expect([...previews.keys()].sort()).toEqual([...ids].sort());

        expect(previews.get(post('mine1'))).toMatchObject({
            likerUids: [uid('mutual'), uid('stranger')],
            commenterUids: [uid('mutual'), uid('me')],
            firstComment: {uid: uid('mutual'), content: 'nice'},
        });
        expect(previews.get(post('mutual1'))).toMatchObject({
            likerUids: [],
            commenterUids: [uid('me'), uid('mutual')],
            firstComment: {uid: uid('me'), content: 'hello'},
        });
        expect(previews.get(post('fresh1'))).toEqual({postId: post('fresh1'), likerUids: [], commenterUids: [], firstComment: null});

        // The limit keeps the earliest ones.
        const one = (await repo.getPostPreviews(executor, [post('mine1')], 1))._unsafeUnwrap();
        expect(one.get(post('mine1'))).toMatchObject({likerUids: [uid('mutual')], commenterUids: [uid('mutual')]});

        expect((await repo.getPostPreviews(executor, [], 3))._unsafeUnwrap().size).toBe(0);
    });
});

// Runs after the two blocks above: by now `mine1` has likes from mutual and stranger and
// comments from mutual and me, and `mutual1` has three comments.
describe('CommunityPostRepo feed', () => {
    it('orders two posts of each user I follow, then my posts, then my friends, then the rest, newest first', async () => {
        // Likes do not rank a post: stranger1 is the only liked one of its neighbours and stays put.
        await repo.like(executor, post('popular2'), uid('follower'));
        await repo.like(executor, post('popular2'), uid('stranger'));
        await repo.like(executor, post('stranger1'), uid('popular'));

        const rows = await feedOf('me');
        expect(labelsOf(rows)).toEqual([
            'mutual1', 'fresh3', 'fresh2',          // just followed: two per user, newest first
            'mine2', 'mine1',                       // mine, newest first
            'popular2', 'popular1', 'stranger1', 'follower1', 'fresh1', // the rest, newest first
        ]);
        expect(rowFor(rows, 'mine2').group).toBe(FeedGroup.Mine);
        expect(rowFor(rows, 'fresh3').group).toBe(FeedGroup.JustFollowed);
        expect(rowFor(rows, 'mutual1').group).toBe(FeedGroup.JustFollowed);
        // The third post of somebody I follow, and somebody who only follows me, get no priority.
        expect(rowFor(rows, 'fresh1').group).toBe(FeedGroup.Other);
        expect(rowFor(rows, 'follower1').group).toBe(FeedGroup.Other);
    });

    it('gives the same feed as two halves: what depends on the reader, and the public posts everybody shares', async () => {
        const whole = (await repo.getFeedEntries(executor, uid('me'), EVERYTHING, null))._unsafeUnwrap();
        const personal = (await repo.getPersonalFeedEntries(executor, uid('me'), EVERYTHING))._unsafeUnwrap();
        const shared = (await repo.getPublicEntries(executor, EVERYTHING))._unsafeUnwrap();

        // My half: my posts and those of the users I follow, in the groups of the whole feed -
        // the post of a followed user past their slots included, as "everything else".
        const mine = new Set([uid('me'), uid('fresh'), uid('mutual')]);
        expect(personal.entries).toEqual(whole.entries.filter(entry => mine.has(entry.uid)));
        expect(personal.entries.find(entry => entry.postId === post('fresh1'))?.group).toBe(FeedGroup.Other);
        expect(personal.nowMs).toBeGreaterThanOrEqual(whole.nowMs);

        // The shared half: every live public post, newest first, with no group yet.
        const ids = shared.entries.map(entry => entry.postId);
        expect(ids).toEqual([...ids].sort((a, b) => b - a));
        expect([...posts.values()].every(postId => ids.includes(postId))).toBe(true);
        expect(shared.entries.find(entry => entry.postId === post('stranger1')))
            .toEqual({postId: post('stranger1'), uid: uid('stranger'), createdAtMs: whole.entries.find(entry => entry.postId === post('stranger1'))!.createdAtMs});
        expect(shared.nowMs).toBeGreaterThanOrEqual(whole.nowMs);

        // Put together the way the service builds a list, they are the whole feed.
        const known = new Set(personal.entries.map(entry => entry.postId));
        const merged = [...personal.entries, ...shared.entries.filter(entry => !known.has(entry.postId)).map(entry => ({...entry, group: FeedGroup.Other}))]
            .sort((a, b) => a.group - b.group || b.postId - a.postId);
        expect(merged).toEqual(whole.entries);

        // The limits keep the first entries of each.
        expect((await repo.getPersonalFeedEntries(executor, uid('me'), 2))._unsafeUnwrap().entries).toEqual(personal.entries.slice(0, 2));
        expect((await repo.getPublicEntries(executor, 2))._unsafeUnwrap().entries.map(entry => entry.postId))
            .toEqual([post('mine2'), post('popular2')]);

        // Somebody with no tie to anybody has no half of their own.
        expect((await repo.getPersonalFeedEntries(executor, uid('stranger'), EVERYTHING))._unsafeUnwrap().entries.map(entry => entry.postId))
            .toEqual([post('stranger1')]);
    });

    it('carries the counts and the relationship flags of the caller', async () => {
        const rows = await feedOf('me');
        expect(rowFor(rows, 'mine1')).toMatchObject({likeCount: 2, commentCount: 2, isLiked: false, isFollowing: false, isFollowMe: false});
        expect(rowFor(rows, 'follower1')).toMatchObject({isFollowing: false, isFollowMe: true});
        expect(rowFor(rows, 'fresh1')).toMatchObject({isFollowing: true, isFollowMe: false});
        expect(rowFor(rows, 'mutual1')).toMatchObject({isFollowing: true, isFollowMe: true, commentCount: 3});
        expect(rowFor(rows, 'popular2')).toMatchObject({isFollowing: false, isFollowMe: false, likeCount: 2});
        expect(rowFor(rows, 'popular2').data).toBe('text of popular2');

        // The same post seen by somebody who liked it.
        expect(rowFor(await feedOf('stranger'), 'popular2').isLiked).toBe(true);
    });

    it('lists only the first entries up to the limit, and only the posts created after a moment', async () => {
        const all = (await repo.getFeedEntries(executor, uid('me'), EVERYTHING, null))._unsafeUnwrap();
        const whole = all.entries.map(entry => entry.postId);
        expect(all.entries.find(entry => entry.postId === post('mine1'))).toMatchObject({uid: uid('me'), group: FeedGroup.Mine});

        const top = (await repo.getFeedEntries(executor, uid('me'), 3, null))._unsafeUnwrap();
        expect(top.entries.map(entry => entry.postId)).toEqual(whole.slice(0, 3));

        // The fixture posts are minutes old at most: all of them since an hour ago, in the same
        // order and groups, and none since the read itself.
        const hourAgo = (await repo.getFeedEntries(executor, uid('me'), EVERYTHING, all.nowMs - 60 * 60 * 1000))._unsafeUnwrap();
        const mine = new Set(posts.values());
        expect(hourAgo.entries.filter(entry => mine.has(entry.postId))).toEqual(all.entries.filter(entry => mine.has(entry.postId)));
        const sinceRead = (await repo.getFeedEntries(executor, uid('me'), EVERYTHING, all.nowMs))._unsafeUnwrap();
        expect(sinceRead.entries.filter(entry => mine.has(entry.postId))).toEqual([]);
        // The clock comes back even with nothing to list.
        expect(sinceRead.nowMs).toBeGreaterThanOrEqual(all.nowMs);

        // When each post was created is what the list is aged by.
        const mine2 = all.entries.find(entry => entry.postId === post('mine2'))!;
        expect(mine2.createdAtMs).toBe(Date.parse(rowFor(await feedOf('me'), 'mine2').createdAt));
    });

    it('reads no post for somebody it is not meant for, and none for an empty list', async () => {
        expect((await repo.getPosts(executor, uid('me'), []))._unsafeUnwrap()).toEqual([]);
        expect((await repo.getPosts(executor, uid('me'), [post('mine1'), -1]))._unsafeUnwrap().map(row => row.postId)).toEqual([post('mine1')]);
    });

    it('drops a followed user out of the priority group once two of their posts were marked', async () => {
        const groupOf = async (label: string) => rowFor(await feedOf('me'), label).group;
        const before = await feedOf('me');

        // fresh3 was marked: one slot left, and it goes to the next post of fresh.
        (await repo.markPriorityShown(executor, uid('me'), [rowFor(before, 'fresh3')]))._unsafeUnwrap();
        expect(await groupOf('fresh3')).toBe(FeedGroup.Other);
        expect(await groupOf('fresh2')).toBe(FeedGroup.JustFollowed);
        expect(await groupOf('fresh1')).toBe(FeedGroup.Other);

        // fresh2 was marked too: both slots are used, fresh is ranked like everybody else.
        (await repo.markPriorityShown(executor, uid('me'), [rowFor(before, 'fresh2')]))._unsafeUnwrap();
        expect(await groupOf('fresh2')).toBe(FeedGroup.Other);
        expect(await groupOf('fresh1')).toBe(FeedGroup.Other);
        // Somebody else I follow keeps their own slots.
        expect(await groupOf('mutual1')).toBe(FeedGroup.JustFollowed);

        // Following again starts over, with the posts not marked yet.
        await pool.query(`DELETE FROM user_follows WHERE follower_id = $1 AND followee_id = $2`, [uid('me'), uid('fresh')]);
        expect(await groupOf('fresh1')).toBe(FeedGroup.Other);
        await addEdge('me', 'fresh', 0);
        expect(await groupOf('fresh1')).toBe(FeedGroup.JustFollowed);
        expect(await groupOf('fresh3')).toBe(FeedGroup.Other);
    });

    it('lists a friend after my own posts and before the rest once their slots are used', async () => {
        // mutual1 is older than most posts of the rest: friends still come first.
        (await repo.markPriorityShown(executor, uid('me'), [rowFor(await feedOf('me'), 'mutual1')]))._unsafeUnwrap();

        const rows = await feedOf('me');
        expect(rowFor(rows, 'mutual1').group).toBe(FeedGroup.Friend);
        const labels = labelsOf(rows);
        expect(labels.indexOf('mutual1')).toBeGreaterThan(labels.indexOf('mine1'));
        expect(labels.indexOf('mutual1')).toBeLessThan(labels.indexOf('popular2'));
        // A one-way follow, in either direction, is not a friend.
        expect(rowFor(rows, 'fresh3').group).toBe(FeedGroup.Other);
        expect(rowFor(rows, 'follower1').group).toBe(FeedGroup.Other);
    });

    it('drops a post once it is past its lifetime, for every query', async () => {
        await pool.query(`UPDATE user_community_post SET created_at = NOW() - INTERVAL '4 days 1 minute' WHERE post_id = $1`, [post('popular1')]);

        expect(labelsOf(await feedOf('me'))).not.toContain('popular1');
        expect((await repo.isLivePost(executor, post('popular1')))._unsafeUnwrap()).toBe(false);
        expect((await repo.like(executor, post('popular1'), uid('me')))._unsafeUnwrap()).toBeNull();
        expect((await repo.addComment(executor, post('popular1'), uid('popular'), 'late'))._unsafeUnwrap().postFound).toBe(false);

        expect((await repo.isLivePost(executor, post('popular2')))._unsafeUnwrap()).toBe(true);

        // What bounds the cached comment pages: the time left, never more than the whole lifetime.
        const lifetimeMs = POST_LIFETIME_DAYS * 24 * 60 * 60 * 1000;
        expect((await repo.getLivePostRemainingMs(executor, post('popular1')))._unsafeUnwrap()).toBeNull();
        const remainingMs = (await repo.getLivePostRemainingMs(executor, post('popular2')))._unsafeUnwrap()!;
        expect(remainingMs).toBeGreaterThan(0);
        expect(remainingMs).toBeLessThanOrEqual(lifetimeMs);
    });
});

// Runs last: it follows and unfollows between the fixture users, through FollowRepo.
describe('CommunityPostRepo new follower posts', () => {
    /** The "new follower" posts written for `viewer`, as they come out of their feed. */
    const followPostsOf = async (viewer: string): Promise<FeedRow[]> =>
        (await feedOf(viewer)).filter(row => row.type === NEW_FOLLOWER_POST_TYPE && row.audienceUid === uid(viewer));

    it('gives the followed user one private post, among their own posts, that nobody else gets', async () => {
        (await followRepo.follow(executor, uid('stranger'), uid('me')))._unsafeUnwrap();

        const mine = await followPostsOf('me');
        expect(mine).toHaveLength(1);
        expect(mine[0]).toMatchObject({
            uid: uid('stranger'), data: '', group: FeedGroup.Mine,
            isFollowing: false, isFollowMe: true, audienceUid: uid('me'),
        });

        // It is in my half of a new feed list, and not among the public posts.
        const personal = (await repo.getPersonalFeedEntries(executor, uid('me'), EVERYTHING))._unsafeUnwrap();
        expect(personal.entries.find(entry => entry.postId === mine[0].postId)).toMatchObject({uid: uid('stranger'), group: FeedGroup.Mine});
        const shared = (await repo.getPublicEntries(executor, EVERYTHING))._unsafeUnwrap();
        expect(shared.entries.map(entry => entry.postId)).not.toContain(mine[0].postId);

        // Not in the feed of the follower, nor of anybody else.
        for (const viewer of ['stranger', 'mutual', 'popular']) {
            expect((await feedOf(viewer)).map(row => row.postId)).not.toContain(mine[0].postId);
        }
        // The public posts keep saying they are public.
        expect(rowFor(await feedOf('me'), 'mine2').audienceUid).toBeNull();
    });

    it('cannot be liked, commented on or read as a post, even by the user it was written for', async () => {
        const [followPost] = await followPostsOf('me');

        for (const who of ['me', 'stranger', 'popular']) {
            expect((await repo.like(executor, followPost.postId, uid(who)))._unsafeUnwrap()).toBeNull();
            expect((await repo.unlike(executor, followPost.postId, uid(who)))._unsafeUnwrap()).toBeNull();
            expect((await repo.addComment(executor, followPost.postId, uid(who), 'hi'))._unsafeUnwrap())
                .toMatchObject({postFound: false, comment: null});
        }
        expect((await repo.isLivePost(executor, followPost.postId))._unsafeUnwrap()).toBe(false);
    });

    it('writes no second post for a follow that was already there', async () => {
        (await followRepo.follow(executor, uid('stranger'), uid('me')))._unsafeUnwrap();
        expect(await followPostsOf('me')).toHaveLength(1);
    });

    it('keeps the post whatever happens to the follows afterwards', async () => {
        const fromStranger = async () => (await followPostsOf('me')).filter(row => row.uid === uid('stranger'));
        const [before] = await fromStranger();

        // I follow back: still there, and stranger gets none about me - they follow me already.
        (await followRepo.follow(executor, uid('me'), uid('stranger')))._unsafeUnwrap();
        expect(await fromStranger()).toMatchObject([{postId: before.postId, group: FeedGroup.Mine, isFollowing: true, isFollowMe: true}]);
        expect(await followPostsOf('stranger')).toEqual([]);

        // I unfollow them, then they unfollow me: still there.
        (await followRepo.unfollow(executor, uid('me'), uid('stranger')))._unsafeUnwrap();
        (await followRepo.unfollow(executor, uid('stranger'), uid('me')))._unsafeUnwrap();
        expect(await fromStranger()).toMatchObject([{postId: before.postId, isFollowing: false, isFollowMe: false}]);

        // They follow me again: I was told about them once, there is no second post.
        (await followRepo.follow(executor, uid('stranger'), uid('me')))._unsafeUnwrap();
        expect((await fromStranger()).map(row => row.postId)).toEqual([before.postId]);

        // Not even once the first one is past its lifetime.
        (await followRepo.unfollow(executor, uid('stranger'), uid('me')))._unsafeUnwrap();
        await pool.query(`UPDATE user_community_post SET created_at = NOW() - INTERVAL '4 days 1 minute' WHERE post_id = $1`, [before.postId]);
        expect(await fromStranger()).toEqual([]);
        (await followRepo.follow(executor, uid('stranger'), uid('me')))._unsafeUnwrap();
        expect(await fromStranger()).toEqual([]);
    });

    it('writes no post about a follower I already follow, until they follow me while I do not', async () => {
        const fromPopular = async () => (await followPostsOf('me')).filter(row => row.uid === uid('popular'));

        // me -> popular: news for popular. popular -> me: no news for me, I follow them already.
        (await followRepo.follow(executor, uid('me'), uid('popular')))._unsafeUnwrap();
        (await followRepo.follow(executor, uid('popular'), uid('me')))._unsafeUnwrap();
        expect((await followPostsOf('popular')).map(row => row.uid)).toEqual([uid('me')]);
        expect(await fromPopular()).toEqual([]);
        // popular's one live public post still gets its just-followed slot.
        expect(rowFor(await feedOf('me'), 'popular2').group).toBe(FeedGroup.JustFollowed);

        // Unfollowing and following them again does not bring one up after the fact.
        (await followRepo.unfollow(executor, uid('me'), uid('popular')))._unsafeUnwrap();
        expect(await fromPopular()).toEqual([]);
        (await followRepo.follow(executor, uid('me'), uid('popular')))._unsafeUnwrap();
        expect(await fromPopular()).toEqual([]);
        expect(await followPostsOf('popular')).toHaveLength(1);

        // We both unfollow, then they follow me again: now it is news, the first time I am told.
        (await followRepo.unfollow(executor, uid('me'), uid('popular')))._unsafeUnwrap();
        (await followRepo.unfollow(executor, uid('popular'), uid('me')))._unsafeUnwrap();
        (await followRepo.follow(executor, uid('popular'), uid('me')))._unsafeUnwrap();
        expect(await fromPopular()).toMatchObject([{group: FeedGroup.Mine, isFollowing: false, isFollowMe: true}]);

        // And only that once.
        (await followRepo.unfollow(executor, uid('popular'), uid('me')))._unsafeUnwrap();
        (await followRepo.follow(executor, uid('popular'), uid('me')))._unsafeUnwrap();
        expect(await fromPopular()).toHaveLength(1);
    });

    it('leaves the public posts of the follower alone on unfollow', async () => {
        (await followRepo.unfollow(executor, uid('popular'), uid('me')))._unsafeUnwrap();
        expect(labelsOf(await feedOf('me'))).toContain('popular2');
    });
});
