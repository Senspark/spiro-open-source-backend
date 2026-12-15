import {err, ok, Result} from 'neverthrow';
import {AsyncTask, SimpleIntervalJob, ToadScheduler} from 'toad-scheduler';
import IIapService, {RestoreResult, SubscriptionResult} from '../IIapService';
import {ILogger} from '../index';
import IDatabaseManager from '../IDatabaseManager';
import UserSubscriptionRepo from './repo/UserSubscriptionRepo';
import {restoreSubscription} from './SubscriptionRestore';
import IUserBenefitService from '../IUserBenefitService';
import {ApiError, DatabaseError} from '../../types/Errors';
import {IapPubSubService} from './IapPubSubService';
import envConfig from '../EnvConfig';

const TAG = '[AndroidIapService]';
const PUBSUB_POLL_INTERVAL_MINUTES = 2;
const PUBSUB_POLL_MAX_MESSAGES = 20;

type SubscriptionStatus = 'active' | 'grace_period' | 'on_hold' | 'paused' | 'canceled' | 'expired' | 'pending';

const ACTIVE_STATUSES: SubscriptionStatus[] = ['active', 'grace_period'];

function mapNotificationType(type: number): SubscriptionStatus | null {
    switch (type) {
        case 1: // RECOVERED
        case 2: // RENEWED
        case 4: // PURCHASED
        case 7: // RESTARTED
            return 'active';
        case 6: // IN_GRACE_PERIOD
            return 'grace_period';
        case 5: // ON_HOLD
            return 'on_hold';
        case 3: // CANCELED
            return 'canceled';
        case 9: // DEFERRED
            return 'paused';
        case 12: // REVOKED
        case 13: // EXPIRED
            return 'expired';
        default:
            return null;
    }
}

export default class AndroidIapService implements IIapService {
    private readonly logger: ILogger;
    private readonly db: IDatabaseManager;
    private readonly subscriptionRepo: UserSubscriptionRepo;

    constructor(
        db: IDatabaseManager,
        scheduler: ToadScheduler,
        private readonly userBenefitService: IUserBenefitService,
        logger: ILogger,
    ) {
        this.logger = logger.clone(TAG);
        this.db = db;
        this.subscriptionRepo = new UserSubscriptionRepo(this.logger);

        if (envConfig.skipCheckIap || !envConfig.iapPubSubSubscription) {
            this.logger.info('[PubSub] Android IAP PubSub polling disabled (SKIP_CHECK_IAP=true or IAP_PUBSUB_SUBSCRIPTION not set)');
            return;
        }

        const pubSubService = new IapPubSubService(envConfig.iapPubSubSubscription, logger);
        const pollTask = new AsyncTask(
            'iap-pubsub-poll',
            async () => {
                await pubSubService.pull(PUBSUB_POLL_MAX_MESSAGES, (notification) =>
                    this.handlePubSubNotification(notification)
                );
            },
            (e) => this.logger.error(`[Scheduler] IAP PubSub poll error: ${e}`)
        );
        scheduler.addSimpleIntervalJob(new SimpleIntervalJob({minutes: PUBSUB_POLL_INTERVAL_MINUTES}, pollTask));
    }

    async verifyAndRegisterSubscription(
        uid: number,
        purchaseToken: string,
        subscriptionId: string,
        platform: string
    ): Promise<Result<SubscriptionResult, ApiError>> {
        this.logger.info(`Registering subscription for uid=${uid} subscriptionId=${subscriptionId} platform=${platform}`);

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
            this.logger.warn(`Could not store pending subscription: ${insertR.error.message}`);
        } else {
            const row = insertR.value.rows[0];
            if (row && row.old_uid != null) {
                const conflicts: string[] = [];
                if (row.old_uid !== uid) conflicts.push(`uid ${row.old_uid} -> ${uid}`);
                if (row.old_subscription_id !== subscriptionId) conflicts.push(`subscription_id ${row.old_subscription_id} -> ${subscriptionId}`);
                if (row.old_platform !== platform) conflicts.push(`platform ${row.old_platform} -> ${platform}`);
                if (conflicts.length > 0) {
                    this.logger.warn(
                        `Subscription conflict for purchase_token=${purchaseToken} (existing status=${row.old_status}): ${conflicts.join(', ')}`
                    );
                }
            }
            await this.userBenefitService.invalidate(uid);
            // A purchase_token re-verified under another uid takes the subscription away from the old one.
            if (row && row.old_uid != null && Number(row.old_uid) !== uid) {
                await this.userBenefitService.invalidate(Number(row.old_uid));
            }
        }

