import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {err, ok} from 'neverthrow';
import {DataNotFoundError, DatabaseError, InputValidationError} from '../../../types/Errors';
import {CommentRow, FeedGroup, PostPreviewRow, PostRow} from '../../../data/CommunityPostData';
import {UserData} from '../../../data/UserData';

// CommunityPostRepo is constructed inside CommunityPostService (it takes only a logger), so
// it is replaced at the module level. The repo's SQL is covered by
// tests/integration/CommunityPostRepo.test.ts against a real database; these tests are about
// the rules the service layers on top of it.
const postRepo = {
    createPost: vi.fn(),
    getFeedEntries: vi.fn(),
    getPersonalFeedEntries: vi.fn(),
    getPublicEntries: vi.fn(),
    getPosts: vi.fn(),
    markPriorityShown: vi.fn(),
    like: vi.fn(),
    unlike: vi.fn(),
    countPostLikes: vi.fn(),
    addComment: vi.fn(),
    getLivePostRemainingMs: vi.fn(),
    getComments: vi.fn(),
    getPostPreviews: vi.fn(),
};

vi.mock('../repo/CommunityPostRepo', () => ({
    POST_LIFETIME_DAYS: 4,
    JUST_FOLLOWED_POST_SLOTS: 2,
    default: class {
        createPost = postRepo.createPost;
        getFeedEntries = postRepo.getFeedEntries;
        getPersonalFeedEntries = postRepo.getPersonalFeedEntries;
        getPublicEntries = postRepo.getPublicEntries;
        getPosts = postRepo.getPosts;
        markPriorityShown = postRepo.markPriorityShown;
        like = postRepo.like;
        unlike = postRepo.unlike;
        countPostLikes = postRepo.countPostLikes;
        addComment = postRepo.addComment;
        getLivePostRemainingMs = postRepo.getLivePostRemainingMs;
        getComments = postRepo.getComments;
        getPostPreviews = postRepo.getPostPreviews;
    },
}));

const {default: CommunityPostService} = await import('../CommunityPostService');

const FEED_PAGE_SIZE = 20;
const FEED_LIST_MAX = 1000;
const COMMENT_PAGE_SIZE = 20;
const POST_PREVIEW_USERS = 3;

const ME_UID = 1;
const FRIEND_UID = 2;
const STRANGER_UID = 3;
const FOLLOWED_UID = 4;
const FOLLOWER_UID = 5;
const GONE_UID = 99;

const DAY_MS = 24 * 60 * 60 * 1000;

const mockDatabaseManager = {query: vi.fn()} as any;

/** An in-memory stand-in for the Redis string keys CommunityPostCache uses; `ttls` is what each was stored with. */
const redisValues = new Map<string, string>();
const redisTtls = new Map<string, number>();
const mockRedis = {
    fields: {
        mGet: vi.fn(async (keys: string[]) => ok(keys.map(key => redisValues.get(key) ?? null))),
        setWithTTL: vi.fn(async (key: string, value: string, ttlSeconds: number) => {
            redisValues.set(key, value);
            redisTtls.set(key, ttlSeconds);
            return ok(true);
        }),
        del: vi.fn(async (key: string) => {
            redisValues.delete(key);
            return ok(undefined);
        }),
    },
} as any;

const mockLogger: any = {
    clone: vi.fn(() => mockLogger),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
};

const mockUserDataService = {getUserDataBatch: vi.fn()} as any;
const mockAvatarService = {getAvatarsBatch: vi.fn()} as any;
const mockPresenceService = {filterOnline: vi.fn()} as any;

/** Every account that exists; GONE_UID is deliberately not one of them. */
const USERS: UserData[] = [
    {uid: ME_UID, userName: 'Me', guestName: 'guest_me'},
    {uid: FRIEND_UID, userName: 'Friend', guestName: 'guest_friend'},
    {uid: STRANGER_UID, userName: 'Stranger', guestName: 'guest_stranger'},
    {uid: FOLLOWED_UID, userName: 'Followed', guestName: 'guest_followed'},
    {uid: FOLLOWER_UID, userName: 'Follower', guestName: 'guest_follower'},
];

/**
 * A post of the fake database: what `getPosts` answers with, and the group the feed queries
 * give it. A post of a group other than `Other`, or written for somebody, is one the reader
 * has a tie to: `getPersonalFeedEntries` lists it. Every public post is in `getPublicEntries`.
 */
type FakePost = PostRow & { group: FeedGroup };

/** Created a day ago unless said otherwise: live, and older than any feed list a test builds. */
const fakePost = (postId: number, uid: number, overrides: Partial<FakePost> = {}): FakePost => ({
    postId,
    uid,
    type: 'Goal',
    data: '',
    likeCount: 0,
    commentCount: 0,
    createdAt: new Date(Date.now() - DAY_MS).toISOString(),
    isLiked: false,
    isFollowing: false,
    isFollowMe: false,
    audienceUid: null,
    group: FeedGroup.Other,
    ...overrides,
});

/** The fake database behind the feed queries and `getPosts`. */
let dbPosts: FakePost[] = [];

const commentRow = (commentId: number, uid: number): CommentRow => ({
    commentId,
    uid,
    content: `comment ${commentId}`,
    createdAt: '2026-10-07T00:00:00.000Z',
});

const previewsOf = (...previews: PostPreviewRow[]) => new Map(previews.map(preview => [preview.postId, preview]));

let service: InstanceType<typeof CommunityPostService>;

