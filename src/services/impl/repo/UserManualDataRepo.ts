import ILogger from "../../ILogger";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import {IQueryExecutor} from "../../IDatabaseManager";
import {ManualData} from "../../../data/ManualData";

export default class UserManualDataRepo {
    constructor(private readonly logger: ILogger) {
    }

    async getManualData(executor: IQueryExecutor, uid: number): Promise<Result<ManualData | null, ApiError>> {
        const sql = `SELECT data FROM user_manual_data WHERE uid = $1;`;
        const resR = await executor.query(sql, [uid]);
        if (resR.isErr()) {
            this.logger.error(`Failed to get manual data for uid ${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        if (resR.value.rows.length === 0) {
            return ok(null);
        }

        return ok(resR.value.rows[0].data as ManualData);
    }

    async pushManualData(executor: IQueryExecutor, uid: number, data: ManualData): Promise<Result<boolean, ApiError>> {
        const sql = `INSERT INTO user_manual_data (uid, data)
                     VALUES ($1, $2::jsonb)
                     ON CONFLICT (uid)
                         DO UPDATE SET data = EXCLUDED.data;`;
        const resR = await executor.query(sql, [uid, JSON.stringify(data)]);
        if (resR.isErr()) {
            this.logger.error(`Failed to push manual data for uid ${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        return ok(true);
    }
}
