import {err, ok, Result} from 'neverthrow';
import IIapService, {RestoreResult, SubscriptionResult} from '../IIapService';
import {ILogger} from '../index';
import IDatabaseManager from '../IDatabaseManager';
import UserSubscriptionRepo from './repo/UserSubscriptionRepo';
import {restoreSubscription} from './SubscriptionRestore';
import IUserBenefitService from '../IUserBenefitService';
import {ApiError, DatabaseError} from '../../types/Errors';
import {AppleSubscriptionResponse, AppleSubscriptionStatus, IosStoreKitService} from './IosStoreKitService';
import envConfig from '../EnvConfig';

const TAG = '[IosIapService]';

type SubscriptionStatus = 'active' | 'grace_period' | 'on_hold' | 'paused' | 'canceled' | 'expired' | 'pending';

const ACTIVE_STATUSES: SubscriptionStatus[] = ['active', 'grace_period'];

function decodeJwsPayload<T = Record<string, unknown>>(jws: string): T | null {
    const parts = jws.split('.');
    if (parts.length !== 3) return null;
    try {
        return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as T;
    } catch {
        return null;
    }
}

function mapAppleStatus(status: AppleSubscriptionStatus): SubscriptionStatus {
    switch (status) {
        case 1:
            return 'active';
        case 4:
            return 'grace_period';
        case 3:
            return 'on_hold';
        case 2:
        case 5:
            return 'expired';
        default:
            return 'expired';
    }
}

export default class IosIapService implements IIapService {
    private readonly logger: ILogger;
    private readonly db: IDatabaseManager;
    private readonly storeKit: IosStoreKitService | null;
    private readonly subscriptionRepo: UserSubscriptionRepo;
    private readonly verificationQueue: string[] = [];
    private isProcessingQueue = false;

    constructor(
        db: IDatabaseManager,
        private readonly userBenefitService: IUserBenefitService,
        logger: ILogger,
        storeKit: IosStoreKitService | null,
    ) {
        this.logger = logger.clone(TAG);
        this.db = db;
        this.storeKit = storeKit;
        this.subscriptionRepo = new UserSubscriptionRepo(this.logger);
    }

    async restoreSubscription(uid: number, purchaseToken: string): Promise<Result<RestoreResult, ApiError>> {
        const activeStatuses: SubscriptionStatus[] = envConfig.iapTreatPendingAsActive
            ? [...ACTIVE_STATUSES, 'pending']
            : ACTIVE_STATUSES;
        const result = await restoreSubscription(
            {db: this.db, repo: this.subscriptionRepo, userBenefitService: this.userBenefitService, logger: this.logger},
            uid, purchaseToken, 'ios', activeStatuses
        );
        // Refresh from Apple in the background so the next status check is current.
        if (result.isOk() && result.value.restored && result.value.status !== 'expired') {
            this.enqueueVerification(purchaseToken);
        }
        return result;
    }

    async verifyAndRegisterSubscription(
        uid: number,
        purchaseToken: string,
        subscriptionId: string,
        platform: string
    ): Promise<Result<SubscriptionResult, ApiError>> {
        this.logger.info(`Registering iOS subscription for uid=${uid} subscriptionId=${subscriptionId}`);

        const insertR = await this.db.query(
            `WITH existing AS (
                 SELECT uid, subscription_id, platform, status
                 FROM user_subscription
                 WHERE purchase_token = $1
             )
             INSERT INTO user_subscription (purchase_token, uid, subscription_id, platform, status, created_at, updated_at)
             VALUES ($1, $2, $3, $4, 'pending', NOW(), NOW())
             ON CONFLICT (purchase_token) DO UPDATE
                 SET uid = EXCLUDED.uid,
                     subscription_id = EXCLUDED.subscription_id,
                     platform = EXCLUDED.platform,
                     updated_at = NOW()
             RETURNING
                 (SELECT uid FROM existing) AS old_uid,
                 (SELECT subscription_id FROM existing) AS old_subscription_id,
                 (SELECT platform FROM existing) AS old_platform,
                 (SELECT status FROM existing) AS old_status`,
            [purchaseToken, uid, subscriptionId, platform]
        );
        if (insertR.isErr()) {
            this.logger.warn(`Could not store pending iOS subscription: ${insertR.error.message}`);
        } else {
            const row = insertR.value.rows[0];
            if (row && row.old_uid != null) {
                const conflicts: string[] = [];
                if (row.old_uid !== uid) conflicts.push(`uid ${row.old_uid} -> ${uid}`);
                if (row.old_subscription_id !== subscriptionId) conflicts.push(`subscription_id ${row.old_subscription_id} -> ${subscriptionId}`);
                if (row.old_platform !== platform) conflicts.push(`platform ${row.old_platform} -> ${platform}`);
                if (conflicts.length > 0) {
                    this.logger.warn(
                        `iOS subscription conflict for purchase_token=${purchaseToken} (existing status=${row.old_status}): ${conflicts.join(', ')}`
                    );
                }
            }
            await this.userBenefitService.invalidate(uid);
            // A purchase_token re-verified under another uid takes the subscription away from the old one.
            if (row && row.old_uid != null && Number(row.old_uid) !== uid) {
                await this.userBenefitService.invalidate(Number(row.old_uid));
            }
        }

        this.logger.info(`iOS subscription stored as pending uid=${uid}`);
        this.enqueueVerification(purchaseToken);
        return ok({isSubscribed: true, status: 'pending', expiryTime: null, activeProductId: subscriptionId});
    }

