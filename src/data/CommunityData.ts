/**
 * Community (follow system) data types.
 *
 * The repo layer speaks uids only - `user_follows` stores nothing else. The service turns
 * each uid into the display names the client contract uses.
 */

/**
 * One row of a follow list, straight out of the database.
 * All three relationship fields are relative to the *caller*, never to the profile
 * being viewed.
 */
export type FollowRow = {
    uid: number;
    /** distinct people bridging the caller and this uid */
    mutualFriends: number;
    /** the caller follows this uid */
    isFollowing: boolean;
    /** this uid follows the caller */
    isFollowMe: boolean;
};

/**
 * A row of a follow list: a `FollowRow` plus the paging key of its follow edge.
 */
export type FollowListRow = FollowRow & {
    /**
     * When the edge was created: ISO-8601, UTC, exactly six fractional digits. Exact to the
     * microsecond (a JS Date would round to the millisecond), so it can be fed back as a
     * keyset bound without skipping or repeating rows.
     */
    followedAt: string;
};

/**
 * Keyset position in a follow list - the last row a page ended on. The next page starts
 * strictly after it in the list order (`followedAt` DESC, then `uid` DESC).
 */
export type FollowCursor = {
    followedAt: string;
    uid: number;
};

/**
 * A `FollowRow` with the identity fields and avatar resolved - the shape the client receives
 * (snake_cased at the handler boundary).
 */
export type CommunityUser = FollowRow & {
    userName: string;
    guestName: string;
    /** dash-separated avatar string, same format as `PullAvatar`; null when never saved */
    avatar: string | null;
};

/** Payload of `/api/community/follow_data`. */
export type FollowData = {
    following: CommunityUser[];
    follower: CommunityUser[];
    followingTotal: number;
    followerTotal: number;
    hasMoreFollowing: boolean;
    hasMoreFollower: boolean;
    /** opaque cursor for the next following page; null when there is none */
    nextFollowingCursor: string | null;
    /** opaque cursor for the next follower page; null when there is none */
    nextFollowerCursor: string | null;
};

/**
 * How well a user's `user_name` matches a search keyword, case-insensitively. The number
 * is the sort order of the search: the lower, the earlier in the list.
 */
export enum SearchMatch {
    Exact = 0,
    StartsWith = 1,
    Contains = 2,
}

/**
 * A row of a name search: a `FollowRow` plus its paging key (see `FollowRepo.searchUsers`).
 */
export type SearchRow = FollowRow & {
    match: SearchMatch;
    /** the lower-cased `user_name` the row was matched and sorted on, as the database lower-cased it */
    nameKey: string;
};

/**
 * Keyset position in a search - the last row a page ended on. The next page starts
 * strictly after it in the search order (`match`, then `nameKey`, then `uid`).
 */
export type SearchCursor = {
    match: SearchMatch;
    nameKey: string;
    uid: number;
};

/** Payload of `/api/community/search`. */
export type SearchData = {
    users: CommunityUser[];
    /** how many users match the keyword in all, across every page - not the size of this page */
    total: number;
    hasMore: boolean;
    /** opaque cursor for the next page; null when there is none */
    nextCursor: string | null;
};

/** How many people a user follows and how many follow them - the totals of the two follow lists. */
export type FollowCounts = {
    following: number;
    follower: number;
};

/** Payload of `/api/community/friend_profile`. */
export type ProfileData = {
    userName: string;
    guestName: string;
    following: number;
    follower: number;
    mutualFriends: number;
    isFollowing: boolean;
    isFollowMe: boolean;
    /** dash-separated avatar string, same format as `PullAvatar`; null when never saved */
    avatar: string | null;
    /** the user's `MeditationRecord` personal-best count; 0 when they have none */
    session: number;
    overview: ProfileOverview;
    /** the display-only slice of the user's achievement; null when they have none */
    achievement: ProfileAchievement | null;
    /** a live `user_premium_v2` grant, or a `pending` / `active` `user_subscription` row - either one */
    haveBenefit: boolean;
    /** zen points earned on each of the last 7 UTC days, oldest first, today last */
    weeklyProgress: DailyZenPoint[];
};

/** Zen points a user earned on one UTC day - a row of `user_zenpoint_daily`. */
export type DailyZenPoint = {
    /** UTC calendar date, `YYYY-MM-DD` */
    date: string;
    /** whole number; 0 for a day with no row */
    zenPoint: number;
};

/**
 * The achievement a profile shows: only what the screen renders, not the full `user_achievement`
 * pull. Keys stay camelCase like that pull. `date` is the display string the client pushed, as stored.
 */
export type ProfileAchievement = {
    personalBests: {type: string; maxCount: number; date: string}[];
    rewards: {type: string; count: number; progress: number; date: string}[];
};

/** The stat row of a profile - the same four numbers the client shows on its own profile. */
export type ProfileOverview = {
    /** `user_streak.streak_count` of the meditation row, as stored */
    streak: number;
    zenPoint: number;
    starCore: number;
    /** total playtime in whole minutes */
    totalPlaytime: number;
};