        this.logger.info(`Subscription stored as pending uid=${uid}`);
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
            `SELECT status, expiry_time, subscription_id FROM user_subscription
             WHERE uid = $1 AND platform = 'android'
               AND ($2::text[] IS NULL OR subscription_id = ANY($2))
             ORDER BY CASE WHEN status = ANY($3) THEN 0 ELSE 1 END, updated_at DESC
             LIMIT 1`,
            [uid, productFilter, activeStatuses]
        );
        if (latestR.isErr()) {
            this.logger.error(`DB error getting subscription status: ${latestR.error.message}`);
            return err(new DatabaseError(latestR.error.message));
        }

        if (latestR.value.rows.length === 0) {
            return ok({isSubscribed: false, status: null, expiryTime: null, activeProductId: null});
        }

        const row = latestR.value.rows[0];
        const status = row.status as string;
        const isSubscribed = activeStatuses.includes(status as SubscriptionStatus);

        return ok({
            isSubscribed,
            status,
            expiryTime: isSubscribed && row.expiry_time ? new Date(row.expiry_time) : null,
            activeProductId: isSubscribed ? (row.subscription_id as string) : null,
        });
    }

    async restoreSubscription(uid: number, purchaseToken: string): Promise<Result<RestoreResult, ApiError>> {
        const activeStatuses: SubscriptionStatus[] = envConfig.iapTreatPendingAsActive
            ? [...ACTIVE_STATUSES, 'pending']
            : ACTIVE_STATUSES;
        return restoreSubscription(
            {db: this.db, repo: this.subscriptionRepo, userBenefitService: this.userBenefitService, logger: this.logger},
            uid, purchaseToken, 'android', activeStatuses
        );
    }

    /**
     * Returns whether the message is done and safe to ack. Returns false only for transient
     * DB failures, so the poller leaves the message unacked and Pub/Sub redelivers it on a
     * later pull instead of the status update being silently lost.
     */
    private async handlePubSubNotification(notification: unknown): Promise<boolean> {
        try {
            const msg = notification as Record<string, unknown>;
            const subNotif = msg['subscriptionNotification'] as Record<string, unknown> | undefined;

            if (!subNotif) {
                this.logger.info('[PubSub] No subscriptionNotification in message, skipping');
                return true;
            }

            const purchaseToken = subNotif['purchaseToken'] as string | undefined;
            const notificationType = subNotif['notificationType'] as number | undefined;
            const eventTimeMillis = parseInt(msg['eventTimeMillis'] as string ?? '0', 10);

            if (!purchaseToken || notificationType === undefined) {
                this.logger.warn('[PubSub] Missing purchaseToken or notificationType');
                return true;
            }

            if (!eventTimeMillis) {
                this.logger.warn('[PubSub] Missing eventTimeMillis, skipping');
                return true;
            }

            const status = mapNotificationType(notificationType);
            if (!status) {
                this.logger.info(`[PubSub] Unhandled notificationType=${notificationType}, skipping`);
                return true;
            }

            const lookupR = await this.db.query(
                'SELECT uid FROM user_subscription WHERE purchase_token = $1',
                [purchaseToken]
            );
            if (lookupR.isErr()) {
                this.logger.error(`[PubSub] DB error looking up purchase_token: ${lookupR.error.message}`);
                return false;
            }

            if (lookupR.value.rows.length === 0) {
                this.logger.warn(`[PubSub] purchase_token not found in DB, skipping purchaseToken=...${purchaseToken.slice(-6)}`);
                return true;
            }

            const eventTs = new Date(eventTimeMillis);
            const updateR = await this.db.query(
                `UPDATE user_subscription
                 SET status = $1, updated_at = $3
                 WHERE purchase_token = $2
                   AND (status = 'pending' OR updated_at < $3)`,
                [status, purchaseToken, eventTs]
            );
            if (updateR.isErr()) {
                this.logger.error(`[PubSub] DB error updating status: ${updateR.error.message}`);
                return false;
            }

            const uid = Number(lookupR.value.rows[0].uid);
            await this.userBenefitService.invalidate(uid);
            this.logger.info(`[PubSub] Updated subscription uid=${uid} purchaseToken=...${purchaseToken.slice(-6)} status=${status}`);
            return true;
        } catch (e) {
            this.logger.error(`[PubSub] Error processing notification: ${e}`);
            return false;
        }
    }
}
