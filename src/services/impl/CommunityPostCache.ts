import {randomUUID} from "node:crypto";
import IRedisDatabase from "../IRedisDatabase";
import ILogger from "../ILogger";
import RedisKeys from "../../data/RedisKeys";
import {CommentRow, FeedEntry, PostPreviewRow, PublicEntry} from "../../data/CommunityPostData";

/**
 * How long a feed list is served before the database is asked for the posts created since -
 * and it is only asked when somebody published in the meantime (see `bumpPublic`). It is what
 * brings somebody else's new post into a feed: their publish does not bump anything of the
 * reader's (see the class doc).
 */
const FEED_REFRESH_SECONDS = 30;

/**
 * How long a feed list is served without the database being asked when nobody published. It
 * bounds a post whose `bumpPublic` never reached Redis.
 */
const FEED_IDLE_REFRESH_SECONDS = 5 * 60;

/**
 * How long a feed list is kept without being checked against the database: a user who comes
 * back later than that gets a list built from scratch.
 */
const FEED_LIST_TTL_SECONDS = 24 * 60 * 60;

/** Upper bound of the public list's life; a public post published before that replaces it sooner. */
const PUBLIC_LIST_TTL_SECONDS = 60 * 60;

/** Upper bound of a cached post preview's life - what bounds a change that never reached `dropPreview`. */
const PREVIEW_TTL_SECONDS = 30;

/** Upper bound of a cached comment page's life - what bounds a change that never reached `bump*`. */
const COMMENT_PAGE_TTL_SECONDS = 5 * 60;

/**
 * How long a version lives. It has to outlive every page stamped before it was written, or
 * the version falling back to `NO_VERSION` would make such a page read as current again.
 */
const VERSION_TTL_SECONDS = 24 * 60 * 60;

/** The version of something that was never bumped (or whose version expired). */
const NO_VERSION = '0';

/** The feed of one user as cached: which posts, in feed order. */
export type CachedFeedList = {
    entries: FeedEntry[];
    /** `FeedEntries.nowMs` of the last read of the database: the next one asks for what came after */
    readAtMs: number;
    /** when `entries` were last written to Redis (epoch ms) - see `touchFeedList` */
    entriesStoredAtMs: number;
};

/** What a feed list lookup found. */
export type FeedListRead = {
    /** null when there is none (or Redis could not answer) */
    list: CachedFeedList | null;
    /**
     * false when the database has to be asked for new posts: its user was bumped, or the list
     * aged and somebody published since it was read
     */
    isFresh: boolean;
    /** as in `CacheRead`, for the version of the user's feed */
    stamp: string | null;
    /** as in `CacheRead`, for the version of the public posts */
    publicStamp: string | null;
};

/** The newest live public posts as cached, newest first. */
export type CachedPublicList = {
    entries: PublicEntry[];
    /** `PublicEntries.nowMs` of the read of the database the entries come from */
    readAtMs: number;
    /** the version of the public posts they were read under; null when Redis could not say */
    stamp: string | null;
};

/** What a public list lookup found. */
export type PublicListRead = {
    /** null when there is none that is still current (or Redis could not answer) */
    list: CachedPublicList | null;
    /** as in `CacheRead` */
    stamp: string | null;
};

/** One page of a post's comments as cached, uids only. */
export type CachedCommentPage = {
    rows: CommentRow[];
    hasMore: boolean;
    nextCursor: string | null;
};

/**
 * What a cache lookup found. `stamp` is the version of the data at the time of the lookup -
 * hand it back to `store*` with the page read from the database after it. null when Redis
 * could not answer: the page then must not be stored.
 */
export type CacheRead<T> = {
    page: T | null;
    stamp: string | null;
};

