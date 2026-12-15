import {err, ok, Result} from "neverthrow";
import ICommunityService from "../ICommunityService";
import ILogger from "../ILogger";
import IDatabaseManager from "../IDatabaseManager";
import IRedisDatabase from "../IRedisDatabase";
import IUserDataService from "../IUserDataService";
import IAvatarService from "../IAvatarService";
import IAchievementService from "../IAchievementService";
import IProfileOverviewService from "../IProfileOverviewService";
import IUserBenefitService from "../IUserBenefitService";
import FollowRepo from "./repo/FollowRepo";
import FollowCountCache from "./FollowCountCache";
import CommunityPostCache from "./CommunityPostCache";
import SearchTotalCache from "./SearchTotalCache";
import SuggestionCache from "./SuggestionCache";
import {ApiError, DataNotFoundError, InputValidationError} from "../../types/Errors";
import {CommunityUser, FollowCounts, FollowCursor, FollowData, FollowListRow, FollowRow, ProfileAchievement, ProfileData, SearchCursor, SearchData, SearchMatch, SearchRow} from "../../data/CommunityData";
import {UserData} from "../../data/UserData";
import {Achievement} from "../../types/AchievementType";

const TAG = '[CommunityService]';

/**
 * How many rows one page of a follow list (or of the discover tab) holds.
 *
 * Server-owned on purpose: the client only echoes back opaque cursors, so this can be
 * tuned without a client release.
 */
const PAGE_SIZE = 50;

/** How many users one page of a name search holds. Server-owned, like `PAGE_SIZE`. */
const SEARCH_PAGE_SIZE = 20;

/**
 * A shorter keyword cannot use the `pg_trgm` index (a trigram needs 3 characters) and would
 * scan `user_data`. Counted in characters, not UTF-16 units, the way Postgres counts them.
 */
const MIN_SEARCH_KEYWORD_LENGTH = 3;

/** `user_data.user_name` is a VARCHAR(100): a longer keyword cannot match anybody. */
const MAX_SEARCH_KEYWORD_LENGTH = 100;

/** Personal-best type whose count is shown as a profile's `session`. */
const SESSION_ACHIEVEMENT_TYPE = 'MeditationRecord';

/** A cursor's `followedAt`: ISO-8601, UTC, exactly six fractional digits (see FollowListRow). */
const CURSOR_FOLLOWED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

export default class CommunityService implements ICommunityService {
    private readonly logger: ILogger;
    private readonly followRepo: FollowRepo;
    private readonly followCountCache: FollowCountCache;
    private readonly postCache: CommunityPostCache;
    private readonly searchTotalCache: SearchTotalCache;
    private readonly suggestionCache: SuggestionCache;

    constructor(
        private readonly databaseManager: IDatabaseManager,
        redis: IRedisDatabase,
        private readonly userDataService: IUserDataService,
        private readonly avatarService: IAvatarService,
        private readonly achievementService: IAchievementService,
        private readonly profileOverviewService: IProfileOverviewService,
        private readonly userBenefitService: IUserBenefitService,
        logger: ILogger,
    ) {
        this.logger = logger.clone(TAG);
        this.followRepo = new FollowRepo(this.logger);
        this.followCountCache = new FollowCountCache(redis, this.logger);
        this.postCache = new CommunityPostCache(redis, this.logger);
        this.searchTotalCache = new SearchTotalCache(redis, this.logger);
        this.suggestionCache = new SuggestionCache(redis, this.logger);
    }

    async followUser(meUid: number, targetGuestName: string): Promise<Result<boolean, ApiError>> {
        const targetR = await this.resolveTarget(meUid, targetGuestName);
        if (targetR.isErr()) {
            return err(targetR.error);
        }

        // A single statement (the edge, and the target's "new follower" post), so no
        // transaction. If a counter table is ever added it has to be maintained in the same
        // transaction as this insert.
        const followR = await this.followRepo.follow(this.databaseManager, meUid, targetR.value.uid);
        if (followR.isErr()) {
            return err(followR.error);
        }
        // The edge moves my following count and the target's follower count, takes the target
        // out of my suggestions and changes a flag in theirs. The feed of both of us looks for
        // new posts at once: the target may have been written a "new follower" post.
        await Promise.all([
            this.followCountCache.remove([meUid, targetR.value.uid]),
            this.suggestionCache.remove([meUid, targetR.value.uid]),
            this.postCache.bumpUserFeeds([meUid, targetR.value.uid]),
        ]);
        this.logger.info(`uid=${meUid} now follows uid=${targetR.value.uid} (${targetGuestName})`);
        return ok(true);
    }

