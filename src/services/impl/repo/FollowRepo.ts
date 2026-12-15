import ILogger from "../../ILogger";
import {IQueryExecutor} from "../../IDatabaseManager";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import {NEW_FOLLOWER_POST_TYPE} from "../../../data/CommunityPostData";
import {FollowCounts, FollowCursor, FollowListRow, FollowRow, SearchCursor, SearchRow} from "../../../data/CommunityData";

/**
 * `suggestUsers` looks for candidates behind at most this many of the caller's follows, and
 * this many of their followers - the newest of each.
 */
const SUGGEST_BRIDGE_LIMIT = 200;

/** ...and takes at most this many users from behind each of those, the newest edges first. */
const SUGGEST_USERS_PER_BRIDGE = 500;

/**
 * Raw shape of a row returned by `suggestUsers` / `suggestNewUsers` - before `toFollowRow`
 * coerces the pg driver's string/number ambiguity into `FollowRow`.
 */
type RawFollowRow = {
    uid: number | string;
    mutual_friends: number | string;
    is_following: boolean;
    is_follow_me: boolean;
};

/** Raw shape of a `getFollowing` / `getFollowers` row: `RawFollowRow` plus its paging key. */
type RawFollowListRow = RawFollowRow & {
    followed_at: string;
};

/** Raw shape of a `searchUsers` row: `RawFollowRow` plus its paging key. */
type RawSearchRow = RawFollowRow & {
    match_rank: number | string;
    name_key: string;
};

/**
 * Data access for the follow graph (`user_follows`), and for the suggestions a user has
 * dismissed from the discover tab (`user_dismissed_suggestions`), which the two suggest
 * queries filter out.
 *
 * `mutual_friends` has one definition, used by every method here: the number of
 * distinct people `z` that bridge the caller (`me`) and the row's user `u`, either
 * because both follow `z` (branch A) or because `z` follows both (branch B). The
 * `UNION` between the branches dedups `z`, so somebody matching both counts once.
 * The self-follow CHECK means `z` can never be `me` or `u`.
 *
 * It is always 0 when `u` is the caller, who does show up in somebody else's lists.
 * "Mutual friends with yourself" has no meaning; left to the query it would come out as
 * the size of the caller's whole network.
 *
 * The list queries compute it set-based for the whole page in a single statement -
 * never per row in a loop.
 *
 * The follow lists page by keyset, not by OFFSET: newest follow first, ties broken by
 * uid, and each page starts strictly after the `(created_at, uid)` of the previous page's
 * last row. A follow or unfollow between two page loads therefore never shifts a later
 * page, which with OFFSET would skip a row (after an unfollow) or repeat one (after a
 * follow).
 */
export default class FollowRepo {
    private readonly logger: ILogger;

    constructor(logger: ILogger) {
        this.logger = logger.clone('[FollowRepo]');
    }