/**
 * Redis-backed cache of what the client polls: the feed list of each user, the preview of each
 * post, and the comments of a post (one page per post and cursor, shared by every reader).
 *
 * The feed list is which posts a user's feed holds and in what order - never what a post
 * shows. Counts and the caller's flags are read from the database on every request. A list is
 * not rebuilt: the posts created since its last read are added to it, each in the group it
 * has at that moment, and a post stays where it was put until it expires. The database is
 * asked for those new posts at once after a `bumpUserFeeds` of its user - they published, a
 * follow edge of theirs changed, or a private post was written for them - and otherwise when
 * the list is older than `FEED_REFRESH_SECONDS` and somebody published a public post since it
 * was read (`bumpPublic`). What other users publish bumps nothing of mine: it reaches my feed
 * at the next refresh. While nobody publishes, a list is served as it is.
 *
 * A list is two values: its entries (`[postId, uid, group, createdAtMs]` each), written only
 * when they change, and a small one saying when and under which versions they were last
 * checked against the database.
 *
 * The public list is the newest live public posts, the same for every reader: where a new
 * feed list takes the posts of everybody its reader has no tie to. It is a hit only while
 * nobody published since it was read.
 *
 * A comment page is never edited or deleted. It is stored with a stamp - the version of its
 * post - and is a hit only while that version is still the same; `bumpComments` gives the
 * version a new value and so turns every page built from it into a miss at once.
 *
 * The stamp is read *before* the database, in the same MGET as the entry. A reader that
 * queried the database before a write therefore stores under the old version: such a comment
 * page or public list is never served, such a feed list is refreshed on its next read.
 *
 * A post's preview (its first likers and commenters) is the same for every reader. It is
 * dropped on every like and comment on the post (`dropPreview`) and expires on its own soon.
 *
 * Entries hold uids only. Names, avatars and online flags are attached on every read from
 * their own caches, so a rename or somebody going offline never has to reach this one.
 *
 * Every method swallows Redis failures and reports them as a miss: the cache is an
 * optimisation in front of the database, never the source of truth.
 */
export default class CommunityPostCache {
    private readonly logger: ILogger;

    constructor(private readonly redis: IRedisDatabase, logger: ILogger) {
        this.logger = logger.clone('[CommunityPostCache]');
    }

    async readFeedList(uid: number): Promise<FeedListRead> {
        const pageKey = feedListKey(uid);
        try {
            const resR = await this.redis.fields.mGet(
                [userFeedVersionKey(uid), RedisKeys.COMMUNITY_POST.PUBLIC_VERSION, feedMetaKey(uid), pageKey]);
            if (resR.isErr()) {
                this.logger.error(`Failed to read ${pageKey}: ${resR.error.message}`);
                return {list: null, isFresh: false, stamp: null, publicStamp: null};
            }
            const stamp = resR.value[0] ?? NO_VERSION;
            const publicStamp = resR.value[1] ?? NO_VERSION;
            const rawMeta = resR.value[2];
            const rawEntries = resR.value[3];
            // One without the other is a list whose other half expired or was never written.
            if (!rawMeta || !rawEntries) {
                return {list: null, isFresh: false, stamp, publicStamp};
            }
            const meta = JSON.parse(rawMeta);
            const entries = toFeedEntries(JSON.parse(rawEntries));
            if (!isFeedMeta(meta) || entries === null) {
                this.logger.error(`Malformed cached feed list ${pageKey}, treating as a cache miss`);
                return {list: null, isFresh: false, stamp, publicStamp};
            }
            const ageMs = Date.now() - meta.storedAtMs;
            const isFresh = meta.stamp === stamp && (ageMs < FEED_REFRESH_SECONDS * 1000
                || (meta.publicStamp === publicStamp && ageMs < FEED_IDLE_REFRESH_SECONDS * 1000));
            return {
                list: {entries, readAtMs: meta.readAtMs, entriesStoredAtMs: meta.entriesStoredAtMs},
                isFresh, stamp, publicStamp,
            };
        } catch (e) {
            this.logger.error(`Error reading ${pageKey}: ${e instanceof Error ? e.message : String(e)}`);
            return {list: null, isFresh: false, stamp: null, publicStamp: null};
        }
    }

