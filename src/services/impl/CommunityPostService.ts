import {err, ok, Result} from "neverthrow";
import ICommunityPostService from "../ICommunityPostService";
import ILogger from "../ILogger";
import IDatabaseManager from "../IDatabaseManager";
import IRedisDatabase from "../IRedisDatabase";
import IUserDataService from "../IUserDataService";
import IAvatarService from "../IAvatarService";
import IUserPresenceService from "../IUserPresenceService";
import CommunityPostRepo, {POST_LIFETIME_DAYS} from "./repo/CommunityPostRepo";
import CommunityPostCache, {CachedFeedList, CachedPublicList, FeedListRead} from "./CommunityPostCache";
import {ApiError, DataNotFoundError, InputValidationError} from "../../types/Errors";
import {AddCommentData, CommentData, CommentRow, CommunityPost, FeedCursor, FeedData, FeedEntry, FeedGroup, LikeResult, NEW_FOLLOWER_POST_TYPE, PostAuthor, PostComment, PostPreviewRow, PostRow} from "../../data/CommunityPostData";

const TAG = '[CommunityPostService]';

/** How many posts one page of the feed holds. Server-owned: the client only echoes cursors back. */
const FEED_PAGE_SIZE = 20;

/** How many comments one page of a post's comments holds. Server-owned, like `FEED_PAGE_SIZE`. */
const COMMENT_PAGE_SIZE = 20;

/** How many of the first likers, and of the first commenters, a post carries. */
const POST_PREVIEW_USERS = 3;

/** `user_community_post.type` is a VARCHAR(50). */
const MAX_POST_TYPE_LENGTH = 50;

/** Upper bound of a post's `data`, in UTF-8 bytes. A post describes a goal, not a save file. */
const MAX_POST_DATA_BYTES = 4096;

/** `user_post_comment.content` is a VARCHAR(300). */
const MAX_COMMENT_LENGTH = 300;

/**
 * How many posts a cached feed list holds at most - the first ones in feed order. What is past
 * that is not in the feed: the lowest group's oldest posts.
 */
const FEED_LIST_MAX = 1000;

/**
 * How far back before the previous read a refresh of a feed list asks for new posts. A post is
 * dated when its insert starts, so one being written during the previous read is older than
 * that read's NOW() and would otherwise never be picked up.
 */
const FEED_REFRESH_OVERLAP_MS = 10 * 1000;

const POST_LIFETIME_MS = POST_LIFETIME_DAYS * 24 * 60 * 60 * 1000;

/** What names the first page (no cursor) among the cached pages of a post's comments. */
const FIRST_PAGE_KEY = 'top';

export default class CommunityPostService implements ICommunityPostService {
    private readonly logger: ILogger;
    private readonly postRepo: CommunityPostRepo;
    private readonly postCache: CommunityPostCache;

    constructor(
        private readonly databaseManager: IDatabaseManager,
        redis: IRedisDatabase,
        private readonly userDataService: IUserDataService,
        private readonly avatarService: IAvatarService,
        private readonly userPresenceService: IUserPresenceService,
        logger: ILogger,
    ) {
        this.logger = logger.clone(TAG);
        this.postRepo = new CommunityPostRepo(this.logger);
        this.postCache = new CommunityPostCache(redis, this.logger);
    }

