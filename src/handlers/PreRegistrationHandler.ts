import {Request, Response} from 'express';
import {ErrorCode} from '../middlewares/ApiResponse';
import {Services} from '../services/ServicesInitializer';
import {ILogger, IUserControllerService} from '../services';
import IDatabaseManager from '../services/IDatabaseManager';
import {PreRegistrationRepo} from '../data/PreRegistrationRepo';
import {DataNotFoundError, InputValidationError} from '../types/Errors';

const TAG = '[PreRegistrationHandler]';

// The game release day. Hardcoded per product decision - bump this if the release day changes.
// Users whose account was created before this date are eligible for the pre-registration reward.
// Also used by the FoundingFlow check (accounts created within 30 days after this date).
export const RELEASE_DATE = new Date('2026-07-31T00:00:00Z');
const PRE_REGISTRATION_RELEASE_DATE = RELEASE_DATE;

export default class PreRegistrationHandler {
    private readonly logger: ILogger;
    private readonly userControllerService: IUserControllerService;
    private readonly database: IDatabaseManager;
    private readonly repo: PreRegistrationRepo;

    constructor(services: Services) {
        this.logger = services.logger.clone(TAG);
        this.userControllerService = services.userControllerService;
        this.database = services.database;
        this.repo = new PreRegistrationRepo(this.logger);
    }

    claim = async (req: Request, res: Response): Promise<void> => {
        try {
            const username = req.validatedHeaders?.username;
            if (!username) {
                return res.sendApiError(new InputValidationError("Header 'X-Username' is required"));
            }

            const userR = await this.userControllerService.getUserByGuestName(
                username,
                req.validatedHeaders?.ipAddress,
                req.validatedHeaders?.device
            );
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${username}' during pre_register/claim: ${userR.error.message}`);
                return res.sendApiError(new DataNotFoundError('User not found'));
            }
            const user = userR.value;

            if (user.createdAt >= PRE_REGISTRATION_RELEASE_DATE) {
                this.logger.info(`uid=${user.uid} registered on/after release day, not eligible for pre-registration reward`);
                return res.sendSuccess({success: false});
            }

            const claimedR = await this.repo.claim(user.uid, this.database);
            if (claimedR.isErr()) {
                this.logger.error(`Failed to claim pre-registration reward for uid=${user.uid}: ${claimedR.error.message}`);
                return res.sendServerError(ErrorCode.INTERNAL_ERROR, 'Failed to claim pre-registration reward');
            }

            this.logger.info(`Pre-registration claim result for uid=${user.uid}: ${claimedR.value}`);
            return res.sendSuccess({success: claimedR.value});
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing pre_register/claim: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }
}
