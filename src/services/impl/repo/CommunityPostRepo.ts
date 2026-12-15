import ILogger from "../../ILogger";
import {IQueryExecutor} from "../../IDatabaseManager";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import {AddCommentRow, CommentRow, FeedEntries, LikeResult, PostPreviewRow, PostRow, PublicEntries} from "../../../data/CommunityPostData";

/** How long a post is shown after it was created. Past that it is gone for every query here. */
export const POST_LIFETIME_DAYS = 4;

/** How many posts of a user I just followed are served at the top of my feed, per follow. */
export const JUST_FOLLOWED_POST_SLOTS = 2;

/**
 * Data access for the community feed: `user_community_post`, `user_post_like`,
 * `user_post_comment` and `user_post_priority_shown`.
 *
 * A post is "live" for `POST_LIFETIME_DAYS` after `created_at`. Every method treats a post
 * past that as if it did not exist - it is not listed, and cannot be liked or commented on.
 *
 * `like_count` / `comment_count` on the post are maintained by the same statement that
 * writes the like or the comment, so they can never drift from the detail tables.
 *
 * A "friend" is a mutual follow: the caller follows them and they follow the caller.
 *
 * A post with an `audience_uid` is private: it is only in the feed of that user, and nobody
 * can like it, comment on it or read its comments - for those queries it does not exist.
 * `FollowRepo.follow` writes one for the followed user - once per follower, and only when
 * they do not follow that follower at the time; nothing takes it back before its lifetime is over.
 *
 * `post_id` and `comment_id` are BIGSERIALs, so they grow with creation time: "newest
 * first" is `ORDER BY id DESC`, which also makes the id the whole paging key.
 */
export default class CommunityPostRepo {
    private readonly logger: ILogger;

    constructor(logger: ILogger) {
        this.logger = logger.clone('[CommunityPostRepo]');
    }