    async publishPost(meUid: number, type: unknown, data: unknown): Promise<Result<CommunityPost, ApiError>> {
        // Postgres has no NUL in text: left in, it would fail the query instead of the request.
        if (typeof type !== 'string' || type.trim() === '' || type.trim().length > MAX_POST_TYPE_LENGTH || type.includes('\u0000')) {
            this.logger.warn(`uid=${meUid} sent an invalid post type`);
            return err(new InputValidationError(`Post type must be a string of 1 to ${MAX_POST_TYPE_LENGTH} characters`));
        }
        if (type.trim() === NEW_FOLLOWER_POST_TYPE) {
            this.logger.warn(`uid=${meUid} tried to publish a post of the reserved type '${NEW_FOLLOWER_POST_TYPE}'`);
            return err(new InputValidationError(`Post type '${NEW_FOLLOWER_POST_TYPE}' is reserved`));
        }
        // Absent data is an empty text: a post may be fully described by its type.
        const text = data ?? '';
        if (typeof text !== 'string') {
            this.logger.warn(`uid=${meUid} sent post data that is not a string`);
            return err(new InputValidationError('Post data must be a string'));
        }
        if (Buffer.byteLength(text, 'utf8') > MAX_POST_DATA_BYTES || text.includes('\u0000')) {
            this.logger.warn(`uid=${meUid} sent post data of ${text.length} characters`);
            return err(new InputValidationError(`Post data must be at most ${MAX_POST_DATA_BYTES} bytes of text`));
        }

        const postR = await this.postRepo.createPost(this.databaseManager, meUid, type.trim(), text);
        if (postR.isErr()) {
            return err(postR.error);
        }
        // Mine is the only feed that picks the post up at once; everybody else's does at its
        // next refresh, which the public bump is what lets through.
        await Promise.all([
            this.postCache.bumpUserFeeds([meUid]),
            this.postCache.bumpPublic(),
        ]);

        // A post this new has no like and no comment: there is no preview to load.
        const postsR = await this.toPosts(meUid, [postR.value], new Map());
        if (postsR.isErr()) {
            return err(postsR.error);
        }
        if (postsR.value.length === 0) {
            // The post is saved; only the caller's own account could not be read back.
            this.logger.error(`uid=${meUid} published post ${postR.value.postId} but has no user_data row`);
            return err(new DataNotFoundError('User not found'));
        }
        this.logger.info(`uid=${meUid} published '${postR.value.type}' post ${postR.value.postId}`);
        return ok(postsR.value[0]);
    }

    async getFeed(meUid: number, cursor: string | null): Promise<Result<FeedData, ApiError>> {
        const afterR = decodeFeedCursor(cursor);
        if (afterR.isErr()) {
            this.logger.warn(`uid=${meUid} sent an invalid feed cursor: ${cursor}`);
            return err(afterR.error);
        }
        const after = afterR.value;

        // Only a load from the top looks for new posts: the pages after it walk the same list.
        const entriesR = await this.loadFeedList(meUid, after === null);
        if (entriesR.isErr()) {
            return err(entriesR.error);
        }
        const now = Date.now();
        const entries = entriesR.value.filter(entry => entry.createdAtMs + POST_LIFETIME_MS > now);

        // Strictly after the cursor in feed order - which still stands when its post is gone.
        const start = after ? entries.findIndex(entry => isAfter(entry, after)) : 0;
        const pageEntries = start < 0 ? [] : entries.slice(start, start + FEED_PAGE_SIZE);
        const hasMore = start >= 0 && start + FEED_PAGE_SIZE < entries.length;
        const nextCursor = hasMore ? encodeFeedCursor(pageEntries[pageEntries.length - 1]) : null;

        // The list says which posts; what each one shows is read now, on every request.
        const postIds = pageEntries.map(entry => entry.postId);
        const [rowsR, previewsR] = await Promise.all([
            this.postRepo.getPosts(this.databaseManager, meUid, postIds),
            this.loadPreviews(postIds),
        ]);
        if (rowsR.isErr()) {
            return err(rowsR.error);
        }
        if (previewsR.isErr()) {
            return err(previewsR.error);
        }
        // In list order; a post the database no longer has for me is left out of the page.
        const byId = new Map(rowsR.value.map(row => [row.postId, row]));
        const rows = postIds.map(postId => byId.get(postId)).filter((row): row is PostRow => row !== undefined);

        const postsR = await this.toPosts(meUid, rows, previewsR.value);
        if (postsR.isErr()) {
            return err(postsR.error);
        }
        return ok({posts: postsR.value, hasMore, nextCursor});
    }

    async setLike(meUid: number, postId: number, isLike: boolean): Promise<Result<LikeResult, ApiError>> {
        const resultR = isLike
            ? await this.postRepo.like(this.databaseManager, postId, meUid)
            : await this.postRepo.unlike(this.databaseManager, postId, meUid);
        if (resultR.isErr()) {
            return err(resultR.error);
        }
        if (!resultR.value) {
            this.logger.warn(`uid=${meUid} tried to ${isLike ? 'like' : 'unlike'} unknown or expired post ${postId}`);
            return err(new DataNotFoundError('Post not found'));
        }
        // The count and `is_liked` are read on every feed load; only the first likers are cached.
        await this.postCache.dropPreview(postId);
        return ok(resultR.value);
    }