    async unfollowUser(meUid: number, targetGuestName: string): Promise<Result<boolean, ApiError>> {
        const targetR = await this.resolveTarget(meUid, targetGuestName);
        if (targetR.isErr()) {
            return err(targetR.error);
        }

        const unfollowR = await this.followRepo.unfollow(this.databaseManager, meUid, targetR.value.uid);
        if (unfollowR.isErr()) {
            return err(unfollowR.error);
        }
        await Promise.all([
            this.followCountCache.remove([meUid, targetR.value.uid]),
            this.suggestionCache.remove([meUid, targetR.value.uid]),
            this.postCache.bumpUserFeeds([meUid, targetR.value.uid]),
        ]);
        this.logger.info(`uid=${meUid} no longer follows uid=${targetR.value.uid} (${targetGuestName})`);
        return ok(false);
    }

    async getFriendCount(meUid: number, allFriend: boolean): Promise<Result<number, ApiError>> {
        return this.followRepo.countFriends(this.databaseManager, meUid, allFriend);
    }

    async getFollowData(
        meUid: number,
        targetGuestName: string | null,
        followingCursor: string | null,
        followerCursor: string | null
    ): Promise<Result<FollowData, ApiError>> {
        const followingAfterR = decodeCursor(followingCursor);
        if (followingAfterR.isErr()) {
            this.logger.warn(`uid=${meUid} sent an invalid following cursor: ${followingCursor}`);
            return err(followingAfterR.error);
        }
        const followerAfterR = decodeCursor(followerCursor);
        if (followerAfterR.isErr()) {
            this.logger.warn(`uid=${meUid} sent an invalid follower cursor: ${followerCursor}`);
            return err(followerAfterR.error);
        }

        let targetUid = meUid;
        if (targetGuestName !== null) {
            const targetR = await this.resolveUser(targetGuestName);
            if (targetR.isErr()) {
                return err(targetR.error);
            }
            targetUid = targetR.value.uid;
        }

        // One row more than a page: whether it comes back is what says a next page exists,
        // so has_more never depends on a separately counted total being in step with the list.
        const [followingR, followerR, countsR] = await Promise.all([
            this.followRepo.getFollowing(this.databaseManager, targetUid, meUid, PAGE_SIZE + 1, followingAfterR.value),
            this.followRepo.getFollowers(this.databaseManager, targetUid, meUid, PAGE_SIZE + 1, followerAfterR.value),
            this.getFollowCounts(targetUid),
        ]);
        if (followingR.isErr()) return err(followingR.error);
        if (followerR.isErr()) return err(followerR.error);
        if (countsR.isErr()) return err(countsR.error);

        const following = splitPage(followingR.value);
        const follower = splitPage(followerR.value);

        // One batch for both lists: the same person often appears in each.
        const identitiesR = await this.resolveIdentities([...following.rows, ...follower.rows].map(row => row.uid));
        if (identitiesR.isErr()) {
            return err(identitiesR.error);
        }
        const {names, avatars} = identitiesR.value;

        return ok({
            following: withNames(following.rows, names, avatars),
            follower: withNames(follower.rows, names, avatars),
            followingTotal: countsR.value.following,
            followerTotal: countsR.value.follower,
            hasMoreFollowing: following.nextCursor !== null,
            hasMoreFollower: follower.nextCursor !== null,
            nextFollowingCursor: following.nextCursor,
            nextFollowerCursor: follower.nextCursor,
        });
    }

