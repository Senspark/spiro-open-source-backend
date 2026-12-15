import ILogger from "../../ILogger";
import {IQueryExecutor} from "../../IDatabaseManager";
import {err, ok, Result} from "neverthrow";
import {DatabaseError} from "../../../types/Errors";

export class UserRepo {
    private logger: ILogger;

    constructor(logger: ILogger) {
        this.logger = logger.clone('UserRepo');
    }

    /**
     * Check if a username is available for use
     * @param userName The username to check
     * @param currentUid The current user's UID (to allow keeping their own username)
     * @param client Query executor
     * @returns Result containing true if username is available, false otherwise
     */
    async canUseThisName(
        userName: string,
        currentUid: number,
        client: IQueryExecutor
    ): Promise<Result<boolean, DatabaseError>> {
        this.logger.info(`Checking if username is available: userName=${userName}, uid=${currentUid}`);

        const queryResult = await client.query(
            `SELECT COUNT(*) as count
             FROM user_data
             WHERE user_name = $1
               AND uid != $2`,
            [userName, currentUid]
        );

        if (queryResult.isErr()) {
            return err(queryResult.error);
        }

        const count = parseInt(queryResult.value.rows[0]?.count || '0');
        const available = count === 0;
        this.logger.info(`Username ${userName} available: ${available}`);
        return ok(available);
    }

    /**
     * Change username for a user
     * @param uid User ID
     * @param newUserName New username
     * @param client Query executor
     * @returns Result containing updated user data
     */
    async changeName(
        uid: number,
        newUserName: string,
        client: IQueryExecutor
    ): Promise<Result<boolean, DatabaseError>> {
        // Update the username and return the updated data
        const queryResult = await client.query(
            `UPDATE user_data
             SET user_name = $1,
                 updated_at = CURRENT_TIMESTAMP
             WHERE uid = $2`,
            [newUserName, uid]
        );

        if (queryResult.isErr()) {
            return err(queryResult.error);
        }

        // Best-effort sync of the denormalized user_name on ranking tables, in one round trip.
        // Failures here shouldn't fail the whole username change since user_data was already updated.
        const rankingSyncResult = await client.query(
            `WITH ranking_update AS (
                UPDATE user_ranking_2
                SET user_name = $1
                WHERE uid = $2
            )
             UPDATE user_ranking_lifetime_2
             SET user_name = $1
             WHERE uid = $2`,
            [newUserName, uid]
        );
        if (rankingSyncResult.isErr()) {
            this.logger.error(`Failed to sync user_name on ranking tables for uid=${uid}: ${rankingSyncResult.error.message}`);
        }

        return ok(true);
    }

    /**
     * Check if a user is premium under user_premium_v2's expiry-aware rules:
     * is_active=false -> not premium; is_active=true and is_expired=true -> not premium;
     * otherwise check expired_date (NULL = never expires). Lazily flips is_expired to
     * true once a non-null expired_date has passed.
     */
    async isPremiumV2(
        uid: number,
        client: IQueryExecutor
    ): Promise<Result<boolean, DatabaseError>> {
        const updateResult = await client.query(
            `UPDATE user_premium_v2
             SET is_expired = true, update_at = NOW()
             WHERE uid = $1
               AND is_active = true
               AND is_expired = false
               AND expired_date IS NOT NULL
               AND expired_date <= NOW()`,
            [uid]
        );
        if (updateResult.isErr()) {
            return err(updateResult.error);
        }

        const queryResult = await client.query(
            `SELECT (is_active AND NOT is_expired AND (expired_date IS NULL OR expired_date > NOW())) AS is_premium
             FROM user_premium_v2
             WHERE uid = $1`,
            [uid]
        );
        if (queryResult.isErr()) {
            return err(queryResult.error);
        }
        const found = queryResult.value.rows.length > 0 && queryResult.value.rows[0].is_premium === true;
        return ok(found);
    }
}