    async getLikeCount(meUid: number, allLike: boolean): Promise<Result<number, ApiError>> {
        return this.postRepo.countPostLikes(this.databaseManager, meUid, allLike);
    }

    async addComment(meUid: number, postId: number, content: unknown): Promise<Result<AddCommentData, ApiError>> {
        if (typeof content !== 'string' || content.trim() === '' || content.trim().length > MAX_COMMENT_LENGTH || content.includes('\u0000')) {
            this.logger.warn(`uid=${meUid} sent an invalid comment for post ${postId}`);
            return err(new InputValidationError(`Comment must be 1 to ${MAX_COMMENT_LENGTH} characters`));
        }

        const addedR = await this.postRepo.addComment(this.databaseManager, postId, meUid, content.trim());
        if (addedR.isErr()) {
            return err(addedR.error);
        }
        const added = addedR.value;
        if (!added.postFound) {
            this.logger.warn(`uid=${meUid} tried to comment on unknown or expired post ${postId}`);
            return err(new DataNotFoundError('Post not found'));
        }
        if (!added.comment) {
            this.logger.warn(`uid=${meUid} tried to comment on post ${postId} of somebody who is not a friend`);
            return err(new InputValidationError('You can only comment on posts of your friends'));
        }
        await Promise.all([
            this.postCache.bumpComments(postId),
            this.postCache.dropPreview(postId),
        ]);

        const commentsR = await this.toComments(meUid, [added.comment]);
        if (commentsR.isErr()) {
            return err(commentsR.error);
        }
        if (commentsR.value.length === 0) {
            // The comment is saved; only the caller's own account could not be read back.
            this.logger.error(`uid=${meUid} commented on post ${postId} but has no user_data row`);
            return err(new DataNotFoundError('User not found'));
        }
        this.logger.info(`uid=${meUid} commented on post ${postId} (comment ${added.comment.commentId})`);
        return ok({comment: commentsR.value[0], commentCount: added.commentCount});
    }

    async getComments(meUid: number, postId: number, cursor: string | null): Promise<Result<CommentData, ApiError>> {
        const afterR = decodeCommentCursor(cursor);
        if (afterR.isErr()) {
            this.logger.warn(`uid=${meUid} sent an invalid comment cursor: ${cursor}`);
            return err(afterR.error);
        }

        // A cached page stands for "the post is live" as well: it never outlives its post.
        const cursorKey = afterR.value === null ? FIRST_PAGE_KEY : `${afterR.value}`;
        const cached = await this.postCache.readCommentPage(postId, cursorKey);
        if (cached.page) {
            const commentsR = await this.toComments(meUid, cached.page.rows);
            if (commentsR.isErr()) {
                return err(commentsR.error);
            }
            return ok({comments: commentsR.value, hasMore: cached.page.hasMore, nextCursor: cached.page.nextCursor});
        }

        // One row more than a page: it says whether there is a next one.
        const [liveR, rowsR] = await Promise.all([
            this.postRepo.getLivePostRemainingMs(this.databaseManager, postId),
            this.postRepo.getComments(this.databaseManager, postId, COMMENT_PAGE_SIZE + 1, afterR.value),
        ]);
        if (liveR.isErr()) return err(liveR.error);
        if (rowsR.isErr()) return err(rowsR.error);
        if (liveR.value === null) {
            this.logger.warn(`uid=${meUid} asked for the comments of unknown or expired post ${postId}`);
            return err(new DataNotFoundError('Post not found'));
        }

        const hasMore = rowsR.value.length > COMMENT_PAGE_SIZE;
        const rows = rowsR.value.slice(0, COMMENT_PAGE_SIZE);
        const nextCursor = hasMore ? encodeCommentCursor(rows[rows.length - 1]) : null;
        if (cached.stamp !== null) {
            await this.postCache.storeCommentPage(postId, cursorKey, cached.stamp, {rows, hasMore, nextCursor}, liveR.value);
        }

        const commentsR = await this.toComments(meUid, rows);
        if (commentsR.isErr()) {
            return err(commentsR.error);
        }
        return ok({comments: commentsR.value, hasMore, nextCursor});
    }