    async findFriends(meUid: number): Promise<Result<CommunityUser[], ApiError>> {
        const rowsR = await this.getSuggestions(meUid);
        if (rowsR.isErr()) {
            return err(rowsR.error);
        }
        const rows = rowsR.value;

        const identitiesR = await this.resolveIdentities(rows.map(row => row.uid));
        if (identitiesR.isErr()) {
            return err(identitiesR.error);
        }
        const {names, avatars} = identitiesR.value;
        return ok(withNames(rows, names, avatars));
    }

    async searchUsers(meUid: number, keyword: string, cursor: string | null): Promise<Result<SearchData, ApiError>> {
        const trimmed = keyword.trim();
        // Postgres has no NUL in text: left in, it would fail the query instead of the request.
        if (Array.from(trimmed).length < MIN_SEARCH_KEYWORD_LENGTH || trimmed.length > MAX_SEARCH_KEYWORD_LENGTH || trimmed.includes('\u0000')) {
            this.logger.warn(`uid=${meUid} sent an invalid search keyword (length ${keyword.length})`);
            return err(new InputValidationError(`Search keyword must be ${MIN_SEARCH_KEYWORD_LENGTH} to ${MAX_SEARCH_KEYWORD_LENGTH} characters`));
        }
        const afterR = decodeSearchCursor(cursor);
        if (afterR.isErr()) {
            this.logger.warn(`uid=${meUid} sent an invalid search cursor: ${cursor}`);
            return err(afterR.error);
        }

        // One row more than a page, as in getFollowData: the extra row is what says a next page
        // exists. Every page carries the total, not only the first.
        const [rowsR, totalR] = await Promise.all([
            this.followRepo.searchUsers(this.databaseManager, meUid, trimmed, SEARCH_PAGE_SIZE + 1, afterR.value),
            this.getSearchTotal(meUid, trimmed),
        ]);
        if (rowsR.isErr()) return err(rowsR.error);
        if (totalR.isErr()) return err(totalR.error);

        // The cursor is the page's last row as fetched, before `withNames` can drop one.
        const hasMore = rowsR.value.length > SEARCH_PAGE_SIZE;
        const rows = rowsR.value.slice(0, SEARCH_PAGE_SIZE);
        const nextCursor = hasMore ? encodeSearchCursor(rows[rows.length - 1]) : null;

        const identitiesR = await this.resolveIdentities(rows.map(row => row.uid));
        if (identitiesR.isErr()) {
            return err(identitiesR.error);
        }
        const {names, avatars} = identitiesR.value;
        return ok({users: withNames(rows, names, avatars), total: totalR.value, hasMore, nextCursor});
    }

    async dismissSuggestion(meUid: number, targetGuestName: string): Promise<Result<void, ApiError>> {
        const targetR = await this.resolveUser(targetGuestName);
        if (targetR.isErr()) {
            return err(targetR.error);
        }
        const target = targetR.value;
        if (target.uid === meUid) {
            this.logger.warn(`uid=${meUid} tried to dismiss themselves from their suggestions`);
            return err(new InputValidationError('You cannot dismiss yourself'));
        }

        const dismissR = await this.followRepo.dismissSuggestion(this.databaseManager, meUid, target.uid);
        if (dismissR.isErr()) {
            return err(dismissR.error);
        }
        await this.suggestionCache.remove([meUid]);
        this.logger.info(`uid=${meUid} dismissed suggestion uid=${target.uid} (${targetGuestName})`);
        return ok(undefined);
    }