    /**
     * @param stamp       `FeedListRead.stamp` of the lookup the list was built after
     * @param publicStamp the version of the public posts read before the database was: null
     *                    when it is not known, which has the list refreshed once it aged
     * @param readAtMs    `CachedFeedList.readAtMs`
     */
    async storeFeedList(uid: number, stamp: string, publicStamp: string | null, entries: FeedEntry[], readAtMs: number): Promise<void> {
        const pageKey = feedListKey(uid);
        try {
            const tuples = entries.map(entry => [entry.postId, entry.uid, entry.group, entry.createdAtMs]);
            // The entries first: what says they are current must never be there without them.
            const resR = await this.redis.fields.setWithTTL(pageKey, JSON.stringify(tuples), FEED_LIST_TTL_SECONDS);
            if (resR.isErr()) {
                this.logger.error(`Failed to cache ${pageKey}: ${resR.error.message}`);
                return;
            }
            await this.storeFeedMeta(uid, stamp, publicStamp, readAtMs, Date.now());
        } catch (e) {
            this.logger.error(`Error caching ${pageKey}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /**
     * The database was asked and `list` holds the same entries as before: only when it was
     * read is written, not the entries again - unless they are halfway to expiring, so that a
     * list which never changes still lives as long as it is used.
     *
     * @param list     the list as `readFeedList` handed it out
     * @param readAtMs `FeedEntries.nowMs` of the read that found nothing new
     */
    async touchFeedList(uid: number, stamp: string, publicStamp: string | null, list: CachedFeedList, readAtMs: number): Promise<void> {
        if (Date.now() - list.entriesStoredAtMs > FEED_LIST_TTL_SECONDS * 1000 / 2) {
            await this.storeFeedList(uid, stamp, publicStamp, list.entries, readAtMs);
            return;
        }
        try {
            await this.storeFeedMeta(uid, stamp, publicStamp, readAtMs, list.entriesStoredAtMs);
        } catch (e) {
            this.logger.error(`Error caching ${feedMetaKey(uid)}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    async readPublicList(): Promise<PublicListRead> {
        const pageKey = RedisKeys.COMMUNITY_POST.PUBLIC_LIST;
        try {
            const resR = await this.redis.fields.mGet([RedisKeys.COMMUNITY_POST.PUBLIC_VERSION, pageKey]);
            if (resR.isErr()) {
                this.logger.error(`Failed to read ${pageKey}: ${resR.error.message}`);
                return {list: null, stamp: null};
            }
            const stamp = resR.value[0] ?? NO_VERSION;
            const raw = resR.value[1];
            if (!raw) {
                return {list: null, stamp};
            }
            const entry = JSON.parse(raw);
            if (entry?.stamp !== stamp) {
                return {list: null, stamp};
            }
            const entries = toPublicEntries(entry.entries);
            if (entries === null || typeof entry.readAtMs !== 'number') {
                this.logger.error(`Malformed cached public list ${pageKey}, treating as a cache miss`);
                return {list: null, stamp};
            }
            return {list: {entries, readAtMs: entry.readAtMs, stamp}, stamp};
        } catch (e) {
            this.logger.error(`Error reading ${pageKey}: ${e instanceof Error ? e.message : String(e)}`);
            return {list: null, stamp: null};
        }
    }

    /**
     * @param stamp `PublicListRead.stamp` of the lookup the list was read from the database after
     */
    async storePublicList(stamp: string, entries: PublicEntry[], readAtMs: number): Promise<void> {
        const pageKey = RedisKeys.COMMUNITY_POST.PUBLIC_LIST;
        try {
            const tuples = entries.map(entry => [entry.postId, entry.uid, entry.createdAtMs]);
            const resR = await this.redis.fields.setWithTTL(
                pageKey, JSON.stringify({stamp, readAtMs, entries: tuples}), PUBLIC_LIST_TTL_SECONDS);
            if (resR.isErr()) {
                this.logger.error(`Failed to cache ${pageKey}: ${resR.error.message}`);
            }
        } catch (e) {
            this.logger.error(`Error caching ${pageKey}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /** The cached previews among `postIds`, by post id; a post that is not in the answer has to be loaded. */
    async readPreviews(postIds: number[]): Promise<Map<number, PostPreviewRow>> {
        const previews = new Map<number, PostPreviewRow>();
        if (postIds.length === 0) {
            return previews;
        }
        try {
            const resR = await this.redis.fields.mGet(postIds.map(previewKey));
            if (resR.isErr()) {
                this.logger.error(`Failed to read the previews of ${postIds.length} posts: ${resR.error.message}`);
                return previews;
            }
            resR.value.forEach((raw, i) => {
                if (!raw) {
                    return;
                }
                const preview = JSON.parse(raw);
                if (isPreview(preview) && preview.postId === postIds[i]) {
                    previews.set(postIds[i], preview);
                }
            });
        } catch (e) {
            this.logger.error(`Error reading the previews of ${postIds.length} posts: ${e instanceof Error ? e.message : String(e)}`);
        }
        return previews;
    }

    async storePreviews(previews: PostPreviewRow[]): Promise<void> {
        try {
            const results = await Promise.all(previews.map(preview =>
                this.redis.fields.setWithTTL(previewKey(preview.postId), JSON.stringify(preview), PREVIEW_TTL_SECONDS)));
            const failed = results.find(resR => resR.isErr());
            if (failed?.isErr()) {
                this.logger.error(`Failed to cache post previews: ${failed.error.message}`);
            }
        } catch (e) {
            this.logger.error(`Error caching post previews: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /** `postId` got or lost a like, or got a comment: its preview may have changed, for every reader. */
    async dropPreview(postId: number): Promise<void> {
        try {
            const resR = await this.redis.fields.del(previewKey(postId));
            if (resR.isErr()) {
                this.logger.error(`Failed to drop the preview of post ${postId}, it is stale until it expires: ${resR.error.message}`);
            }
        } catch (e) {
            this.logger.error(`Error dropping the preview of post ${postId}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    async readCommentPage(postId: number, cursorKey: string): Promise<CacheRead<CachedCommentPage>> {
        return this.read([commentVersionKey(postId)], commentPageKey(postId, cursorKey), isCommentPage);
    }

    /**
     * @param ttlMs how long the page can stay true at most: until its post expires
     */
    async storeCommentPage(postId: number, cursorKey: string, stamp: string, page: CachedCommentPage, ttlMs: number): Promise<void> {
        await this.store(commentPageKey(postId, cursorKey), stamp, page, ttlMs, COMMENT_PAGE_TTL_SECONDS);
    }

    /**
     * The feed list of each of `uids` has to pick up new posts right now, not at its next
     * refresh: they published (and must see it at once), a follow edge of theirs changed, or a
     * private post was written for them.
     */
    async bumpUserFeeds(uids: number[]): Promise<void> {
        await this.bump(uids.map(userFeedVersionKey));
    }

    /**
     * Somebody published a public post: every feed list has to pick it up at its next refresh,
     * and the public list is no longer the newest posts.
     */
    async bumpPublic(): Promise<void> {
        await this.bump([RedisKeys.COMMUNITY_POST.PUBLIC_VERSION]);
    }

    /** `postId` got a comment: its comment pages changed, for every reader. */
    async bumpComments(postId: number): Promise<void> {
        await this.bump([commentVersionKey(postId)]);
    }

    private async storeFeedMeta(uid: number, stamp: string, publicStamp: string | null, readAtMs: number, entriesStoredAtMs: number): Promise<void> {
        const metaKey = feedMetaKey(uid);
        const resR = await this.redis.fields.setWithTTL(
            metaKey, JSON.stringify({stamp, publicStamp, storedAtMs: Date.now(), readAtMs, entriesStoredAtMs}), FEED_LIST_TTL_SECONDS);
        if (resR.isErr()) {
            this.logger.error(`Failed to cache ${metaKey}: ${resR.error.message}`);
        }
    }

    private async read<T>(versionKeys: string[], pageKey: string, isPage: (page: unknown) => page is T): Promise<CacheRead<T>> {
        try {
            const resR = await this.redis.fields.mGet([...versionKeys, pageKey]);
            if (resR.isErr()) {
                this.logger.error(`Failed to read ${pageKey}: ${resR.error.message}`);
                return {page: null, stamp: null};
            }
            const stamp = resR.value.slice(0, versionKeys.length).map(version => version ?? NO_VERSION).join('/');
            const raw = resR.value[versionKeys.length];
            if (!raw) {
                return {page: null, stamp};
            }
            const entry = JSON.parse(raw);
            if (entry?.stamp !== stamp) {
                return {page: null, stamp};
            }
            if (!isPage(entry.page)) {
                this.logger.error(`Malformed cached page ${pageKey}, treating as a cache miss`);
                return {page: null, stamp};
            }
            return {page: entry.page, stamp};
        } catch (e) {
            this.logger.error(`Error reading ${pageKey}: ${e instanceof Error ? e.message : String(e)}`);
            return {page: null, stamp: null};
        }
    }

    private async store(pageKey: string, stamp: string, page: object, ttlMs: number, maxTtlSeconds: number): Promise<void> {
        // Rounded down: a page may go early, never outlive what it was built from.
        const ttlSeconds = Math.min(maxTtlSeconds, Math.floor(ttlMs / 1000));
        if (!(ttlSeconds >= 1)) {
            return;
        }
        try {
            const resR = await this.redis.fields.setWithTTL(pageKey, JSON.stringify({stamp, page}), ttlSeconds);
            if (resR.isErr()) {
                this.logger.error(`Failed to cache ${pageKey}: ${resR.error.message}`);
            }
        } catch (e) {
            this.logger.error(`Error caching ${pageKey}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /** Give each of `versionKeys` a value it never had. */
    private async bump(versionKeys: string[]): Promise<void> {
        try {
            const version = randomUUID();
            const results = await Promise.all(
                versionKeys.map(key => this.redis.fields.setWithTTL(key, version, VERSION_TTL_SECONDS)));
            results.forEach((resR, i) => {
                if (resR.isErr()) {
                    this.logger.error(`Failed to bump ${versionKeys[i]}, its pages are stale until they expire: ${resR.error.message}`);
                }
            });
        } catch (e) {
            this.logger.error(`Error bumping ${versionKeys.join(', ')}: ${e instanceof Error ? e.message : String(e)}`);
        }
    }
}

function userFeedVersionKey(uid: number): string {
    return `${RedisKeys.COMMUNITY_POST.USER_FEED_VERSION_PREFIX}:${uid}`;
}

function feedListKey(uid: number): string {
    return `${RedisKeys.COMMUNITY_POST.FEED_LIST_PREFIX}:${uid}`;
}

function feedMetaKey(uid: number): string {
    return `${RedisKeys.COMMUNITY_POST.FEED_META_PREFIX}:${uid}`;
}

function previewKey(postId: number): string {
    return `${RedisKeys.COMMUNITY_POST.PREVIEW_PREFIX}:${postId}`;
}

function commentVersionKey(postId: number): string {
    return `${RedisKeys.COMMUNITY_POST.COMMENT_VERSION_PREFIX}:${postId}`;
}

function commentPageKey(postId: number, cursorKey: string): string {
    return `${RedisKeys.COMMUNITY_POST.COMMENT_PAGE_PREFIX}:${postId}:${cursorKey}`;
}

/* eslint-disable  @typescript-eslint/no-explicit-any */
function isFeedMeta(meta: any): meta is { stamp: string, publicStamp: string | null, storedAtMs: number, readAtMs: number, entriesStoredAtMs: number } {
    return typeof meta?.stamp === 'string' && typeof meta?.storedAtMs === 'number'
        && typeof meta?.readAtMs === 'number' && typeof meta?.entriesStoredAtMs === 'number';
}

/** Is `value` a list of tuples of `size` numbers each - what the entries of a list are stored as? */
function isTuples(value: any, size: number): value is number[][] {
    return Array.isArray(value) && value.every((tuple: any) =>
        Array.isArray(tuple) && tuple.length === size && tuple.every((field: any) => typeof field === 'number'));
}

/** The stored entries of a feed list -> `FeedEntry`s; null when they are not that. */
function toFeedEntries(value: any): FeedEntry[] | null {
    if (!isTuples(value, 4)) {
        return null;
    }
    return value.map(([postId, uid, group, createdAtMs]) => ({postId, uid, group, createdAtMs}));
}

/** The stored entries of the public list -> `PublicEntry`s; null when they are not that. */
function toPublicEntries(value: any): PublicEntry[] | null {
    if (!isTuples(value, 3)) {
        return null;
    }
    return value.map(([postId, uid, createdAtMs]) => ({postId, uid, createdAtMs}));
}

function isPreview(preview: any): preview is PostPreviewRow {
    return typeof preview?.postId === 'number' && Array.isArray(preview?.likerUids) && Array.isArray(preview?.commenterUids);
}

function isCommentPage(page: any): page is CachedCommentPage {
    return Array.isArray(page?.rows) && typeof page?.hasMore === 'boolean';
}