    /**
     * The feed list of `meUid`, in feed order: Redis first, built from the database when there
     * is none. With `refresh`, a list that is no longer fresh first gets the posts created
     * since its last read.
     */
    private async loadFeedList(meUid: number, refresh: boolean): Promise<Result<FeedEntry[], ApiError>> {
        const cached = await this.postCache.readFeedList(meUid);
        if (!cached.list) {
            return this.buildFeedList(meUid, cached);
        }
        if (!refresh || cached.isFresh) {
            return ok(cached.list.entries);
        }
        return this.refreshFeedList(meUid, cached, cached.list);
    }

    /**
     * A feed list from scratch: what depends on `meUid` - their posts, those of the users they
     * follow, the private posts for them - is ranked for them; everybody else's posts come
     * from the public list all readers share, as `FeedGroup.Other`.
     */
    private async buildFeedList(meUid: number, cached: FeedListRead): Promise<Result<FeedEntry[], ApiError>> {
        // The public list first: a post it holds was then there for the reader's own query to
        // rank, so one of a user they follow is never taken from here as "everything else".
        const publicR = await this.loadPublicList();
        if (publicR.isErr()) {
            return err(publicR.error);
        }
        const readR = await this.postRepo.getPersonalFeedEntries(this.databaseManager, meUid, FEED_LIST_MAX);
        if (readR.isErr()) {
            return err(readR.error);
        }
        const personal = readR.value.entries;
        await this.usePrioritySlots(meUid, personal);

        const known = new Set(personal.map(entry => entry.postId));
        const others = publicR.value.entries
            .filter(entry => !known.has(entry.postId))
            .map(entry => ({...entry, group: FeedGroup.Other}));
        const entries = toFeedOrder([...personal, ...others], readR.value.nowMs);
        if (cached.stamp !== null) {
            // The public list may be older than this read: the next refresh starts from it.
            const readAtMs = Math.min(readR.value.nowMs, publicR.value.readAtMs);
            await this.postCache.storeFeedList(meUid, cached.stamp, publicR.value.stamp, entries, readAtMs);
        }
        return ok(entries);
    }

    /**
     * Add the posts created since the last read of `list` to it - each in the group it has
     * now, among the posts already there, which keep theirs.
     */
    private async refreshFeedList(meUid: number, cached: FeedListRead, list: CachedFeedList): Promise<Result<FeedEntry[], ApiError>> {
        const sinceMs = list.readAtMs - FEED_REFRESH_OVERLAP_MS;
        const readR = await this.postRepo.getFeedEntries(this.databaseManager, meUid, FEED_LIST_MAX, sinceMs);
        if (readR.isErr()) {
            return err(readR.error);
        }
        const known = new Set(list.entries.map(entry => entry.postId));
        const added = readR.value.entries.filter(entry => !known.has(entry.postId));
        await this.usePrioritySlots(meUid, added);

        const entries = toFeedOrder([...list.entries, ...added], readR.value.nowMs);
        if (cached.stamp !== null) {
            // Nothing came in and nothing expired: the entries in Redis are these already.
            if (added.length === 0 && entries.length === list.entries.length) {
                await this.postCache.touchFeedList(meUid, cached.stamp, cached.publicStamp, list, readR.value.nowMs);
            } else {
                await this.postCache.storeFeedList(meUid, cached.stamp, cached.publicStamp, entries, readR.value.nowMs);
            }
        }
        return ok(entries);
    }

    /** The newest live public posts: Redis first, read from the database when nobody has them or somebody published since. */
    private async loadPublicList(): Promise<Result<CachedPublicList, ApiError>> {
        const cached = await this.postCache.readPublicList();
        if (cached.list) {
            return ok(cached.list);
        }
        const readR = await this.postRepo.getPublicEntries(this.databaseManager, FEED_LIST_MAX);
        if (readR.isErr()) {
            return err(readR.error);
        }
        if (cached.stamp !== null) {
            await this.postCache.storePublicList(cached.stamp, readR.value.entries, readR.value.nowMs);
        }
        return ok({entries: readR.value.entries, readAtMs: readR.value.nowMs, stamp: cached.stamp});
    }