    async getProfile(meUid: number, targetGuestName: string): Promise<Result<ProfileData, ApiError>> {
        const targetR = await this.resolveUser(targetGuestName);
        if (targetR.isErr()) {
            return err(targetR.error);
        }
        const target = targetR.value;

        // The achievement, the overview and have_benefit come from their community-only Redis
        // caches; the session count is read out of the cached achievement rather than queried on its own.
        const [countsR, relationR, avatarR, overviewR, achievementR, haveBenefitR, weeklyR] = await Promise.all([
            this.getFollowCounts(target.uid),
            this.followRepo.getRelationship(this.databaseManager, meUid, target.uid),
            this.resolveAvatar(target),
            this.profileOverviewService.getCommunityOverview(target.uid),
            this.achievementService.getCommunityAchievement(target.uid),
            this.userBenefitService.getCommunityHaveBenefit(target.uid),
            this.profileOverviewService.getWeeklyZenPoint(target.uid),
        ]);
        if (countsR.isErr()) return err(countsR.error);
        if (relationR.isErr()) return err(relationR.error);
        if (avatarR.isErr()) return err(avatarR.error);
        if (overviewR.isErr()) return err(overviewR.error);
        if (achievementR.isErr()) return err(achievementR.error);
        if (haveBenefitR.isErr()) return err(haveBenefitR.error);
        if (weeklyR.isErr()) return err(weeklyR.error);

        return ok({
            userName: target.userName,
            guestName: target.guestName,
            following: countsR.value.following,
            follower: countsR.value.follower,
            mutualFriends: relationR.value.mutualFriends,
            isFollowing: relationR.value.isFollowing,
            isFollowMe: relationR.value.isFollowMe,
            avatar: avatarR.value,
            session: sessionCount(achievementR.value),
            overview: overviewR.value,
            achievement: toProfileAchievement(achievementR.value),
            haveBenefit: haveBenefitR.value,
            weeklyProgress: weeklyR.value,
        });
    }

    async invalidateSearchTotals(): Promise<void> {
        await this.searchTotalCache.clear();
    }

    /**
     * A user's two follow totals: Redis first, falling back to counting `user_follows` and
     * caching the result. `followUser` / `unfollowUser` drop the entry of both ends of the edge.
     */
    private async getFollowCounts(uid: number): Promise<Result<FollowCounts, ApiError>> {
        const cached = await this.followCountCache.get(uid);
        if (cached) {
            return ok(cached);
        }

        const countsR = await this.followRepo.countFollows(this.databaseManager, uid);
        if (countsR.isErr()) {
            return err(countsR.error);
        }
        await this.followCountCache.set(uid, countsR.value);
        return ok(countsR.value);
    }

    /**
     * The caller's `find_friend` rows: Redis first, falling back to the two suggest queries and
     * caching the result. `followUser` / `unfollowUser` / `dismissSuggestion` drop the entry.
     */
    private async getSuggestions(meUid: number): Promise<Result<FollowRow[], ApiError>> {
        const cached = await this.suggestionCache.get(meUid);
        if (cached) {
            return ok(cached);
        }

        const suggestedR = await this.followRepo.suggestUsers(this.databaseManager, meUid, PAGE_SIZE);
        if (suggestedR.isErr()) {
            return err(suggestedR.error);
        }

        const rows = suggestedR.value;
        if (rows.length < PAGE_SIZE) {
            // Nobody (or not enough people) is connected to this user yet - top the page
            // up with the newest accounts so the discover tab is never empty.
            const newestR = await this.followRepo.suggestNewUsers(
                this.databaseManager,
                meUid,
                PAGE_SIZE - rows.length,
                rows.map(row => row.uid)
            );
            if (newestR.isErr()) {
                return err(newestR.error);
            }
            rows.push(...newestR.value);
        }

        await this.suggestionCache.set(meUid, rows);
        return ok(rows);
    }

    /**
     * A search's `total`: everybody whose name contains `keyword`, the caller left out.
     *
     * The count over every user is the expensive half - a scan of `user_data` - and the same
     * for every caller and page, so it is cached per keyword (`invalidateSearchTotals` drops
     * it). Whether the caller is one of those users is a primary-key lookup, asked each time.
     */
    private async getSearchTotal(meUid: number, keyword: string): Promise<Result<number, ApiError>> {
        const [everyoneR, isMeR] = await Promise.all([
            this.countSearchMatches(keyword),
            this.followRepo.isSearchMatch(this.databaseManager, meUid, keyword),
        ]);
        if (everyoneR.isErr()) return err(everyoneR.error);
        if (isMeR.isErr()) return err(isMeR.error);

        // Never below 0: a cached count can be a rename behind the caller's own name.
        return ok(Math.max(0, everyoneR.value - (isMeR.value ? 1 : 0)));
    }

