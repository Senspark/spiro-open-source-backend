import pg from 'pg';

/**
 * Integration tests must never create accounts in `user_data`: every insert
 * burns a `user_data_uid_seq` value for good, even when the row is deleted again. Tests
 * borrow existing accounts instead.
 */
export type ExistingUser = {
    uid: number;
    guestName: string;
};

/**
 * `count` existing accounts with no follow edges and no dismissed suggestions in either
 * direction, lowest uid first. Starting from an empty graph keeps assertions exact, and lets
 * `releaseExistingUsers` undo the test by deleting only the rows between these accounts.
 */
export async function borrowExistingUsers(pool: pg.Pool, count: number): Promise<ExistingUser[]> {
    const res = await pool.query(
        `SELECT u.uid, u.guest_name
         FROM user_data u
         WHERE u.guest_name IS NOT NULL
           -- Older databases lack the UNIQUE constraint; a shared guest_name would make
           -- lookups by guest name land on another account.
           AND NOT EXISTS (SELECT 1
                           FROM user_data o
                           WHERE o.guest_name = u.guest_name
                             AND o.uid <> u.uid)
           AND NOT EXISTS (SELECT 1
                           FROM user_follows f
                           WHERE f.follower_id = u.uid
                              OR f.followee_id = u.uid)
           AND NOT EXISTS (SELECT 1
                           FROM user_dismissed_suggestions d
                           WHERE d.user_id = u.uid
                              OR d.dismissed_id = u.uid)
         ORDER BY u.uid
         LIMIT $1`,
        [count]
    );
    if (res.rows.length < count) {
        throw new Error(`Need ${count} existing users with no follow/dismiss rows, found ${res.rows.length}. ` +
            'Integration tests never create users - point the test at a database with more accounts.');
    }
    return res.rows.map(row => ({uid: Number(row.uid), guestName: row.guest_name}));
}

/**
 * Removes every follow edge, "new follower" post (written by `FollowRepo.follow`) and
 * dismissed suggestion between the borrowed accounts - all of them test-made, since `borrowExistingUsers` only hands out accounts with none. Rows linking
 * a borrowed account to anybody else are left alone.
 */
export async function releaseExistingUsers(pool: pg.Pool, uids: number[]): Promise<void> {
    if (uids.length === 0) return;
    await pool.query(
        `DELETE
         FROM user_community_post
         WHERE uid = ANY ($1::bigint[])
           AND audience_uid = ANY ($1::bigint[])`,
        [uids]
    );
    await pool.query(
        `DELETE
         FROM user_follows
         WHERE follower_id = ANY ($1::bigint[])
           AND followee_id = ANY ($1::bigint[])`,
        [uids]
    );
    await pool.query(
        `DELETE
         FROM user_dismissed_suggestions
         WHERE user_id = ANY ($1::bigint[])
           AND dismissed_id = ANY ($1::bigint[])`,
        [uids]
    );
}
