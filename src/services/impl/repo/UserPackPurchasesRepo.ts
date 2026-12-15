import ILogger from "../../ILogger";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import {IQueryExecutor} from "../../IDatabaseManager";

export default class UserPackPurchasesRepo {
    constructor(private readonly logger: ILogger) {
    }

    async getActivePackKeys(executor: IQueryExecutor, uid: number): Promise<Result<Set<string>, ApiError>> {
        const sql = `SELECT pack_key
                     FROM user_pack_purchases
                     WHERE uid = $1
                       AND expired_date > CURRENT_DATE;`;
        const resR = await executor.query(sql, [uid]);
        if (resR.isErr()) {
            this.logger.error(`Failed to get pack purchases for uid ${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        return ok(new Set(resR.value.rows.map(row => row.pack_key as string)));
    }

    async recordPurchase(executor: IQueryExecutor, uid: number, packKey: string, days: number): Promise<Result<boolean, ApiError>> {
        const sql = `INSERT INTO user_pack_purchases (uid, pack_key, expired_date, purchase_count)
                     VALUES ($1, $2, CURRENT_DATE + $3::integer, 1)
                     ON CONFLICT (uid, pack_key)
                         DO UPDATE SET expired_date   = CURRENT_DATE + $3::integer,
                                       purchase_count = user_pack_purchases.purchase_count + 1;`;
        const resR = await executor.query(sql, [uid, packKey, days]);
        if (resR.isErr()) {
            this.logger.error(`Failed to record pack purchase for uid ${uid}, packKey ${packKey}, days ${days}: ${resR.error.message}`);
            return err(resR.error);
        }

        return ok(true);
    }
}
