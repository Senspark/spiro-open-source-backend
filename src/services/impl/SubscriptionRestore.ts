import {err, ok, Result} from 'neverthrow';
import {ILogger} from '../index';
import IDatabaseManager from '../IDatabaseManager';
import IUserBenefitService from '../IUserBenefitService';
import {LoginProvider, RestoreResult} from '../IIapService';
import {ApiError, DatabaseError} from '../../types/Errors';
import UserSubscriptionRepo, {SubscriptionOwnerRow} from './repo/UserSubscriptionRepo';

type Lookup =
    | { kind: 'not_found' }
    | { kind: 'already_owned'; row: SubscriptionOwnerRow }
    | { kind: 'transferred'; row: SubscriptionOwnerRow; fromUid: number }
    | { kind: 'owned_by_other_account'; row: SubscriptionOwnerRow };

/**
 * Shared `subscription_restore` logic for both platforms. Looks up the purchase token and:
 * - caller already owns it → `already_owned`
 * - a guest account (no Google/Apple link) owns it → moves it to the caller → `transferred`
 * - a linked account owns it → `owned_by_other_account`, nothing changes
 * - no row, or the row is for the other platform → `not_found`
 *
 * The lookup and the transfer run in one transaction with the row locked, so two devices
 * restoring the same token at once can't both take it.
 */
export async function restoreSubscription(
    deps: {
        db: IDatabaseManager;
        repo: UserSubscriptionRepo;
        userBenefitService: IUserBenefitService;
        logger: ILogger;
    },
    uid: number,
    purchaseToken: string,
    platform: string,
    activeStatuses: readonly string[],
): Promise<Result<RestoreResult, ApiError>> {
    const {db, repo, userBenefitService, logger} = deps;
    const tokenTail = purchaseToken.slice(-6);

    const lookupR = await db.executeInTransaction<Lookup>(async (client) => {
        const rowR = await repo.findByTokenForUpdate(purchaseToken, client);
        if (rowR.isErr()) return err(new DatabaseError(rowR.error.message));
        const row = rowR.value;

        if (!row || row.platform !== platform) return ok({kind: 'not_found'});
        if (row.uid === uid) return ok({kind: 'already_owned', row});

        const ownerIsGuest = !row.ownerHasGoogle && !row.ownerHasApple;
        if (!ownerIsGuest) return ok({kind: 'owned_by_other_account', row});

        const movedR = await repo.transferOwner(purchaseToken, row.uid, uid, client);
        if (movedR.isErr()) return err(new DatabaseError(movedR.error.message));
        // Can't happen while the row is locked, but don't report a transfer that didn't happen.
        if (!movedR.value) return err(new DatabaseError('Subscription owner changed during restore'));
        return ok({kind: 'transferred', row, fromUid: row.uid});
    });
    if (lookupR.isErr()) {
        logger.error(`[Restore] uid=${uid} purchaseToken=...${tokenTail} failed: ${lookupR.error.message}`);
        return err(lookupR.error);
    }

    const found = lookupR.value;
    if (found.kind === 'not_found') {
        logger.info(`[Restore] uid=${uid} platform=${platform} purchaseToken=...${tokenTail} not found`);
        return ok({
            outcome: 'not_found', restored: false, ownerLoginProviders: [],
            isSubscribed: false, status: null, expiryTime: null, activeProductId: null,
        });
    }

    const {row} = found;
    if (found.kind === 'owned_by_other_account') {
        const providers: LoginProvider[] = [];
        if (row.ownerHasGoogle) providers.push('google');
        if (row.ownerHasApple) providers.push('apple');
        logger.warn(`[Restore] uid=${uid} purchaseToken=...${tokenTail} belongs to linked account uid=${row.uid} (${providers.join(',')}), not transferred`);
        return ok({
            outcome: 'owned_by_other_account', restored: false, ownerLoginProviders: providers,
            isSubscribed: false, status: null, expiryTime: null, activeProductId: null,
        });
    }

    if (found.kind === 'transferred') {
        logger.info(`[Restore] purchaseToken=...${tokenTail} transferred from guest uid=${found.fromUid} to uid=${uid} (status=${row.status})`);
        await userBenefitService.invalidate(found.fromUid);
        await userBenefitService.invalidate(uid);
    } else {
        logger.info(`[Restore] uid=${uid} purchaseToken=...${tokenTail} already owned (status=${row.status})`);
    }

    const isSubscribed = activeStatuses.includes(row.status);
    return ok({
        outcome: found.kind,
        restored: true,
        ownerLoginProviders: [],
        isSubscribed,
        status: row.status,
        expiryTime: isSubscribed ? row.expiryTime : null,
        activeProductId: isSubscribed ? row.subscriptionId : null,
    });
}