beforeEach(() => {
    vi.clearAllMocks();
    redisValues.clear();
    redisTtls.clear();
    mockUserDataService.getUserDataBatch.mockImplementation(async (uids: number[]) =>
        ok(new Map(USERS.filter(user => uids.includes(user.uid)).map(user => [user.uid, user]))));
    mockAvatarService.getAvatarsBatch.mockResolvedValue(ok(new Map([[FRIEND_UID, '1-2-3']])));
    mockPresenceService.filterOnline.mockResolvedValue(ok(new Set([FRIEND_UID])));
    dbPosts = [];
    postRepo.getFeedEntries.mockImplementation(async (_db: unknown, _meUid: number, limit: number, sinceMs: number | null) => ok({
        nowMs: Date.now(),
        entries: dbPosts
            .filter(post => sinceMs === null || Date.parse(post.createdAt) > sinceMs)
            .sort((a, b) => a.group - b.group || b.postId - a.postId)
            .slice(0, limit)
            .map(post => ({postId: post.postId, uid: post.uid, group: post.group, createdAtMs: Date.parse(post.createdAt)})),
    }));
    postRepo.getPersonalFeedEntries.mockImplementation(async (_db: unknown, _meUid: number, limit: number) => ok({
        nowMs: Date.now(),
        entries: dbPosts
            .filter(post => post.group !== FeedGroup.Other || post.audienceUid !== null)
            .sort((a, b) => a.group - b.group || b.postId - a.postId)
            .slice(0, limit)
            .map(post => ({postId: post.postId, uid: post.uid, group: post.group, createdAtMs: Date.parse(post.createdAt)})),
    }));
    postRepo.getPublicEntries.mockImplementation(async (_db: unknown, limit: number) => ok({
        nowMs: Date.now(),
        entries: dbPosts
            .filter(post => post.audienceUid === null)
            .sort((a, b) => b.postId - a.postId)
            .slice(0, limit)
            .map(post => ({postId: post.postId, uid: post.uid, createdAtMs: Date.parse(post.createdAt)})),
    }));
    postRepo.getPosts.mockImplementation(async (_db: unknown, _meUid: number, postIds: number[]) =>
        ok(dbPosts.filter(post => postIds.includes(post.postId)).reverse()));
    postRepo.markPriorityShown.mockResolvedValue(ok(undefined));
    postRepo.getPostPreviews.mockResolvedValue(ok(new Map()));
    service = new CommunityPostService(mockDatabaseManager, mockRedis, mockUserDataService, mockAvatarService, mockPresenceService, mockLogger);
});

afterEach(() => {
    vi.useRealTimers();
});

describe('CommunityPostService.publishPost', () => {
    it('saves the trimmed type and the data untouched, and answers with my own post', async () => {
        postRepo.createPost.mockResolvedValue(ok(fakePost(10, ME_UID, {type: 'Streak', data: '  7 days in a row '})));

        const post = (await service.publishPost(ME_UID, '  Streak ', '  7 days in a row '))._unsafeUnwrap();

        expect(postRepo.createPost).toHaveBeenCalledWith(mockDatabaseManager, ME_UID, 'Streak', '  7 days in a row ');
        expect(post).toMatchObject({
            postId: 10, type: 'Streak', data: '  7 days in a row ', isMine: true, canComment: true,
            author: {userName: 'Me', guestName: 'guest_me', avatar: null, isOnline: false},
            firstLikers: [], firstCommenters: [], firstComment: null,
        });
        expect(postRepo.getPostPreviews).not.toHaveBeenCalled();
    });

    it.each([undefined, null])('treats %s data as an empty text', async (data) => {
        postRepo.createPost.mockResolvedValue(ok(fakePost(10, ME_UID)));
        await service.publishPost(ME_UID, 'Streak', data);
        expect(postRepo.createPost).toHaveBeenCalledWith(mockDatabaseManager, ME_UID, 'Streak', '');
    });

    it('accepts data of exactly the size limit, counted in UTF-8 bytes', async () => {
        postRepo.createPost.mockResolvedValue(ok(fakePost(10, ME_UID)));
        expect((await service.publishPost(ME_UID, 'Streak', 'x'.repeat(4096))).isOk()).toBe(true);
    });

    it.each([
        ['a missing type', undefined, {}],
        ['a blank type', '   ', {}],
        ['a type that is not a string', 5, {}],
        ['an over-long type', 'x'.repeat(51), {}],
        ['data that is an array', 'Streak', [1, 2]],
        ['data that is an object', 'Streak', {days: 7}],
        ['data that is a number', 'Streak', 7],
        ['data that is too big', 'Streak', 'x'.repeat(4097)],
        ['data that is too big in bytes', 'Streak', 'é'.repeat(2049)],
        ['the reserved new follower type', ' NewFollower ', ''],
    ])('rejects %s without touching the database', async (_name, type, data) => {
        const result = await service.publishPost(ME_UID, type, data);
        expect(result._unsafeUnwrapErr()).toBeInstanceOf(InputValidationError);
        expect(postRepo.createPost).not.toHaveBeenCalled();
    });
});

