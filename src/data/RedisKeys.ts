/**
 * Centralized Redis key definitions
 *
 * This file contains all Redis key patterns used throughout the application
 * to prevent key conflicts and ensure consistent naming conventions.
 */

export class RedisKeys {
    static readonly RATE_LIMIT = {
        REGISTRATION: 'rate_limit:register',
    } as const;

    static readonly RANKING = {
        USER_RANKING: 'SV_SPIRO:RANKING:USER_RANKING',
        LEADERBOARD: 'SV_SPIRO:RANKING:LEADERBOARD',
        USER_RANKING_LIFETIME: 'SV_SPIRO:RANKING:USER_RANKING_LIFETIME',
        LEADERBOARD_LIFETIME: 'SV_SPIRO:RANKING:LEADERBOARD_LIFETIME',
        // Snapshot của 1 mùa đã kết thúc, key thực tế = prefix + season number
        USER_RANKING_SEASON: 'SV_SPIRO:RANKING:USER_RANKING_SEASON:',
        LEADERBOARD_SEASON: 'SV_SPIRO:RANKING:LEADERBOARD_SEASON:',
    } as const;

    /**
     * uid -> UserData identity lookup (see UserDataService).
     *
     * - IDENTITY -> hash, field = uid, value = JSON `{uid, userName, guestName}`
     *               (per-field TTL, refreshed on every write). Kept in sync on
     *               rename, so a cache hit is never a stale user_name.
     */
    static readonly USER_DATA = {
        IDENTITY: 'SV_SPIRO:USER_DATA:IDENTITY',
    } as const;

    /**
     * uid -> the user's full Achievement, read by the community profile only (see AchievementCache).
     *
     * - COMMUNITY -> hash, field = uid, value = JSON of `getAchievement`'s result (`"null"` when the
     *                user has none). Per-field TTL, rewritten from the database after every
     *                push_achievement. The user's own `user_achievement` pull never reads it.
     */
    static readonly ACHIEVEMENT = {
        COMMUNITY: 'SV_SPIRO:ACHIEVEMENT:COMMUNITY',
    } as const;

    /**
     * uid -> data read by the community profile only.
     *
     * - OVERVIEW -> hash, field = uid, value = JSON `ProfileOverview` `{streak, zenPoint, starCore,
     *               totalPlaytime}`. Per-field TTL, dropped after every write to the meditation
     *               streak, the balances or the playtime. The user's own pulls never read it.
     * - HAVE_BENEFIT -> hash, field = uid, value = "1" / "0" - the profile's `have_benefit` (see
     *               UserBenefitCache). Per-field TTL (1h, shorter when it rests on a dated premium
     *               grant), dropped after every server write to `user_premium_v2` or
     *               `user_subscription`. `is_premium_v2` / `subscription_status` never read it.
     * - FOLLOW_COUNT -> hash, field = uid, value = JSON `FollowCounts` `{following, follower}` (see
     *               FollowCountCache). Per-field TTL (1h), dropped for both users after every
     *               follow / unfollow.
     * - SEARCH_TOTAL -> hash, field = search keyword, value = how many users' `user_name` contains
     *               it (see SearchTotalCache). Per-field TTL (5 min); the whole key is deleted
     *               after every registration and rename, the two writes that change a `user_name`.
     * - ZENPOINT_DAILY -> hash, field = uid, value = JSON `DailyZenPoint[]` - the user's recent
     *               `user_zenpoint_daily` rows (see ZenPointDailyCache). Per-field TTL (1 day),
     *               dropped after every balance push.
     * - SUGGESTION -> hash, field = uid, value = JSON `FollowRow[]` - that user's `find_friend`
     *               list, uids only (see SuggestionCache). Per-field TTL (5 min), dropped for both
     *               users after every follow / unfollow and for the caller after a dismissal.
     */
    static readonly COMMUNITY = {
        OVERVIEW: 'SV_SPIRO:COMMUNITY:OVERVIEW',
        HAVE_BENEFIT: 'SV_SPIRO:COMMUNITY:HAVE_BENEFIT',
        FOLLOW_COUNT: 'SV_SPIRO:COMMUNITY:FOLLOW_COUNT',
        SEARCH_TOTAL: 'SV_SPIRO:COMMUNITY:SEARCH_TOTAL',
        ZENPOINT_DAILY: 'SV_SPIRO:COMMUNITY:ZENPOINT_DAILY',
        SUGGESTION: 'SV_SPIRO:COMMUNITY:SUGGESTION',
    } as const;

