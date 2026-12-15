import {beforeEach, describe, expect, it, vi} from 'vitest';
import {err, ok} from 'neverthrow';
import {DatabaseError, InputValidationError} from '../../../types/Errors';
import {FollowListRow, FollowRow, SearchMatch, SearchRow} from '../../../data/CommunityData';
import {UserData} from '../../../data/UserData';
import RedisKeys from '../../../data/RedisKeys';

// FollowRepo is constructed inside CommunityService (it takes only a logger), so it is
// replaced at the module level. The repo's SQL is covered by
// tests/integration/CommunityFollowRepo.test.ts against a real database; these tests are
// about the rules the service layers on top of it.
const followRepo = {
    follow: vi.fn(),
    unfollow: vi.fn(),
    getFollowing: vi.fn(),
    getFollowers: vi.fn(),
    countFollows: vi.fn(),
    countFollowing: vi.fn(),
    countFollowers: vi.fn(),
    getRelationship: vi.fn(),
    suggestUsers: vi.fn(),
    suggestNewUsers: vi.fn(),
    searchUsers: vi.fn(),
    countSearchUsers: vi.fn(),
    isSearchMatch: vi.fn(),
    dismissSuggestion: vi.fn(),
};

vi.mock('../repo/FollowRepo', () => ({
    default: class {
        follow = followRepo.follow;
        unfollow = followRepo.unfollow;
        getFollowing = followRepo.getFollowing;
        getFollowers = followRepo.getFollowers;
        countFollows = followRepo.countFollows;
        countFollowing = followRepo.countFollowing;
        countFollowers = followRepo.countFollowers;
        getRelationship = followRepo.getRelationship;
        suggestUsers = followRepo.suggestUsers;
        suggestNewUsers = followRepo.suggestNewUsers;
        searchUsers = followRepo.searchUsers;
        countSearchUsers = followRepo.countSearchUsers;
        isSearchMatch = followRepo.isSearchMatch;
        dismissSuggestion = followRepo.dismissSuggestion;
    },
}));

const {default: CommunityService} = await import('../CommunityService');

const PAGE_SIZE = 50;
const SEARCH_PAGE_SIZE = 20;

const ME_UID = 1;
const TARGET_UID = 2;

const mockDatabaseManager = {query: vi.fn()} as any;

