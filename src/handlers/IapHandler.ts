import {Request, Response} from 'express';
import {Services} from '../services/ServicesInitializer';
import {ILogger, IUserControllerService} from '../services';
import IIapService from '../services/IIapService';
import {User} from '../models/User';
import {err, Result} from 'neverthrow';
import {ApiError, DataNotFoundError, InputValidationError} from '../types/Errors';
import {ErrorCode} from '../middlewares/ApiResponse';

const TAG = '[IapHandler]';

export default class IapHandler {
    private readonly logger: ILogger;
    private readonly androidIapService: IIapService;
    private readonly iosIapService: IIapService;
    private readonly userControllerService: IUserControllerService;

    constructor(services: Services) {
        this.logger = services.logger.clone(TAG);
        this.androidIapService = services.androidIapService;
        this.iosIapService = services.iosIapService;
        this.userControllerService = services.userControllerService;
    }

    verifySubscription = async (req: Request, res: Response): Promise<void> => {
        try {
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during verifySubscription: ${userR.error.message}`);
                return res.sendApiError(new DataNotFoundError('User not found'));
            }
            const uid = userR.value.uid;

            const platform: string = req.body.platform ?? 'android';
            if (platform !== 'android' && platform !== 'ios') {
                this.logger.warn(`verifySubscription request rejected for uid=${uid}: invalid 'platform' value: ${platform}`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'platform' must be 'android' or 'ios'");
            }

            const {purchase_token, subscription_id} = req.body;
            if (!purchase_token || typeof purchase_token !== 'string' || purchase_token.trim() === '') {
                this.logger.warn(`verifySubscription request rejected for uid=${uid}: missing or invalid 'purchase_token'`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'purchase_token' is required");
            }
            if (!subscription_id || typeof subscription_id !== 'string' || subscription_id.trim() === '') {
                this.logger.warn(`verifySubscription request rejected for uid=${uid}: missing or invalid 'subscription_id'`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'subscription_id' is required");
            }

            const activeIapService = platform === 'ios' ? this.iosIapService : this.androidIapService;
            const result = await activeIapService.verifyAndRegisterSubscription(
                uid,
                purchase_token.trim(),
                subscription_id.trim(),
                platform
            );

            if (result.isErr()) {
                this.logger.error(`Subscription verification failed for uid=${uid}: ${result.error.message}`);
                return res.sendApiError(result.error);
            }

            const {isSubscribed, status, expiryTime, activeProductId} = result.value;
            const responseData = {
                isSubscribed,
                status,
                expiry_time: expiryTime?.toISOString() ?? null,
                active_product_id: activeProductId ?? null,
            };
            this.logger.info(`verifySubscription response for uid=${uid}: ${JSON.stringify(responseData)}`);
            return res.sendSuccess(responseData);
        } catch (e) {
            this.logger.error(`[EXCEPTION] verifySubscription: ${e}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    };

    getStatus = async (req: Request, res: Response): Promise<void> => {
        try {
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during getStatus: ${userR.error.message}`);
                return res.sendApiError(new DataNotFoundError('User not found'));
            }
            const uid = userR.value.uid;

            this.logger.info(`Get subscription status for user ${userR.value.userName}`);

            const platform: string = req.body.platform ?? 'android';
            if (platform !== 'android' && platform !== 'ios') {
                this.logger.warn(`getStatus request rejected for uid=${uid}: invalid 'platform' value: ${platform}`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'platform' must be 'android' or 'ios'");
            }

            let productIds: string[] | undefined;
            if (req.body.product_ids !== undefined) {
                const raw = req.body.product_ids;
                if (!Array.isArray(raw) || raw.some((p) => typeof p !== 'string' || p.trim() === '')) {
                    this.logger.warn(`getStatus request rejected for uid=${uid}: invalid 'product_ids'`);
                    return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'product_ids' must be an array of non-empty strings");
                }
                productIds = raw;
            }

            const activeIapService = platform === 'ios' ? this.iosIapService : this.androidIapService;
            const result = await activeIapService.getSubscriptionStatus(uid, productIds);
            if (result.isErr()) {
                this.logger.error(`Get subscription status failed for uid=${uid}: ${result.error.message}`);
                const fallbackData = {isSubscribed: false, status: null, expiry_time: null, active_product_id: null};
                this.logger.info(`getStatus response for uid=${uid}: ${JSON.stringify(fallbackData)}`);
                return res.sendSuccess(fallbackData);
            }

            const {isSubscribed, status, expiryTime, activeProductId} = result.value;
            const responseData = {
                isSubscribed,
                status,
                expiry_time: expiryTime?.toISOString() ?? null,
                active_product_id: activeProductId ?? null,
            };
            this.logger.info(`getStatus response for uid=${uid}: ${JSON.stringify(responseData)}`);
            return res.sendSuccess(responseData);
        } catch (e) {
            this.logger.error(`[EXCEPTION] getStatus: ${e}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    };

    /**
     * POST /api/iap/subscription_restore — { platform, purchase_token }
     * Always answers with `sendSuccess` when the lookup ran; `restore_result` tells the client
     * which UI to show.
     */
    restoreSubscription = async (req: Request, res: Response): Promise<void> => {
        try {
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during restoreSubscription: ${userR.error.message}`);
                return res.sendApiError(new DataNotFoundError('User not found'));
            }
            const uid = userR.value.uid;

            const platform: string = req.body.platform ?? 'ios';
            if (platform !== 'android' && platform !== 'ios') {
                this.logger.warn(`restoreSubscription request rejected for uid=${uid}: invalid 'platform' value: ${platform}`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'platform' must be 'android' or 'ios'");
            }

            const {purchase_token} = req.body;
            if (!purchase_token || typeof purchase_token !== 'string' || purchase_token.trim() === '') {
                this.logger.warn(`restoreSubscription request rejected for uid=${uid}: missing or invalid 'purchase_token'`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'purchase_token' is required");
            }

            const activeIapService = platform === 'ios' ? this.iosIapService : this.androidIapService;
            const result = await activeIapService.restoreSubscription(uid, purchase_token.trim());
            if (result.isErr()) {
                this.logger.error(`Subscription restore failed for uid=${uid}: ${result.error.message}`);
                return res.sendApiError(result.error);
            }

            const r = result.value;
            const responseData = {
                restored: r.restored,
                restore_result: r.outcome,
                owner_login_providers: r.ownerLoginProviders,
                isSubscribed: r.isSubscribed,
                status: r.status,
                expiry_time: r.expiryTime?.toISOString() ?? null,
                active_product_id: r.activeProductId ?? null,
            };
            this.logger.info(`restoreSubscription response for uid=${uid}: ${JSON.stringify(responseData)}`);
            return res.sendSuccess(responseData);
        } catch (e) {
            this.logger.error(`[EXCEPTION] restoreSubscription: ${e}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    };

    private async resolveUser(req: Request): Promise<Result<User, ApiError>> {
        const validatedHeaders = req.validatedHeaders;
        if (!validatedHeaders?.username) {
            return err(new InputValidationError("Header 'X-Username' is required"));
        }
        return await this.userControllerService.getUserByGuestName(
            validatedHeaders.username,
            undefined,
            validatedHeaders.device || undefined
        );
    }
}