describe('CommunityPostService.getFeed', () => {
    it('attaches author, avatar and online flag, and lets me comment on my own and mutual friends only', async () => {
        dbPosts = [
            fakePost(5, ME_UID, {group: FeedGroup.Mine}),
            fakePost(4, FOLLOWED_UID, {group: FeedGroup.JustFollowed, isFollowing: true}),
            fakePost(3, FRIEND_UID, {isFollowing: true, isFollowMe: true, isLiked: true, likeCount: 4}),
            fakePost(2, FOLLOWER_UID, {isFollowMe: true}),
            fakePost(1, STRANGER_UID),
        ];

        const feed = (await service.getFeed(ME_UID, null))._unsafeUnwrap();

        // What depends on me is ranked for me; the rest comes from the posts everybody shares.
        expect(postRepo.getPersonalFeedEntries).toHaveBeenCalledWith(mockDatabaseManager, ME_UID, FEED_LIST_MAX);
        expect(postRepo.getPublicEntries).toHaveBeenCalledWith(mockDatabaseManager, FEED_LIST_MAX);
        expect(postRepo.getFeedEntries).not.toHaveBeenCalled();
        // By group, newest first inside one - whatever order the database hands the posts back in.
        expect(postRepo.getPosts).toHaveBeenCalledWith(mockDatabaseManager, ME_UID, [4, 5, 3, 2, 1]);
        expect(feed.hasMore).toBe(false);
        expect(feed.nextCursor).toBeNull();
        expect(feed.posts.map(p => [p.postId, p.isMine, p.canComment])).toEqual([
            [4, false, false],      // I follow them, they do not follow me
            [5, true, true],
            [3, false, true],       // we follow each other
            [2, false, false],      // they follow me, I do not follow them
            [1, false, false],
        ]);
        expect(feed.posts[2]).toMatchObject({
            isLiked: true, likeCount: 4,
            author: {userName: 'Friend', guestName: 'guest_friend', avatar: '1-2-3', isOnline: true},
        });
    });

    it('marks a post written for me as private, and never lets me comment on it', async () => {
        dbPosts = [
            // A friend followed me: mutual follow, but it is a notification, not a post to discuss.
            fakePost(6, FRIEND_UID, {type: 'NewFollower', group: FeedGroup.Mine, isFollowing: true, isFollowMe: true, audienceUid: ME_UID}),
            fakePost(5, ME_UID, {group: FeedGroup.Mine}),
        ];

        const feed = (await service.getFeed(ME_UID, null))._unsafeUnwrap();

        expect(feed.posts.map(p => [p.postId, p.type, p.isMine, p.isPrivate, p.canComment])).toEqual([
            [6, 'NewFollower', false, true, false],
            [5, 'Goal', true, false, true],
        ]);
        expect(feed.posts[0].author.guestName).toBe('guest_friend');
    });

    it('attaches the first likers, the first commenters and the first comment of each post', async () => {
        dbPosts = [fakePost(5, ME_UID), fakePost(4, STRANGER_UID), fakePost(3, STRANGER_UID)];
        postRepo.getPostPreviews.mockResolvedValue(ok(previewsOf(
            {
                postId: 5,
                likerUids: [FRIEND_UID, GONE_UID, STRANGER_UID],
                commenterUids: [FRIEND_UID, ME_UID],
                firstComment: commentRow(8, FRIEND_UID),
            },
            {postId: 4, likerUids: [], commenterUids: [ME_UID, GONE_UID], firstComment: commentRow(9, ME_UID)},
            {postId: 3, likerUids: [ME_UID], commenterUids: [GONE_UID], firstComment: commentRow(7, GONE_UID)},
        )));

        const feed = (await service.getFeed(ME_UID, null))._unsafeUnwrap();

        expect(postRepo.getPostPreviews).toHaveBeenCalledWith(mockDatabaseManager, [5, 4, 3], POST_PREVIEW_USERS);
        // In the order the repo gave them; somebody with no account is left out.
        expect(feed.posts[0].firstLikers.map(u => u.guestName)).toEqual(['guest_friend', 'guest_stranger']);
        expect(feed.posts[0].firstLikers[0]).toEqual({userName: 'Friend', guestName: 'guest_friend', avatar: '1-2-3', isOnline: true});
        expect(feed.posts[0].firstCommenters.map(u => u.guestName)).toEqual(['guest_friend', 'guest_me']);
        expect(feed.posts[0].firstComment).toEqual({
            commentId: 8, content: 'comment 8', createdAt: '2026-10-07T00:00:00.000Z', isMine: false,
            author: {userName: 'Friend', guestName: 'guest_friend', avatar: '1-2-3', isOnline: true},
        });

        expect(feed.posts[1]).toMatchObject({firstLikers: [], firstComment: {commentId: 9, isMine: true}});
        expect(feed.posts[1].firstCommenters.map(u => u.guestName)).toEqual(['guest_me']);

        // The first comment of an account that is gone is not shown.
        expect(feed.posts[2]).toMatchObject({firstCommenters: [], firstComment: null});
        expect(feed.posts[2].firstLikers.map(u => u.guestName)).toEqual(['guest_me']);

        // Authors, likers and commenters of the whole page are one batch, each uid once.
        expect(mockUserDataService.getUserDataBatch).toHaveBeenCalledTimes(1);
        expect([...mockUserDataService.getUserDataBatch.mock.calls[0][0]].sort((a, b) => a - b))
            .toEqual([ME_UID, FRIEND_UID, STRANGER_UID, GONE_UID]);
    });

    it('gives a post with no like and no comment an empty preview', async () => {
        dbPosts = [fakePost(5, STRANGER_UID)];
        const feed = (await service.getFeed(ME_UID, null))._unsafeUnwrap();
        expect(feed.posts[0]).toMatchObject({firstLikers: [], firstCommenters: [], firstComment: null});
    });

    it('fails when the previews cannot be loaded', async () => {
        dbPosts = [fakePost(5, STRANGER_UID)];
        postRepo.getPostPreviews.mockResolvedValue(err(new DatabaseError('boom')));
        expect((await service.getFeed(ME_UID, null))._unsafeUnwrapErr()).toBeInstanceOf(DatabaseError);
    });

    it('uses up a priority slot for each just-followed post that enters the list, on whatever page, and no other', async () => {
        dbPosts = [
            fakePost(100, ME_UID, {group: FeedGroup.Mine}),
            ...Array.from({length: FEED_PAGE_SIZE + 5}, (_, i) => fakePost(99 - i, FOLLOWED_UID, {group: FeedGroup.JustFollowed})),
        ];

        await service.getFeed(ME_UID, null);

        expect(postRepo.markPriorityShown).toHaveBeenCalledTimes(1);
        const [, meUid, marked] = postRepo.markPriorityShown.mock.calls[0];
        expect(meUid).toBe(ME_UID);
        expect(marked.map((entry: { postId: number }) => entry.postId)).toEqual(Array.from({length: FEED_PAGE_SIZE + 5}, (_, i) => 99 - i));
        expect(marked[0]).toMatchObject({postId: 99, uid: FOLLOWED_UID});
    });

    it('still answers with the page when the priority slots cannot be saved', async () => {
        dbPosts = [fakePost(4, FOLLOWED_UID, {group: FeedGroup.JustFollowed})];
        postRepo.markPriorityShown.mockResolvedValue(err(new DatabaseError('boom')));

        const feed = (await service.getFeed(ME_UID, null))._unsafeUnwrap();
        expect(feed.posts.map(p => p.postId)).toEqual([4]);
    });

    it('hands out a cursor that resumes after the last post of the page', async () => {
        dbPosts = Array.from({length: FEED_PAGE_SIZE + 1}, (_, i) => fakePost(100 - i, STRANGER_UID));

        const first = (await service.getFeed(ME_UID, null))._unsafeUnwrap();
        expect(first.posts).toHaveLength(FEED_PAGE_SIZE);
        expect(first.hasMore).toBe(true);

        const second = (await service.getFeed(ME_UID, first.nextCursor))._unsafeUnwrap();
        expect(second.posts.map(p => p.postId)).toEqual([100 - FEED_PAGE_SIZE]);
        expect(second).toMatchObject({hasMore: false, nextCursor: null});
    });

    it('pages across groups', async () => {
        dbPosts = [
            ...Array.from({length: FEED_PAGE_SIZE}, (_, i) => fakePost(10 + i, ME_UID, {group: FeedGroup.Mine})),
            fakePost(200, STRANGER_UID),
            fakePost(5, FRIEND_UID, {group: FeedGroup.Friend}),
        ];

        const first = (await service.getFeed(ME_UID, null))._unsafeUnwrap();
        const second = (await service.getFeed(ME_UID, first.nextCursor))._unsafeUnwrap();

        // The friend's older post is before the stranger's newer one: the group goes first.
        expect(second.posts.map(p => p.postId)).toEqual([5, 200]);
    });

    it('drops a post whose author has no account, without moving the cursor', async () => {
        dbPosts = Array.from({length: FEED_PAGE_SIZE + 1}, (_, i) =>
            fakePost(100 - i, i === FEED_PAGE_SIZE - 1 ? GONE_UID : STRANGER_UID));

        const feed = (await service.getFeed(ME_UID, null))._unsafeUnwrap();
        expect(feed.posts).toHaveLength(FEED_PAGE_SIZE - 1);

        // The cursor still points at the dropped post, the last one of the page.
        const next = (await service.getFeed(ME_UID, feed.nextCursor))._unsafeUnwrap();
        expect(next.posts.map(p => p.postId)).toEqual([100 - FEED_PAGE_SIZE]);
    });

    it('leaves out a post of the list that the database no longer has for me', async () => {
        dbPosts = [fakePost(3, FRIEND_UID), fakePost(2, STRANGER_UID), fakePost(1, STRANGER_UID)];
        await service.getFeed(ME_UID, null);

        dbPosts = dbPosts.filter(post => post.postId !== 2);
        const feed = (await service.getFeed(ME_UID, null))._unsafeUnwrap();
        expect(feed.posts.map(p => p.postId)).toEqual([3, 1]);
    });

    it.each([
        'not-a-cursor',
        Buffer.from('4|5').toString('base64url'),
        Buffer.from('1|x').toString('base64url'),
        Buffer.from('1').toString('base64url'),
        // The cursor of the feed as it was before the cached list.
        Buffer.from('1|0|5|1790000000000').toString('base64url'),
    ])(
        'rejects the cursor %s', async (cursor) => {
            const result = await service.getFeed(ME_UID, cursor);
            expect(result._unsafeUnwrapErr()).toBeInstanceOf(InputValidationError);
            expect(postRepo.getPersonalFeedEntries).not.toHaveBeenCalled();
        });

    it('shows everybody offline when presence cannot be read, instead of failing', async () => {
        dbPosts = [fakePost(2, FRIEND_UID)];
        mockPresenceService.filterOnline.mockResolvedValue(err(new DatabaseError('redis down')));

        const feed = (await service.getFeed(ME_UID, null))._unsafeUnwrap();
        expect(feed.posts[0].author.isOnline).toBe(false);
    });

    it('fails when the list or its posts cannot be read', async () => {
        dbPosts = [fakePost(2, FRIEND_UID)];
        postRepo.getPosts.mockResolvedValueOnce(err(new DatabaseError('boom')));
        expect((await service.getFeed(ME_UID, null))._unsafeUnwrapErr()).toBeInstanceOf(DatabaseError);

        postRepo.getPersonalFeedEntries.mockResolvedValueOnce(err(new DatabaseError('boom')));
        expect((await service.getFeed(FRIEND_UID, null))._unsafeUnwrapErr()).toBeInstanceOf(DatabaseError);
    });

    it('fails when the public posts cannot be read', async () => {
        dbPosts = [fakePost(2, FRIEND_UID)];
        postRepo.getPublicEntries.mockResolvedValueOnce(err(new DatabaseError('boom')));
        expect((await service.getFeed(ME_UID, null))._unsafeUnwrapErr()).toBeInstanceOf(DatabaseError);
        expect(postRepo.getPersonalFeedEntries).not.toHaveBeenCalled();
    });
});

