import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";
import {AddCommentData, CommentData, CommunityPost, FeedData, LikeResult} from "../data/CommunityPostData";

/**
 * Community posts (the feed) service interface.
 *
 * The caller is always identified by uid (already resolved from the signed request). A post
 * is named by its `post_id`. A post lives for 4 days: after that it is in no feed, and
 * liking it, commenting on it or reading its comments is a `DataNotFoundError`.
 *
 * A "friend" is a mutual follow: the caller follows them and they follow the caller. Page
 * sizes are owned by this service, not the client.
 *
 * A private post is one the server wrote for a single user - today only the "new follower"
 * post a follow gives the followed user. It is only in that user's feed, and liking it,
 * commenting on it or reading its comments is a `DataNotFoundError` for everybody.
 */
export default interface ICommunityPostService {
    /**
     * Share a new post. `type` and `data` are the client's: the server stores and returns
     * them untouched. An `InputValidationError` for an empty or over-long `type`, or for a
     * `data` that is not a string or is too big, or for the reserved type `NewFollower`.
     */
    publishPost(meUid: number, type: unknown, data: unknown): Promise<Result<CommunityPost, ApiError>>;

    /**
     * One page of the feed: every live public post, and the private posts written for the
     * caller, in this order -
     *  1. posts of users the caller just followed: the two newest of each, until they were
     *     served here once - loading a page uses those slots up;
     *  2. the caller's own posts, and the private posts written for the caller;
     *  3. posts of the caller's friends (mutual follows);
     *  4. everything else, the most likes + comments first.
     * Newest first inside each of those.
     *
     * Each post carries a preview of its reactions: the first 3 users who liked it, the first
     * 3 users who commented on it, and its first comment.
     *
     * Paged by an opaque cursor: null asks for the first page, `nextCursor` (null once the
     * caller has seen everything) for the one after. A cursor this service did not hand out
     * is an `InputValidationError`.
     */
    getFeed(meUid: number, cursor: string | null): Promise<Result<FeedData, ApiError>>;

    /**
     * Like (`isLike` true) or unlike a post. Anybody may like any post. Idempotent both ways.
     * @returns the like state and the post's like count afterwards
     */
    setLike(meUid: number, postId: number, isLike: boolean): Promise<Result<LikeResult, ApiError>>;

    /**
     * How many likes all of the caller's posts ever got. `allLike` (default true at the handler)
     * counts every like their posts ever received, taken back or not; false counts only the likes
     * that still stand. The all-count only grows, so the client uses it for an achievement.
     */
    getLikeCount(meUid: number, allLike: boolean): Promise<Result<number, ApiError>>;

    /**
     * Comment on a post. Only allowed on the caller's own posts and on a friend's - anybody
     * else is an `InputValidationError`, as is an empty or over-long `content`.
     */
    addComment(meUid: number, postId: number, content: unknown): Promise<Result<AddCommentData, ApiError>>;

    /**
     * One page of a post's comments, newest first. Anybody may read them. Paged by an opaque
     * cursor like `getFeed`.
     */
    getComments(meUid: number, postId: number, cursor: string | null): Promise<Result<CommentData, ApiError>>;
}