    async getSubscriptionStatus(uid: number, productIds?: string[]): Promise<Result<SubscriptionResult, ApiError>> {
        const activeStatuses: SubscriptionStatus[] = envConfig.iapTreatPendingAsActive
            ? [...ACTIVE_STATUSES, 'pending']
            : ACTIVE_STATUSES;
        const productFilter = productIds && productIds.length > 0 ? productIds : null;

        // Prefer any row whose status still counts as active (across all requested product ids),
        // falling back to the most recently updated row so we can still report its status/expiry.
        const latestR = await this.db.query(
            `SELECT purchase_token, status, expiry_time, subscription_id FROM user_subscription
             WHERE uid = $1 AND platform = 'ios'
               AND ($2::text[] IS NULL OR subscription_id = ANY($2))
             ORDER BY CASE WHEN status = ANY($3) THEN 0 ELSE 1 END, updated_at DESC
             LIMIT 1`,
            [uid, productFilter, activeStatuses]
        );
        if (latestR.isErr()) {
            this.logger.error(`DB error getting iOS subscription status: ${latestR.error.message}`);
            return err(new DatabaseError(latestR.error.message));
        }

        if (latestR.value.rows.length === 0) {
            return ok({isSubscribed: false, status: null, expiryTime: null, activeProductId: null});
        }

        const row = latestR.value.rows[0];
        const status = row.status as string;

        if (status === 'expired') {
            return ok({isSubscribed: false, status, expiryTime: null, activeProductId: null});
        }

        this.enqueueVerification(row.purchase_token as string);

        if (activeStatuses.includes(status as SubscriptionStatus)) {
            return ok({
                isSubscribed: true,
                status,
                expiryTime: row.expiry_time ? new Date(row.expiry_time) : null,
                activeProductId: row.subscription_id as string,
            });
        }

        return ok({isSubscribed: false, status, expiryTime: null, activeProductId: null});
    }

    private enqueueVerification(purchaseToken: string): void {
        if (!this.storeKit) return;
        if (this.verificationQueue.includes(purchaseToken)) return;
        this.verificationQueue.push(purchaseToken);
        void this.processQueue();
    }

    private async processQueue(): Promise<void> {
        if (this.isProcessingQueue) return;
        this.isProcessingQueue = true;
        try {
            while (this.verificationQueue.length > 0) {
                const token = this.verificationQueue.shift()!;
                await this.updateSubscriptionFromApple(token);
            }
        } finally {
            this.isProcessingQueue = false;
        }
    }

    private async updateSubscriptionFromApple(originalTransactionId: string): Promise<void> {
        if (!this.storeKit) return;
        let response: AppleSubscriptionResponse;
        try {
            response = await this.storeKit.getSubscriptionInfo(originalTransactionId);
        } catch (e) {
            this.logger.warn(`[Verify] Apple API error for transactionId=...${originalTransactionId.slice(-6)}: ${e}`);
            return;
        }

        const lastTransaction = response.data?.[0]?.lastTransactions?.[0];
        if (!lastTransaction) {
            this.logger.warn(`[Verify] No lastTransaction data for transactionId=...${originalTransactionId.slice(-6)}`);
            return;
        }

        const status = mapAppleStatus(lastTransaction.status);

        const transactionInfo = decodeJwsPayload<{ expiresDate?: number }>(lastTransaction.signedTransactionInfo);
        const expiresDate = transactionInfo?.expiresDate ? new Date(transactionInfo.expiresDate) : null;

        const updateR = await this.db.query(
            `UPDATE user_subscription
             SET status = $1, expiry_time = $2, updated_at = NOW()
             WHERE purchase_token = $3
               AND (status = 'pending' OR updated_at < NOW())
             RETURNING uid`,
            [status, expiresDate, originalTransactionId]
        );
        if (updateR.isErr()) {
            this.logger.error(`[Verify] DB error updating iOS status: ${updateR.error.message}`);
            return;
        }
        for (const row of updateR.value.rows) {
            await this.userBenefitService.invalidate(Number(row.uid));
        }

        const expiresDateStr = expiresDate
            ? expiresDate.toLocaleString('sv-SE', {timeZone: 'Asia/Bangkok'}) + ' UTC+7'
            : 'null';
        this.logger.info(
            `[Verify] Updated iOS subscription transactionId=...${originalTransactionId.slice(-6)} status=${status} expiresDate=${expiresDateStr} appleEnvironment=${response.environment}`
        );
    }
}