    /**
     * Entering the list in the just-followed group uses up one of the author's priority slots.
     * Best-effort: when it cannot be saved the posts still lead the feed, and the author gets
     * the same slots again for their next posts.
     */
    private async usePrioritySlots(meUid: number, added: FeedEntry[]): Promise<void> {
        const prioritized = added.filter(entry => entry.group === FeedGroup.JustFollowed);
        const markedR = await this.postRepo.markPriorityShown(this.databaseManager, meUid, prioritized);
        if (markedR.isErr()) {
            this.logger.warn(`Failed to use up the priority slots of ${prioritized.length} posts for uid=${meUid}: ${markedR.error.message}`);
        }
    }

    /**
     * post id -> its preview for a whole page: Redis first, then one query for the posts that
     * were not there. A post nobody liked or commented on has an empty preview.
     */
    private async loadPreviews(postIds: number[]): Promise<Result<Map<number, PostPreviewRow>, ApiError>> {
        const previews = await this.postCache.readPreviews(postIds);
        const missing = postIds.filter(postId => !previews.has(postId));
        if (missing.length === 0) {
            return ok(previews);
        }

        const loadedR = await this.postRepo.getPostPreviews(this.databaseManager, missing, POST_PREVIEW_USERS);
        if (loadedR.isErr()) {
            return err(loadedR.error);
        }
        await this.postCache.storePreviews([...loadedR.value.values()]);
        for (const [postId, preview] of loadedR.value) {
            previews.set(postId, preview);
        }
        return ok(previews);
    }

    /**
     * Attach the author to each post, and the users of its preview (`previews`, by post id; a
     * post that is not in it has nobody). A post whose author has no `user_data` row is dropped
     * rather than failing the whole page, like `withNames` in CommunityService; a liker or a
     * commenter with no row is left out of the post the same way.
     */
    private async toPosts(meUid: number, rows: PostRow[], previews: Map<number, PostPreviewRow>): Promise<Result<CommunityPost[], ApiError>> {
        // Everybody the page shows, resolved in one go.
        const uids = rows.map(row => row.uid);
        for (const preview of previews.values()) {
            uids.push(...preview.likerUids, ...preview.commenterUids);
            if (preview.firstComment) {
                uids.push(preview.firstComment.uid);
            }
        }
        const authorsR = await this.resolveAuthors(uids);
        if (authorsR.isErr()) {
            return err(authorsR.error);
        }
        const authors = authorsR.value;
        const known = (list: number[]): PostAuthor[] =>
            list.map(uid => authors.get(uid)).filter((author): author is PostAuthor => author !== undefined);

        const posts: CommunityPost[] = [];
        for (const row of rows) {
            const author = authors.get(row.uid);
            if (!author) {
                continue;
            }
            const isMine = row.uid === meUid;
            const isPrivate = row.audienceUid !== null;
            const preview = previews.get(row.postId);
            const firstComment = preview?.firstComment ?? null;
            const firstCommentAuthor = firstComment ? authors.get(firstComment.uid) : undefined;
            posts.push({
                postId: row.postId,
                author,
                type: row.type,
                data: row.data,
                likeCount: row.likeCount,
                commentCount: row.commentCount,
                createdAt: row.createdAt,
                isLiked: row.isLiked,
                isMine,
                isFollowing: row.isFollowing,
                isFollowMe: row.isFollowMe,
                isPrivate,
                canComment: !isPrivate && (isMine || (row.isFollowing && row.isFollowMe)),
                firstLikers: known(preview?.likerUids ?? []),
                firstCommenters: known(preview?.commenterUids ?? []),
                firstComment: firstComment && firstCommentAuthor ? {
                    commentId: firstComment.commentId,
                    author: firstCommentAuthor,
                    content: firstComment.content,
                    createdAt: firstComment.createdAt,
                    isMine: firstComment.uid === meUid,
                } : null,
            });
        }
        return ok(posts);
    }

    /** Attach the author to each comment; a comment of a missing account is dropped, as in `toPosts`. */
    private async toComments(meUid: number, rows: CommentRow[]): Promise<Result<PostComment[], ApiError>> {
        const authorsR = await this.resolveAuthors(rows.map(row => row.uid));
        if (authorsR.isErr()) {
            return err(authorsR.error);
        }

        const comments: PostComment[] = [];
        for (const row of rows) {
            const author = authorsR.value.get(row.uid);
            if (!author) {
                continue;
            }
            comments.push({
                commentId: row.commentId,
                author,
                content: row.content,
                createdAt: row.createdAt,
                isMine: row.uid === meUid,
            });
        }
        return ok(comments);
    }

