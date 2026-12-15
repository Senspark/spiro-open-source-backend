import {Request, Response} from "express";
import {ErrorCode} from "../middlewares/ApiResponse";
import {Services} from "../services/ServicesInitializer";
import {ILogger, IUserControllerService, IUserDataService} from "../services";
import ICommunityService from "../services/ICommunityService";
import IUserService from "../services/IUserService";
import {User} from "../models/User";
import {err, Result} from 'neverthrow';
import {ApiError, DataNotFoundError, InputValidationError} from "../types/Errors";

const TAG = '[UserHandler]';

export default class UserHandler {
    private readonly logger: ILogger;
    private readonly userService: IUserService;
    private readonly userControllerService: IUserControllerService;
    private readonly userDataService: IUserDataService;
    private readonly communityService: ICommunityService;

    constructor(services: Services) {
        this.logger = services.logger.clone(TAG);
        this.userService = services.userService;
        this.userControllerService = services.userControllerService;
        this.userDataService = services.userDataService;
        this.communityService = services.communityService;
    }

    /**
     * Check if a user is premium (v2, expiry-aware) by uid (query param: uid)
     * Returns { isPremium: true/false }
     */
    isPremiumV2 = async (req: Request, res: Response): Promise<void> => {
        try {
            // Resolve user from validated headers (signature already verified in middleware)
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during isPremiumV2: ${userR.error.message}`);
                return res.sendApiError(new DataNotFoundError("User not found"));
            }
            const user = userR.value;
            this.logger.info(`Checking premium status (v2) for user: uid=${user.uid}, guestName=${user.guestName}`);
            const premiumR = await this.userService.isPremiumV2(user.uid);
            if (premiumR.isErr()) {
                this.logger.error(`Failed to check premium status (v2) for uid=${user.uid}: ${premiumR.error.message}`);
                return res.sendServerError(ErrorCode.INTERNAL_ERROR, 'Database error');
            }
            this.logger.info(`Premium status (v2) for uid=${user.uid}: ${premiumR.value}`);
            return res.sendSuccess({isPremium: premiumR.value});
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing isPremiumV2: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    changeName = async (req: Request, res: Response): Promise<void> => {
        try {
            this.logger.info('Processing change_name request');

            // Resolve user from validated headers (signature already verified in middleware)
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during change_name: ${userR.error.message}`);
                return res.sendApiError(new DataNotFoundError("User not found"));
            }

            const user = userR.value;

            // Extract new username from request body
            const {user_name} = req.body;

            // Validate required field
            if (!user_name || typeof user_name !== 'string' || user_name.trim() === '') {
                this.logger.warn(`change_name request rejected for uid=${user.uid}: missing or invalid 'user_name'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'user_name' is required and must be a non-empty string"
                );
            }

            // Call user service to change the username
            const changeNameR = await this.userService.changeName(user.uid, user_name.trim());

            if (changeNameR.isErr()) {
                this.logger.error(`Failed to change username for uid=${user.uid}: ${changeNameR.error.message}`);
                return res.sendApiError(changeNameR.error);
            }
            if (!changeNameR.value) {
                this.logger.warn(`Username already exists: ${user_name}`);
                return res.sendServerError(ErrorCode.USERNAME_EXISTS, "Username already exists");
            }

            this.userControllerService.updateCachedUserName(user.uid, user_name.trim());
            // Keep the uid -> UserData lookup cache in step with the rename, so anything
            // resolving this uid sees the new name immediately instead of the cached one.
            await this.userDataService.updateUserName(user.uid, user_name.trim());
            // The old and the new name each count towards different search keywords.
            await this.communityService.invalidateSearchTotals();

            this.logger.info(`Successfully changed username for user: [${user.uid}] - ${user.guestName} to ${user_name}`);
            return res.sendSuccess({
                success: true,
            });
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing change_name request: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    // Pass to this function mean this user session still ok, just return true
    returnValid = async (req: Request, res: Response): Promise<void> => {
        return res.sendSuccess({
            success: true,
        });
    }

    /**
     * Resolve user from pre-validated headers
     */
    private async resolveUser(req: Request): Promise<Result<User, ApiError>> {
        // Use pre-validated headers from RawBodyValidationMiddleware
        const validatedHeaders = req.validatedHeaders;
        if (!validatedHeaders?.username) {
            return err(new InputValidationError("Header 'X-Username' is required"));
        }

        // Get user using pre-validated data
        return await this.userControllerService.getUserByGuestName(
            validatedHeaders.username,
            undefined,
            validatedHeaders.device || undefined
        );
    }
}