describe('CommunityPostService.setLike', () => {
    it('likes or unlikes depending on the flag', async () => {
        postRepo.like.mockResolvedValue(ok({isLiked: true, likeCount: 3}));
        postRepo.unlike.mockResolvedValue(ok({isLiked: false, likeCount: 2}));

        expect((await service.setLike(ME_UID, 5, true))._unsafeUnwrap()).toEqual({isLiked: true, likeCount: 3});
        expect(postRepo.like).toHaveBeenCalledWith(mockDatabaseManager, 5, ME_UID);
        expect((await service.setLike(ME_UID, 5, false))._unsafeUnwrap()).toEqual({isLiked: false, likeCount: 2});
        expect(postRepo.unlike).toHaveBeenCalledWith(mockDatabaseManager, 5, ME_UID);
    });

    it('answers not found for a missing or expired post', async () => {
        postRepo.like.mockResolvedValue(ok(null));
        expect((await service.setLike(ME_UID, 5, true))._unsafeUnwrapErr()).toBeInstanceOf(DataNotFoundError);
    });
});

describe('CommunityPostService.getLikeCount', () => {
    it('passes the all-like flag through to the repo and returns its count', async () => {
        postRepo.countPostLikes.mockResolvedValue(ok(7));

        expect((await service.getLikeCount(ME_UID, true))._unsafeUnwrap()).toBe(7);
        expect(postRepo.countPostLikes).toHaveBeenCalledWith(mockDatabaseManager, ME_UID, true);

        postRepo.countPostLikes.mockResolvedValue(ok(3));
        expect((await service.getLikeCount(ME_UID, false))._unsafeUnwrap()).toBe(3);
        expect(postRepo.countPostLikes).toHaveBeenCalledWith(mockDatabaseManager, ME_UID, false);
    });
});

