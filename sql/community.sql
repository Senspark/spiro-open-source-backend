-- Community: follow graph. Run after account.sql (FK -> user_data).
CREATE TABLE IF NOT EXISTS user_follows
(
    follower_id BIGINT      NOT NULL REFERENCES user_data (uid) ON DELETE CASCADE,
    followee_id BIGINT      NOT NULL REFERENCES user_data (uid) ON DELETE CASCADE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    PRIMARY KEY (follower_id, followee_id),
    CHECK (follower_id <> followee_id)          -- no self-follow
);

COMMENT ON TABLE user_follows IS 'One row per follow edge: follower_id follows followee_id';

-- reverse lookup: "who follows me", follower list ordered newest first
CREATE INDEX IF NOT EXISTS idx_user_follows_followee ON user_follows (followee_id, follower_id);
-- list ordering (newest follow first) for both directions
CREATE INDEX IF NOT EXISTS idx_user_follows_follower_created ON user_follows (follower_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_follows_followee_created ON user_follows (followee_id, created_at DESC);

-- Community: suggestions a user dismissed from the discover tab (find_friend). A dismissed
-- user is never suggested to that user again. Run after account.sql (FK -> user_data).
CREATE TABLE IF NOT EXISTS user_dismissed_suggestions
(
    user_id      BIGINT      NOT NULL REFERENCES user_data (uid) ON DELETE CASCADE,
    dismissed_id BIGINT      NOT NULL REFERENCES user_data (uid) ON DELETE CASCADE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    PRIMARY KEY (user_id, dismissed_id),        -- also serves the find_friend NOT EXISTS lookup
    CHECK (user_id <> dismissed_id)             -- nobody is ever suggested to themselves
);

COMMENT ON TABLE user_dismissed_suggestions IS 'One row per dismissed suggestion: user_id never gets dismissed_id suggested again';

-- ON DELETE CASCADE from dismissed_id's side
CREATE INDEX IF NOT EXISTS idx_user_dismissed_suggestions_dismissed ON user_dismissed_suggestions (dismissed_id);


-- Community: posts shared to the feed. Run after account.sql
-- (FK -> user_data). A post is only shown for 4 days after `created_at`; the row itself stays.


CREATE TABLE IF NOT EXISTS user_community_post
(
    post_id       BIGSERIAL PRIMARY KEY,
    uid           BIGINT      NOT NULL REFERENCES user_data (uid) ON DELETE CASCADE,
    type          VARCHAR(50) NOT NULL,
    data          TEXT        NOT NULL DEFAULT '',
    like_count    INT         NOT NULL DEFAULT 0,
    comment_count INT         NOT NULL DEFAULT 0,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    audience_uid  BIGINT      REFERENCES user_data (uid) ON DELETE CASCADE
);

COMMENT ON TABLE user_community_post IS 'One row per shared post; type/data are defined by the client';
-- Do not purge expired private "NewFollower" rows: FollowRepo.follow reads them, expired ones
-- included, to announce a follower to a user only once.
COMMENT ON COLUMN user_community_post.data IS 'Free text of the post, stored and returned as the client sent it';
COMMENT ON COLUMN user_community_post.audience_uid IS 'NULL: a public post. Otherwise a private post, only in the feed of this user - e.g. "uid followed you" (written by FollowRepo.follow)';
COMMENT ON COLUMN user_community_post.like_count IS 'Number of user_post_like rows, kept in step by the statement that writes the like';
COMMENT ON COLUMN user_community_post.comment_count IS 'Number of user_post_comment rows, kept in step by the statement that writes the comment';

-- the feed only reads the posts still inside their 4-day window
CREATE INDEX IF NOT EXISTS idx_user_community_post_created ON user_community_post (created_at DESC);
-- "my live posts", for finding who interacted with them; also ON DELETE CASCADE from user_data
CREATE INDEX IF NOT EXISTS idx_user_community_post_uid_created ON user_community_post (uid, created_at DESC);
-- "the private posts written for me" in the feed, and "was I already written one about this follower";
-- also ON DELETE CASCADE from audience_uid's side
CREATE INDEX IF NOT EXISTS idx_user_community_post_audience ON user_community_post (audience_uid, uid) WHERE audience_uid IS NOT NULL;

-- Community: who liked which post. One like per user per post.
CREATE TABLE IF NOT EXISTS user_post_like
(
    post_id    BIGINT      NOT NULL REFERENCES user_community_post (post_id) ON DELETE CASCADE,
    uid        BIGINT      NOT NULL REFERENCES user_data (uid) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    PRIMARY KEY (post_id, uid)                  -- also serves the "did I like this post" lookup
);

COMMENT ON TABLE user_post_like IS 'One row per like: uid liked post_id';

-- ON DELETE CASCADE from uid's side
CREATE INDEX IF NOT EXISTS idx_user_post_like_uid ON user_post_like (uid);
-- "the first users who liked this post" (CommunityPostRepo.getPostPreviews)
CREATE INDEX IF NOT EXISTS idx_user_post_like_post_created ON user_post_like (post_id, created_at, uid);

-- Community: every like a user's posts ever received, kept for the "likes" achievement. A row is
-- written the first time a user likes a post (by CommunityPostRepo.like, in the same statement as
-- the like) and is never deleted: `still_liked` flips to FALSE when the user takes the like back
-- and back to TRUE if they like again, so a like/unlike loop by the same user stays one row,
-- counted once. `liked_at` is the first time that user liked that post and never changes.
-- `author_uid` is the post's author, copied here so a user's total likes count without a join.
-- Run after account.sql (FK -> user_data) and user_community_post above.
CREATE TABLE IF NOT EXISTS user_post_like_ever
(
    post_id     BIGINT      NOT NULL REFERENCES user_community_post (post_id) ON DELETE CASCADE,
    liker_uid   BIGINT      NOT NULL REFERENCES user_data (uid) ON DELETE CASCADE,
    author_uid  BIGINT      NOT NULL,          -- the post's author, copied to count per author
    still_liked BOOLEAN     NOT NULL DEFAULT TRUE,
    liked_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    PRIMARY KEY (post_id, liker_uid)            -- also serves "did this user ever like this post"
);

COMMENT ON TABLE user_post_like_ever IS 'One row per (post, user) that ever liked; still_liked = the like stands right now';
COMMENT ON COLUMN user_post_like_ever.liked_at IS 'First time the user liked the post; never updated';
COMMENT ON COLUMN user_post_like_ever.author_uid IS 'The post author, copied so a user total likes count needs no join';

-- "every like ever given to a user's posts" (CommunityPostRepo.countPostLikes)
CREATE INDEX IF NOT EXISTS idx_user_post_like_ever_author ON user_post_like_ever (author_uid);
-- ON DELETE CASCADE from liker_uid's side
CREATE INDEX IF NOT EXISTS idx_user_post_like_ever_liker ON user_post_like_ever (liker_uid);

-- Community: the comments of a post. comment_id grows with time, so it is also the list order.
CREATE TABLE IF NOT EXISTS user_post_comment
(
    comment_id BIGSERIAL PRIMARY KEY,
    post_id    BIGINT       NOT NULL REFERENCES user_community_post (post_id) ON DELETE CASCADE,
    uid        BIGINT       NOT NULL REFERENCES user_data (uid) ON DELETE CASCADE,
    content    VARCHAR(300) NOT NULL,
    created_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE user_post_comment IS 'One row per comment: uid wrote content on post_id';

-- comment list of a post, newest first
CREATE INDEX IF NOT EXISTS idx_user_post_comment_post ON user_post_comment (post_id, comment_id DESC);
-- ON DELETE CASCADE from uid's side
CREATE INDEX IF NOT EXISTS idx_user_post_comment_uid ON user_post_comment (uid);

-- Community: the posts that already took a "just followed" priority slot in somebody's feed.
-- After I follow a user, their posts go to the top of my feed until two of them have been
-- served there (see CommunityPostRepo.getFeed); this is the record of the ones served.
CREATE TABLE IF NOT EXISTS user_post_priority_shown
(
    uid       BIGINT      NOT NULL REFERENCES user_data (uid) ON DELETE CASCADE,
    post_id   BIGINT      NOT NULL REFERENCES user_community_post (post_id) ON DELETE CASCADE,
    author_id BIGINT      NOT NULL,             -- the post's author, copied here to count per followed user
    shown_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    PRIMARY KEY (uid, post_id)                  -- also serves the "was this post already served to me" lookup
);

COMMENT ON TABLE user_post_priority_shown IS 'One row per post served to uid in the just-followed part of their feed';

-- "how many priority slots of this followed user did I use"
CREATE INDEX IF NOT EXISTS idx_user_post_priority_shown_author ON user_post_priority_shown (uid, author_id);
-- ON DELETE CASCADE from post_id's side
CREATE INDEX IF NOT EXISTS idx_user_post_priority_shown_post ON user_post_priority_shown (post_id);

-- Community: zen points earned per user per day (UTC). Written by push_balance_v2
-- (UserBalanceRepo.pushBalances): the client pushes its new ZEN_POINT total, and the increase
-- over the stored balance is added to today's row. A drop in the balance (spending) adds
-- nothing. Each day gets its own row; older rows are kept for later queries.
CREATE TABLE IF NOT EXISTS user_zenpoint_daily
(
    uid        BIGINT           NOT NULL REFERENCES user_data (uid) ON DELETE CASCADE,
    earn_date  DATE             NOT NULL,           -- UTC calendar date of the push
    amount     DOUBLE PRECISION NOT NULL DEFAULT 0, -- same type as user_balance.amount
    updated_at TIMESTAMPTZ      NOT NULL DEFAULT NOW(),

    PRIMARY KEY (uid, earn_date)                    -- also serves "this user's earnings by date"
);

COMMENT ON TABLE user_zenpoint_daily IS 'One row per user per UTC day: zen points earned that day, summed from push_balance_v2';

-- Community: name search (FollowRepo.searchUsers / countSearchUsers). The search is
-- `lower(user_name) LIKE '%keyword%'`; a trigram index is the only kind that can serve a
-- "contains" match, for a keyword of 3 characters or more. The queries are correct without
-- it - they just scan user_data - so this is safe to add at any time.
-- CREATE EXTENSION needs a role allowed to install trusted extensions (the database owner is).
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS idx_user_data_user_name_trgm ON user_data USING gin (lower(user_name) gin_trgm_ops);

-- Community: mutual follows ("friends"). A pair becomes friends the moment the second of
-- the two follows the other while the first still follows them. One row per pair, written by
-- FollowRepo.follow / unfollow in the same statement as the edge. The row is never deleted:
-- `still_friend` flips to FALSE when either side unfollows and back to TRUE when the mutual
-- follow is restored; `friend_at` is the first time they ever were friends and never changes.
-- The pair is stored once, ordered: user_low < user_high. Run after account.sql (FK -> user_data).
CREATE TABLE IF NOT EXISTS user_community_friend
(
    user_low     BIGINT      NOT NULL REFERENCES user_data (uid) ON DELETE CASCADE,
    user_high    BIGINT      NOT NULL REFERENCES user_data (uid) ON DELETE CASCADE,
    still_friend BOOLEAN     NOT NULL DEFAULT TRUE,
    friend_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    PRIMARY KEY (user_low, user_high),          -- also serves "friends of user_low"
    CHECK (user_low < user_high)
);

COMMENT ON TABLE user_community_friend IS 'One row per pair that was ever mutually following; still_friend = they are right now';
COMMENT ON COLUMN user_community_friend.friend_at IS 'First time the pair became friends; never updated';

-- "friends of user_high"; also ON DELETE CASCADE from user_high's side
CREATE INDEX IF NOT EXISTS idx_user_community_friend_high ON user_community_friend (user_high, user_low);