    /**
     * Save a new post of `uid`.
     */
    async createPost(executor: IQueryExecutor, uid: number, type: string, data: string): Promise<Result<PostRow, ApiError>> {
        const sql = `INSERT INTO user_community_post (uid, type, data)
                     VALUES ($1, $2, $3)
                     RETURNING post_id, uid, type, data, like_count, comment_count, created_at, audience_uid;`;
        const resR = await executor.query(sql, [uid, type, data]);
        if (resR.isErr()) {
            this.logger.error(`Failed to create a '${type}' post for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(toPostRow(resR.value.rows[0]));
    }

    /**
     * The feed of `meUid` as entries - which posts, and in which `FeedGroup` each stands right
     * now: every live public post, the caller's own included, and the private posts written
     * for the caller. Nothing of what a post shows is read here - see `getPosts`.
     *
     * Groups:
     *  0. posts of users the caller follows who still have priority slots - each follow gives
     *     the followed user `JUST_FOLLOWED_POST_SLOTS` slots, taken by their newest live posts.
     *     A slot is used up once its post was recorded with `markPriorityShown`, so the user
     *     falls out of this group after that many posts. A private post never takes a slot;
     *  1. the caller's posts, and the private posts written for the caller;
     *  2. posts of the caller's friends (mutual follows);
     *  3. everything else.
     * Ordered by group, newest first inside a group.
     *
     * With no `sinceMs` this ranks every live post there is: what a new feed list is built
     * from is `getPersonalFeedEntries` and `getPublicEntries` instead, which give the same
     * entries.
     *
     * @param limit   at most this many entries, the first ones in that order
     * @param sinceMs only posts created after this moment (epoch ms); null for every live post
     */
    async getFeedEntries(executor: IQueryExecutor, meUid: number, limit: number, sinceMs: number | null): Promise<Result<FeedEntries, ApiError>> {
        const liveSql = `SELECT p.post_id, p.uid, p.audience_uid, p.created_at
                         FROM user_community_post p
                         WHERE p.created_at > NOW() - make_interval(days => $3::int)
                           AND (p.audience_uid IS NULL OR p.audience_uid = $1)
                           AND ($5::bigint IS NULL OR p.created_at > to_timestamp($5::bigint / 1000.0))`;
        const resR = await executor.query(feedEntriesSql(liveSql), [meUid, limit, POST_LIFETIME_DAYS, JUST_FOLLOWED_POST_SLOTS, sinceMs]);
        if (resR.isErr()) {
            this.logger.error(`getFeedEntries failed for me=${meUid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(toFeedEntries(resR.value.rows));
    }

    /**
     * The part of the feed of `meUid` that depends on who reads it, as `getFeedEntries` lists
     * it: the live posts of the caller and of the users the caller follows, and the private
     * posts written for the caller - each in its group, which is `FeedGroup.Other` for the
     * post of a followed user that is neither a friend's nor in a priority slot. Every other
     * live post is a public post of `FeedGroup.Other`, the same for every reader: see
     * `getPublicEntries`.
     *
     * Reads only the posts of those authors, never every live post.
     *
     * @param limit at most this many entries, the first ones in feed order
     */
    async getPersonalFeedEntries(executor: IQueryExecutor, meUid: number, limit: number): Promise<Result<FeedEntries, ApiError>> {
        // UNION, not UNION ALL: a private post for the caller of somebody the caller follows
        // is in both halves.
        const liveSql = `SELECT p.post_id, p.uid, p.audience_uid, p.created_at
                         FROM (SELECT $1::bigint AS uid
                               UNION
                               SELECT f.followee_id
                               FROM user_follows f
                               WHERE f.follower_id = $1) a
                                  JOIN user_community_post p ON p.uid = a.uid
                         WHERE p.created_at > NOW() - make_interval(days => $3::int)
                           AND (p.audience_uid IS NULL OR p.audience_uid = $1)
                         UNION
                         SELECT p.post_id, p.uid, p.audience_uid, p.created_at
                         FROM user_community_post p
                         WHERE p.audience_uid = $1
                           AND p.created_at > NOW() - make_interval(days => $3::int)`;
        const resR = await executor.query(feedEntriesSql(liveSql), [meUid, limit, POST_LIFETIME_DAYS, JUST_FOLLOWED_POST_SLOTS]);
        if (resR.isErr()) {
            this.logger.error(`getPersonalFeedEntries failed for me=${meUid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(toFeedEntries(resR.value.rows));
    }

    /**
     * The newest live public posts, whoever wrote them - newest first. They are the same for
     * every reader, who ranks one in `FeedGroup.Other` unless `getPersonalFeedEntries` lists it.
     *
     * @param limit at most this many posts, the newest ones
     */
    async getPublicEntries(executor: IQueryExecutor, limit: number): Promise<Result<PublicEntries, ApiError>> {
        // Cut by `created_at`, which the lifetime is a range of, so the index on it gives the
        // newest posts without reading the others. `clock` as in `feedEntriesSql`.
        const sql = `WITH newest AS (SELECT p.post_id,
                                            p.uid,
                                            FLOOR(EXTRACT(EPOCH FROM p.created_at) * 1000)::bigint AS created_at_ms
                                     FROM user_community_post p
                                     WHERE p.created_at > NOW() - make_interval(days => $2::int)
                                       AND p.audience_uid IS NULL
                                     ORDER BY p.created_at DESC, p.post_id DESC
                                     LIMIT $1),
                          clock AS (SELECT FLOOR(EXTRACT(EPOCH FROM NOW()) * 1000)::bigint AS now_ms)
                     SELECT c.now_ms, n.post_id, n.uid, n.created_at_ms
                     FROM clock c
                              LEFT JOIN newest n ON TRUE
                     ORDER BY n.post_id DESC;`;
        const resR = await executor.query(sql, [limit, POST_LIFETIME_DAYS]);
        if (resR.isErr()) {
            this.logger.error(`getPublicEntries failed: ${resR.error.message}`);
            return err(resR.error);
        }
        const rows = resR.value.rows;
        return ok({
            nowMs: Number(rows[0]?.now_ms ?? Date.now()),
            entries: rows
                .filter(row => row.post_id !== null && row.post_id !== undefined)
                .map(row => ({
                    postId: Number(row.post_id),
                    uid: Number(row.uid),
                    createdAtMs: Number(row.created_at_ms),
                })),
        });
    }

    /**
     * `postIds` as the caller sees them right now: the post, its like and comment counts, and
     * the caller's relationship to it and to its author. A post that is past its lifetime, is
     * gone, or is private to somebody else is not in the answer. In no particular order.
     */
    async getPosts(executor: IQueryExecutor, meUid: number, postIds: number[]): Promise<Result<PostRow[], ApiError>> {
        if (postIds.length === 0) {
            return ok([]);
        }
        const sql = `SELECT p.post_id,
                            p.uid,
                            p.type,
                            p.data,
                            p.like_count,
                            p.comment_count,
                            p.created_at,
                            p.audience_uid,
                            EXISTS (SELECT 1
                                    FROM user_post_like x
                                    WHERE x.post_id = p.post_id
                                      AND x.uid = $1)         AS is_liked,
                            EXISTS (SELECT 1
                                    FROM user_follows f
                                    WHERE f.follower_id = $1
                                      AND f.followee_id = p.uid) AS is_following,
                            EXISTS (SELECT 1
                                    FROM user_follows f
                                    WHERE f.follower_id = p.uid
                                      AND f.followee_id = $1) AS is_follow_me
                     FROM user_community_post p
                     WHERE p.post_id = ANY ($2::bigint[])
                       AND p.created_at > NOW() - make_interval(days => $3::int)
                       AND (p.audience_uid IS NULL OR p.audience_uid = $1);`;
        const resR = await executor.query(sql, [meUid, postIds, POST_LIFETIME_DAYS]);
        if (resR.isErr()) {
            this.logger.error(`Failed to load ${postIds.length} posts for me=${meUid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(resR.value.rows.map(toPostRow));
    }

    /**
     * Record that `posts` were put in the feed of `meUid` in `FeedGroup.JustFollowed`, which
     * uses up one priority slot of each post's author. Marking a post twice changes nothing.
     */
    async markPriorityShown(executor: IQueryExecutor, meUid: number, posts: Pick<PostRow, 'postId' | 'uid'>[]): Promise<Result<void, ApiError>> {
        if (posts.length === 0) {
            return ok(undefined);
        }
        const sql = `INSERT INTO user_post_priority_shown (uid, post_id, author_id)
                     SELECT $1::bigint, t.post_id, t.author_id
                     FROM UNNEST($2::bigint[], $3::bigint[]) AS t (post_id, author_id)
                     ON CONFLICT (uid, post_id) DO NOTHING;`;
        const resR = await executor.query(sql, [meUid, posts.map(post => post.postId), posts.map(post => post.uid)]);
        if (resR.isErr()) {
            this.logger.error(`Failed to mark ${posts.length} priority posts as shown for me=${meUid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(undefined);
    }

    /**
     * Like a live public post. Idempotent: liking a post already liked changes nothing.
     * @returns the post's likes afterwards, or null when there is no such live post
     */
    async like(executor: IQueryExecutor, postId: number, uid: number): Promise<Result<LikeResult | null, ApiError>> {
        // A genuinely new like (the `ins` row) also records the like in user_post_like_ever for the
        // "likes" achievement, in the same statement so the two cannot come apart. The row is kept
        // forever: a first like inserts it, a like taken back and given again only flips
        // `still_liked` back to TRUE - never a second row - so the achievement count can't be
        // pumped by a like/unlike loop. `liked_at` is set once and never changes.
        const sql = `WITH target AS (SELECT post_id, uid AS author
                                     FROM user_community_post
                                     WHERE post_id = $1
                                       AND audience_uid IS NULL
                                       AND created_at > NOW() - make_interval(days => $3::int)),
                          ins AS (INSERT INTO user_post_like (post_id, uid)
                              SELECT post_id, $2::bigint FROM target
                              ON CONFLICT (post_id, uid) DO NOTHING
                              RETURNING post_id),
                          ever AS (INSERT INTO user_post_like_ever (post_id, liker_uid, author_uid)
                              SELECT i.post_id, $2::bigint, t.author
                              FROM ins i JOIN target t ON t.post_id = i.post_id
                              ON CONFLICT (post_id, liker_uid)
                                  DO UPDATE SET still_liked = TRUE, updated_at = NOW()
                                  WHERE NOT user_post_like_ever.still_liked)
                     UPDATE user_community_post p
                     SET like_count = p.like_count + (SELECT COUNT(*) FROM ins)::int
                     FROM target t
                     WHERE p.post_id = t.post_id
                     RETURNING p.like_count;`;
        return this.runLikeQuery(executor, sql, postId, uid, true);
    }

    /**
     * Take back a like on a live public post. Idempotent: unliking a post not liked changes nothing.
     * @returns the post's likes afterwards, or null when there is no such live post
     */
    async unlike(executor: IQueryExecutor, postId: number, uid: number): Promise<Result<LikeResult | null, ApiError>> {
        // A removed like also flips user_post_like_ever.still_liked to FALSE for the pair, if the
        // row is there: the row stays (so the "likes" achievement never drops), only the flag moves.
        const sql = `WITH target AS (SELECT post_id
                                     FROM user_community_post
                                     WHERE post_id = $1
                                       AND audience_uid IS NULL
                                       AND created_at > NOW() - make_interval(days => $3::int)),
                          del AS (DELETE FROM user_post_like l
                              USING target t
                              WHERE l.post_id = t.post_id
                                  AND l.uid = $2::bigint
                              RETURNING l.post_id),
                          ever AS (UPDATE user_post_like_ever e
                              SET still_liked = FALSE, updated_at = NOW()
                              FROM del d
                              WHERE e.post_id = d.post_id
                                  AND e.liker_uid = $2::bigint
                                  AND e.still_liked)
                     UPDATE user_community_post p
                     SET like_count = GREATEST(p.like_count - (SELECT COUNT(*) FROM del)::int, 0)
                     FROM target t
                     WHERE p.post_id = t.post_id
                     RETURNING p.like_count;`;
        return this.runLikeQuery(executor, sql, postId, uid, false);
    }

    /**
     * How many likes all of `uid`'s posts ever got. `allLike` counts every like their posts ever
     * received, taken back or not; false counts only the likes that still stand. Like
     * `FollowRepo.countFriends`, the all-count only grows - a like/unlike loop by the same user is
     * one row - so the client can use it for an achievement that must never go down.
     */
    async countPostLikes(executor: IQueryExecutor, uid: number, allLike: boolean): Promise<Result<number, ApiError>> {
        const sql = `SELECT COUNT(*) AS count
                     FROM user_post_like_ever
                     WHERE author_uid = $1
                       AND ($2::boolean OR still_liked);`;
        const resR = await executor.query(sql, [uid, allLike]);
        if (resR.isErr()) {
            this.logger.error(`countPostLikes failed for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(Number(resR.value.rows[0]?.count ?? 0));
    }

    /**
     * Write a comment of `uid` on a live public post - only when the post is their own or its
     * author is a friend (they follow each other). The check and the write are one statement, so an unfollow cannot
     * slip in between them.
     */
    async addComment(executor: IQueryExecutor, postId: number, uid: number, content: string): Promise<Result<AddCommentRow, ApiError>> {
        const sql = `WITH target AS (SELECT post_id, uid AS author
                                     FROM user_community_post
                                     WHERE post_id = $1
                                       AND audience_uid IS NULL
                                       AND created_at > NOW() - make_interval(days => $4::int)),
                          allowed AS (SELECT t.post_id
                                      FROM target t
                                      WHERE t.author = $2::bigint
                                         OR (EXISTS (SELECT 1
                                                     FROM user_follows f
                                                     WHERE f.follower_id = $2::bigint
                                                       AND f.followee_id = t.author)
                                             AND EXISTS (SELECT 1
                                                         FROM user_follows f
                                                         WHERE f.follower_id = t.author
                                                           AND f.followee_id = $2::bigint))),
                          ins AS (INSERT INTO user_post_comment (post_id, uid, content)
                              SELECT post_id, $2::bigint, $3::varchar FROM allowed
                              RETURNING comment_id, uid, content, created_at),
                          upd AS (UPDATE user_community_post p
                              SET comment_count = p.comment_count + 1
                              FROM allowed a
                              WHERE p.post_id = a.post_id
                              RETURNING p.comment_count)
                     SELECT EXISTS (SELECT 1 FROM target)   AS post_found,
                            i.comment_id,
                            i.uid,
                            i.content,
                            i.created_at,
                            (SELECT comment_count FROM upd) AS comment_count
                     FROM (SELECT 1) one
                              LEFT JOIN ins i ON TRUE;`;
        const resR = await executor.query(sql, [postId, uid, content, POST_LIFETIME_DAYS]);
        if (resR.isErr()) {
            this.logger.error(`Failed to comment on post ${postId} as uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }
        const row = resR.value.rows[0];
        const written = row?.comment_id !== null && row?.comment_id !== undefined;
        return ok({
            postFound: Boolean(row?.post_found),
            comment: written ? toCommentRow(row) : null,
            commentCount: Number(row?.comment_count ?? 0),
        });
    }

    /**
     * Is `postId` a live public post?
     */
    async isLivePost(executor: IQueryExecutor, postId: number): Promise<Result<boolean, ApiError>> {
        return (await this.getLivePostRemainingMs(executor, postId)).map(remainingMs => remainingMs !== null);
    }

    /**
     * How long `postId` stays a live public post, on the database clock.
     * @returns the milliseconds left of its lifetime, or null when there is no such live post
     */
    async getLivePostRemainingMs(executor: IQueryExecutor, postId: number): Promise<Result<number | null, ApiError>> {
        const sql = `SELECT FLOOR(EXTRACT(EPOCH FROM (created_at + make_interval(days => $2::int) - NOW())) *
                                  1000)::bigint AS remaining_ms
                     FROM user_community_post
                     WHERE post_id = $1
                       AND audience_uid IS NULL
                       AND created_at > NOW() - make_interval(days => $2::int);`;
        const resR = await executor.query(sql, [postId, POST_LIFETIME_DAYS]);
        if (resR.isErr()) {
            this.logger.error(`Failed to look up post ${postId}: ${resR.error.message}`);
            return err(resR.error);
        }
        const row = resR.value.rows[0];
        return ok(row ? Number(row.remaining_ms) : null);
    }

    /**
     * One page of the comments of a post, newest first. Does not check that the post is live -
     * see `getLivePostRemainingMs`.
     *
     * `afterCommentId` is the id of the previous page's last comment; null starts at the newest.
     */
    async getComments(executor: IQueryExecutor, postId: number, limit: number, afterCommentId: number | null): Promise<Result<CommentRow[], ApiError>> {
        const sql = `SELECT comment_id, uid, content, created_at
                     FROM user_post_comment
                     WHERE post_id = $1
                       AND ($3::bigint IS NULL OR comment_id < $3::bigint)
                     ORDER BY comment_id DESC
                     LIMIT $2;`;
        const resR = await executor.query(sql, [postId, limit, afterCommentId]);
        if (resR.isErr()) {
            this.logger.error(`Failed to load comments of post ${postId}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok(resR.value.rows.map(toCommentRow));
    }

    /**
     * Who reacted first to each of `postIds`: the first `userLimit` users who liked it, the
     * first `userLimit` users who commented on it (a user with several comments counts once,
     * at their earliest), and its earliest comment. Does not check that the posts are live.
     *
     * @returns post id -> its preview; a post with no like and no comment has empty lists
     */
    async getPostPreviews(executor: IQueryExecutor, postIds: number[], userLimit: number): Promise<Result<Map<number, PostPreviewRow>, ApiError>> {
        if (postIds.length === 0) {
            return ok(new Map());
        }
        const sql = `SELECT p.post_id,
                            ARRAY(SELECT l.uid
                                  FROM user_post_like l
                                  WHERE l.post_id = p.post_id
                                  ORDER BY l.created_at, l.uid
                                  LIMIT $2)  AS liker_uids,
                            ARRAY(SELECT c.uid
                                  FROM user_post_comment c
                                  WHERE c.post_id = p.post_id
                                  GROUP BY c.uid
                                  ORDER BY MIN(c.comment_id)
                                  LIMIT $2)  AS commenter_uids,
                            fc.comment_id,
                            fc.uid,
                            fc.content,
                            fc.created_at
                     FROM UNNEST($1::bigint[]) AS p (post_id)
                              LEFT JOIN LATERAL (SELECT c.comment_id, c.uid, c.content, c.created_at
                                                 FROM user_post_comment c
                                                 WHERE c.post_id = p.post_id
                                                 ORDER BY c.comment_id
                                                 LIMIT 1) fc ON TRUE;`;
        const resR = await executor.query(sql, [postIds, userLimit]);
        if (resR.isErr()) {
            this.logger.error(`Failed to load the previews of ${postIds.length} posts: ${resR.error.message}`);
            return err(resR.error);
        }
        const previews = new Map<number, PostPreviewRow>();
        for (const row of resR.value.rows) {
            const postId = Number(row.post_id);
            previews.set(postId, {
                postId,
                likerUids: (row.liker_uids ?? []).map(Number),
                commenterUids: (row.commenter_uids ?? []).map(Number),
                firstComment: row.comment_id !== null && row.comment_id !== undefined ? toCommentRow(row) : null,
            });
        }
        return ok(previews);
    }

    /**
     * Shared tail of `like` / `unlike`: no row back means the post is not there (or not live).
     *
     * `$1` post, `$2` uid, `$3` the post lifetime in days.
     */
    private async runLikeQuery(executor: IQueryExecutor, sql: string, postId: number, uid: number, isLiked: boolean): Promise<Result<LikeResult | null, ApiError>> {
        const resR = await executor.query(sql, [postId, uid, POST_LIFETIME_DAYS]);
        if (resR.isErr()) {
            this.logger.error(`Failed to ${isLiked ? 'like' : 'unlike'} post ${postId} as uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }
        const row = resR.value.rows[0];
        if (!row) {
            return ok(null);
        }
        return ok({isLiked, likeCount: Number(row.like_count)});
    }
}

/**
 * The query behind `getFeedEntries` and `getPersonalFeedEntries`: `liveSql` selects the posts
 * to rank (`post_id, uid, audience_uid, created_at`), this gives each its group and keeps the
 * first ones in feed order.
 *
 * `$1` the caller, `$2` the limit, `$3` the post lifetime in days, `$4` the priority slots of
 * a follow; `liveSql` may take parameters after those.
 */
function feedEntriesSql(liveSql: string): string {
    // The caller's side of the follow graph is joined in set-based: `followed` once, the
    // back edge through the primary key of `user_follows`. `clock` is the left side of the
    // final join so the database's NOW() comes back even when there is no post.
    return `WITH shown AS (SELECT post_id, author_id, shown_at
                           FROM user_post_priority_shown
                           WHERE uid = $1),
                 live AS (${liveSql}),
                 followed AS (SELECT f.followee_id                    AS uid,
                                     $4::int - COUNT(s.post_id)::int AS slots
                              FROM user_follows f
                                       LEFT JOIN shown s ON s.author_id = f.followee_id
                                  AND s.shown_at >= f.created_at
                              WHERE f.follower_id = $1
                              GROUP BY f.followee_id),
                 fresh AS (SELECT p.post_id,
                                  fo.slots,
                                  ROW_NUMBER() OVER (PARTITION BY p.uid ORDER BY p.post_id DESC) AS rn
                           FROM live p
                                    JOIN followed fo ON fo.uid = p.uid
                           WHERE fo.slots > 0
                             AND p.audience_uid IS NULL
                             AND NOT EXISTS (SELECT 1 FROM shown s WHERE s.post_id = p.post_id)),
                 ranked AS (SELECT p.post_id,
                                   p.uid,
                                   FLOOR(EXTRACT(EPOCH FROM p.created_at) * 1000)::bigint AS created_at_ms,
                                   CASE
                                       WHEN fr.post_id IS NOT NULL THEN 0
                                       WHEN p.uid = $1 OR p.audience_uid = $1 THEN 1
                                       WHEN fo.uid IS NOT NULL AND fm.follower_id IS NOT NULL THEN 2
                                       ELSE 3
                                       END                                                AS grp
                            FROM live p
                                     LEFT JOIN fresh fr ON fr.post_id = p.post_id AND fr.rn <= fr.slots
                                     LEFT JOIN followed fo ON fo.uid = p.uid
                                     LEFT JOIN user_follows fm ON fm.follower_id = p.uid
                                AND fm.followee_id = $1),
                 top AS (SELECT r.post_id, r.uid, r.created_at_ms, r.grp
                         FROM ranked r
                         ORDER BY r.grp, r.post_id DESC
                         LIMIT $2),
                 clock AS (SELECT FLOOR(EXTRACT(EPOCH FROM NOW()) * 1000)::bigint AS now_ms)
            SELECT c.now_ms, t.post_id, t.uid, t.created_at_ms, t.grp
            FROM clock c
                     LEFT JOIN top t ON TRUE
            ORDER BY t.grp, t.post_id DESC;`;
}

/* eslint-disable  @typescript-eslint/no-explicit-any */
/** The rows of `feedEntriesSql` -> `FeedEntries`; the row of an empty feed only carries the clock. */
function toFeedEntries(rows: any[]): FeedEntries {
    return {
        nowMs: Number(rows[0]?.now_ms ?? Date.now()),
        entries: rows
            .filter(row => row.post_id !== null && row.post_id !== undefined)
            .map(row => ({
                postId: Number(row.post_id),
                uid: Number(row.uid),
                group: Number(row.grp),
                createdAtMs: Number(row.created_at_ms),
            })),
    };
}

/** One raw post row -> `PostRow`. The relationship flags are false when the query did not select them. */
function toPostRow(row: any): PostRow {
    return {
        postId: Number(row.post_id),
        uid: Number(row.uid),
        type: row.type,
        data: row.data ?? '',
        likeCount: Number(row.like_count ?? 0),
        commentCount: Number(row.comment_count ?? 0),
        createdAt: new Date(row.created_at).toISOString(),
        isLiked: Boolean(row.is_liked),
        isFollowing: Boolean(row.is_following),
        isFollowMe: Boolean(row.is_follow_me),
        audienceUid: row.audience_uid === null || row.audience_uid === undefined ? null : Number(row.audience_uid),
    };
}

function toCommentRow(row: any): CommentRow {
    return {
        commentId: Number(row.comment_id),
        uid: Number(row.uid),
        content: row.content,
        createdAt: new Date(row.created_at).toISOString(),
    };
}
