import ILogger from "../../ILogger";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import {IQueryExecutor} from "../../IDatabaseManager";

/** Where a user's benefit comes from, as read from `user_premium_v2` and `user_subscription`. */
export type UserBenefitSources = {
    /** a `user_subscription` row whose status is `pending` or `active` */
    hasSubscription: boolean;
    /** a live `user_premium_v2` grant: active, not expired, `expired_date` null or in the future */
    hasPremium: boolean;
    /** the live premium grant's `expired_date`; null when there is no grant or it never expires */
    premiumExpiresAt: Date | null;
};

export default class UserBenefitRepo {
    constructor(private readonly logger: ILogger) {
    }

    /**
     * Read-only on purpose: unlike UserRepo.isPremiumV2 it does not flip `is_expired`, it only
     * compares `expired_date` with NOW(), so viewing a profile never writes.
     */
    async getBenefitSources(uid: number, executor: IQueryExecutor): Promise<Result<UserBenefitSources, ApiError>> {
        const resR = await executor.query(
            `SELECT EXISTS (SELECT 1
                            FROM user_subscription
                            WHERE uid = $1
                              AND status IN ('pending', 'active')) AS has_subscription,
                    p.uid IS NOT NULL                             AS has_premium,
                    p.expired_date                                AS premium_expired_date
             FROM (SELECT 1) AS one
                      LEFT JOIN user_premium_v2 p
                                ON p.uid = $1
                                    AND p.is_active
                                    AND NOT p.is_expired
                                    AND (p.expired_date IS NULL OR p.expired_date > NOW());`,
            [uid]
        );
        if (resR.isErr()) {
            this.logger.error(`Failed to read benefit sources for uid=${uid}: ${resR.error.message}`);
            return err(resR.error);
        }
        const row = resR.value.rows[0];
        return ok({
            hasSubscription: row?.has_subscription === true,
            hasPremium: row?.has_premium === true,
            premiumExpiresAt: row?.premium_expired_date ? new Date(row.premium_expired_date) : null,
        });
    }
}
