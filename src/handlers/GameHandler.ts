import {Request, Response} from "express";
import {ErrorCode} from "../middlewares/ApiResponse";
import {Services} from "../services/ServicesInitializer";
import {ILogger, IUserControllerService} from "../services";
import ISubHandler from "./ISubHandler";
import {User} from "../models/User";
import {err, ok, Result} from 'neverthrow';
import {ApiError, InputValidationError} from "../types/Errors";
import GetLeaderboardHandler from "./handlers/leaderboard/GetLeaderboardHandler";
import GetLeaderboardLifetimeHandler from "./handlers/leaderboard/GetLeaderboardLifetimeHandler";
import UpdateRankingHandler from "./handlers/leaderboard/UpdateRankingHandler";
import GetFishHandler from "./handlers/pull/GetFishHandler";
import GetFishTankHandler from "./handlers/pull/GetFishTankHandler";
import GetLandscapeHandler from "./handlers/pull/GetLandscapeHandler";
import PushFishHandler from "./handlers/push/PushFishHandler";
import PushFishTankHandler from "./handlers/push/PushFishTankHandler";
import PushLandscapeHandler from "./handlers/push/PushLandscapeHandler";
import GetBalanceV2Handler from "./handlers/pull/GetBalanceV2Handler";
import PushBalanceV2Handler from "./handlers/push/PushBalanceV2Handler";
import PushSpiritLevelHandler from "./handlers/push/PushSpiritLevelHandler";
import GetSpiritLevelHandler from "./handlers/pull/GetSpiritLevelHandler";
import GetUserStreakHandler from "./handlers/pull/GetUserStreakHandler";
import PushUserStreakHandler from "./handlers/push/PushUserStreakHandler";
import GetUserRewardAdsHandler from "./handlers/pull/GetUserRewardAdsHandler";
import PushUserRewardAdsHandler from "./handlers/push/PushUserRewardAdsHandler";
import GetAvatarHandler from "./handlers/pull/GetAvatarHandler";
import PushAvatarHandler from "./handlers/push/PushAvatarHandler";
import GetTutorialHandler from "./handlers/pull/GetTutorialHandler";
import PushTutorialHandler from "./handlers/push/PushTutorialHandler";
import GetAchievementHandler from "./handlers/pull/GetAchievementHandler";
import PushAchievementHandler from "./handlers/push/PushAchievementHandler";
import GetCheckFoundingFlowHandler from "./handlers/pull/GetCheckFoundingFlowHandler";
import GetUserPlaytimeHandler from "./handlers/pull/GetUserPlaytimeHandler";
import PushUserPlaytimeV2Handler from "./handlers/push/PushUserPlaytimeV2Handler";
import GetPackPurchasesHandler from "./handlers/pull/GetPackPurchasesHandler";
import PushPackPurchasesHandler from "./handlers/push/PushPackPurchasesHandler";
import GetManualDataHandler from "./handlers/pull/GetManualDataHandler";
import PushManualDataHandler from "./handlers/push/PushManualDataHandler";
import GetDailyDataHandler from "./handlers/pull/GetDailyDataHandler";
import PushDailyDataHandler from "./handlers/push/PushDailyDataHandler";


const TAG = '[GH]';

export default class GameHandler {
    private readonly logger: ILogger;
    private readonly userControllerService: IUserControllerService;
    private readonly pullHandlers = new Map<string, ISubHandler>();
    private readonly pushHandlers = new Map<string, ISubHandler>();
    private readonly leaderboardHandler: ISubHandler
    private readonly leaderboardLifetimeHandler: ISubHandler