    /**
     * What the client polls of the community feed (see CommunityPostCache). Plain string keys,
     * the actual key = prefix + `:` + the ids below.
     *
     * - USER_FEED_VERSION_PREFIX  -> `:${uid}`, changes when that user publishes, when a follow
     *                                edge of theirs changes and when a private post is written
     *                                for them.
     * - PUBLIC_VERSION            -> no suffix, changes on every public post anybody publishes.
     * - PUBLIC_LIST               -> no suffix, JSON `{stamp, readAtMs, entries}`: the newest
     *                                live public posts as `[postId, uid, createdAtMs]`, shared
     *                                by every reader - what a new feed list takes its
     *                                "everything else" group from. A hit only while `stamp` is
     *                                still PUBLIC_VERSION. TTL 1 hour.
     * - FEED_LIST_PREFIX          -> `:${uid}`, JSON array of `[postId, uid, group,
     *                                createdAtMs]`: which posts that user's feed holds, in
     *                                order - no counts. Written only when its posts change.
     *                                TTL 1 day.
     * - FEED_META_PREFIX          -> `:${uid}`, JSON `{stamp, publicStamp, storedAtMs,
     *                                readAtMs, entriesStoredAtMs}`: when the list above was
     *                                last checked against the database, and under which
     *                                versions. New posts are looked for when it is 30 s old and
     *                                `publicStamp` is no longer PUBLIC_VERSION, when `stamp` is
     *                                no longer the user's version, or when it is 5 min old.
     *                                TTL 1 day.
     * - PREVIEW_PREFIX            -> `:${postId}`, JSON `PostPreviewRow`: the first likers and
     *                                commenters of that post, shared by every reader. Deleted
     *                                on every like and comment on the post. TTL 30 s.
     * - COMMENT_VERSION_PREFIX    -> `:${postId}`, changes on every comment on that post.
     * - COMMENT_PAGE_PREFIX       -> `:${postId}:${cursor}`, JSON `{stamp, page}`: one page of
     *                                that post's comments, shared by every reader. TTL 5 min,
     *                                shorter when the post expires sooner.
     *
     * Versions are random tokens with a 1 day TTL; a missing one reads as "0".
     */
    static readonly COMMUNITY_POST = {
        USER_FEED_VERSION_PREFIX: 'SV_SPIRO:COMMUNITY_POST:USER_FEED_VERSION',
        PUBLIC_VERSION: 'SV_SPIRO:COMMUNITY_POST:PUBLIC_VERSION',
        PUBLIC_LIST: 'SV_SPIRO:COMMUNITY_POST:PUBLIC_LIST',
        FEED_LIST_PREFIX: 'SV_SPIRO:COMMUNITY_POST:FEED_LIST',
        FEED_META_PREFIX: 'SV_SPIRO:COMMUNITY_POST:FEED_META',
        PREVIEW_PREFIX: 'SV_SPIRO:COMMUNITY_POST:PREVIEW',
        COMMENT_VERSION_PREFIX: 'SV_SPIRO:COMMUNITY_POST:COMMENT_VERSION',
        COMMENT_PAGE_PREFIX: 'SV_SPIRO:COMMUNITY_POST:COMMENT_PAGE',
    } as const;

    static readonly SESSIONS = {
        CLIENT_SESSION: 'SV_SPIRO:SESSION:CLIENT_SESSION',
        AVATAR: 'SV_SPIRO:AVATAR',
    } as const;

    /**
     * Online presence tracking.
     *
     * - USERS        -> hash, field = uid, value = JSON string holding the last known presence
     *                    record (per-field TTL 1 day, refreshed on every write)
     * - ONLINE_INDEX -> sorted set of uid, scored by lastSeenAt (epoch ms)
     */
    static readonly PRESENCE = {
        USERS: 'SV_SPIRO:PRESENCE:USERS',
        ONLINE_INDEX: 'SV_SPIRO:PRESENCE:ONLINE',
    } as const;
}

export default RedisKeys;