describe('CommunityPostService.addComment', () => {
    it('saves the trimmed comment and answers with it and the new count', async () => {
        postRepo.addComment.mockResolvedValue(ok({postFound: true, comment: commentRow(8, ME_UID), commentCount: 4}));

        const added = (await service.addComment(ME_UID, 5, '  well done  '))._unsafeUnwrap();

        expect(postRepo.addComment).toHaveBeenCalledWith(mockDatabaseManager, 5, ME_UID, 'well done');
        expect(added.commentCount).toBe(4);
        expect(added.comment).toMatchObject({commentId: 8, isMine: true, author: {guestName: 'guest_me'}});
    });

    it.each([
        ['a missing comment', undefined],
        ['a blank comment', '   '],
        ['a comment that is not a string', 5],
        ['an over-long comment', 'x'.repeat(301)],
    ])('rejects %s without touching the database', async (_name, content) => {
        const result = await service.addComment(ME_UID, 5, content);
        expect(result._unsafeUnwrapErr()).toBeInstanceOf(InputValidationError);
        expect(postRepo.addComment).not.toHaveBeenCalled();
    });

    it('answers not found for a missing or expired post', async () => {
        postRepo.addComment.mockResolvedValue(ok({postFound: false, comment: null, commentCount: 0}));
        expect((await service.addComment(ME_UID, 5, 'hi'))._unsafeUnwrapErr()).toBeInstanceOf(DataNotFoundError);
    });

    it('refuses a comment on the post of somebody who is not a friend', async () => {
        postRepo.addComment.mockResolvedValue(ok({postFound: true, comment: null, commentCount: 0}));
        const error = (await service.addComment(ME_UID, 5, 'hi'))._unsafeUnwrapErr();
        expect(error).toBeInstanceOf(InputValidationError);
        expect(error.message).toContain('friends');
    });
});

describe('CommunityPostService.getComments', () => {
    it('pages comments with a cursor on the last comment id', async () => {
        postRepo.getLivePostRemainingMs.mockResolvedValue(ok(DAY_MS));
        postRepo.getComments.mockResolvedValue(ok(
            Array.from({length: COMMENT_PAGE_SIZE + 1}, (_, i) => commentRow(50 - i, i === 0 ? FRIEND_UID : ME_UID))));

        const first = (await service.getComments(ME_UID, 5, null))._unsafeUnwrap();
        expect(first.comments).toHaveLength(COMMENT_PAGE_SIZE);
        expect(first.hasMore).toBe(true);
        expect(first.comments[0]).toMatchObject({commentId: 50, isMine: false, author: {userName: 'Friend', isOnline: true, avatar: '1-2-3'}});
        expect(first.comments[1].isMine).toBe(true);

        postRepo.getComments.mockResolvedValue(ok([]));
        const last = (await service.getComments(ME_UID, 5, first.nextCursor))._unsafeUnwrap();
        expect(postRepo.getComments).toHaveBeenLastCalledWith(mockDatabaseManager, 5, COMMENT_PAGE_SIZE + 1, 50 - (COMMENT_PAGE_SIZE - 1));
        expect(last).toEqual({comments: [], hasMore: false, nextCursor: null});
    });

    it('answers not found for a missing or expired post', async () => {
        postRepo.getLivePostRemainingMs.mockResolvedValue(ok(null));
        postRepo.getComments.mockResolvedValue(ok([]));
        expect((await service.getComments(ME_UID, 5, null))._unsafeUnwrapErr()).toBeInstanceOf(DataNotFoundError);
    });

    it('rejects a cursor it did not hand out', async () => {
        const result = await service.getComments(ME_UID, 5, 'not-a-cursor');
        expect(result._unsafeUnwrapErr()).toBeInstanceOf(InputValidationError);
        expect(postRepo.getComments).not.toHaveBeenCalled();
    });
});