    constructor(services: Services) {
        this.logger = services.logger.clone(TAG);
        this.userControllerService = services.userControllerService;

        // Initialize pull handlers
        this.registerPullHandler(new GetFishHandler(this.logger, services.fishService));
        this.registerPullHandler(new GetFishTankHandler(this.logger, services.fishService));
        this.registerPullHandler(new GetLandscapeHandler(this.logger, services.fishService));

        this.registerPullHandler(new GetBalanceV2Handler(this.logger, services.userBalanceService));

        this.registerPullHandler(new GetSpiritLevelHandler(this.logger, services.userGameDataService));
        this.registerPullHandler(new GetUserStreakHandler(this.logger, services.userGameDataService));
        this.registerPullHandler(new GetUserPlaytimeHandler(this.logger, services.userGameDataService));
        this.registerPullHandler(new GetUserRewardAdsHandler(this.logger, services.userRewardAdsService));
        this.registerPullHandler(new GetAvatarHandler(this.logger, services.avatarService));
        this.registerPullHandler(new GetTutorialHandler(this.logger, services.tutorialService));
        this.registerPullHandler(new GetAchievementHandler(this.logger, services.achievementService));
        this.registerPullHandler(new GetCheckFoundingFlowHandler(this.logger));
        this.registerPullHandler(new GetPackPurchasesHandler(this.logger, services.shopService));
        this.registerPullHandler(new GetManualDataHandler(this.logger, services.manualDataService));
        this.registerPullHandler(new GetDailyDataHandler(this.logger, services.dailyDataService));


        // Initialize push handlers
        this.registerPushHandler(new PushFishHandler(this.logger, services.fishService));
        this.registerPushHandler(new PushFishTankHandler(this.logger, services.fishService));
        this.registerPushHandler(new PushLandscapeHandler(this.logger, services.fishService));

        this.registerPushHandler(new PushBalanceV2Handler(this.logger, services.userBalanceService));

        this.registerPushHandler(new PushSpiritLevelHandler(this.logger, services.userGameDataService));
        this.registerPushHandler(new PushUserStreakHandler(this.logger, services.userGameDataService));
        this.registerPushHandler(new PushUserRewardAdsHandler(this.logger, services.userRewardAdsService));
        this.registerPushHandler(new PushAvatarHandler(this.logger, services.avatarService));
        this.registerPushHandler(new PushTutorialHandler(this.logger, services.tutorialService));
        this.registerPushHandler(new PushAchievementHandler(this.logger, services.achievementService));
        this.registerPushHandler(new PushUserPlaytimeV2Handler(this.logger, services.userGameDataService));
        this.registerPushHandler(new PushPackPurchasesHandler(this.logger, services.shopService));
        this.registerPushHandler(new PushManualDataHandler(this.logger, services.manualDataService));
        this.registerPushHandler(new PushDailyDataHandler(this.logger, services.dailyDataService));

        // Leaderboard
        this.leaderboardHandler = new GetLeaderboardHandler(this.logger, services.rankingService);
        this.leaderboardLifetimeHandler = new GetLeaderboardLifetimeHandler(this.logger, services.rankingService);
        this.registerPushHandler(new UpdateRankingHandler(this.logger, services.rankingService));

    }