    private async countSearchMatches(keyword: string): Promise<Result<number, ApiError>> {
        const cached = await this.searchTotalCache.get(keyword);
        if (cached !== null) {
            return ok(cached);
        }

        const countR = await this.followRepo.countSearchUsers(this.databaseManager, keyword);
        if (countR.isErr()) {
            return err(countR.error);
        }
        await this.searchTotalCache.set(keyword, countR.value);
        return ok(countR.value);
    }

    /**
     * Resolve the target of a follow/unfollow: it must exist and must not be the caller.
     */
    private async resolveTarget(meUid: number, targetGuestName: string): Promise<Result<UserData, ApiError>> {
        const targetR = await this.resolveUser(targetGuestName);
        if (targetR.isErr()) {
            return err(targetR.error);
        }
        if (targetR.value.uid === meUid) {
            this.logger.warn(`uid=${meUid} tried to follow/unfollow themselves`);
            return err(new InputValidationError('You cannot follow yourself'));
        }
        return ok(targetR.value);
    }

    /**
     * guest_name -> identity record, without the login side effects of
     * IUserControllerService: the target is usually somebody other than the caller, and
     * looking at a profile must not mark that person as logged in.
     */
    private async resolveUser(guestName: string): Promise<Result<UserData, ApiError>> {
        const userR = await this.userDataService.getUserDataByGuestName(guestName);
        if (userR.isErr()) {
            return err(userR.error);
        }
        if (!userR.value) {
            this.logger.warn(`Unknown guest_name: ${guestName}`);
            return err(new DataNotFoundError('User not found'));
        }
        return ok(userR.value);
    }

    /**
     * The avatar string the client builds the avatar from - the same one `PullAvatar` returns.
     * The cache is warmed with every avatar on startup and kept current on push, so it
     * answers almost every time; the database is the fallback for a miss (e.g. a flushed
     * Redis) and repopulates the cache. null when the user never saved an avatar.
     */
    private async resolveAvatar(user: UserData): Promise<Result<string | null, ApiError>> {
        const cached = await this.avatarService.getCachedAvatar(user.uid);
        if (cached !== null) {
            return ok(cached);
        }
        return await this.avatarService.getAvatar(user.uid, user.userName);
    }

    /**
     * uid -> display names for a whole page in one batch (Redis first, then a single
     * `user_data` query for the misses) - never one lookup per row.
     */
    private async resolveNames(uids: number[]): Promise<Result<Map<number, UserData>, ApiError>> {
        const namesR = await this.userDataService.getUserDataBatch(uids);
        if (namesR.isErr()) {
            this.logger.error(`Failed to resolve names for ${uids.length} uids: ${namesR.error.message}`);
            return err(namesR.error);
        }
        return ok(namesR.value);
    }

    /**
     * Names and avatars for a whole page, the two batches run side by side - never one
     * lookup per row.
     */
    private async resolveIdentities(uids: number[]): Promise<Result<{
        names: Map<number, UserData>;
        avatars: Map<number, string | null>;
    }, ApiError>> {
        const [namesR, avatarsR] = await Promise.all([
            this.resolveNames(uids),
            this.avatarService.getAvatarsBatch(uids),
        ]);
        if (namesR.isErr()) {
            return err(namesR.error);
        }
        if (avatarsR.isErr()) {
            this.logger.error(`Failed to resolve avatars for ${uids.length} uids: ${avatarsR.error.message}`);
            return err(avatarsR.error);
        }
        return ok({names: namesR.value, avatars: avatarsR.value});
    }
}

/**
 * The profile's `session`: the `MeditationRecord` personal-best count, 0 when the user has no
 * such record. The cached achievement holds only live (non-deleted) rows, the same ones the
 * database query for this count would see.
 */
function sessionCount(achievement: Achievement | null): number {
    return achievement?.personalBests.find(pb => pb.type === SESSION_ACHIEVEMENT_TYPE)?.count ?? 0;
}

/**
 * Cut the full (cached) achievement down to what the profile screen shows. Built field by field
 * so nothing else from the `user_achievement` rows reaches the client.
 */
