/**
 * Community post (feed) data types.
 *
 * Like the follow system, the repo layer speaks uids only; the service turns each uid into
 * the display names, avatar and online flag the client contract uses.
 */

/**
 * `type` of the private post the server writes for a user each time somebody follows them
 * (see `FollowRepo.follow`). Its author is the follower, its `data` is empty, and only the
 * followed user ever gets it. Written once per follower, and only when the followed user does
 * not follow the follower at the time. Reserved: a client cannot publish a post of this type.
 */
export const NEW_FOLLOWER_POST_TYPE = 'NewFollower';

/**
 * Which part of the feed a post is in, relative to the caller. The number is the sort order
 * of the feed: the lower, the earlier.
 */
export enum FeedGroup {
    /** the first posts of users the caller follows - two per follow, counted when they enter the feed */
    JustFollowed = 0,
    /** the caller's own posts, and the private posts written for the caller */
    Mine = 1,
    /** posts of the caller's friends: they follow each other */
    Friend = 2,
    /** everything else */
    Other = 3,
}

/** A post straight out of the database, with the caller's relationship to it and its author. */
export type PostRow = {
    postId: number;
    /** the author */
    uid: number;
    type: string;
    /** free text of the client; the server only stores it */
    data: string;
    likeCount: number;
    commentCount: number;
    /** ISO-8601 UTC */
    createdAt: string;
    /** the caller liked this post */
    isLiked: boolean;
    /** the caller follows the author */
    isFollowing: boolean;
    /** the author follows the caller */
    isFollowMe: boolean;
    /** null for a public post; otherwise the only user who gets this post, in their feed */
    audienceUid: number | null;
};

/**
 * One post of a user's cached feed list (see `CommunityPostCache`): where it stands in the
 * feed, nothing of what it shows. `group` is decided once, when the post enters the list.
 */
export type FeedEntry = {
    postId: number;
    /** the author */
    uid: number;
    group: FeedGroup;
    /** when the post was created (epoch ms) - what says when it is past its lifetime */
    createdAtMs: number;
};

/** What `CommunityPostRepo.getFeedEntries` read, and when on the database clock. */
export type FeedEntries = {
    entries: FeedEntry[];
    /** the database's NOW() of the read (epoch ms): the next read asks for what came after it */
    nowMs: number;
};

/**
 * A public post as the feed of anybody can take it: a `FeedEntry` before it has a group, which
 * only a reader gives it.
 */
export type PublicEntry = Omit<FeedEntry, 'group'>;

/** What `CommunityPostRepo.getPublicEntries` read, and when on the database clock. */
export type PublicEntries = {
    entries: PublicEntry[];
    /** the database's NOW() of the read (epoch ms) */
    nowMs: number;
};

/**
 * Keyset position in the feed - the last post a page ended on. The next page starts strictly
 * after it in the feed order (`group`, then `postId` DESC).
 */
export type FeedCursor = {
    group: FeedGroup;
    postId: number;
};

/** Somebody shown next to a post or a comment. */
export type PostAuthor = {
    userName: string;
    guestName: string;
    /** dash-separated avatar string, same format as `PullAvatar`; null when never saved */
    avatar: string | null;
    isOnline: boolean;
};

/** A post as the client receives it (snake_cased at the handler boundary). */
export type CommunityPost = {
    postId: number;
    author: PostAuthor;
    type: string;
    data: string;
    likeCount: number;
    commentCount: number;
    createdAt: string;
    isLiked: boolean;
    isMine: boolean;
    isFollowing: boolean;
    isFollowMe: boolean;
    /** only the caller gets this post: it was written for them, e.g. "author followed you" */
    isPrivate: boolean;
    /**
     * the caller may comment: the post is their own, or its author is a friend (mutual follow).
     * Always false on a private post
     */
    canComment: boolean;
    /** the first users who liked the post, earliest like first - at most 3 */
    firstLikers: PostAuthor[];
    /** the first users who commented on the post, earliest first, each of them once - at most 3 */
    firstCommenters: PostAuthor[];
    /** the earliest comment of the post; null when it has none */
    firstComment: PostComment | null;
};

/** Payload of `/api/community/post/feed`. */
export type FeedData = {
    posts: CommunityPost[];
    hasMore: boolean;
    /** opaque cursor for the next page; null when there is none */
    nextCursor: string | null;
};

/** The state of a post's likes after a like / unlike. */
export type LikeResult = {
    isLiked: boolean;
    likeCount: number;
};

/** A comment straight out of the database. */
export type CommentRow = {
    commentId: number;
    /** who wrote it */
    uid: number;
    content: string;
    /** ISO-8601 UTC */
    createdAt: string;
};

/**
 * Who reacted to a post first, as uids - what the feed shows of the likes and comments
 * without loading them (see `CommunityPostRepo.getPostPreviews`).
 */
export type PostPreviewRow = {
    postId: number;
    /** earliest like first */
    likerUids: number[];
    /** earliest comment first, each user once */
    commenterUids: number[];
    /** the earliest comment; null when the post has none */
    firstComment: CommentRow | null;
};

/** What `CommunityPostRepo.addComment` found, and the comment when it was written. */
export type AddCommentRow = {
    /** false when there is no such post, or it is past its lifetime */
    postFound: boolean;
    /** null when the caller may not comment on the post */
    comment: CommentRow | null;
    /** the post's comment count after the write; 0 when nothing was written */
    commentCount: number;
};

/** A comment as the client receives it. */
export type PostComment = {
    commentId: number;
    author: PostAuthor;
    content: string;
    createdAt: string;
    isMine: boolean;
};

/** Payload of `/api/community/post/comment`. */
export type AddCommentData = {
    comment: PostComment;
    commentCount: number;
};

/** Payload of `/api/community/post/comments`. */
export type CommentData = {
    comments: PostComment[];
    hasMore: boolean;
    /** opaque cursor for the next page; null when there is none */
    nextCursor: string | null;
};