describe('CommunityPostService feed cache', () => {
    const FEED_LIST = 'SV_SPIRO:COMMUNITY_POST:FEED_LIST';
    const FEED_META = 'SV_SPIRO:COMMUNITY_POST:FEED_META';
    const PUBLIC_LIST = 'SV_SPIRO:COMMUNITY_POST:PUBLIC_LIST';
    const PREVIEW = 'SV_SPIRO:COMMUNITY_POST:PREVIEW';

    /** A fixed clock, so a test can let a list age. */
    const T0 = Date.parse('2026-10-09T12:00:00.000Z');

    /** Somebody else publishes `post`: it is in the database, and the public version moved. */
    const publishedBy = async (uid: number, post: FakePost) => {
        dbPosts.push(post);
        (await service.publishPost(uid, 'Goal', ''))._unsafeUnwrap();
    };

    /** The post ids of the entries Redis holds for the feed list of `uid`. */
    const storedPostIds = (uid: number): number[] =>
        JSON.parse(redisValues.get(`${FEED_LIST}:${uid}`)!).map((entry: number[]) => entry[0]);

    /** How often `key` was written to Redis. */
    const writesOf = (key: string): number =>
        mockRedis.fields.setWithTTL.mock.calls.filter(([written]: [string]) => written === key).length;

    beforeEach(() => {
        dbPosts = [fakePost(3, FRIEND_UID, {likeCount: 4}), fakePost(1, STRANGER_UID)];
        // Like the real repo: a preview for every post asked for, empty when nobody reacted.
        postRepo.getPostPreviews.mockImplementation(async (_db: unknown, postIds: number[]) => ok(previewsOf(...postIds.map(postId =>
            postId === 3
                ? {postId, likerUids: [ME_UID], commenterUids: [FRIEND_UID], firstComment: commentRow(8, FRIEND_UID)}
                : {postId, likerUids: [], commenterUids: [], firstComment: null}))));
        postRepo.like.mockResolvedValue(ok({isLiked: true, likeCount: 5}));
        postRepo.createPost.mockResolvedValue(ok(fakePost(10, ME_UID)));
        postRepo.addComment.mockResolvedValue(ok({postFound: true, comment: commentRow(9, ME_UID), commentCount: 1}));
    });

    it('builds the list once, and reads the counts and my flags on every load', async () => {
        const first = (await service.getFeed(ME_UID, null))._unsafeUnwrap();
        expect(first.posts[0]).toMatchObject({postId: 3, likeCount: 4, commentCount: 0, isLiked: false, canComment: false});

        // Somebody else liked and commented, and we became friends: nothing of it bumps my feed.
        Object.assign(dbPosts[0], {likeCount: 9, commentCount: 2, isLiked: true, isFollowing: true, isFollowMe: true});
        const second = (await service.getFeed(ME_UID, null))._unsafeUnwrap();

        expect(second.posts[0]).toMatchObject({postId: 3, likeCount: 9, commentCount: 2, isLiked: true, canComment: true});
        expect(second.posts[0].firstComment).toMatchObject({commentId: 8, author: {guestName: 'guest_friend'}});
        expect(postRepo.getPersonalFeedEntries).toHaveBeenCalledTimes(1);
        expect(postRepo.getFeedEntries).not.toHaveBeenCalled();
        expect(postRepo.getPosts).toHaveBeenCalledTimes(2);
    });

    it('resolves names and online flags on every read', async () => {
        await service.getFeed(ME_UID, null);
        mockPresenceService.filterOnline.mockResolvedValue(ok(new Set()));

        const feed = (await service.getFeed(ME_UID, null))._unsafeUnwrap();
        expect(feed.posts[0].author.isOnline).toBe(false);
    });

    it('keeps one list per user, walked by every page', async () => {
        dbPosts = Array.from({length: FEED_PAGE_SIZE + 1}, (_, i) => fakePost(100 - i, STRANGER_UID));
        await service.getFeed(ME_UID, null);
        await service.getFeed(FRIEND_UID, null);
        expect(postRepo.getPersonalFeedEntries).toHaveBeenCalledTimes(2);

        const page = (await service.getFeed(STRANGER_UID, null))._unsafeUnwrap();
        await service.getFeed(STRANGER_UID, page.nextCursor);
        await service.getFeed(STRANGER_UID, page.nextCursor);
        await service.getFeed(STRANGER_UID, null);
        expect(postRepo.getPersonalFeedEntries).toHaveBeenCalledTimes(3);
        expect(postRepo.getFeedEntries).not.toHaveBeenCalled();
    });

    it('reads the public posts once for every reader, and again once somebody published', async () => {
        dbPosts = [fakePost(3, FRIEND_UID, {group: FeedGroup.Friend}), fakePost(1, STRANGER_UID)];
        const mine = (await service.getFeed(ME_UID, null))._unsafeUnwrap();
        const theirs = (await service.getFeed(FOLLOWER_UID, null))._unsafeUnwrap();

        // Post 3 is in both halves: it keeps the group my own half gave it, and is listed once.
        expect(mine.posts.map(p => p.postId)).toEqual([3, 1]);
        expect(theirs.posts.map(p => p.postId)).toEqual([3, 1]);
        expect(storedPostIds(ME_UID)).toEqual([3, 1]);
        expect(JSON.parse(redisValues.get(`${FEED_LIST}:${ME_UID}`)!)[0][2]).toBe(FeedGroup.Friend);
        expect(postRepo.getPublicEntries).toHaveBeenCalledTimes(1);
        expect(redisTtls.get(PUBLIC_LIST)).toBe(60 * 60);

        await publishedBy(STRANGER_UID, fakePost(7, STRANGER_UID, {createdAt: new Date().toISOString()}));
        expect((await service.getFeed(FOLLOWED_UID, null))._unsafeUnwrap().posts.map(p => p.postId)).toEqual([3, 7, 1]);
        expect(postRepo.getPublicEntries).toHaveBeenCalledTimes(2);
    });

    it('adds the posts created since to an aged list, and keeps the others in the group they entered in', async () => {
        vi.useFakeTimers({toFake: ['Date'], now: T0});
        dbPosts = [fakePost(3, FRIEND_UID), fakePost(1, STRANGER_UID)];
        await service.getFeed(ME_UID, null);

        vi.setSystemTime(T0 + 29_000);
        await publishedBy(STRANGER_UID, fakePost(7, STRANGER_UID, {createdAt: new Date(T0 + 20_000).toISOString()}));
        expect((await service.getFeed(ME_UID, null))._unsafeUnwrap().posts.map(p => p.postId)).toEqual([3, 1]);
        expect(postRepo.getFeedEntries).not.toHaveBeenCalled();

        // The friend would be ranked as a friend today; post 3 stays where it was put.
        vi.setSystemTime(T0 + 31_000);
        dbPosts[0].group = FeedGroup.Friend;
        await publishedBy(FRIEND_UID, fakePost(8, FRIEND_UID, {group: FeedGroup.Friend, createdAt: new Date(T0 + 30_000).toISOString()}));
        const feed = (await service.getFeed(ME_UID, null))._unsafeUnwrap();

        expect(feed.posts.map(p => p.postId)).toEqual([8, 7, 3, 1]);
        // Only what was created since the last read, with an overlap for a post being written then.
        expect(postRepo.getFeedEntries).toHaveBeenCalledTimes(1);
        expect(postRepo.getFeedEntries).toHaveBeenLastCalledWith(mockDatabaseManager, ME_UID, FEED_LIST_MAX, T0 - 10_000);
        expect(storedPostIds(ME_UID)).toEqual([8, 7, 3, 1]);

        // The refreshed list is fresh again, and it was never built a second time.
        await service.getFeed(ME_UID, null);
        expect(postRepo.getFeedEntries).toHaveBeenCalledTimes(1);
        expect(postRepo.getPersonalFeedEntries).toHaveBeenCalledTimes(1);
    });

    it('does not ask the database for new posts while nobody published, however old the list', async () => {
        vi.useFakeTimers({toFake: ['Date'], now: T0});
        await service.getFeed(ME_UID, null);

        vi.setSystemTime(T0 + 4 * 60_000);
        expect((await service.getFeed(ME_UID, null))._unsafeUnwrap().posts.map(p => p.postId)).toEqual([3, 1]);
        expect(postRepo.getFeedEntries).not.toHaveBeenCalled();

        // Past five minutes it asks all the same: a publish whose bump was lost is found then.
        vi.setSystemTime(T0 + 5 * 60_000 + 1);
        dbPosts.push(fakePost(7, STRANGER_UID, {createdAt: new Date(T0 + 60_000).toISOString()}));
        expect((await service.getFeed(ME_UID, null))._unsafeUnwrap().posts.map(p => p.postId)).toEqual([7, 3, 1]);
        expect(postRepo.getFeedEntries).toHaveBeenCalledTimes(1);
        expect(postRepo.getPersonalFeedEntries).toHaveBeenCalledTimes(1);
    });

    it('does not write the entries again when a refresh found nothing new', async () => {
        vi.useFakeTimers({toFake: ['Date'], now: T0});
        await service.getFeed(ME_UID, null);
        expect(writesOf(`${FEED_LIST}:${ME_UID}`)).toBe(1);
        expect(writesOf(`${FEED_META}:${ME_UID}`)).toBe(1);

        vi.setSystemTime(T0 + 5 * 60_000 + 1);
        await service.getFeed(ME_UID, null);
        expect(postRepo.getFeedEntries).toHaveBeenCalledTimes(1);
        expect(writesOf(`${FEED_LIST}:${ME_UID}`)).toBe(1);
        expect(writesOf(`${FEED_META}:${ME_UID}`)).toBe(2);

        // What was written is that the list was checked: it is fresh again, and the next
        // refresh asks for what came after this one.
        await service.getFeed(ME_UID, null);
        expect(postRepo.getFeedEntries).toHaveBeenCalledTimes(1);
        vi.setSystemTime(T0 + 11 * 60_000);
        await service.getFeed(ME_UID, null);
        expect(postRepo.getFeedEntries).toHaveBeenLastCalledWith(mockDatabaseManager, ME_UID, FEED_LIST_MAX, T0 + 5 * 60_000 + 1 - 10_000);

        // Entries that never change are still written again before they would expire.
        vi.setSystemTime(T0 + 13 * 60 * 60_000);
        await service.getFeed(ME_UID, null);
        expect(writesOf(`${FEED_LIST}:${ME_UID}`)).toBe(2);
    });

    it('drops a post from the list once it is past its lifetime', async () => {
        vi.useFakeTimers({toFake: ['Date'], now: T0});
        dbPosts = [
            fakePost(3, FRIEND_UID, {createdAt: new Date(T0 - 3 * DAY_MS).toISOString()}),
            fakePost(1, STRANGER_UID, {createdAt: new Date(T0 - 4 * DAY_MS + 60_000).toISOString()}),
        ];
        const page = (await service.getFeed(ME_UID, null))._unsafeUnwrap();
        expect(page.posts.map(p => p.postId)).toEqual([3, 1]);

        // Gone from the page at once, and from Redis at the next refresh.
        vi.setSystemTime(T0 + 61_000);
        expect((await service.getFeed(ME_UID, null))._unsafeUnwrap().posts.map(p => p.postId)).toEqual([3]);
        expect(storedPostIds(ME_UID)).toEqual([3, 1]);

        vi.setSystemTime(T0 + 5 * 60_000 + 1);
        expect((await service.getFeed(ME_UID, null))._unsafeUnwrap().posts.map(p => p.postId)).toEqual([3]);
        expect(storedPostIds(ME_UID)).toEqual([3]);
    });

    it('only looks for new posts on a load from the top', async () => {
        vi.useFakeTimers({toFake: ['Date'], now: T0});
        dbPosts = Array.from({length: FEED_PAGE_SIZE + 1}, (_, i) => fakePost(100 - i, STRANGER_UID, {createdAt: new Date(T0 - DAY_MS).toISOString()}));
        const page = (await service.getFeed(ME_UID, null))._unsafeUnwrap();

        vi.setSystemTime(T0 + 60_000);
        await publishedBy(STRANGER_UID, fakePost(200, STRANGER_UID, {createdAt: new Date(T0 + 50_000).toISOString()}));
        const next = (await service.getFeed(ME_UID, page.nextCursor))._unsafeUnwrap();

        expect(next.posts.map(p => p.postId)).toEqual([100 - FEED_PAGE_SIZE]);
        expect(postRepo.getFeedEntries).not.toHaveBeenCalled();
        expect(postRepo.getPersonalFeedEntries).toHaveBeenCalledTimes(1);
    });

    it('looks for new posts at once after my own post, and leaves everybody else on their list', async () => {
        await service.getFeed(FRIEND_UID, null);
        await service.getFeed(ME_UID, null);

        await publishedBy(FRIEND_UID, fakePost(10, FRIEND_UID, {group: FeedGroup.Mine, createdAt: new Date().toISOString()}));

        expect((await service.getFeed(FRIEND_UID, null))._unsafeUnwrap().posts.map(p => p.postId)).toEqual([10, 3, 1]);
        expect((await service.getFeed(ME_UID, null))._unsafeUnwrap().posts.map(p => p.postId)).toEqual([3, 1]);
        await service.getFeed(FRIEND_UID, null);

        // After the 2 first loads, only FRIEND_UID's list looked for new posts - once.
        expect(postRepo.getPersonalFeedEntries).toHaveBeenCalledTimes(2);
        expect(postRepo.getFeedEntries).toHaveBeenCalledTimes(1);
        expect(postRepo.getFeedEntries.mock.lastCall![1]).toBe(FRIEND_UID);
    });

    it('does not read the list again after a like or a comment, nor after a write that failed', async () => {
        await service.getFeed(ME_UID, null);

        (await service.setLike(ME_UID, 3, true))._unsafeUnwrap();
        (await service.addComment(ME_UID, 3, 'nice'))._unsafeUnwrap();
        postRepo.createPost.mockResolvedValue(err(new DatabaseError('boom')));
        await service.publishPost(ME_UID, 'Goal', '');
        await service.getFeed(ME_UID, null);

        expect(postRepo.getPersonalFeedEntries).toHaveBeenCalledTimes(1);
        expect(postRepo.getFeedEntries).not.toHaveBeenCalled();
    });

    it('shares the preview of a post between readers, and loads it again after a like or a comment on it', async () => {
        await service.getFeed(ME_UID, null);
        await service.getFeed(FRIEND_UID, null);
        expect(postRepo.getPostPreviews).toHaveBeenCalledTimes(1);
        expect(redisTtls.get(`${PREVIEW}:3`)).toBe(30);

        (await service.setLike(STRANGER_UID, 3, true))._unsafeUnwrap();
        await service.getFeed(ME_UID, null);
        expect(postRepo.getPostPreviews).toHaveBeenLastCalledWith(mockDatabaseManager, [3], POST_PREVIEW_USERS);

        (await service.addComment(FRIEND_UID, 3, 'nice'))._unsafeUnwrap();
        await service.getFeed(ME_UID, null);
        expect(postRepo.getPostPreviews).toHaveBeenCalledTimes(3);

        // A like that found no post changes nothing.
        postRepo.like.mockResolvedValue(ok(null));
        await service.setLike(STRANGER_UID, 3, true);
        await service.getFeed(ME_UID, null);
        expect(postRepo.getPostPreviews).toHaveBeenCalledTimes(3);
    });

    it('refreshes a list that was read from the database before my post and stored after it', async () => {
        const read = postRepo.getPersonalFeedEntries.getMockImplementation()!;
        postRepo.getPersonalFeedEntries.mockImplementationOnce(async (...args: unknown[]) => {
            const entries = await read(...args);
            (await service.publishPost(ME_UID, 'Goal', ''))._unsafeUnwrap();
            return entries;
        });
        await service.getFeed(ME_UID, null);

        await service.getFeed(ME_UID, null);
        expect(postRepo.getFeedEntries).toHaveBeenCalledTimes(1);
    });

    it('does not serve public posts that were read before a publish and stored after it', async () => {
        const read = postRepo.getPublicEntries.getMockImplementation()!;
        postRepo.getPublicEntries.mockImplementationOnce(async (...args: unknown[]) => {
            const entries = await read(...args);
            await publishedBy(STRANGER_UID, fakePost(7, STRANGER_UID, {createdAt: new Date().toISOString()}));
            return entries;
        });
        expect((await service.getFeed(ME_UID, null))._unsafeUnwrap().posts.map(p => p.postId)).toEqual([3, 1]);

        // Somebody else's first load reads them again; mine gets the post at its next refresh.
        expect((await service.getFeed(FRIEND_UID, null))._unsafeUnwrap().posts.map(p => p.postId)).toEqual([7, 3, 1]);
        expect(postRepo.getPublicEntries).toHaveBeenCalledTimes(2);
        expect(JSON.parse(redisValues.get(`${FEED_META}:${ME_UID}`)!).publicStamp).not.toBe(
            JSON.parse(redisValues.get(`${FEED_META}:${FRIEND_UID}`)!).publicStamp);
    });

    it('keeps a list for a day', async () => {
        await service.getFeed(ME_UID, null);
        expect(redisTtls.get(`${FEED_LIST}:${ME_UID}`)).toBe(24 * 60 * 60);
        expect(redisTtls.get(`${FEED_META}:${ME_UID}`)).toBe(24 * 60 * 60);
    });

    it('answers from the database when Redis is down, and stores no list', async () => {
        // Once each: clearAllMocks keeps an implementation set for good. Three reads per load -
        // the list, the public posts and the previews.
        for (let i = 0; i < 6; i++) {
            mockRedis.fields.mGet.mockResolvedValueOnce(err(new DatabaseError('redis down')));
        }

        expect((await service.getFeed(ME_UID, null))._unsafeUnwrap().posts).toHaveLength(2);
        expect((await service.getFeed(ME_UID, null))._unsafeUnwrap().posts).toHaveLength(2);

        expect(postRepo.getPersonalFeedEntries).toHaveBeenCalledTimes(2);
        expect(postRepo.getPublicEntries).toHaveBeenCalledTimes(2);
        expect(redisValues.has(`${FEED_LIST}:${ME_UID}`)).toBe(false);
        expect(redisValues.has(`${FEED_META}:${ME_UID}`)).toBe(false);
        expect(redisValues.has(PUBLIC_LIST)).toBe(false);
    });

    it('treats a cached value it cannot read as a miss', async () => {
        await service.getFeed(ME_UID, null);
        redisValues.set(`${FEED_LIST}:${ME_UID}`, 'not json');

        expect((await service.getFeed(ME_UID, null))._unsafeUnwrap().posts).toHaveLength(2);
        expect(postRepo.getPersonalFeedEntries).toHaveBeenCalledTimes(2);

        // Entries in the shape of an earlier version of this cache are a miss as well.
        redisValues.set(`${FEED_LIST}:${ME_UID}`, JSON.stringify({stamp: '0', storedAtMs: Date.now(), list: {entries: [], readAtMs: 0}}));
        expect((await service.getFeed(ME_UID, null))._unsafeUnwrap().posts).toHaveLength(2);
        expect(postRepo.getPersonalFeedEntries).toHaveBeenCalledTimes(3);

        redisValues.set(PUBLIC_LIST, 'not json');
        expect((await service.getFeed(FRIEND_UID, null))._unsafeUnwrap().posts).toHaveLength(2);
        expect(postRepo.getPublicEntries).toHaveBeenCalledTimes(2);
    });
});

