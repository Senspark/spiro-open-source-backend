import {Result} from 'neverthrow';
import {ApiError} from '../types/Errors';

export interface SubscriptionResult {
    isSubscribed: boolean;
    status: string | null;
    expiryTime: Date | null;
    activeProductId: string | null;
}

/**
 * What `subscription_restore` found for the purchase token:
 * - `already_owned`          — the token already belongs to the caller
 * - `transferred`            — the token belonged to a guest account and now belongs to the caller
 * - `owned_by_other_account` — the token belongs to an account with Google/Apple linked; nothing changed
 * - `not_found`              — no subscription with this token (and platform) on the server
 */
export type RestoreOutcome = 'already_owned' | 'transferred' | 'owned_by_other_account' | 'not_found';

export type LoginProvider = 'google' | 'apple';

export interface RestoreResult extends SubscriptionResult {
    outcome: RestoreOutcome;
    /** true for `already_owned` and `transferred` */
    restored: boolean;
    /** Only for `owned_by_other_account`: how the owner signs in, so the client can tell the user. */
    ownerLoginProviders: LoginProvider[];
}

export default interface IIapService {
    verifyAndRegisterSubscription(
        uid: number,
        purchaseToken: string,
        subscriptionId: string,
        platform: string
    ): Promise<Result<SubscriptionResult, ApiError>>;

    getSubscriptionStatus(uid: number, productIds?: string[]): Promise<Result<SubscriptionResult, ApiError>>;

    restoreSubscription(uid: number, purchaseToken: string): Promise<Result<RestoreResult, ApiError>>;
}
