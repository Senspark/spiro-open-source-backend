import ILogger from "../../ILogger";
import {IQueryExecutor} from "../../IDatabaseManager";
import {err, ok, Result} from "neverthrow";
import {TokenType} from "../../../types/TokenType";
import {UserBalances} from "../../../models/User";
import {DatabaseError} from "../../../types/Errors";
import {DailyZenPoint} from "../../../data/CommunityData";

export class UserBalanceRepo {

    private static readonly PUSH_BALANCE_SQL =
        `INSERT INTO user_balance (uid, token_type, amount, updated_at) 
         VALUES ($1, $2, $3, NOW()) 
         ON CONFLICT (uid, token_type) 
         DO UPDATE SET amount = $3, updated_at = NOW()`;

    /**
     * Same override as PUSH_BALANCE_SQL, plus in the same statement: the increase over the
     * stored balance is added to today's (UTC) row of user_zenpoint_daily. A push that lowers
     * or keeps the balance writes no daily row. `old` locks the balance row so two concurrent
     * pushes cannot both count the same increase.
     */
    private static readonly PUSH_ZEN_POINT_SQL =
        `WITH old AS (SELECT amount
                      FROM user_balance
                      WHERE uid = $1
                        AND token_type = $2
                          FOR UPDATE),
              pushed AS (
                  INSERT INTO user_balance (uid, token_type, amount, updated_at)
                      VALUES ($1, $2, $3, NOW())
                      ON CONFLICT (uid, token_type)
                          DO UPDATE SET amount = $3, updated_at = NOW())
         INSERT
         INTO user_zenpoint_daily (uid, earn_date, amount)
         SELECT $1::bigint, (NOW() AT TIME ZONE 'UTC')::date, d.earned
         FROM (SELECT $3::double precision - COALESCE((SELECT amount FROM old), 0) AS earned) d
         WHERE d.earned > 0
         ON CONFLICT (uid, earn_date)
             DO UPDATE SET amount     = user_zenpoint_daily.amount + EXCLUDED.amount,
                           updated_at = NOW()`;

    constructor(
        private readonly logger: ILogger
    ) {
    }

    /**
     * Gets all balances for a user
     * @param uid User ID
     * @param client Query executor
     * @returns Result containing a map of token types to amounts
     */
    async getBalances(
        uid: number,
        client: IQueryExecutor
    ): Promise<Result<UserBalances, DatabaseError>> {
        this.logger.info(`Getting balance for user: uid=${uid}`);

        // Query user balances from database
        const balanceQueryR = await client.query(
            `SELECT token_type, amount
             FROM user_balance
             WHERE uid = $1`,
            [uid]
        );

        if (balanceQueryR.isErr()) {
            return err(balanceQueryR.error);
        }

        // Build balances map from database results
        const balances = new Map<TokenType, number>();
        for (const row of balanceQueryR.value.rows) {
            balances.set(row.token_type as TokenType, Number(row.amount));
        }

        // Ensure all token types have a balance (default to 0)
        for (const tokenType of Object.values(TokenType)) {
            if (!balances.has(tokenType)) {
                balances.set(tokenType, 0);
            }
        }

        this.logger.debug(`Retrieved balances for user ${uid}: ${JSON.stringify(Object.fromEntries(balances))}`);
        return ok(balances);
    }

    /**
     * Pushes (overrides) all balances for a user
     * @param uid User ID
     * @param balances Map of token types to amounts
     * @param client Query executor
     * @returns Result indicating success or failure
     */
    async pushBalances(
        uid: number,
        balances: UserBalances,
        client: IQueryExecutor
    ): Promise<Result<void, DatabaseError>> {
        this.logger.info(`Pushing balances for user: uid=${uid}, balances=${balances.size}`);
        // Ensure balances is a Map
        const balancesMap = balances instanceof Map ? balances : new Map(Object.entries(balances));

        // Use a transaction to update all balances
        for (const [tokenType, amount] of balancesMap.entries()) {
            const upsertResult = await client.query(
                tokenType === TokenType.ZEN_POINT ? UserBalanceRepo.PUSH_ZEN_POINT_SQL : UserBalanceRepo.PUSH_BALANCE_SQL,
                [uid, tokenType, amount]
            );

            if (upsertResult.isErr()) {
                this.logger.error(`Failed to update balance for user ${uid}, token ${tokenType}: ${upsertResult.error.message}`);
                return err(upsertResult.error);
            }
        }

        this.logger.debug(`Successfully updated balances for user ${uid}`);
        return ok(undefined);
    }

    /**
     * The user's `user_zenpoint_daily` rows from `sinceDate` (a UTC `YYYY-MM-DD`, inclusive) on,
     * oldest first. Days the user earned nothing on have no row and are not in the result.
     * Amounts are floored to whole numbers, as the client displays them.
     */
    async getZenPointDaily(
        uid: number,
        sinceDate: string,
        client: IQueryExecutor
    ): Promise<Result<DailyZenPoint[], DatabaseError>> {
        const resR = await client.query(
            `SELECT to_char(earn_date, 'YYYY-MM-DD') AS earn_date, amount
             FROM user_zenpoint_daily
             WHERE uid = $1
               AND earn_date >= $2::date
             ORDER BY earn_date`,
            [uid, sinceDate]
        );

        if (resR.isErr()) {
            this.logger.error(`Failed to get daily zen points for user ${uid} since ${sinceDate}: ${resR.error.message}`);
            return err(resR.error);
        }

        return ok(resR.value.rows.map(row => ({
            date: row.earn_date as string,
            zenPoint: Math.floor(Number(row.amount) || 0),
        })));
    }

    /**
     * Deletes all balances for a user
     * @param uid User ID
     * @param client Query executor
     * @returns Result indicating success or failure
     */
    async deleteBalances(
        uid: number,
        client: IQueryExecutor
    ): Promise<Result<void, DatabaseError>> {
        this.logger.info(`Deleting all balances for user: uid=${uid}`);

        // Clear all balances for the user
        const clearR = await client.query(
            `DELETE FROM user_balance WHERE uid = $1`,
            [uid]
        );

        if (clearR.isErr()) {
            this.logger.error(`Failed to delete user balances: ${clearR.error.message}`);
            return err(clearR.error);
        }

        this.logger.debug(`Deleted all balances for user ${uid}`);
        return ok(undefined);
    }
}