    pullUserData = async (req: Request, res: Response): Promise<void> => {
        try {
            const dataResult = await this.getRequestData(req);
            if (dataResult.isErr()) {
                return res.sendApiError(dataResult.error);
            }
            const {user, type, payload} = dataResult.value;

            // Find appropriate handler
            const handler = this.pullHandlers.get(type);
            if (!handler) {
                this.logger.warn(`No handler found for pull type: ${type}`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    `Invalid request type: '${type}'`
                );
            }

            // Validate payload
            const validatedPayloadResult = handler.validatePayload(payload);
            if (validatedPayloadResult.isErr()) {
                this.logger.warn(`Invalid payload for ${type}: ${validatedPayloadResult.error.message}`);
                return res.sendApiError(validatedPayloadResult.error);
            }

            // Handle the request
            const handlerResult = await handler.handle(user, validatedPayloadResult.value);
            if (handlerResult.isErr()) {
                this.logger.error(`Handler failed for ${type}: ${handlerResult.error.message}`);
                return res.sendApiError(handlerResult.error);
            }

            // Return success response
            this.logger.info(`Successfully processed pull request: type = ${type} - uid = [${user.uid}] - user = ${user.guestName} - data = ${JSON.stringify(handlerResult.value)}`);
            return res.sendSuccess(handlerResult.value);
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing pull request: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    pushUserData = async (req: Request, res: Response): Promise<void> => {
        try {
            const dataResult = await this.getRequestData(req);
            if (dataResult.isErr()) {
                // return res.sendApiError(dataResult.error);
                // Push thì ko quan trọng lắm nên cứ gửi success để hạn chế lỗi
                return res.sendSuccess(true)
            }

            const {user, type, payload} = dataResult.value;

            // Find appropriate handler
            const handler = this.pushHandlers.get(type);
            if (!handler) {
                this.logger.warn(`No handler found for push type: ${type}`);
                // return res.sendClientError(
                //     ErrorCode.INVALID_REQUEST_DATA,
                //     `Invalid transaction type: '${type}'`
                // );
                // Push thì ko quan trọng lắm nên cứ gửi success để hạn chế lỗi
                return res.sendSuccess(true)
            }

            // Validate payload
            const validatedPayloadResult = handler.validatePayload(payload);
            if (validatedPayloadResult.isErr()) {
                this.logger.warn(`Invalid payload for ${type}: ${validatedPayloadResult.error.message}`);
                // return res.sendApiError(validatedPayloadResult.error);
                // Push thì ko quan trọng lắm nên cứ gửi success để hạn chế lỗi
                return res.sendSuccess(true)
            }

            // Handle the request
            const handlerResult = await handler.handle(user, validatedPayloadResult.value);
            if (handlerResult.isErr()) {
                this.logger.error(`Handler failed for ${type}: ${handlerResult.error.message}`);
                //return res.sendApiError(handlerResult.error);
                // Push thì ko quan trọng lắm nên cứ gửi success để hạn chế lỗi
                return res.sendSuccess(true)
            }

            // Return success response
            this.logger.info(`Successfully processed push request: type = ${type} - uid = [${user.uid}] - user = ${user.guestName} - data = ${JSON.stringify(validatedPayloadResult.value)}`);
            return res.sendSuccess(handlerResult.value);
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing push request: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            // return res.sendServerError(ErrorCode.INTERNAL_ERROR);
            // Push thì ko quan trọng lắm nên cứ gửi success để hạn chế lỗi
            return res.sendSuccess(true)
        }
    }

    getLeaderboard = async (req: Request, res: Response): Promise<void> => {
        try {
            // Resolve user from X-Username header with sanitization and login tracking
            const userResult = await this.resolveUser(req);
            if (userResult.isErr()) {
                this.logger.error(`Failed to resolve user: ${userResult.error.message}`);
                return res.sendApiError(userResult.error);
            }

            const user = userResult.value;
            //this.logger.info(`Resolved user: uid=${user.uid}, username=${user.guestName}`);

            // Handle the request
            const handlerResult = await this.leaderboardHandler.handle(user, undefined);
            if (handlerResult.isErr()) {
                this.logger.error(`Handler failed for get leaderboard: ${handlerResult.error.message}`);
                return res.sendApiError(handlerResult.error);
            }

            // Return success response
            this.logger.info(`Successfully processed get leaderboard request for user = [${user.uid}] - ${user.guestName}`);
            return res.sendSuccess(handlerResult.value);
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing leaderboard request: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    getLeaderboardLifetime = async (req: Request, res: Response): Promise<void> => {
        try {
            this.logger.info('Processing get lifetime leaderboard request');

            // Resolve user from X-Username header with sanitization and login tracking
            const userResult = await this.resolveUser(req);
            if (userResult.isErr()) {
                this.logger.error(`Failed to resolve user: ${userResult.error.message}`);
                return res.sendApiError(userResult.error);
            }

            const user = userResult.value;
            //this.logger.info(`Resolved user: uid=${user.uid}, username=${user.guestName}`);

            // Handle the request
            const handlerResult = await this.leaderboardLifetimeHandler.handle(user, undefined);
            if (handlerResult.isErr()) {
                this.logger.error(`Handler failed for get lifetime leaderboard: ${handlerResult.error.message}`);
                return res.sendApiError(handlerResult.error);
            }

            // Return success response
            this.logger.info(`Successfully processed get lifetime leaderboard request for user = [${user.uid}] - ${user.guestName}`);
            return res.sendSuccess(handlerResult.value);
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing lifetime leaderboard request: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    /**
     * Register a handler for read operations
     */
    private registerPullHandler(handler: ISubHandler): void {
        this.pullHandlers.set(handler.requestType, handler);
        this.logger.info(`Registered pull handler: ${handler.requestType}`);
    }

    /**
     * Register a handler for write operations
     */
    private registerPushHandler(handler: ISubHandler): void {
        this.pushHandlers.set(handler.requestType, handler);
        this.logger.info(`Registered push handler: ${handler.requestType}`);
    }

    /**
     * Resolve user from pre-validated headers with login tracking
     */
    private async resolveUser(req: Request): Promise<Result<User, ApiError>> {
        // Use pre-validated headers from RawBodyValidationMiddleware
        const validatedHeaders = req.validatedHeaders;
        if (!validatedHeaders?.username) {
            return err(new InputValidationError("Header 'X-Username' is required"));
        }

        // Get user with login tracking using pre-validated data
        return await this.userControllerService.getUserByGuestName(
            validatedHeaders.username,
            undefined,
            validatedHeaders.device || undefined
        );
    }

    /**
     * Validate request body (already pre-validated for suspicious patterns)
     */
    private validateRequestBody(body: any): Result<{ type: string; payload: any }, ApiError> {
        if (!body || typeof body !== 'object') {
            return err(new InputValidationError("Request body must be a valid JSON object"));
        }

        const {type, payload} = body;

        // Basic type validation (pattern validation already done by RawBodyValidationMiddleware)
        if (typeof type !== 'string' || type.trim() === '') {
            return err(new InputValidationError("Field 'type' is required and must be a non-empty string"));
        }

        // Basic length validation
        if (type.length > 50) {
            return err(new InputValidationError("Field 'type' must be less than 50 characters"));
        }

        // Validate payload exists
        if (payload === undefined) {
            return err(new InputValidationError("Field 'payload' is required"));
        }

        // Body has already been validated for suspicious patterns, so we can use it as-is
        return ok({type: type.trim(), payload});
    }

    /**
     * Helper to resolve user and validate request body for user data endpoints
     */
    private async getRequestData(req: Request): Promise<Result<{
        user: User;
        type: string;
        payload: any
    }, ApiError>> {
        // Resolve user from X-Username header with sanitization and login tracking
        const userResult = await this.resolveUser(req);
        if (userResult.isErr()) {
            this.logger.warn(`Failed to resolve user: ${userResult.error.message}`);
            return err(userResult.error);
        }
        const user = userResult.value;
        //this.logger.info(`Resolved user: uid=${user.uid}, username=${user.guestName}`);

        // Validate and sanitize request body
        const bodyResult = this.validateRequestBody(req.body);
        if (bodyResult.isErr()) {
            this.logger.warn(`Invalid request body: ${bodyResult.error.message}`);
            return err(bodyResult.error);
        }
        const {type, payload} = bodyResult.value;
        return ok({user, type, payload});
    }
};