    /**
     * uid -> names, avatar and online flag for a whole page, the three batches run side by
     * side - never one lookup per row. A uid with no `user_data` row is not in the map.
     *
     * Presence is best-effort: when Redis cannot answer, everybody reads as offline rather
     * than the page failing.
     */
    private async resolveAuthors(uids: number[]): Promise<Result<Map<number, PostAuthor>, ApiError>> {
        const unique = [...new Set(uids)];
        const [namesR, avatarsR, onlineR] = await Promise.all([
            this.userDataService.getUserDataBatch(unique),
            this.avatarService.getAvatarsBatch(unique),
            this.userPresenceService.filterOnline(unique),
        ]);
        if (namesR.isErr()) {
            this.logger.error(`Failed to resolve names for ${unique.length} uids: ${namesR.error.message}`);
            return err(namesR.error);
        }
        if (avatarsR.isErr()) {
            this.logger.error(`Failed to resolve avatars for ${unique.length} uids: ${avatarsR.error.message}`);
            return err(avatarsR.error);
        }
        if (onlineR.isErr()) {
            this.logger.warn(`Failed to resolve presence for ${unique.length} uids, showing them offline: ${onlineR.error.message}`);
        }
        const online = onlineR.isOk() ? onlineR.value : new Set<number>();

        const authors = new Map<number, PostAuthor>();
        for (const [uid, userData] of namesR.value) {
            authors.set(uid, {
                userName: userData.userName,
                guestName: userData.guestName,
                avatar: avatarsR.value.get(uid) ?? null,
                isOnline: online.has(uid),
            });
        }
        return ok(authors);
    }
}

/** The live ones of `entries` at `nowMs`, in feed order (`group`, then `postId` DESC), cut to what a list holds. */
function toFeedOrder(entries: FeedEntry[], nowMs: number): FeedEntry[] {
    return entries
        .filter(entry => entry.createdAtMs + POST_LIFETIME_MS > nowMs)
        .sort((a, b) => a.group - b.group || b.postId - a.postId)
        .slice(0, FEED_LIST_MAX);
}

/** Does `entry` come strictly after `cursor` in feed order (`group`, then `postId` DESC)? */
function isAfter(entry: FeedEntry, cursor: FeedCursor): boolean {
    return entry.group > cursor.group || (entry.group === cursor.group && entry.postId < cursor.postId);
}

/**
 * The feed cursor is opaque to the client: base64url of `<group>|<postId>`. base64url keeps it
 * inside the character set the raw-body filter lets through.
 */
function encodeFeedCursor(entry: FeedEntry): string {
    return Buffer.from(`${entry.group}|${entry.postId}`, 'utf8').toString('base64url');
}

/**
 * null -> the first page. Anything that is not a cursor this service handed out is an input
 * error rather than a quiet restart at the first page, which a client would append to its
 * list a second time.
 */
function decodeFeedCursor(cursor: string | null): Result<FeedCursor | null, ApiError> {
    if (cursor === null) {
        return ok(null);
    }
    const parts = /^([0-3])\|(\d{1,15})$/.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!parts) {
        return err(new InputValidationError('Invalid paging cursor'));
    }
    const group: FeedGroup = Number(parts[1]);
    return ok({group, postId: Number(parts[2])});
}

/** The comment cursor: base64url of the last comment's id. */
function encodeCommentCursor(row: CommentRow): string {
    return Buffer.from(`${row.commentId}`, 'utf8').toString('base64url');
}

/** Same contract as `decodeFeedCursor`. */
function decodeCommentCursor(cursor: string | null): Result<number | null, ApiError> {
    if (cursor === null) {
        return ok(null);
    }
    const text = Buffer.from(cursor, 'base64url').toString('utf8');
    if (!/^\d{1,15}$/.test(text)) {
        return err(new InputValidationError('Invalid paging cursor'));
    }
    return ok(Number(text));
}