/** An in-memory stand-in for the Redis hashes the two community caches use, one map per key. */
const hashes = new Map<string, Map<string, string>>();
const hashOf = (key: string) => hashes.get(key) ?? hashes.set(key, new Map()).get(key)!;
const mockRedis = {
    hashes: {
        readField: vi.fn(async (key: string, field: string) => ok(hashOf(key).get(field))),
        addWithTTL: vi.fn(async (key: string, [field, value]: [string, string]) => {
            hashOf(key).set(field, value);
            return ok(true);
        }),
        remove: vi.fn(async (key: string, fields: string[]) => {
            fields.forEach(field => hashOf(key).delete(field));
            return ok(true);
        }),
    },
    fields: {
        setWithTTL: vi.fn(async () => ok(true)),
        del: vi.fn(async (key: string) => {
            hashes.delete(key);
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

const mockUserDataService = {
    getUserData: vi.fn(),
    getUserDataBatch: vi.fn(),
    getUserDataByGuestName: vi.fn(),
    updateUserName: vi.fn(),
    invalidate: vi.fn(),
} as any;

const mockAvatarService = {
    getAvatar: vi.fn(),
    getCachedAvatar: vi.fn(),
    getAvatarsBatch: vi.fn(),
} as any;

const mockAchievementService = {
    getCommunityAchievement: vi.fn(),
} as any;

const mockProfileOverviewService = {
    getCommunityOverview: vi.fn(),
    getWeeklyZenPoint: vi.fn(),
    invalidate: vi.fn(),
} as any;

const mockUserBenefitService = {
    getCommunityHaveBenefit: vi.fn(),
    invalidate: vi.fn(),
} as any;

const EMPTY_OVERVIEW = {streak: 0, zenPoint: 0, starCore: 0, totalPlaytime: 0};

const ACHIEVEMENT = {
    personalBests: [{type: 'MeditationRecord', count: 12, maxCount: 15, date: 'Sep 20, 2026', isNew: false}],
    rewards: [{type: 'FirstSplash', count: 1, date: 'Sep 1, 2026', isNew: false, progress: 1, isClaimed: true}],
};

/** ACHIEVEMENT as the profile returns it: display fields only. */
const PROFILE_ACHIEVEMENT = {
    personalBests: [{type: 'MeditationRecord', maxCount: 15, date: 'Sep 20, 2026'}],
    rewards: [{type: 'FirstSplash', count: 1, progress: 1, date: 'Sep 1, 2026'}],
};

const AVATAR = '1-2-0-3-4-0-FF0000-FFE0BD-000000-6B4423-00FF00-0000FF-FFFFFF-2E86C1-5';

const userData = (uid: number): UserData => ({uid, userName: `name_${uid}`, guestName: `guest_${uid}`});

const row = (uid: number, over: Partial<FollowRow> = {}): FollowRow => ({
    uid,
    mutualFriends: 0,
    isFollowing: false,
    isFollowMe: false,
    ...over,
});

const FOLLOWED_AT = '2026-09-16T10:41:29.123456Z';

/** A follow-list row as the repo returns it, paging key included. */
const listRow = (uid: number, over: Partial<FollowListRow> = {}): FollowListRow => ({
    ...row(uid),
    followedAt: FOLLOWED_AT,
    ...over,
});

/** What the repo returns when a next page exists: a full page plus the one extra row. */
const pageWithMore = (firstUid: number): FollowListRow[] =>
    Array.from({length: PAGE_SIZE + 1}, (_, i) => listRow(firstUid + i));

/** The cursor a client can only have got from a previous page. */
const cursorFor = (followedAt: string, uid: number) => Buffer.from(`${followedAt}|${uid}`, 'utf8').toString('base64url');

/** A search row as the repo returns it, paging key included. */
const searchRow = (uid: number, over: Partial<SearchRow> = {}): SearchRow => ({
    ...row(uid),
    match: SearchMatch.Contains,
    nameKey: `name_${uid}`,
    ...over,
});

/** What the repo returns when a next search page exists: a full page plus the one extra row. */
const searchPageWithMore = (firstUid: number): SearchRow[] =>
    Array.from({length: SEARCH_PAGE_SIZE + 1}, (_, i) => searchRow(firstUid + i));

const searchCursorFor = (match: SearchMatch, uid: number, nameKey: string) =>
    Buffer.from(`${match}|${uid}|${nameKey}`, 'utf8').toString('base64url');

const DAY_MS = 24 * 60 * 60 * 1000;

const streak = (streakCount: number, lastActivityDate: number | null) => ({
    type: 'meditation' as const,
    streakCount,
    lastActivityDate,
    claimed: false,
    daysStatus: [0, 0, 0, 0, 0, 0, 0],
    recoveryStartDate: null,
    recoveryTimeAccumulated: 0,
});

/** Resolve every uid the service asks about, so name resolution never drops a row. */
const resolveAllNames = () => {
    mockUserDataService.getUserDataBatch.mockImplementation(async (uids: number[]) =>
        ok(new Map(uids.map(uid => [uid, userData(uid)])))
    );
};

describe('CommunityService', () => {
    let service: InstanceType<typeof CommunityService>;

    beforeEach(() => {
        vi.clearAllMocks();
        hashes.clear();
        service = new CommunityService(mockDatabaseManager, mockRedis, mockUserDataService, mockAvatarService, mockAchievementService, mockProfileOverviewService, mockUserBenefitService, mockLogger);

        mockUserDataService.getUserDataByGuestName.mockResolvedValue(ok(userData(TARGET_UID)));
        resolveAllNames();
        followRepo.follow.mockResolvedValue(ok(true));
        followRepo.unfollow.mockResolvedValue(ok(true));
        followRepo.getFollowing.mockResolvedValue(ok([]));
        followRepo.getFollowers.mockResolvedValue(ok([]));
        followRepo.countFollows.mockResolvedValue(ok({following: 0, follower: 0}));
        followRepo.getRelationship.mockResolvedValue(ok(row(TARGET_UID)));
        followRepo.suggestUsers.mockResolvedValue(ok([]));
        followRepo.suggestNewUsers.mockResolvedValue(ok([]));
        followRepo.searchUsers.mockResolvedValue(ok([]));
        followRepo.countSearchUsers.mockResolvedValue(ok(0));
        followRepo.isSearchMatch.mockResolvedValue(ok(false));
        mockAvatarService.getCachedAvatar.mockResolvedValue(AVATAR);
        mockAvatarService.getAvatar.mockResolvedValue(ok(null));
        mockAvatarService.getAvatarsBatch.mockImplementation(async (uids: number[]) =>
            ok(new Map(uids.map(uid => [uid, AVATAR])))
        );
        mockAchievementService.getCommunityAchievement.mockResolvedValue(ok(null));
        mockProfileOverviewService.getCommunityOverview.mockResolvedValue(ok(EMPTY_OVERVIEW));
        mockProfileOverviewService.getWeeklyZenPoint.mockResolvedValue(ok([]));
        mockUserBenefitService.getCommunityHaveBenefit.mockResolvedValue(ok(false));
    });

    describe('followUser / unfollowUser', () => {
        it('follows a known user and reports the resulting state', async () => {
            const res = await service.followUser(ME_UID, 'guest_2');

            expect(res._unsafeUnwrap()).toBe(true);
            expect(followRepo.follow).toHaveBeenCalledWith(mockDatabaseManager, ME_UID, TARGET_UID);
        });

        it('unfollows a known user and reports the resulting state', async () => {
            const res = await service.unfollowUser(ME_UID, 'guest_2');

            expect(res._unsafeUnwrap()).toBe(false);
            expect(followRepo.unfollow).toHaveBeenCalledWith(mockDatabaseManager, ME_UID, TARGET_UID);
        });

        it.each([
            ['follow', (svc: typeof service) => svc.followUser(ME_UID, 'guest_2')],
            ['unfollow', (svc: typeof service) => svc.unfollowUser(ME_UID, 'guest_2')],
        ])('drops the cached follow counts of both users after a %s', async (_label, act) => {
            followRepo.countFollows.mockResolvedValue(ok({following: 4, follower: 3}));
            await service.getFollowData(ME_UID, null, null, null);
            await service.getFollowData(ME_UID, 'guest_2', null, null);
            followRepo.countFollows.mockClear();

            await act(service);
            await service.getFollowData(ME_UID, null, null, null);
            await service.getFollowData(ME_UID, 'guest_2', null, null);

            expect(mockRedis.hashes.remove).toHaveBeenCalledWith(RedisKeys.COMMUNITY.FOLLOW_COUNT, [String(ME_UID), String(TARGET_UID)]);
            expect(followRepo.countFollows).toHaveBeenCalledWith(mockDatabaseManager, ME_UID);
            expect(followRepo.countFollows).toHaveBeenCalledWith(mockDatabaseManager, TARGET_UID);
        });

        it.each([
            ['follow', (svc: typeof service) => svc.followUser(ME_UID, 'guest_2')],
            ['unfollow', (svc: typeof service) => svc.unfollowUser(ME_UID, 'guest_2')],
        ])('gives the cached feed of both users a new version after a %s', async (_label, act) => {
            await act(service);

            const bumped = mockRedis.fields.setWithTTL.mock.calls.map(call => (call as unknown[])[0]);
            expect(bumped).toEqual([
                `${RedisKeys.COMMUNITY_POST.USER_FEED_VERSION_PREFIX}:${ME_UID}`,
                `${RedisKeys.COMMUNITY_POST.USER_FEED_VERSION_PREFIX}:${TARGET_UID}`,
            ]);
        });

        it('keeps the cached follow counts when the follow fails', async () => {
            followRepo.follow.mockResolvedValue(err(new DatabaseError('boom')));

            const res = await service.followUser(ME_UID, 'guest_2');

            expect(res.isErr()).toBe(true);
            expect(mockRedis.hashes.remove).not.toHaveBeenCalled();
            expect(mockRedis.fields.setWithTTL).not.toHaveBeenCalled();
        });

        it('still follows when Redis cannot drop the cached counts', async () => {
            mockRedis.hashes.remove.mockResolvedValueOnce(err(new DatabaseError('redis down')));

            const res = await service.followUser(ME_UID, 'guest_2');

            expect(res._unsafeUnwrap()).toBe(true);
        });

        it('rejects following yourself', async () => {
            mockUserDataService.getUserDataByGuestName.mockResolvedValue(ok(userData(ME_UID)));

            const res = await service.followUser(ME_UID, 'guest_1');

            expect(res.isErr()).toBe(true);
            expect(res._unsafeUnwrapErr().errorCode).toBe('INVALID_REQUEST_DATA');
            expect(followRepo.follow).not.toHaveBeenCalled();
        });

        it('returns a null achievement for a user who has none', async () => {
            const profile = (await service.getProfile(ME_UID, 'guest_2'))._unsafeUnwrap();

            expect(profile.achievement).toBeNull();
        });

        it('fails the profile when the achievement lookup fails', async () => {
            mockAchievementService.getCommunityAchievement.mockResolvedValue(err(new DatabaseError('boom')));

            const res = await service.getProfile(ME_UID, 'guest_2');

            expect(res.isErr()).toBe(true);
        });

        it('rejects an unknown guest_name', async () => {
            mockUserDataService.getUserDataByGuestName.mockResolvedValue(ok(null));

            const res = await service.followUser(ME_UID, 'guest_nobody');

            expect(res.isErr()).toBe(true);
            expect(res._unsafeUnwrapErr().errorCode).toBe('INVALID_REQUEST_DATA');
            expect(followRepo.follow).not.toHaveBeenCalled();
        });

        it('never resolves a target through the login-tracking lookup', async () => {
            await service.followUser(ME_UID, 'guest_2');

            // Only the side-effect-free lookup may be used: resolving a target must not
            // mark that user as logged in.
            expect(mockUserDataService.getUserDataByGuestName).toHaveBeenCalledWith('guest_2');
        });
    });

    describe('getFollowData', () => {
        it('reads the first page of my own lists when no target or cursor is given', async () => {
            await service.getFollowData(ME_UID, null, null, null);

            expect(mockUserDataService.getUserDataByGuestName).not.toHaveBeenCalled();
            // One row past the page size, to learn whether a next page exists.
            expect(followRepo.getFollowing).toHaveBeenCalledWith(mockDatabaseManager, ME_UID, ME_UID, PAGE_SIZE + 1, null);
            expect(followRepo.getFollowers).toHaveBeenCalledWith(mockDatabaseManager, ME_UID, ME_UID, PAGE_SIZE + 1, null);
        });

        it('reads somebody else lists with the flags still relative to me', async () => {
            await service.getFollowData(ME_UID, 'guest_2', null, null);

            expect(followRepo.getFollowing).toHaveBeenCalledWith(mockDatabaseManager, TARGET_UID, ME_UID, PAGE_SIZE + 1, null);
            expect(followRepo.getFollowers).toHaveBeenCalledWith(mockDatabaseManager, TARGET_UID, ME_UID, PAGE_SIZE + 1, null);
        });

        it('hands out a cursor when the extra row comes back, and trims the page to size', async () => {
            followRepo.getFollowing.mockResolvedValue(ok(pageWithMore(100)));

            const data = (await service.getFollowData(ME_UID, null, null, null))._unsafeUnwrap();

            expect(data.following).toHaveLength(PAGE_SIZE);
            expect(data.following.at(-1)!.uid).toBe(100 + PAGE_SIZE - 1);
            expect(data.hasMoreFollowing).toBe(true);
            expect(data.nextFollowingCursor).toBe(cursorFor(FOLLOWED_AT, 100 + PAGE_SIZE - 1));
            expect(data.hasMoreFollower).toBe(false);
            expect(data.nextFollowerCursor).toBeNull();
        });

        it('reports no next page when the extra row does not come back', async () => {
            followRepo.getFollowing.mockResolvedValue(ok(pageWithMore(100).slice(0, PAGE_SIZE)));

            const data = (await service.getFollowData(ME_UID, null, null, null))._unsafeUnwrap();

            expect(data.following).toHaveLength(PAGE_SIZE);
            expect(data.hasMoreFollowing).toBe(false);
            expect(data.nextFollowingCursor).toBeNull();
        });

        it('pages from the position a cursor it handed out points at, one list at a time', async () => {
            followRepo.getFollowing.mockResolvedValue(ok(pageWithMore(100)));
            const cursor = (await service.getFollowData(ME_UID, null, null, null))._unsafeUnwrap().nextFollowingCursor;

            await service.getFollowData(ME_UID, null, cursor, null);

            expect(followRepo.getFollowing).toHaveBeenLastCalledWith(
                mockDatabaseManager, ME_UID, ME_UID, PAGE_SIZE + 1, {followedAt: FOLLOWED_AT, uid: 100 + PAGE_SIZE - 1}
            );
            // The follower list was not asked to move.
            expect(followRepo.getFollowers).toHaveBeenLastCalledWith(mockDatabaseManager, ME_UID, ME_UID, PAGE_SIZE + 1, null);
        });

        it.each([
            ['not base64 of anything', 'garbage!'],
            ['no uid', cursorFor(FOLLOWED_AT, 7).slice(0, 20)],
            ['a timestamp without microseconds', cursorFor('2026-09-16T10:41:29Z', 7)],
            ['an impossible date', cursorFor('2026-02-30T10:41:29.123456Z', 7)],
            ['a non-integer uid', cursorFor(FOLLOWED_AT, 7.5)],
            ['extra parts', Buffer.from(`${FOLLOWED_AT}|7|8`).toString('base64url')],
        ])('rejects a cursor with %s instead of restarting at the first page', async (_, cursor) => {
            const followingRes = await service.getFollowData(ME_UID, null, cursor, null);
            const followerRes = await service.getFollowData(ME_UID, null, null, cursor);

            expect(followingRes._unsafeUnwrapErr().errorCode).toBe('INVALID_REQUEST_DATA');
            expect(followerRes._unsafeUnwrapErr().errorCode).toBe('INVALID_REQUEST_DATA');
            expect(followRepo.getFollowing).not.toHaveBeenCalled();
            expect(followRepo.getFollowers).not.toHaveBeenCalled();
        });

        it('counts the totals once and answers the next request from the cache', async () => {
            followRepo.countFollows.mockResolvedValue(ok({following: 1, follower: 124}));

            const first = (await service.getFollowData(ME_UID, 'guest_2', null, null))._unsafeUnwrap();
            const second = (await service.getFollowData(ME_UID, 'guest_2', null, null))._unsafeUnwrap();
            // The profile reads the same entry.
            const profile = (await service.getProfile(ME_UID, 'guest_2'))._unsafeUnwrap();

            expect([first.followingTotal, first.followerTotal]).toEqual([1, 124]);
            expect([second.followingTotal, second.followerTotal]).toEqual([1, 124]);
            expect([profile.following, profile.follower]).toEqual([1, 124]);
            expect(followRepo.countFollows).toHaveBeenCalledTimes(1);
            expect(followRepo.countFollows).toHaveBeenCalledWith(mockDatabaseManager, TARGET_UID);
        });

        it('counts in the database when Redis fails', async () => {
            followRepo.countFollows.mockResolvedValue(ok({following: 1, follower: 124}));
            mockRedis.hashes.readField.mockResolvedValueOnce(err(new DatabaseError('redis down')));
            mockRedis.hashes.addWithTTL.mockResolvedValueOnce(err(new DatabaseError('redis down')));

            const data = (await service.getFollowData(ME_UID, null, null, null))._unsafeUnwrap();

            expect([data.followingTotal, data.followerTotal]).toEqual([1, 124]);
        });

        it('fails when a total cannot be counted', async () => {
            followRepo.countFollows.mockResolvedValue(err(new DatabaseError('boom')));

            const res = await service.getFollowData(ME_UID, null, null, null);

            expect(res.isErr()).toBe(true);
            expect(mockRedis.hashes.addWithTTL).not.toHaveBeenCalled();
        });

        it('resolves names for the page only, in one batch, and carries the relationship fields through', async () => {
            followRepo.getFollowing.mockResolvedValue(ok([listRow(7, {mutualFriends: 3, isFollowing: true, isFollowMe: true})]));
            followRepo.getFollowers.mockResolvedValue(ok(pageWithMore(100)));
            followRepo.countFollows.mockResolvedValue(ok({following: 1, follower: 124}));

            const data = (await service.getFollowData(ME_UID, null, null, null))._unsafeUnwrap();

            // The paging key stays on the server.
            expect(data.following).toEqual([
                {uid: 7, userName: 'name_7', guestName: 'guest_7', mutualFriends: 3, isFollowing: true, isFollowMe: true, avatar: AVATAR},
            ]);
            expect(data.followingTotal).toBe(1);
            expect(data.followerTotal).toBe(124);
            // Both lists resolved in a single batch, without the extra row.
            expect(mockUserDataService.getUserDataBatch).toHaveBeenCalledTimes(1);
            const requested = mockUserDataService.getUserDataBatch.mock.calls[0][0] as number[];
            expect(requested).toHaveLength(1 + PAGE_SIZE);
            expect(requested).not.toContain(100 + PAGE_SIZE);
            // Avatars for the same uids, also in a single batch.
            expect(mockAvatarService.getAvatarsBatch).toHaveBeenCalledTimes(1);
            expect(mockAvatarService.getAvatarsBatch).toHaveBeenCalledWith(requested);
        });

        it('returns a null avatar for a user who never saved one', async () => {
            followRepo.getFollowing.mockResolvedValue(ok([listRow(7), listRow(8)]));
            mockAvatarService.getAvatarsBatch.mockResolvedValue(ok(new Map([[7, AVATAR], [8, null]])));

            const data = (await service.getFollowData(ME_UID, null, null, null))._unsafeUnwrap();

            expect(data.following.map(u => u.avatar)).toEqual([AVATAR, null]);
        });

        it('fails when the avatar lookup fails', async () => {
            followRepo.getFollowing.mockResolvedValue(ok([listRow(7)]));
            mockAvatarService.getAvatarsBatch.mockResolvedValue(err(new DatabaseError('boom')));

            const res = await service.getFollowData(ME_UID, null, null, null);

            expect(res.isErr()).toBe(true);
        });

        it('drops a row whose account no longer exists instead of failing', async () => {
            followRepo.getFollowing.mockResolvedValue(ok([listRow(7), listRow(999)]));
            mockUserDataService.getUserDataBatch.mockResolvedValue(ok(new Map([[7, userData(7)]])));

            const data = (await service.getFollowData(ME_UID, null, null, null))._unsafeUnwrap();

            expect(data.following.map(u => u.uid)).toEqual([7]);
        });

        it('keeps the cursor on the last fetched row even when that row is dropped', async () => {
            followRepo.getFollowing.mockResolvedValue(ok(pageWithMore(100)));
            const lastOnPage = 100 + PAGE_SIZE - 1;
            mockUserDataService.getUserDataBatch.mockImplementation(async (uids: number[]) =>
                ok(new Map(uids.filter(uid => uid !== lastOnPage).map(uid => [uid, userData(uid)])))
            );

            const data = (await service.getFollowData(ME_UID, null, null, null))._unsafeUnwrap();

            // A short page must not stop the client, and the next page must start after
            // the dropped row rather than repeat it.
            expect(data.following).toHaveLength(PAGE_SIZE - 1);
            expect(data.hasMoreFollowing).toBe(true);
            expect(data.nextFollowingCursor).toBe(cursorFor(FOLLOWED_AT, lastOnPage));
        });

        it('rejects an unknown target', async () => {
            mockUserDataService.getUserDataByGuestName.mockResolvedValue(ok(null));

            const res = await service.getFollowData(ME_UID, 'guest_nobody', null, null);

            expect(res.isErr()).toBe(true);
            expect(followRepo.getFollowing).not.toHaveBeenCalled();
        });
    });

    describe('findFriends', () => {
        it('returns the bridged suggestions as they are when the page is full', async () => {
            const suggestions = Array.from({length: PAGE_SIZE}, (_, i) => row(100 + i, {mutualFriends: PAGE_SIZE - i}));
            followRepo.suggestUsers.mockResolvedValue(ok(suggestions));

            const users = (await service.findFriends(ME_UID))._unsafeUnwrap();

            expect(users).toHaveLength(PAGE_SIZE);
            expect(followRepo.suggestNewUsers).not.toHaveBeenCalled();
        });

        it('tops the page up with the newest accounts, excluding who is already suggested', async () => {
            followRepo.suggestUsers.mockResolvedValue(ok([row(100, {mutualFriends: 2})]));
            followRepo.suggestNewUsers.mockResolvedValue(ok([row(200)]));

            const users = (await service.findFriends(ME_UID))._unsafeUnwrap();

            expect(followRepo.suggestNewUsers).toHaveBeenCalledWith(mockDatabaseManager, ME_UID, PAGE_SIZE - 1, [100]);
            expect(users.map(u => u.uid)).toEqual([100, 200]);
        });

        it('falls back entirely to the newest accounts for a user with no edges', async () => {
            followRepo.suggestUsers.mockResolvedValue(ok([]));
            followRepo.suggestNewUsers.mockResolvedValue(ok([row(200), row(201)]));

            const users = (await service.findFriends(ME_UID))._unsafeUnwrap();

            expect(followRepo.suggestNewUsers).toHaveBeenCalledWith(mockDatabaseManager, ME_UID, PAGE_SIZE, []);
            expect(users.map(u => u.guestName)).toEqual(['guest_200', 'guest_201']);
        });

        it('builds the list once and answers the next request from the cache, names resolved again', async () => {
            followRepo.suggestUsers.mockResolvedValue(ok([row(100, {mutualFriends: 2, isFollowMe: true})]));
            followRepo.suggestNewUsers.mockResolvedValue(ok([row(200)]));

            const first = (await service.findFriends(ME_UID))._unsafeUnwrap();
            const second = (await service.findFriends(ME_UID))._unsafeUnwrap();
            // Somebody else's list is their own entry.
            await service.findFriends(TARGET_UID);

            expect(second).toEqual(first);
            expect(followRepo.suggestUsers).toHaveBeenCalledTimes(2);
            expect(followRepo.suggestNewUsers).toHaveBeenCalledTimes(2);
            expect(mockAvatarService.getAvatarsBatch).toHaveBeenCalledTimes(3);
        });

        it.each([
            ['a follow', (svc: typeof service) => svc.followUser(ME_UID, 'guest_2')],
            ['an unfollow', (svc: typeof service) => svc.unfollowUser(ME_UID, 'guest_2')],
            ['being followed', (svc: typeof service) => svc.followUser(TARGET_UID, 'guest_1')],
            ['a dismissal', (svc: typeof service) => svc.dismissSuggestion(ME_UID, 'guest_2')],
        ])('builds the list again after %s', async (_label, act) => {
            mockUserDataService.getUserDataByGuestName.mockImplementation(async (guestName: string) =>
                ok(userData(guestName === 'guest_1' ? ME_UID : TARGET_UID)));
            followRepo.dismissSuggestion.mockResolvedValue(ok(true));
            await service.findFriends(ME_UID);

            (await act(service))._unsafeUnwrap();
            await service.findFriends(ME_UID);

            expect(followRepo.suggestUsers).toHaveBeenCalledTimes(2);
        });

        it('does not cache a list it could not build', async () => {
            followRepo.suggestUsers.mockResolvedValueOnce(err(new DatabaseError('boom')));

            expect((await service.findFriends(ME_UID)).isErr()).toBe(true);
            await service.findFriends(ME_UID);

            expect(followRepo.suggestUsers).toHaveBeenCalledTimes(2);
        });

        it('attaches each suggested user avatar, fetched in one batch', async () => {
            followRepo.suggestUsers.mockResolvedValue(ok([row(100)]));
            followRepo.suggestNewUsers.mockResolvedValue(ok([row(200)]));
            mockAvatarService.getAvatarsBatch.mockResolvedValue(ok(new Map([[100, AVATAR], [200, null]])));

            const users = (await service.findFriends(ME_UID))._unsafeUnwrap();

            expect(mockAvatarService.getAvatarsBatch).toHaveBeenCalledTimes(1);
            expect(mockAvatarService.getAvatarsBatch).toHaveBeenCalledWith([100, 200]);
            expect(users.map(u => u.avatar)).toEqual([AVATAR, null]);
        });
    });

    describe('searchUsers', () => {
        it('searches the trimmed keyword from the top, one row past a page', async () => {
            const res = await service.searchUsers(ME_UID, '  Abc ', null);

            expect(res._unsafeUnwrap()).toEqual({users: [], total: 0, hasMore: false, nextCursor: null});
            expect(followRepo.searchUsers).toHaveBeenCalledWith(mockDatabaseManager, ME_UID, 'Abc', SEARCH_PAGE_SIZE + 1, null);
            expect(followRepo.countSearchUsers).toHaveBeenCalledWith(mockDatabaseManager, 'Abc');
            expect(followRepo.isSearchMatch).toHaveBeenCalledWith(mockDatabaseManager, ME_UID, 'Abc');
        });

        it('reports the total of the whole search on every page, counting it only once', async () => {
            followRepo.searchUsers.mockResolvedValue(ok(searchPageWithMore(100)));
            followRepo.countSearchUsers.mockResolvedValue(ok(305));

            const first = (await service.searchUsers(ME_UID, 'abc', null))._unsafeUnwrap();
            const second = (await service.searchUsers(ME_UID, 'abc', first.nextCursor))._unsafeUnwrap();

            expect(first.users).toHaveLength(SEARCH_PAGE_SIZE);
            expect(first.total).toBe(305);
            expect(second.total).toBe(305);
            // The second page is answered from the cache.
            expect(followRepo.countSearchUsers).toHaveBeenCalledTimes(1);
        });

        it('leaves the caller out of the total when their own name matches', async () => {
            followRepo.countSearchUsers.mockResolvedValue(ok(305));
            followRepo.isSearchMatch.mockImplementation(async (_executor: unknown, uid: number) => ok(uid === ME_UID));

            const mine = (await service.searchUsers(ME_UID, 'abc', null))._unsafeUnwrap();
            // Same keyword, cached count, but this caller's name does not match.
            const theirs = (await service.searchUsers(TARGET_UID, 'abc', null))._unsafeUnwrap();

            expect(mine.total).toBe(304);
            expect(theirs.total).toBe(305);
            expect(followRepo.countSearchUsers).toHaveBeenCalledTimes(1);
        });

        it('never reports a total below zero', async () => {
            followRepo.countSearchUsers.mockResolvedValue(ok(0));
            followRepo.isSearchMatch.mockResolvedValue(ok(true));

            const data = (await service.searchUsers(ME_UID, 'abc', null))._unsafeUnwrap();

            expect(data.total).toBe(0);
        });

        it('shares one cached total between the cases of an ASCII keyword', async () => {
            followRepo.countSearchUsers.mockResolvedValue(ok(7));

            await service.searchUsers(ME_UID, 'Bob', null);
            const data = (await service.searchUsers(ME_UID, 'bOB', null))._unsafeUnwrap();

            expect(data.total).toBe(7);
            expect(followRepo.countSearchUsers).toHaveBeenCalledTimes(1);
        });

        it('caches a non-ASCII keyword as typed, since only the database can lower-case it', async () => {
            followRepo.countSearchUsers.mockResolvedValue(ok(7));

            await service.searchUsers(ME_UID, 'Đức', null);
            await service.searchUsers(ME_UID, 'đức', null);
            await service.searchUsers(ME_UID, 'đức', null);

            expect(followRepo.countSearchUsers).toHaveBeenCalledTimes(2);
        });

        it('counts again after the search totals are invalidated', async () => {
            followRepo.countSearchUsers.mockResolvedValueOnce(ok(5)).mockResolvedValueOnce(ok(6));
            const before = (await service.searchUsers(ME_UID, 'abc', null))._unsafeUnwrap();

            await service.invalidateSearchTotals();
            const after = (await service.searchUsers(ME_UID, 'abc', null))._unsafeUnwrap();

            expect(mockRedis.fields.del).toHaveBeenCalledWith(RedisKeys.COMMUNITY.SEARCH_TOTAL);
            expect(before.total).toBe(5);
            expect(after.total).toBe(6);
        });

        it('never fails to invalidate the search totals when Redis fails', async () => {
            mockRedis.fields.del.mockResolvedValueOnce(err(new DatabaseError('redis down')));

            await expect(service.invalidateSearchTotals()).resolves.toBeUndefined();
        });

        it('counts in the database when Redis fails', async () => {
            followRepo.countSearchUsers.mockResolvedValue(ok(305));
            mockRedis.hashes.readField.mockResolvedValueOnce(err(new DatabaseError('redis down')));
            mockRedis.hashes.addWithTTL.mockResolvedValueOnce(err(new DatabaseError('redis down')));

            const data = (await service.searchUsers(ME_UID, 'abc', null))._unsafeUnwrap();

            expect(data.total).toBe(305);
        });

        it('treats a malformed cached total as a miss', async () => {
            hashOf(RedisKeys.COMMUNITY.SEARCH_TOTAL).set('abc', 'not-a-number');
            followRepo.countSearchUsers.mockResolvedValue(ok(305));

            const data = (await service.searchUsers(ME_UID, 'abc', null))._unsafeUnwrap();

            expect(data.total).toBe(305);
        });

        it('fails when the total cannot be counted, caching nothing', async () => {
            followRepo.countSearchUsers.mockResolvedValue(err(new DatabaseError('boom')));

            const res = await service.searchUsers(ME_UID, 'abc', null);

            expect(res.isErr()).toBe(true);
            expect(mockRedis.hashes.addWithTTL).not.toHaveBeenCalled();
        });

        it('fails when the caller cannot be matched against the keyword', async () => {
            followRepo.isSearchMatch.mockResolvedValue(err(new DatabaseError('boom')));

            const res = await service.searchUsers(ME_UID, 'abc', null);

            expect(res.isErr()).toBe(true);
        });

        it('returns the rows in the repo order with names, avatars and relationship fields', async () => {
            followRepo.searchUsers.mockResolvedValue(ok([
                searchRow(10, {match: SearchMatch.Exact, mutualFriends: 4, isFollowing: true}),
                searchRow(11, {match: SearchMatch.StartsWith, isFollowMe: true}),
            ]));

            const data = (await service.searchUsers(ME_UID, 'abc', null))._unsafeUnwrap();

            expect(data.users).toEqual([
                {uid: 10, userName: 'name_10', guestName: 'guest_10', mutualFriends: 4, isFollowing: true, isFollowMe: false, avatar: AVATAR},
                {uid: 11, userName: 'name_11', guestName: 'guest_11', mutualFriends: 0, isFollowing: false, isFollowMe: true, avatar: AVATAR},
            ]);
            expect(mockUserDataService.getUserDataBatch).toHaveBeenCalledTimes(1);
            expect(mockAvatarService.getAvatarsBatch).toHaveBeenCalledTimes(1);
        });

        it('hands out a cursor when the extra row comes back, and trims the page to size', async () => {
            followRepo.searchUsers.mockResolvedValue(ok(searchPageWithMore(100)));

            const data = (await service.searchUsers(ME_UID, 'abc', null))._unsafeUnwrap();

            expect(data.users.map(user => user.uid)).toEqual(Array.from({length: SEARCH_PAGE_SIZE}, (_, i) => 100 + i));
            expect(data.hasMore).toBe(true);
            expect(data.nextCursor).toBe(searchCursorFor(SearchMatch.Contains, 119, 'name_119'));
        });

        it('reports no next page when the extra row does not come back', async () => {
            followRepo.searchUsers.mockResolvedValue(ok(searchPageWithMore(100).slice(0, SEARCH_PAGE_SIZE)));

            const data = (await service.searchUsers(ME_UID, 'abc', null))._unsafeUnwrap();

            expect(data.users).toHaveLength(SEARCH_PAGE_SIZE);
            expect(data.hasMore).toBe(false);
            expect(data.nextCursor).toBeNull();
        });

        it('pages from the position a cursor it handed out points at', async () => {
            followRepo.searchUsers.mockResolvedValueOnce(ok(searchPageWithMore(100)));
            const first = (await service.searchUsers(ME_UID, 'abc', null))._unsafeUnwrap();

            await service.searchUsers(ME_UID, 'abc', first.nextCursor);

            expect(followRepo.searchUsers).toHaveBeenLastCalledWith(
                mockDatabaseManager, ME_UID, 'abc', SEARCH_PAGE_SIZE + 1,
                {match: SearchMatch.Contains, nameKey: 'name_119', uid: 119}
            );
        });

        it('round-trips a name that contains the cursor separator', async () => {
            const rows = searchPageWithMore(100);
            rows[SEARCH_PAGE_SIZE - 1] = searchRow(119, {match: SearchMatch.StartsWith, nameKey: 'a|b|c đ'});
            followRepo.searchUsers.mockResolvedValueOnce(ok(rows));
            const first = (await service.searchUsers(ME_UID, 'a|b', null))._unsafeUnwrap();

            await service.searchUsers(ME_UID, 'a|b', first.nextCursor);

            expect(followRepo.searchUsers).toHaveBeenLastCalledWith(
                mockDatabaseManager, ME_UID, 'a|b', SEARCH_PAGE_SIZE + 1,
                {match: SearchMatch.StartsWith, nameKey: 'a|b|c đ', uid: 119}
            );
        });

        it('keeps the cursor on the last fetched row even when that row is dropped', async () => {
            followRepo.searchUsers.mockResolvedValue(ok(searchPageWithMore(100)));
            mockUserDataService.getUserDataBatch.mockImplementation(async (uids: number[]) =>
                ok(new Map(uids.filter(uid => uid !== 119).map(uid => [uid, userData(uid)])))
            );

            const data = (await service.searchUsers(ME_UID, 'abc', null))._unsafeUnwrap();

            expect(data.users).toHaveLength(SEARCH_PAGE_SIZE - 1);
            expect(data.nextCursor).toBe(searchCursorFor(SearchMatch.Contains, 119, 'name_119'));
        });

        it.each([
            ['an empty keyword', ''],
            ['a keyword of only whitespace', '   '],
            ['a keyword of one character', 'a'],
            ['a keyword of two characters', 'ab'],
            ['a keyword of two characters padded with whitespace', '  ab  '],
            ['a keyword of two characters outside the BMP', '😀😀'],
            ['a keyword longer than any name', 'a'.repeat(101)],
            ['a keyword with a NUL character', 'a\u0000b'],
        ])('rejects %s without querying', async (_label, keyword) => {
            const res = await service.searchUsers(ME_UID, keyword, null);

            expect(res._unsafeUnwrapErr()).toBeInstanceOf(InputValidationError);
            expect(followRepo.searchUsers).not.toHaveBeenCalled();
            expect(followRepo.countSearchUsers).not.toHaveBeenCalled();
        });

        it.each([
            ['not base64 of a cursor', 'not-a-cursor'],
            ['a follow-list cursor', cursorFor(FOLLOWED_AT, 5)],
            ['an unknown match rank', searchCursorFor(3 as SearchMatch, 5, 'abc')],
            ['a non-numeric uid', Buffer.from('1|x|abc', 'utf8').toString('base64url')],
            ['a uid past the safe integer range', Buffer.from('1|99999999999999999999|abc', 'utf8').toString('base64url')],
            ['an empty name', Buffer.from('1|5|', 'utf8').toString('base64url')],
        ])('rejects a cursor that is %s', async (_label, cursor) => {
            const res = await service.searchUsers(ME_UID, 'abc', cursor);

            expect(res._unsafeUnwrapErr()).toBeInstanceOf(InputValidationError);
            expect(followRepo.searchUsers).not.toHaveBeenCalled();
            expect(followRepo.countSearchUsers).not.toHaveBeenCalled();
        });

        it('passes a database error through', async () => {
            followRepo.searchUsers.mockResolvedValue(err(new DatabaseError('boom')));

            const res = await service.searchUsers(ME_UID, 'abc', null);

            expect(res.isErr()).toBe(true);
        });
    });

    describe('dismissSuggestion', () => {
        it('stores the dismissal for the resolved target', async () => {
            followRepo.dismissSuggestion.mockResolvedValue(ok(true));

            const res = await service.dismissSuggestion(ME_UID, 'guest_2');

            expect(res.isOk()).toBe(true);
            expect(mockUserDataService.getUserDataByGuestName).toHaveBeenCalledWith('guest_2');
            expect(followRepo.dismissSuggestion).toHaveBeenCalledWith(mockDatabaseManager, ME_UID, TARGET_UID);
        });

        it('rejects dismissing yourself', async () => {
            mockUserDataService.getUserDataByGuestName.mockResolvedValue(ok(userData(ME_UID)));

            const res = await service.dismissSuggestion(ME_UID, 'guest_1');

            expect(res.isErr()).toBe(true);
            expect(followRepo.dismissSuggestion).not.toHaveBeenCalled();
        });

        it('rejects an unknown guest_name', async () => {
            mockUserDataService.getUserDataByGuestName.mockResolvedValue(ok(null));

            const res = await service.dismissSuggestion(ME_UID, 'guest_nobody');

            expect(res.isErr()).toBe(true);
            expect(followRepo.dismissSuggestion).not.toHaveBeenCalled();
        });

        it('passes a database error through', async () => {
            followRepo.dismissSuggestion.mockResolvedValue(err(new DatabaseError('boom')));

            const res = await service.dismissSuggestion(ME_UID, 'guest_2');

            expect(res.isErr()).toBe(true);
        });
    });

    describe('getProfile', () => {
        it('fills the profile from the counts and the caller relationship', async () => {
            followRepo.countFollows.mockResolvedValue(ok({following: 4, follower: 3}));
            followRepo.getRelationship.mockResolvedValue(ok(row(TARGET_UID, {mutualFriends: 10, isFollowing: false, isFollowMe: true})));
            mockAchievementService.getCommunityAchievement.mockResolvedValue(ok(ACHIEVEMENT));

            const profile = (await service.getProfile(ME_UID, 'guest_2'))._unsafeUnwrap();

            expect(profile).toEqual({
                userName: 'name_2',
                guestName: 'guest_2',
                following: 4,
                follower: 3,
                mutualFriends: 10,
                isFollowing: false,
                isFollowMe: true,
                avatar: AVATAR,
                session: 12,
                overview: EMPTY_OVERVIEW,
                achievement: PROFILE_ACHIEVEMENT,
                haveBenefit: false,
                weeklyProgress: [],
            });
            expect(mockAchievementService.getCommunityAchievement).toHaveBeenCalledWith(TARGET_UID);
            expect(followRepo.getRelationship).toHaveBeenCalledWith(mockDatabaseManager, ME_UID, TARGET_UID);
        });

        it('reads the target avatar from the cache without touching the database', async () => {
            const profile = (await service.getProfile(ME_UID, 'guest_2'))._unsafeUnwrap();

            expect(profile.avatar).toBe(AVATAR);
            // The target's avatar, never the caller's.
            expect(mockAvatarService.getCachedAvatar).toHaveBeenCalledWith(TARGET_UID);
            expect(mockAvatarService.getAvatar).not.toHaveBeenCalled();
        });

        it('falls back to the database when the avatar is not cached', async () => {
            mockAvatarService.getCachedAvatar.mockResolvedValue(null);
            mockAvatarService.getAvatar.mockResolvedValue(ok(AVATAR));

            const profile = (await service.getProfile(ME_UID, 'guest_2'))._unsafeUnwrap();

            expect(profile.avatar).toBe(AVATAR);
            expect(mockAvatarService.getAvatar).toHaveBeenCalledWith(TARGET_UID, 'name_2');
        });

        it('returns a null avatar for a user who never saved one', async () => {
            mockAvatarService.getCachedAvatar.mockResolvedValue(null);

            const profile = (await service.getProfile(ME_UID, 'guest_2'))._unsafeUnwrap();

            expect(profile.avatar).toBeNull();
        });

        it('fails the profile when the avatar database lookup fails', async () => {
            mockAvatarService.getCachedAvatar.mockResolvedValue(null);
            mockAvatarService.getAvatar.mockResolvedValue(err(new DatabaseError('boom')));

            const res = await service.getProfile(ME_UID, 'guest_2');

            expect(res.isErr()).toBe(true);
        });

        it('returns only the display fields of the achievement', async () => {
            mockAchievementService.getCommunityAchievement.mockResolvedValue(ok({
                personalBests: [
                    {type: 'MeditationRecord', count: 12, maxCount: 15, date: 'Sep 20, 2026', isNew: true},
                    {type: 'StreakRecord', count: 5, maxCount: 30, date: 'Aug 2, 2026', isNew: false},
                ],
                rewards: [
                    {type: 'FirstSplash', count: 1, date: 'Sep 1, 2026', isNew: false, progress: 1, isClaimed: true},
                    {type: 'FocusChampion', count: 42, date: 'Sep 18, 2026', isNew: true, progress: 2, isClaimed: false},
                ],
            }));

            const profile = (await service.getProfile(ME_UID, 'guest_2'))._unsafeUnwrap();

            expect(profile.achievement).toEqual({
                personalBests: [
                    {type: 'MeditationRecord', maxCount: 15, date: 'Sep 20, 2026'},
                    {type: 'StreakRecord', maxCount: 30, date: 'Aug 2, 2026'},
                ],
                rewards: [
                    {type: 'FirstSplash', count: 1, progress: 1, date: 'Sep 1, 2026'},
                    {type: 'FocusChampion', count: 42, progress: 2, date: 'Sep 18, 2026'},
                ],
            });
        });

        it('reads the session from the MeditationRecord personal best of the cached achievement', async () => {
            mockAchievementService.getCommunityAchievement.mockResolvedValue(ok({
                personalBests: [
                    {type: 'WalkRecord', count: 99, maxCount: 99, date: '2026-09-20', isNew: false},
                    {type: 'MeditationRecord', count: 12, maxCount: 15, date: '2026-09-20', isNew: false},
                ],
                rewards: [],
            }));

            const profile = (await service.getProfile(ME_UID, 'guest_2'))._unsafeUnwrap();

            expect(profile.session).toBe(12);
        });

        it('reports a session of 0 when the user has no MeditationRecord', async () => {
            mockAchievementService.getCommunityAchievement.mockResolvedValue(ok({
                personalBests: [{type: 'WalkRecord', count: 99, maxCount: 99, date: '2026-09-20', isNew: false}],
                rewards: [],
            }));

            const profile = (await service.getProfile(ME_UID, 'guest_2'))._unsafeUnwrap();

            expect(profile.session).toBe(0);
        });

        it('reports a session of 0 when the user has no achievement at all', async () => {
            const profile = (await service.getProfile(ME_UID, 'guest_2'))._unsafeUnwrap();

            expect(profile.session).toBe(0);
        });

        it('fills the overview from the community overview of the target', async () => {
            const overview = {streak: 7, zenPoint: 120, starCore: 45, totalPlaytime: 93};
            mockProfileOverviewService.getCommunityOverview.mockResolvedValue(ok(overview));

            const profile = (await service.getProfile(ME_UID, 'guest_2'))._unsafeUnwrap();

            expect(profile.overview).toEqual(overview);
            // The target's data, never the caller's.
            expect(mockProfileOverviewService.getCommunityOverview).toHaveBeenCalledWith(TARGET_UID);
        });

        it('fails the profile when the overview lookup fails', async () => {
            mockProfileOverviewService.getCommunityOverview.mockResolvedValue(err(new DatabaseError('boom')));

            const res = await service.getProfile(ME_UID, 'guest_2');

            expect(res.isErr()).toBe(true);
        });

        it('fills the weekly progress from the daily zen points of the target', async () => {
            const weekly = [{date: '2026-10-08', zenPoint: 0}, {date: '2026-10-09', zenPoint: 30}];
            mockProfileOverviewService.getWeeklyZenPoint.mockResolvedValue(ok(weekly));

            const profile = (await service.getProfile(ME_UID, 'guest_2'))._unsafeUnwrap();

            expect(profile.weeklyProgress).toEqual(weekly);
            // The target's data, never the caller's.
            expect(mockProfileOverviewService.getWeeklyZenPoint).toHaveBeenCalledWith(TARGET_UID);
        });

        it('fails the profile when the weekly progress lookup fails', async () => {
            mockProfileOverviewService.getWeeklyZenPoint.mockResolvedValue(err(new DatabaseError('boom')));

            const res = await service.getProfile(ME_UID, 'guest_2');

            expect(res.isErr()).toBe(true);
        });

        it('fills have_benefit from the community benefit of the target', async () => {
            mockUserBenefitService.getCommunityHaveBenefit.mockResolvedValue(ok(true));

            const profile = (await service.getProfile(ME_UID, 'guest_2'))._unsafeUnwrap();

            expect(profile.haveBenefit).toBe(true);
            // The target's benefit, never the caller's.
            expect(mockUserBenefitService.getCommunityHaveBenefit).toHaveBeenCalledWith(TARGET_UID);
        });

        it('fails the profile when the benefit lookup fails', async () => {
            mockUserBenefitService.getCommunityHaveBenefit.mockResolvedValue(err(new DatabaseError('boom')));

            const res = await service.getProfile(ME_UID, 'guest_2');

            expect(res.isErr()).toBe(true);
        });

        it('rejects an unknown guest_name', async () => {
            mockUserDataService.getUserDataByGuestName.mockResolvedValue(ok(null));

            const res = await service.getProfile(ME_UID, 'guest_nobody');

            expect(res.isErr()).toBe(true);
            expect(followRepo.countFollows).not.toHaveBeenCalled();
        });
    });
});