function toProfileAchievement(achievement: Achievement | null): ProfileAchievement | null {
    if (!achievement) return null;
    return {
        personalBests: achievement.personalBests.map(pb => ({type: pb.type, maxCount: pb.maxCount, date: pb.date})),
        rewards: achievement.rewards.map(r => ({type: r.type, count: r.count, progress: r.progress, date: r.date})),
    };
}

/**
 * Attach the display names and avatars to a page. A row whose uid has no `user_data` row is
 * dropped rather than failing the whole request - the follow edge outliving the account is a
 * data problem, not a reason to break the screen.
 *
 * Built field by field so a list row's paging key never leaks into the client shape.
 */
function withNames(rows: FollowRow[], names: Map<number, UserData>, avatars: Map<number, string | null>): CommunityUser[] {
    const users: CommunityUser[] = [];
    for (const row of rows) {
        const userData = names.get(row.uid);
        if (!userData) {
            continue;
        }
        users.push({
            uid: row.uid,
            userName: userData.userName,
            guestName: userData.guestName,
            mutualFriends: row.mutualFriends,
            isFollowing: row.isFollowing,
            isFollowMe: row.isFollowMe,
            avatar: avatars.get(row.uid) ?? null,
        });
    }
    return users;
}

/**
 * A list fetched with `PAGE_SIZE + 1` rows -> the page itself, plus the cursor for the next
 * page when the extra row came back.
 *
 * The cursor is the last row of the page as the repo returned it, before `withNames` can
 * drop a row for a missing account - so a dropped row never makes the next page repeat
 * or skip anything.
 */
function splitPage(rows: FollowListRow[]): { rows: FollowListRow[]; nextCursor: string | null } {
    if (rows.length <= PAGE_SIZE) {
        return {rows, nextCursor: null};
    }
    const page = rows.slice(0, PAGE_SIZE);
    return {rows: page, nextCursor: encodeCursor(page[page.length - 1])};
}

/**
 * The cursor is opaque to the client: base64url of `<followedAt>|<uid>`. base64url keeps it
 * inside the character set the raw-body filter lets through.
 */
function encodeCursor(row: FollowListRow): string {
    return Buffer.from(`${row.followedAt}|${row.uid}`, 'utf8').toString('base64url');
}

/**
 * null -> the first page. Anything that is not a cursor this service handed out is an
 * input error rather than a quiet restart at the first page, which a client would append
 * to its list a second time.
 */
function decodeCursor(cursor: string | null): Result<FollowCursor | null, ApiError> {
    if (cursor === null) {
        return ok(null);
    }
    const parts = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
    const [followedAt, uidText] = parts;
    const uid = Number(uidText);
    const valid = parts.length === 2
        && CURSOR_FOLLOWED_AT.test(followedAt)
        // Date.parse alone lets impossible dates such as Feb 30 roll over; Postgres would
        // reject them, so compare the round trip instead.
        && !Number.isNaN(Date.parse(followedAt))
        && new Date(followedAt).toISOString().slice(0, 19) === followedAt.slice(0, 19)
        && /^\d+$/.test(uidText)
        && Number.isSafeInteger(uid);
    if (!valid) {
        return err(new InputValidationError('Invalid paging cursor'));
    }
    return ok({followedAt, uid});
}

/**
 * The search cursor is opaque to the client: base64url of `<match>|<uid>|<nameKey>`. The
 * name comes last because it is the one part that may itself contain a `|`.
 */
function encodeSearchCursor(row: SearchRow): string {
    return Buffer.from(`${row.match}|${row.uid}|${row.nameKey}`, 'utf8').toString('base64url');
}

/** Same contract as `decodeCursor`: null -> the first page, anything else not handed out here is an input error. */
function decodeSearchCursor(cursor: string | null): Result<SearchCursor | null, ApiError> {
    if (cursor === null) {
        return ok(null);
    }
    const parts = /^([0-2])\|(\d+)\|([^\u0000]+)$/.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
    const uid = Number(parts?.[2]);
    if (!parts || !Number.isSafeInteger(uid)) {
        return err(new InputValidationError('Invalid paging cursor'));
    }
    const match: SearchMatch = Number(parts[1]);
    return ok({match, nameKey: parts[3], uid});
}
