import ILogger from "../../ILogger";
import {IQueryExecutor} from "../../IDatabaseManager";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import {UserData} from "../../../data/UserData";

export default class UserDataRepo {
    private readonly logger: ILogger;

    constructor(logger: ILogger) {
        this.logger = logger.clone('[UserDataRepo]');
    }

    /**
     * Read the identity fields of a single user.
     * @returns the row, or null when no user_data row exists for this uid
     */
    async getUserData(executor: IQueryExecutor, uid: number): Promise<Result<UserData | null, ApiError>> {
        const sql = `SELECT uid, user_name, guest_name
                     FROM user_data
                     WHERE uid = $1`;
        const resR = await executor.query(sql, [uid]);
        if (resR.isErr()) {
            this.logger.error(`Failed to load user_data for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }

        const row = resR.value.rows[0];
        if (!row) {
            return ok(null);
        }
        return ok(toUserData(row));
    }

    /**
     * Read the identity fields of a single user by their public `guest_name`.
     *
     * Deliberately not `user_login()`: this resolves *any* user (usually somebody other
     * than the caller), so it must not touch last_login or the access log.
     * @returns the row, or null when no user_data row carries this guest_name
     */
    async getUserDataByGuestName(executor: IQueryExecutor, guestName: string): Promise<Result<UserData | null, ApiError>> {
        const sql = `SELECT uid, user_name, guest_name
                     FROM user_data
                     WHERE guest_name = $1`;
        const resR = await executor.query(sql, [guestName]);
        if (resR.isErr()) {
            this.logger.error(`Failed to load user_data for guestName=${guestName}: ${resR.error.message}`);
            return err(resR.error);
        }

        const row = resR.value.rows[0];
        if (!row) {
            return ok(null);
        }
        return ok(toUserData(row));
    }

    /**
     * Read the identity fields of many users in one query - for list/feed features that
     * would otherwise fire one lookup per row. Missing uids are simply absent from the
     * result.
     */
    async getUserDataByUids(executor: IQueryExecutor, uids: number[]): Promise<Result<UserData[], ApiError>> {
        if (uids.length === 0) {
            return ok([]);
        }
        const sql = `SELECT uid, user_name, guest_name
                     FROM user_data
                     WHERE uid = ANY ($1::bigint[])`;
        const resR = await executor.query(sql, [uids]);
        if (resR.isErr()) {
            this.logger.error(`Failed to load user_data for ${uids.length} uids: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok((resR.value.rows as any[]).map(toUserData));
    }
}

function toUserData(row: any): UserData {
    return {
        uid: Number(row.uid),
        userName: row.user_name ?? '',
        guestName: row.guest_name ?? '',
    };
}
