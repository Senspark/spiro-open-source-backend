import ILogger from "../../ILogger";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import {IQueryExecutor} from "../../IDatabaseManager";

/** A `user_subscription` row plus which login providers its owner has linked in `user_link`. */
export type SubscriptionOwnerRow = {
    uid: number;
    subscriptionId: string;
    platform: string;
    status: string;
    expiryTime: Date | null;
    /** owner has a `user_link.google_id` */
    ownerHasGoogle: boolean;
    /** owner has a `user_link.apple_id` */
    ownerHasApple: boolean;
};

export default class UserSubscriptionRepo {
    constructor(private readonly logger: ILogger) {
    }

    /**
     * Looks up a subscription by purchase token and locks its row (`FOR UPDATE`), so call it
     * inside a transaction when you plan to change the owner. Returns null when no row exists.
     */
    async findByTokenForUpdate(purchaseToken: string, executor: IQueryExecutor): Promise<Result<SubscriptionOwnerRow | null, ApiError>> {
        const resR = await executor.query(
            `SELECT s.uid,
                    s.subscription_id,
                    s.platform,
                    s.status,
                    s.expiry_time,
                    (ul.google_id IS NOT NULL) AS owner_has_google,
                    (ul.apple_id IS NOT NULL)  AS owner_has_apple
             FROM user_subscription s
                      LEFT JOIN user_link ul ON ul.uid = s.uid
             WHERE s.purchase_token = $1
             FOR UPDATE OF s`,
            [purchaseToken]
        );
        if (resR.isErr()) {
            this.logger.error(`Failed to look up subscription by purchase_token: ${resR.error.message}`);
            return err(resR.error);
        }
        const row = resR.value.rows[0];
        if (!row) return ok(null);
        return ok({
            uid: Number(row.uid),
            subscriptionId: row.subscription_id as string,
            platform: row.platform as string,
            status: row.status as string,
            expiryTime: row.expiry_time ? new Date(row.expiry_time) : null,
            ownerHasGoogle: row.owner_has_google === true,
            ownerHasApple: row.owner_has_apple === true,
        });
    }

    /**
     * Moves a subscription from `fromUid` to `toUid`. Returns false when the row is no longer
     * owned by `fromUid`. `updated_at` is left alone on purpose: the Android Pub/Sub handler uses
     * it as "time of the last status event", and changing the owner is not a status event.
     */
    async transferOwner(purchaseToken: string, fromUid: number, toUid: number, executor: IQueryExecutor): Promise<Result<boolean, ApiError>> {
        const resR = await executor.query(
            `UPDATE user_subscription
             SET uid = $3
             WHERE purchase_token = $1
               AND uid = $2`,
            [purchaseToken, fromUid, toUid]
        );
        if (resR.isErr()) {
            this.logger.error(`Failed to transfer subscription uid ${fromUid} -> ${toUid}: ${resR.error.message}`);
            return err(resR.error);
        }
        return ok((resR.value.rowCount ?? 0) > 0);
    }
}
