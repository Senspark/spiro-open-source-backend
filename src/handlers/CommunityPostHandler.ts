import {Request, Response} from "express";
import {ErrorCode} from "../middlewares/ApiResponse";
import {Services} from "../services/ServicesInitializer";
import {ILogger, IUserControllerService} from "../services";
import ICommunityPostService from "../services/ICommunityPostService";
import {User} from "../models/User";
import {err, Result} from 'neverthrow';
import {ApiError, InputValidationError} from "../types/Errors";
import {CommunityPost, PostAuthor, PostComment} from "../data/CommunityPostData";
import {readCursor} from "./CommunityHandler";

const TAG = '[CommunityPostHandler]';

/**
 * Community post (feed) endpoints.
 *
 * The caller comes from the signed headers; a post is named by its `post_id`.
 * This handler only parses the body and snake_cases the answer — what a post may contain,
 * how the feed is ordered, how big a page is and who may comment all live in
 * ICommunityPostService.
 */
export default class CommunityPostHandler {
    private readonly logger: ILogger;
    private readonly communityPostService: ICommunityPostService;
    private readonly userControllerService: IUserControllerService;

    constructor(services: Services) {
        this.logger = services.logger.clone(TAG);
        this.communityPostService = services.communityPostService;
        this.userControllerService = services.userControllerService;
    }

    /**
     * POST /api/community/post/publish — share a new post.
     */
    publish = async (req: Request, res: Response): Promise<void> => {
        try {
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during post publish: ${userR.error.message}`);
                return res.sendApiError(userR.error);
            }
            const user = userR.value;

            const {type, data} = req.body ?? {};
            const postR = await this.communityPostService.publishPost(user.uid, type, data);
            if (postR.isErr()) {
                this.logger.error(`Failed to publish a post for uid=${user.uid}: ${postR.error.message}`);
                return res.sendApiError(postR.error);
            }

            return res.sendSuccess({post: toClientPost(postR.value)});
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing post publish: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    /**
     * POST /api/community/post/feed — one page of the feed.
     *
     * `cursor` is the opaque `next_cursor` of the previous page; absent, null or "" asks
     * for the first page.
     */
    feed = async (req: Request, res: Response): Promise<void> => {
        try {
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during post feed: ${userR.error.message}`);
                return res.sendApiError(userR.error);
            }
            const user = userR.value;

            const cursorR = readCursor(req, 'cursor');
            if (cursorR.isErr()) {
                this.logger.warn(`post feed rejected for uid=${user.uid}: ${cursorR.error.message}`);
                return res.sendApiError(cursorR.error);
            }

            const dataR = await this.communityPostService.getFeed(user.uid, cursorR.value);
            if (dataR.isErr()) {
                this.logger.error(`Failed to load the feed for uid=${user.uid}: ${dataR.error.message}`);
                return res.sendApiError(dataR.error);
            }

            const data = dataR.value;
            return res.sendSuccess({
                posts: data.posts.map(toClientPost),
                has_more: data.hasMore,
                next_cursor: data.nextCursor,
            });
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing post feed: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    /**
     * POST /api/community/post/like — like (`is_like` true) or unlike a post. Idempotent.
     */
    like = async (req: Request, res: Response): Promise<void> => {
        try {
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during post like: ${userR.error.message}`);
                return res.sendApiError(userR.error);
            }
            const user = userR.value;

            const postId = readPostId(req);
            if (postId === null) {
                this.logger.warn(`post like rejected for uid=${user.uid}: invalid 'post_id'`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'post_id' is required and must be a positive integer");
            }
            const isLike = req.body?.is_like;
            if (typeof isLike !== 'boolean') {
                this.logger.warn(`post like rejected for uid=${user.uid}: invalid 'is_like'`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'is_like' is required and must be a boolean");
            }

            const resultR = await this.communityPostService.setLike(user.uid, postId, isLike);
            if (resultR.isErr()) {
                this.logger.error(`Failed post like (is_like=${isLike}) on post ${postId} for uid=${user.uid}: ${resultR.error.message}`);
                return res.sendApiError(resultR.error);
            }

            return res.sendSuccess({
                post_id: postId,
                is_liked: resultR.value.isLiked,
                like_count: resultR.value.likeCount,
            });
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing post like: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    /**
     * POST /api/community/post/comment — comment on my own post or a friend's.
     */
    comment = async (req: Request, res: Response): Promise<void> => {
        try {
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during post comment: ${userR.error.message}`);
                return res.sendApiError(userR.error);
            }
            const user = userR.value;