    /**
     * Add a follow edge. Idempotent: following somebody already followed is a no-op.
     *
     * A new edge also writes the followee their private "new follower" post
     * (`user_community_post`, authored by the follower - see `NEW_FOLLOWER_POST_TYPE`), in the
     * same statement so the two cannot come apart. A post that was written lives out its
     * lifetime whatever happens to the edge afterwards. When the followee already follows the
     * follower back, the pair also becomes (or becomes again) friends in `user_community_friend`;
     * `friend_at` is only set the first time. None is written when:
     *  - the edge was already there;
     *  - the followee follows the follower right now - they know them, it is no news;
     *  - the followee was already written one about this follower, live or expired: a user
     *    is announced to another user once, ever.
     */
    async follow(executor: IQueryExecutor, followerId: number, followeeId: number): Promise<Result<boolean, ApiError>> {
        const sql = `WITH edge AS (INSERT INTO user_follows (follower_id, followee_id)
                         VALUES ($1, $2)
                         ON CONFLICT (follower_id, followee_id) DO NOTHING
                         RETURNING follower_id, followee_id),
                      friend AS (INSERT INTO user_community_friend (user_low, user_high)
                         SELECT LEAST(follower_id, followee_id), GREATEST(follower_id, followee_id)
                         FROM edge
                         WHERE EXISTS (SELECT 1
                                       FROM user_follows f
                                       WHERE f.follower_id = $2
                                         AND f.followee_id = $1)
                         ON CONFLICT (user_low, user_high)
                             DO UPDATE SET still_friend = TRUE, updated_at = NOW()
                             WHERE NOT user_community_friend.still_friend)
                     INSERT INTO user_community_post (uid, type, audience_uid)
                     SELECT follower_id, $3::varchar, followee_id
                     FROM edge
                     WHERE NOT EXISTS (SELECT 1
                                       FROM user_follows f
                                       WHERE f.follower_id = $2
                                         AND f.followee_id = $1)
                       AND NOT EXISTS (SELECT 1
                                       FROM user_community_post p
                                       WHERE p.audience_uid = $2
                                         AND p.uid = $1
                                         AND p.type = $3::varchar);`;
        const resR = await executor.query(sql, [followerId, followeeId, NEW_FOLLOWER_POST_TYPE]);
        if (resR.isErr()) {
            this.logger.error(`Failed to follow ${followeeId} as ${followerId}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(true);
    }

    /**
     * Remove a follow edge. Idempotent: unfollowing somebody not followed is a no-op.
     *
     * The "new follower" post `follow` wrote for the followee stays: it lives out its
     * lifetime whatever happens to the edge.
     */
    async unfollow(executor: IQueryExecutor, followerId: number, followeeId: number): Promise<Result<boolean, ApiError>> {
        // A removed edge also ends a friendship of the pair, if there is one: the row stays,
        // only `still_friend` flips.
        const sql = `WITH del AS (DELETE
                                  FROM user_follows
                                  WHERE follower_id = $1
                                    AND followee_id = $2
                                  RETURNING 1)
                     UPDATE user_community_friend
                     SET still_friend = FALSE,
                         updated_at   = NOW()
                     WHERE user_low = LEAST($1::bigint, $2::bigint)
                       AND user_high = GREATEST($1::bigint, $2::bigint)
                       AND still_friend
                       AND EXISTS (SELECT 1 FROM del);`;
        const resR = await executor.query(sql, [followerId, followeeId]);
        if (resR.isErr()) {
            this.logger.error(`Failed to unfollow ${followeeId} as ${followerId}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(true);
    }

    /**
     * Never suggest `dismissedId` to `userId` again (see `suggestUsers` / `suggestNewUsers`).
     * Idempotent: dismissing somebody already dismissed is a no-op.
     */
    async dismissSuggestion(executor: IQueryExecutor, userId: number, dismissedId: number): Promise<Result<boolean, ApiError>> {
        const sql = `INSERT INTO user_dismissed_suggestions (user_id, dismissed_id)
                     VALUES ($1, $2)
                     ON CONFLICT (user_id, dismissed_id) DO NOTHING;`;
        const resR = await executor.query(sql, [userId, dismissedId]);
        if (resR.isErr()) {
            this.logger.error(`Failed to dismiss suggestion ${dismissedId} for ${userId}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(true);
    }

    /**
     * One page of the people `targetUid` follows, newest follow first (ties by uid), with
     * the mutual count and both relationship flags relative to `meUid`.
     *
     * `after` is the position of the previous page's last row; null starts at the newest.
     */
    async getFollowing(executor: IQueryExecutor, targetUid: number, meUid: number, limit: number, after: FollowCursor | null): Promise<Result<FollowListRow[], ApiError>> {
        // The keyset bound is split as `created_at <= t AND (created_at < t OR uid < u)`
        // rather than a row comparison, so `created_at <= t` can start the scan of
        // idx_user_follows_follower_created at the cursor instead of at the newest row.
        const sql = `WITH me_out AS (SELECT followee_id AS z FROM user_follows WHERE follower_id = $2),
                          me_in AS (SELECT follower_id AS z FROM user_follows WHERE followee_id = $2),
                          page AS (SELECT followee_id AS uid, created_at
                                   FROM user_follows
                                   WHERE follower_id = $1
                                     AND ($4::timestamptz IS NULL
                                       OR (created_at <= $4::timestamptz
                                           AND (created_at < $4::timestamptz OR followee_id < $5::bigint)))
                                   ORDER BY created_at DESC, followee_id DESC
                                   LIMIT $3),
                          bridges AS (SELECT p.uid, f.followee_id AS z -- branch A
                                      FROM page p
                                               JOIN user_follows f ON f.follower_id = p.uid
                                               JOIN me_out m ON m.z = f.followee_id
                                      WHERE p.uid <> $2
                                      UNION
                                      SELECT p.uid, f.follower_id AS z -- branch B
                                      FROM page p
                                               JOIN user_follows f ON f.followee_id = p.uid
                                               JOIN me_in m ON m.z = f.follower_id
                                      WHERE p.uid <> $2)
                     SELECT p.uid,
                            to_char(p.created_at AT TIME ZONE 'UTC',
                                    'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS followed_at,
                            COUNT(b.z)                             AS mutual_friends,
                            EXISTS (SELECT 1
                                    FROM user_follows x
                                    WHERE x.follower_id = $2
                                      AND x.followee_id = p.uid)   AS is_following,
                            EXISTS (SELECT 1
                                    FROM user_follows x
                                    WHERE x.follower_id = p.uid
                                      AND x.followee_id = $2)      AS is_follow_me
                     FROM page p
                              LEFT JOIN bridges b ON b.uid = p.uid
                     GROUP BY p.uid, p.created_at
                     ORDER BY p.created_at DESC, p.uid DESC;`;
        return this.runPageQuery(executor, sql, targetUid, meUid, limit, after, 'getFollowing');
    }

    /**
     * One page of the people who follow `targetUid`, newest follow first (ties by uid),
     * with the mutual count and both relationship flags relative to `meUid`.
     *
     * `after` is the position of the previous page's last row; null starts at the newest.
     */
    async getFollowers(executor: IQueryExecutor, targetUid: number, meUid: number, limit: number, after: FollowCursor | null): Promise<Result<FollowListRow[], ApiError>> {
        // Same keyset split as getFollowing, over idx_user_follows_followee_created.
        const sql = `WITH me_out AS (SELECT followee_id AS z FROM user_follows WHERE follower_id = $2),
                          me_in AS (SELECT follower_id AS z FROM user_follows WHERE followee_id = $2),
                          page AS (SELECT follower_id AS uid, created_at
                                   FROM user_follows
                                   WHERE followee_id = $1
                                     AND ($4::timestamptz IS NULL
                                       OR (created_at <= $4::timestamptz
                                           AND (created_at < $4::timestamptz OR follower_id < $5::bigint)))
                                   ORDER BY created_at DESC, follower_id DESC
                                   LIMIT $3),
                          bridges AS (SELECT p.uid, f.followee_id AS z -- branch A
                                      FROM page p
                                               JOIN user_follows f ON f.follower_id = p.uid
                                               JOIN me_out m ON m.z = f.followee_id
                                      WHERE p.uid <> $2
                                      UNION
                                      SELECT p.uid, f.follower_id AS z -- branch B
                                      FROM page p
                                               JOIN user_follows f ON f.followee_id = p.uid
                                               JOIN me_in m ON m.z = f.follower_id
                                      WHERE p.uid <> $2)
                     SELECT p.uid,
                            to_char(p.created_at AT TIME ZONE 'UTC',
                                    'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS followed_at,
                            COUNT(b.z)                             AS mutual_friends,
                            EXISTS (SELECT 1
                                    FROM user_follows x
                                    WHERE x.follower_id = $2
                                      AND x.followee_id = p.uid)   AS is_following,
                            EXISTS (SELECT 1
                                    FROM user_follows x
                                    WHERE x.follower_id = p.uid
                                      AND x.followee_id = $2)      AS is_follow_me
                     FROM page p
                              LEFT JOIN bridges b ON b.uid = p.uid
                     GROUP BY p.uid, p.created_at
                     ORDER BY p.created_at DESC, p.uid DESC;`;
        return this.runPageQuery(executor, sql, targetUid, meUid, limit, after, 'getFollowers');
    }

    /** Both follow totals of `uid` in one round trip. */
    async countFollows(executor: IQueryExecutor, uid: number): Promise<Result<FollowCounts, ApiError>> {
        const sql = `SELECT (SELECT COUNT(*) FROM user_follows WHERE follower_id = $1) AS following,
                            (SELECT COUNT(*) FROM user_follows WHERE followee_id = $1) AS follower;`;
        const resR = await executor.query(sql, [uid]);
        if (resR.isErr()) {
            this.logger.error(`countFollows failed for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }
        const row = resR.value.rows[0];
        return ok({following: Number(row?.following ?? 0), follower: Number(row?.follower ?? 0)});
    }

    /**
     * How many friends (mutual follows) `uid` has. `allFriend` counts every pair that ever
     * was friends, `still_friend` or not; otherwise only the ones that are friends now.
     */
    async countFriends(executor: IQueryExecutor, uid: number, allFriend: boolean): Promise<Result<number, ApiError>> {
        const sql = `SELECT (SELECT COUNT(*) FROM user_community_friend WHERE user_low = $1 AND ($2::boolean OR still_friend))
                          + (SELECT COUNT(*) FROM user_community_friend WHERE user_high = $1 AND ($2::boolean OR still_friend)) AS count;`;
        const resR = await executor.query(sql, [uid, allFriend]);
        if (resR.isErr()) {
            this.logger.error(`countFriends failed for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(Number(resR.value.rows[0]?.count ?? 0));
    }

    async countFollowing(executor: IQueryExecutor, uid: number): Promise<Result<number, ApiError>> {
        return this.count(executor, `SELECT COUNT(*) AS count FROM user_follows WHERE follower_id = $1;`, uid, 'countFollowing');
    }

    async countFollowers(executor: IQueryExecutor, uid: number): Promise<Result<number, ApiError>> {
        return this.count(executor, `SELECT COUNT(*) AS count FROM user_follows WHERE followee_id = $1;`, uid, 'countFollowers');
    }

    /**
     * The mutual-friend count between `meUid` and a single other user - 0 when that user
     * is `meUid` (see the class doc).
     */
    async countMutualFriends(executor: IQueryExecutor, meUid: number, targetUid: number): Promise<Result<number, ApiError>> {
        if (meUid === targetUid) {
            return ok(0);
        }
        const sql = `SELECT COUNT(*) AS count
                     FROM (SELECT a.followee_id AS z -- A: we follow the same person
                           FROM user_follows a
                                    JOIN user_follows b ON a.followee_id = b.followee_id
                           WHERE a.follower_id = $1
                             AND b.follower_id = $2
                           UNION
                           SELECT a.follower_id AS z -- B: the same person follows us both
                           FROM user_follows a
                                    JOIN user_follows b ON a.follower_id = b.follower_id
                           WHERE a.followee_id = $1
                             AND b.followee_id = $2) t;`;
        const resR = await executor.query(sql, [meUid, targetUid]);
        if (resR.isErr()) {
            this.logger.error(`Failed to count mutual friends between ${meUid} and ${targetUid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(Number(resR.value.rows[0]?.count ?? 0));
    }

    /**
     * Everything a profile shows about `meUid` and `targetUid` in one round trip: the mutual
     * count (as `countMutualFriends`) and both follow flags (as `isFollowing`, each way). All
     * zero / false when the target is the caller (see the class doc).
     */
    async getRelationship(executor: IQueryExecutor, meUid: number, targetUid: number): Promise<Result<FollowRow, ApiError>> {
        if (meUid === targetUid) {
            return ok({uid: targetUid, mutualFriends: 0, isFollowing: false, isFollowMe: false});
        }
        const sql = `SELECT $2::bigint                              AS uid,
                            (SELECT COUNT(*)
                             FROM (SELECT a.followee_id AS z -- A: we follow the same person
                                   FROM user_follows a
                                            JOIN user_follows b ON a.followee_id = b.followee_id
                                   WHERE a.follower_id = $1
                                     AND b.follower_id = $2
                                   UNION
                                   SELECT a.follower_id AS z -- B: the same person follows us both
                                   FROM user_follows a
                                            JOIN user_follows b ON a.follower_id = b.follower_id
                                   WHERE a.followee_id = $1
                                     AND b.followee_id = $2) t) AS mutual_friends,
                            EXISTS (SELECT 1
                                    FROM user_follows x
                                    WHERE x.follower_id = $1
                                      AND x.followee_id = $2)   AS is_following,
                            EXISTS (SELECT 1
                                    FROM user_follows x
                                    WHERE x.follower_id = $2
                                      AND x.followee_id = $1)   AS is_follow_me;`;
        const resR = await executor.query(sql, [meUid, targetUid]);
        if (resR.isErr()) {
            this.logger.error(`getRelationship failed for me=${meUid} target=${targetUid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(this.toFollowRow(resR.value.rows[0] as RawFollowRow, 'getRelationship')
            ?? {uid: targetUid, mutualFriends: 0, isFollowing: false, isFollowMe: false});
    }

    /**
     * Is `followerId -> followeeId` an edge?
     */
    async isFollowing(executor: IQueryExecutor, followerId: number, followeeId: number): Promise<Result<boolean, ApiError>> {
        const sql = `SELECT EXISTS (SELECT 1
                                    FROM user_follows
                                    WHERE follower_id = $1
                                      AND followee_id = $2) AS found;`;
        const resR = await executor.query(sql, [followerId, followeeId]);
        if (resR.isErr()) {
            this.logger.error(`Failed to check follow edge ${followerId}->${followeeId}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(Boolean(resR.value.rows[0]?.found));
    }

    /**
     * Users `meUid` does not follow yet and has not dismissed, ranked by mutual friends.
     * Candidates are the far ends of the same two bridges the mutual count is built from,
     * so everybody returned has at least one connection to the caller.
     *
     * The search for candidates is bounded: only the caller's newest `SUGGEST_BRIDGE_LIMIT`
     * follows (and followers) are used as bridges, and only the newest
     * `SUGGEST_USERS_PER_BRIDGE` edges of each - following one account with a huge audience
     * must not turn this into a scan of that audience. The `limit` best candidates of that
     * bounded search then get their exact `mutual_friends`, the same number every other
     * method here returns for them. For a caller under both bounds nothing is cut off.
     *
     * Returns an empty list for a user with no edges at all - `suggestNewUsers` is the
     * fallback for that case.
     */
    async suggestUsers(executor: IQueryExecutor, meUid: number, limit: number): Promise<Result<FollowRow[], ApiError>> {
        const sql = `WITH me_out AS (SELECT followee_id AS z
                                     FROM user_follows
                                     WHERE follower_id = $1
                                     ORDER BY created_at DESC
                                     LIMIT $3),
                          me_in AS (SELECT follower_id AS z
                                    FROM user_follows
                                    WHERE followee_id = $1
                                    ORDER BY created_at DESC
                                    LIMIT $3),
                          cand AS (SELECT c.uid, m.z
                                   FROM me_out m
                                            CROSS JOIN LATERAL (SELECT f.follower_id AS uid
                                                                FROM user_follows f
                                                                WHERE f.followee_id = m.z
                                                                ORDER BY f.created_at DESC
                                                                LIMIT $4) c
                                   UNION
                                   SELECT c.uid, m.z
                                   FROM me_in m
                                            CROSS JOIN LATERAL (SELECT f.followee_id AS uid
                                                                FROM user_follows f
                                                                WHERE f.follower_id = m.z
                                                                ORDER BY f.created_at DESC
                                                                LIMIT $4) c),
                          top AS (SELECT cand.uid, COUNT(*) AS bridges
                                  FROM cand
                                  WHERE cand.uid <> $1
                                    AND NOT EXISTS (SELECT 1
                                                    FROM user_follows x
                                                    WHERE x.follower_id = $1
                                                      AND x.followee_id = cand.uid)
                                    AND NOT EXISTS (SELECT 1
                                                    FROM user_dismissed_suggestions d
                                                    WHERE d.user_id = $1
                                                      AND d.dismissed_id = cand.uid)
                                  GROUP BY cand.uid
                                  ORDER BY bridges DESC, cand.uid
                                  LIMIT $2),
                          mutual AS (SELECT t.uid, a.followee_id AS z -- branch A
                                     FROM top t
                                              JOIN user_follows b ON b.follower_id = t.uid
                                              JOIN user_follows a ON a.follower_id = $1
                                         AND a.followee_id = b.followee_id
                                     UNION
                                     SELECT t.uid, a.follower_id AS z -- branch B
                                     FROM top t
                                              JOIN user_follows b ON b.followee_id = t.uid
                                              JOIN user_follows a ON a.followee_id = $1
                                         AND a.follower_id = b.follower_id)
                     SELECT t.uid,
                            COUNT(m.z)                        AS mutual_friends,
                            FALSE                             AS is_following,
                            EXISTS (SELECT 1
                                    FROM user_follows x
                                    WHERE x.follower_id = t.uid
                                      AND x.followee_id = $1) AS is_follow_me
                     FROM top t
                              LEFT JOIN mutual m ON m.uid = t.uid
                     GROUP BY t.uid
                     ORDER BY mutual_friends DESC, t.uid;`;
        const resR = await executor.query(sql, [meUid, limit, SUGGEST_BRIDGE_LIMIT, SUGGEST_USERS_PER_BRIDGE]);
        if (resR.isErr()) {
            this.logger.error(`Failed to suggest users for uid=${meUid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(this.toFollowRows(resR.value.rows as RawFollowRow[], 'suggestUsers'));
    }

    /**
     * Fallback for the discover tab: the newest accounts the caller does not follow and
     * has not dismissed, so a brand-new user with no edges still sees somebody. `mutual_friends` is 0 by
     * construction - these users have no bridge to the caller.
     *
     * "Newest" is `uid DESC`, not `created_at DESC`: `uid` is a BIGSERIAL, so it grows with
     * account creation, and ordering by it walks the primary key backwards instead of
     * scanning and sorting all of `user_data` (which has no `created_at` index).
     *
     * `excludeUids` keeps the fallback from repeating anybody already suggested.
     */
    async suggestNewUsers(executor: IQueryExecutor, meUid: number, limit: number, excludeUids: number[]): Promise<Result<FollowRow[], ApiError>> {
        const sql = `SELECT u.uid,
                            0                                 AS mutual_friends,
                            FALSE                             AS is_following,
                            EXISTS (SELECT 1
                                    FROM user_follows x
                                    WHERE x.follower_id = u.uid
                                      AND x.followee_id = $1) AS is_follow_me
                     FROM user_data u
                     WHERE u.uid <> $1
                       AND NOT (u.uid = ANY ($3::bigint[]))
                       AND NOT EXISTS (SELECT 1
                                       FROM user_follows x
                                       WHERE x.follower_id = $1
                                         AND x.followee_id = u.uid)
                       AND NOT EXISTS (SELECT 1
                                       FROM user_dismissed_suggestions d
                                       WHERE d.user_id = $1
                                         AND d.dismissed_id = u.uid)
                     ORDER BY u.uid DESC
                     LIMIT $2;`;
        const resR = await executor.query(sql, [meUid, limit, excludeUids]);
        if (resR.isErr()) {
            this.logger.error(`Failed to load newest users for uid=${meUid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(this.toFollowRows(resR.value.rows as RawFollowRow[], 'suggestNewUsers'));
    }

    /**
     * One page of the users whose `user_name` contains `keyword`, ignoring case, with the
     * mutual count and both relationship flags relative to `meUid`. The caller is never in
     * the result; people they already follow or have dismissed are - a search is not a
     * suggestion.
     *
     * Order: exact matches, then names starting with the keyword, then names containing it
     * (`SearchMatch`); inside each group by lower-cased name, ties broken by uid. Paged by
     * keyset on those three, so a later page never repeats a row of an earlier one.
     *
     * The keyword is lower-cased here, by the same `lower()` as the column, rather than by
     * the caller: JS and the database do not agree on every character. The match is a `LIKE`
     * over `containsPattern(keyword)`, which escapes `%`, `_` and `\` - in a keyword they are
     * ordinary characters.
     *
     * `after` is the position of the previous page's last row; null starts at the top.
     */
    async searchUsers(executor: IQueryExecutor, meUid: number, keyword: string, limit: number, after: SearchCursor | null): Promise<Result<SearchRow[], ApiError>> {
        // `lower(user_name) LIKE '%...%'` is the one form of a "contains" match an index can
        // serve: idx_user_data_user_name_trgm (pg_trgm, sql/community.sql), for a keyword of 3
        // characters or more. Without that index, or under 3 characters, `matched` scans
        // `user_data` - same result, only slower.
        const sql = `WITH me_out AS (SELECT followee_id AS z FROM user_follows WHERE follower_id = $1),
                          me_in AS (SELECT follower_id AS z FROM user_follows WHERE followee_id = $1),
                          matched AS (SELECT u.uid,
                                             lower(u.user_name) AS name_key,
                                             CASE
                                                 WHEN lower(u.user_name) = lower($2::text) THEN 0
                                                 WHEN strpos(lower(u.user_name), lower($2::text)) = 1 THEN 1
                                                 ELSE 2
                                                 END            AS match_rank
                                      FROM user_data u
                                      WHERE u.uid <> $1
                                        AND lower(u.user_name) LIKE lower($7::text)),
                          page AS (SELECT uid, name_key, match_rank
                                   FROM matched
                                   WHERE $4::int IS NULL
                                      OR (match_rank, name_key, uid) > ($4::int, $5::text, $6::bigint)
                                   ORDER BY match_rank, name_key, uid
                                   LIMIT $3),
                          bridges AS (SELECT p.uid, f.followee_id AS z -- branch A
                                      FROM page p
                                               JOIN user_follows f ON f.follower_id = p.uid
                                               JOIN me_out m ON m.z = f.followee_id
                                      UNION
                                      SELECT p.uid, f.follower_id AS z -- branch B
                                      FROM page p
                                               JOIN user_follows f ON f.followee_id = p.uid
                                               JOIN me_in m ON m.z = f.follower_id)
                     SELECT p.uid,
                            p.match_rank,
                            p.name_key,
                            COUNT(b.z)                           AS mutual_friends,
                            EXISTS (SELECT 1
                                    FROM user_follows x
                                    WHERE x.follower_id = $1
                                      AND x.followee_id = p.uid) AS is_following,
                            EXISTS (SELECT 1
                                    FROM user_follows x
                                    WHERE x.follower_id = p.uid
                                      AND x.followee_id = $1)    AS is_follow_me
                     FROM page p
                              LEFT JOIN bridges b ON b.uid = p.uid
                     GROUP BY p.uid, p.match_rank, p.name_key
                     ORDER BY p.match_rank, p.name_key, p.uid;`;
        const resR = await executor.query(sql, [
            meUid, keyword, limit, after?.match ?? null, after?.nameKey ?? null, after?.uid ?? null, containsPattern(keyword),
        ]);
        if (resR.isErr()) {
            this.logger.error(`searchUsers failed for me=${meUid}: ${resR.error.message}`);
            return err(resR.error);
        }
        const rows: SearchRow[] = [];
        for (const row of resR.value.rows as RawSearchRow[]) {
            const followRow = this.toFollowRow(row, 'searchUsers');
            if (followRow) {
                rows.push({...followRow, match: Number(row.match_rank), nameKey: row.name_key});
            }
        }
        return ok(rows);
    }

    /**
     * How many users' `user_name` contains `keyword`: the same match as `searchUsers`, over
     * every user. Nobody is left out, so the number is the same whoever searches - the caller
     * takes themselves off it with `isSearchMatch`.
     */
    async countSearchUsers(executor: IQueryExecutor, keyword: string): Promise<Result<number, ApiError>> {
        const sql = `SELECT COUNT(*) AS count
                     FROM user_data u
                     WHERE lower(u.user_name) LIKE lower($1::text);`;
        const resR = await executor.query(sql, [containsPattern(keyword)]);
        if (resR.isErr()) {
            this.logger.error(`countSearchUsers failed: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(Number(resR.value.rows[0]?.count ?? 0));
    }

    /**
     * Does `uid`'s own `user_name` contain `keyword`, by the same match as `searchUsers`? A
     * primary-key lookup. False when there is no such user.
     */
    async isSearchMatch(executor: IQueryExecutor, uid: number, keyword: string): Promise<Result<boolean, ApiError>> {
        const sql = `SELECT strpos(lower(u.user_name), lower($2::text)) > 0 AS found
                     FROM user_data u
                     WHERE u.uid = $1;`;
        const resR = await executor.query(sql, [uid, keyword]);
        if (resR.isErr()) {
            this.logger.error(`isSearchMatch failed for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(Boolean(resR.value.rows[0]?.found));
    }

    /**
     * Shared tail of `getFollowing` / `getFollowers`: run the (already fully-built) page
     * query and map its rows. Each caller passes its own complete, literal SQL string -
     * `page` is never assembled from a runtime fragment, so it stays statically analyzable.
     *
     * `$1` target, `$2` me, `$3` limit, `$4` / `$5` the cursor's followedAt / uid (both
     * null for the first page).
     */
    private async runPageQuery(executor: IQueryExecutor, sql: string, targetUid: number, meUid: number, limit: number, after: FollowCursor | null, tag: string): Promise<Result<FollowListRow[], ApiError>> {
        const resR = await executor.query(sql, [targetUid, meUid, limit, after?.followedAt ?? null, after?.uid ?? null]);
        if (resR.isErr()) {
            this.logger.error(`${tag} failed for target=${targetUid} me=${meUid}: ${resR.error.message}`);
            return err(resR.error);
        }
        const rows: FollowListRow[] = [];
        for (const row of resR.value.rows as RawFollowListRow[]) {
            const followRow = this.toFollowRow(row, tag);
            if (followRow) {
                rows.push({...followRow, followedAt: row.followed_at});
            }
        }
        return ok(rows);
    }

    private async count(executor: IQueryExecutor, sql: string, uid: number, tag: string): Promise<Result<number, ApiError>> {
        const resR = await executor.query(sql, [uid]);
        if (resR.isErr()) {
            this.logger.error(`${tag} failed for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(Number(resR.value.rows[0]?.count ?? 0));
    }

    private toFollowRows(rows: RawFollowRow[], tag: string): FollowRow[] {
        const result: FollowRow[] = [];
        for (const row of rows) {
            const followRow = this.toFollowRow(row, tag);
            if (followRow) {
                result.push(followRow);
            }
        }
        return result;
    }

    /** One raw row -> `FollowRow`, or null (logged) when its uid is unusable. */
    private toFollowRow(row: RawFollowRow, tag: string): FollowRow | null {
        const uid = Number(row.uid);
        if (Number.isNaN(uid)) {
            this.logger.error(`${tag}: invalid uid in user_follows row: ${JSON.stringify(row)}`);
            return null;
        }
        return {
            uid,
            mutualFriends: Number(row.mutual_friends ?? 0),
            isFollowing: Boolean(row.is_following),
            isFollowMe: Boolean(row.is_follow_me),
        };
    }
}

/**
 * The `LIKE` pattern for "contains `keyword`": the keyword between two `%`, its own `%`, `_`
 * and `\` escaped (backslash is LIKE's default escape character) so they only match themselves.
 */
function containsPattern(keyword: string): string {
    return `%${keyword.replace(/[\\%_]/g, '\\$&')}%`;
}