describe('CommunityPostService comment cache', () => {
    const COMMENT_PAGE = 'SV_SPIRO:COMMUNITY_POST:COMMENT_PAGE';

    beforeEach(() => {
        postRepo.getLivePostRemainingMs.mockResolvedValue(ok(DAY_MS));
        postRepo.getComments.mockResolvedValue(ok([commentRow(9, ME_UID), commentRow(8, FRIEND_UID)]));
        postRepo.addComment.mockResolvedValue(ok({postFound: true, comment: commentRow(10, ME_UID), commentCount: 3}));
    });

    it('shares the cached comments of a post between readers, each with their own is_mine', async () => {
        const mine = (await service.getComments(ME_UID, 5, null))._unsafeUnwrap();
        const theirs = (await service.getComments(FRIEND_UID, 5, null))._unsafeUnwrap();

        expect(postRepo.getComments).toHaveBeenCalledTimes(1);
        expect(postRepo.getLivePostRemainingMs).toHaveBeenCalledTimes(1);
        expect(mine.comments.map(c => c.isMine)).toEqual([true, false]);
        expect(theirs.comments.map(c => c.isMine)).toEqual([false, true]);
        expect(theirs.comments.map(c => c.commentId)).toEqual([9, 8]);
    });

    it('reads the comments of a post again after a comment on it, and only of that post', async () => {
        await service.getComments(ME_UID, 5, null);
        await service.getComments(ME_UID, 6, null);

        (await service.addComment(ME_UID, 5, 'nice'))._unsafeUnwrap();
        await service.getComments(ME_UID, 5, null);
        await service.getComments(ME_UID, 6, null);

        expect(postRepo.getComments).toHaveBeenCalledTimes(3);
    });

    it('never lets a page outlive its post', async () => {
        postRepo.getLivePostRemainingMs.mockResolvedValue(ok(7_500));
        await service.getComments(ME_UID, 5, null);
        expect(redisTtls.get(`${COMMENT_PAGE}:5:top`)).toBe(7);
    });

    it('does not cache the answer for a missing or expired post', async () => {
        postRepo.getLivePostRemainingMs.mockResolvedValue(ok(null));
        await service.getComments(ME_UID, 5, null);
        await service.getComments(ME_UID, 5, null);

        expect(postRepo.getLivePostRemainingMs).toHaveBeenCalledTimes(2);
        expect(redisValues.size).toBe(0);
    });
});