            const postId = readPostId(req);
            if (postId === null) {
                this.logger.warn(`post comment rejected for uid=${user.uid}: invalid 'post_id'`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'post_id' is required and must be a positive integer");
            }

            const addedR = await this.communityPostService.addComment(user.uid, postId, req.body?.content);
            if (addedR.isErr()) {
                this.logger.error(`Failed to comment on post ${postId} for uid=${user.uid}: ${addedR.error.message}`);
                return res.sendApiError(addedR.error);
            }

            return res.sendSuccess({
                post_id: postId,
                comment: toClientComment(addedR.value.comment),
                comment_count: addedR.value.commentCount,
            });
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing post comment: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    /**
     * POST /api/community/post/comments — one page of a post's comments, newest first.
     *
     * `cursor` is the opaque `next_cursor` of the previous page; absent, null or "" asks
     * for the first page.
     */
    comments = async (req: Request, res: Response): Promise<void> => {
        try {
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during post comments: ${userR.error.message}`);
                return res.sendApiError(userR.error);
            }
            const user = userR.value;

            const postId = readPostId(req);
            if (postId === null) {
                this.logger.warn(`post comments rejected for uid=${user.uid}: invalid 'post_id'`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'post_id' is required and must be a positive integer");
            }
            const cursorR = readCursor(req, 'cursor');
            if (cursorR.isErr()) {
                this.logger.warn(`post comments rejected for uid=${user.uid}: ${cursorR.error.message}`);
                return res.sendApiError(cursorR.error);
            }

            const dataR = await this.communityPostService.getComments(user.uid, postId, cursorR.value);
            if (dataR.isErr()) {
                this.logger.error(`Failed to load comments of post ${postId} for uid=${user.uid}: ${dataR.error.message}`);
                return res.sendApiError(dataR.error);
            }

            const data = dataR.value;
            return res.sendSuccess({
                post_id: postId,
                comments: data.comments.map(toClientComment),
                has_more: data.hasMore,
                next_cursor: data.nextCursor,
            });
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing post comments: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    /**
     * Resolve the caller from pre-validated headers (signature already verified).
     */
    private async resolveUser(req: Request): Promise<Result<User, ApiError>> {
        const validatedHeaders = req.validatedHeaders;
        if (!validatedHeaders?.username) {
            return err(new InputValidationError("Header 'X-Username' is required"));
        }

        return await this.userControllerService.getUserByGuestName(
            validatedHeaders.username,
            undefined,
            validatedHeaders.device || undefined
        );
    }
}

function toClientAuthor(author: PostAuthor) {
    return {
        user_name: author.userName,
        guest_name: author.guestName,
        avatar: author.avatar,
        is_online: author.isOnline,
    };
}

/** The post shape. `data` is the post's text, exactly as the client sent it. */
function toClientPost(post: CommunityPost) {
    return {
        post_id: post.postId,
        author: toClientAuthor(post.author),
        type: post.type,
        data: post.data,
        like_count: post.likeCount,
        comment_count: post.commentCount,
        created_at: post.createdAt,
        is_liked: post.isLiked,
        is_mine: post.isMine,
        is_following: post.isFollowing,
        is_follow_me: post.isFollowMe,
        is_private: post.isPrivate,
        can_comment: post.canComment,
        first_likers: post.firstLikers.map(toClientAuthor),
        first_commenters: post.firstCommenters.map(toClientAuthor),
        first_comment: post.firstComment ? toClientComment(post.firstComment) : null,
    };
}

/** The comment shape. */
function toClientComment(comment: PostComment) {
    return {
        comment_id: comment.commentId,
        author: toClientAuthor(comment.author),
        content: comment.content,
        created_at: comment.createdAt,
        is_mine: comment.isMine,
    };
}

function readPostId(req: Request): number | null {
    const postId = req.body?.post_id;
    if (typeof postId !== 'number' || !Number.isSafeInteger(postId) || postId <= 0) {
        return null;
    }
    return postId;
}
