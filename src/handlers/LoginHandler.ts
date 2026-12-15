import {Request, Response} from "express";
import {ErrorCode} from "../middlewares/ApiResponse";
import {Services} from "../services/ServicesInitializer";
import {ILogger, ISessionService, IUserControllerService, IUserRegisterService} from "../services";
import ICommunityService from "../services/ICommunityService";
import {User} from "../models/User";
import {err, Result} from 'neverthrow';
import {ApiError, DataNotFoundError, InputValidationError} from "../types/Errors";
import {extractRequestContext} from "../utils/RequestUtils";

const TAG = '[LoginHandler]';

export default class LoginHandler {
    private readonly logger: ILogger;
    private readonly userRegisterService: IUserRegisterService;
    private readonly userControllerService: IUserControllerService;
    private readonly sessionService: ISessionService;
    private readonly communityService: ICommunityService;

    constructor(services: Services) {
        this.logger = services.logger.clone(TAG);
        this.userRegisterService = services.userRegisterService;
        this.userControllerService = services.userControllerService;
        this.sessionService = services.sessionService;
        this.communityService = services.communityService;
    }

    register = async (req: Request, res: Response): Promise<void> => {
        try {

            const deviceInfo = req.headers['x-device'] as string;
            const ipAddress = req.ip || req.socket.remoteAddress || '';

            // Extract guest_name from request body
            const guestName = req.body?.guest_name;
            if (!guestName || typeof guestName !== 'string' || guestName.trim() === '') {
                this.logger.warn(`Register request rejected: missing or invalid 'guest_name'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'guest_name' is required and must be a non-empty string"
                );
            }

            const registerResultR = await this.userRegisterService.registerUser(guestName.trim(), ipAddress, deviceInfo);
            if (registerResultR.isErr()) {
                this.logger.error(`Failed to register user '${guestName.trim()}': ${registerResultR.error.message}`);
                return res.sendApiError(registerResultR.error);
            }
            // A new account is a new user_name for the community search to count.
            await this.communityService.invalidateSearchTotals();
            const userInfo = extractRequestContext(req);
            this.logger.info(`Successfully processed register request for user: \n ${JSON.stringify(userInfo)}`);


            return res.sendSuccess(registerResultR.value);
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing register request: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    login = async (req: Request, res: Response): Promise<void> => {
        try {
            // Đã verify signature trong HmacVerificationMiddleware rồi, ở đây cũng ko cần check gì nhiều
            // chỉ cần đảm bảo user này còn trong database và update lại last login time
            const userR = await this.resolveUser(req)
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during login: ${userR.error.message}`);
                return res.sendApiError(new DataNotFoundError("User not found"));
            }
            const userInfo = extractRequestContext(req);

            this.logger.info(`User Login Successfully: [${userR.value.uid}] - ${userR.value.guestName} and data:\n ${JSON.stringify(userInfo)}`);
            return res.sendSuccess(true);
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing login request: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            // 1 lỗi không xác định ko nên xoá user data ở client
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    linkGoogle = async (req: Request, res: Response): Promise<void> => {
        try {
            this.logger.info('Processing Google login request');

            // Resolve user from validated headers (signature already verified in middleware)
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during Google login: ${userR.error.message}`);
                return res.sendApiError(new DataNotFoundError("User not found"));
            }

            const user = userR.value;

            // Extract Google account info from request body
            const {email, google_id, jwt} = req.body;

            // Validate required fields
            if (!email || typeof email !== 'string' || email.trim() === '') {
                this.logger.warn(`Google link request rejected for uid=${user.uid}: missing or invalid 'email'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'email' is required and must be a non-empty string"
                );
            }

            if (!google_id || typeof google_id !== 'string' || google_id.trim() === '') {
                this.logger.warn(`Google link request rejected for uid=${user.uid}: missing or invalid 'google_id'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'google_id' is required and must be a non-empty string"
                );
            }

            // Get client_secret from the resolved user
            const clientSecret = user.clientSecret;
            if (!clientSecret) {
                this.logger.error(`User ${user.uid} has no client secret`);
                return res.sendServerError(ErrorCode.INTERNAL_ERROR, "User authentication data is invalid");
            }

            // Check if the Google account can be linked to this user
            const canBeLinkR = await this.sessionService.canBeLinked(
                email.trim(),
                google_id.trim(),
                user.uid
            );

            if (canBeLinkR.isErr()) {
                this.logger.error(`Cannot link Google account for uid=${user.uid}: ${canBeLinkR.error.message}`);
                return res.sendServerError(ErrorCode.INTERNAL_ERROR);
            }

            if (!canBeLinkR.value) {
                this.logger.warn(`Google account already linked, user uid=${user.uid} can choose force login`);
                return res.sendForceLogin();
            }

            // Link the Google account
            const linkResultR = await this.sessionService.linkAccount(
                user.uid,
                email.trim(),
                google_id.trim(),
                clientSecret,
                jwt
            );

            if (linkResultR.isErr()) {
                this.logger.error(`Failed to link Google account for uid=${user.uid}: ${linkResultR.error.message}`);
                return res.sendApiError(linkResultR.error);
            }

            this.logger.info(`Successfully linked Google account for user: [${user.uid}] - ${user.guestName}`);
            return res.sendSuccess({
                success: true,
                uid: user.uid,
                email: email.trim()
            });
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing Google login request: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    loginGoogleV2 = async (req: Request, res: Response): Promise<void> => {
        return this.handleLoginGoogle(req, res);
    }

    forceLoginGoogle = async (req: Request, res: Response): Promise<void> => {
        try {
            this.logger.info('Processing force login Google request');

            // Extract Google account info from request body
            const {email, google_id, jwt} = req.body;

            // Call session service to force login with Google
            const forceLoginR = await this.sessionService.forceLoginGoogle(
                email.trim(),
                google_id.trim(),
                jwt
            );

            if (forceLoginR.isErr()) {
                this.logger.error(`Failed to force login Google for email=${email.trim()}: ${forceLoginR.error.message}`);
                return res.sendApiError(forceLoginR.error);
            }

            const userData = forceLoginR.value;

            const userInfo = extractRequestContext(req);

            this.logger.info(`Successfully force logged in with Google: uid=${userData.uid} and data: \n ${JSON.stringify(userInfo)}`);

            //Update cache for user because we update new client secret for this user
            const header = req.validatedHeaders;
            await this.userControllerService.fetchUserFromDatabase(userData.guest_name, header?.ipAddress, header?.device)

            return res.sendSuccess({
                user_name: userData.user_name,
                guest_name: userData.guest_name,
                client_secret: userData.client_secret
            });
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing force login Google request: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    unlinkGoogle = async (req: Request, res: Response): Promise<void> => {
        try {
            this.logger.info('Processing unlink Google request');

            // Resolve user from validated headers (signature already verified in middleware)
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during Google unlink: ${userR.error.message}`);
                return res.sendApiError(new DataNotFoundError("User not found"));
            }

            const user = userR.value;

            // Extract Google account info from request body
            const {email, google_id, jwt} = req.body;

            // Validate required fields
            if (!email || typeof email !== 'string' || email.trim() === '') {
                this.logger.warn(`Google unlink request rejected for uid=${user.uid}: missing or invalid 'email'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'email' is required and must be a non-empty string"
                );
            }

            if (!google_id || typeof google_id !== 'string' || google_id.trim() === '') {
                this.logger.warn(`Google unlink request rejected for uid=${user.uid}: missing or invalid 'google_id'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'google_id' is required and must be a non-empty string"
                );
            }

            if (!jwt || typeof jwt !== 'string' || jwt.trim() === '') {
                this.logger.warn(`Google unlink request rejected for uid=${user.uid}: missing or invalid 'jwt'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'jwt' is required and must be a non-empty string"
                );
            }

            // Check if the Google account can be unlinked
            const canBeUnlinkedR = await this.sessionService.canBeUnlinked(
                user.uid,
                email.trim(),
                google_id.trim(),
                jwt.trim()
            );

            if (canBeUnlinkedR.isErr()) {
                this.logger.error(`Cannot unlink Google account for uid=${user.uid}: ${canBeUnlinkedR.error.message}`);
                return res.sendApiError(canBeUnlinkedR.error);
            }

            if (!canBeUnlinkedR.value) {
                this.logger.warn(`Google account cannot be unlinked for user ${user.uid}`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Google account not linked to this user or credentials do not match"
                );
            }

            // Unlink the Google account
            const unlinkResultR = await this.sessionService.unlinkAccount(user.uid);

            if (unlinkResultR.isErr()) {
                this.logger.error(`Failed to unlink Google account for uid=${user.uid}: ${unlinkResultR.error.message}`);
                return res.sendApiError(unlinkResultR.error);
            }

            this.logger.info(`Successfully unlinked Google account for user: [${user.uid}] - ${user.guestName}`);
            return res.sendSuccess({
                success: true,
                uid: user.uid
            });
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing unlink Google request: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    linkApple = async (req: Request, res: Response): Promise<void> => {
        try {
            this.logger.info('Processing Apple link request');

            // Resolve user from validated headers (signature already verified in middleware)
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during Apple link: ${userR.error.message}`);
                return res.sendApiError(new DataNotFoundError("User not found"));
            }

            const user = userR.value;

            // Extract Apple account info from request body. email/full_name are intentionally
            // NOT required: Apple only returns them on a user's first authorization.
            const {apple_id, email, identity_token, full_name} = req.body;

            if (!apple_id || typeof apple_id !== 'string' || apple_id.trim() === '') {
                this.logger.warn(`Apple link request rejected for uid=${user.uid}: missing or invalid 'apple_id'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'apple_id' is required and must be a non-empty string"
                );
            }

            if (!identity_token || typeof identity_token !== 'string' || identity_token.trim() === '') {
                this.logger.warn(`Apple link request rejected for uid=${user.uid}: missing or invalid 'identity_token'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'identity_token' is required and must be a non-empty string"
                );
            }

            if (email !== undefined && typeof email !== 'string') {
                this.logger.warn(`Apple link request rejected for uid=${user.uid}: invalid 'email' type`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'email' must be a string");
            }

            if (full_name !== undefined && typeof full_name !== 'string') {
                this.logger.warn(`Apple link request rejected for uid=${user.uid}: invalid 'full_name' type`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'full_name' must be a string");
            }

            // Get client_secret from the resolved user
            const clientSecret = user.clientSecret;
            if (!clientSecret) {
                this.logger.error(`User ${user.uid} has no client secret`);
                return res.sendServerError(ErrorCode.INTERNAL_ERROR, "User authentication data is invalid");
            }

            // Check if the Apple account can be linked to this user
            const canBeLinkR = await this.sessionService.canAppleBeLinked(apple_id.trim(), user.uid);

            if (canBeLinkR.isErr()) {
                this.logger.error(`Cannot link Apple account for uid=${user.uid}: ${canBeLinkR.error.message}`);
                return res.sendServerError(ErrorCode.INTERNAL_ERROR);
            }

            if (!canBeLinkR.value) {
                // Unlike Google, both link_apple and login_apple_v2 use HTTP 200 + a code here,
                // never the 409 sendForceLogin() response.
                this.logger.warn(`Apple account already linked, user uid=${user.uid} can choose force login`);
                return res.sendSuccess({
                    code: ErrorCode.APPLE_ACCOUNT_ALREADY_LINKED,
                    message: 'Your Apple account has been linked to another user.'
                });
            }

            // Link the Apple account
            const linkResultR = await this.sessionService.linkAppleAccount(
                user.uid,
                apple_id.trim(),
                email?.trim() || undefined,
                full_name?.trim() || undefined,
                clientSecret,
                identity_token
            );

            if (linkResultR.isErr()) {
                this.logger.error(`Failed to link Apple account for uid=${user.uid}: ${linkResultR.error.message}`);
                return res.sendApiError(linkResultR.error);
            }

            this.logger.info(`Successfully linked Apple account for user: [${user.uid}] - ${user.guestName}`);
            return res.sendSuccess({
                success: true,
                uid: user.uid,
                apple_id: apple_id.trim()
            });
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing Apple link request: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    loginAppleV2 = async (req: Request, res: Response): Promise<void> => {
        try {
            this.logger.info('Processing login_apple_v2 request');

            const deviceInfo = req.headers['x-device'] as string;
            const ipAddress = req.ip || req.socket.remoteAddress || '';

            const {apple_id, email, identity_token, full_name} = req.body;

            if (!apple_id || typeof apple_id !== 'string' || apple_id.trim() === '') {
                this.logger.warn(`login_apple_v2 request rejected: missing or invalid 'apple_id'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'apple_id' is required and must be a non-empty string"
                );
            }

            if (!identity_token || typeof identity_token !== 'string' || identity_token.trim() === '') {
                this.logger.warn(`login_apple_v2 request rejected: missing or invalid 'identity_token'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'identity_token' is required and must be a non-empty string"
                );
            }

            if (email !== undefined && typeof email !== 'string') {
                this.logger.warn(`login_apple_v2 request rejected: invalid 'email' type`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'email' must be a string");
            }

            if (full_name !== undefined && typeof full_name !== 'string') {
                this.logger.warn(`login_apple_v2 request rejected: invalid 'full_name' type`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'full_name' must be a string");
            }

            // Check if the apple_id can be linked before proceeding
            const canBeLinkR = await this.sessionService.canAppleIdBeLinked(apple_id.trim());
            if (canBeLinkR.isErr()) {
                this.logger.error(`Check apple_id linked fail for apple_id=${apple_id.trim()}: ${canBeLinkR.error.message}`);
                return res.sendServerError(ErrorCode.INTERNAL_ERROR);
            }

            if (!canBeLinkR.value) {
                // Apple account already linked to another user - always HTTP 200 + code, never 409
                this.logger.warn(`Apple account already linked for apple_id=${apple_id.trim()}, user can choose force login`);
                return res.sendSuccess({
                    code: ErrorCode.APPLE_ACCOUNT_ALREADY_LINKED,
                    message: 'Your Apple account has been linked to another user.'
                });
            }

            // Call session service to login with Apple
            const loginResultR = await this.sessionService.loginApple(
                apple_id.trim(),
                email?.trim() || undefined,
                full_name?.trim() || undefined,
                ipAddress,
                deviceInfo,
                identity_token
            );

            if (loginResultR.isErr()) {
                this.logger.error(`Failed to login with Apple for apple_id=${apple_id.trim()}: ${loginResultR.error.message}`);
                return res.sendApiError(loginResultR.error);
            }
            // loginApple always creates the account - a new user_name for the community search to count.
            await this.communityService.invalidateSearchTotals();

            const userData = loginResultR.value;

            const userInfo = extractRequestContext(req);

            this.logger.info(`Successfully logged in with Apple: uid=${userData.uid}, guestName=${userData.guest_name} and data: \n ${JSON.stringify(userInfo)}`);

            return res.sendSuccess({
                user_name: userData.user_name,
                guest_name: userData.guest_name,
                client_secret: userData.client_secret
            });
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing login_apple_v2 request: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    forceLoginApple = async (req: Request, res: Response): Promise<void> => {
        try {
            this.logger.info('Processing force login Apple request');

            const {apple_id, email, identity_token, full_name} = req.body;

            if (!apple_id || typeof apple_id !== 'string' || apple_id.trim() === '') {
                this.logger.warn(`Force login Apple request rejected: missing or invalid 'apple_id'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'apple_id' is required and must be a non-empty string"
                );
            }

            if (!identity_token || typeof identity_token !== 'string' || identity_token.trim() === '') {
                this.logger.warn(`Force login Apple request rejected: missing or invalid 'identity_token'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'identity_token' is required and must be a non-empty string"
                );
            }

            if (email !== undefined && typeof email !== 'string') {
                this.logger.warn(`Force login Apple request rejected: invalid 'email' type`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'email' must be a string");
            }

            if (full_name !== undefined && typeof full_name !== 'string') {
                this.logger.warn(`Force login Apple request rejected: invalid 'full_name' type`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'full_name' must be a string");
            }

            // Call session service to force login with Apple
            const forceLoginR = await this.sessionService.forceLoginApple(
                apple_id.trim(),
                email?.trim() || undefined,
                full_name?.trim() || undefined,
                identity_token
            );

            if (forceLoginR.isErr()) {
                this.logger.error(`Failed to force login Apple for apple_id=${apple_id.trim()}: ${forceLoginR.error.message}`);
                return res.sendApiError(forceLoginR.error);
            }

            const userData = forceLoginR.value;

            const userInfo = extractRequestContext(req);

            this.logger.info(`Successfully force logged in with Apple: uid=${userData.uid} and data: \n ${JSON.stringify(userInfo)}`);

            //Update cache for user because we update new client secret for this user
            const header = req.validatedHeaders;
            await this.userControllerService.fetchUserFromDatabase(userData.guest_name, header?.ipAddress, header?.device)

            return res.sendSuccess({
                user_name: userData.user_name,
                guest_name: userData.guest_name,
                client_secret: userData.client_secret
            });
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing force login Apple request: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    unlinkApple = async (req: Request, res: Response): Promise<void> => {
        try {
            this.logger.info('Processing unlink Apple request');

            // Resolve user from validated headers (signature already verified in middleware)
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during Apple unlink: ${userR.error.message}`);
                return res.sendApiError(new DataNotFoundError("User not found"));
            }

            const user = userR.value;

            // email/full_name are not part of the unlink contract - only apple_id + identity_token matter
            const {apple_id, identity_token} = req.body;

            if (!apple_id || typeof apple_id !== 'string' || apple_id.trim() === '') {
                this.logger.warn(`Apple unlink request rejected for uid=${user.uid}: missing or invalid 'apple_id'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'apple_id' is required and must be a non-empty string"
                );
            }

            if (!identity_token || typeof identity_token !== 'string' || identity_token.trim() === '') {
                this.logger.warn(`Apple unlink request rejected for uid=${user.uid}: missing or invalid 'identity_token'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'identity_token' is required and must be a non-empty string"
                );
            }

            // Check if the Apple account can be unlinked. This compares the identity_token's
            // fingerprint against the one stored at last link/login - it does NOT re-verify
            // the token's signature/freshness against Apple's JWKS.
            const canBeUnlinkedR = await this.sessionService.canAppleBeUnlinked(
                user.uid,
                apple_id.trim(),
                identity_token.trim()
            );

            if (canBeUnlinkedR.isErr()) {
                this.logger.error(`Cannot unlink Apple account for uid=${user.uid}: ${canBeUnlinkedR.error.message}`);
                return res.sendApiError(canBeUnlinkedR.error);
            }

            if (!canBeUnlinkedR.value) {
                this.logger.warn(`Apple account cannot be unlinked for user ${user.uid}`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Apple account not linked to this user or credentials do not match"
                );
            }

            // Unlink the Apple account
            const unlinkResultR = await this.sessionService.unlinkAppleAccount(user.uid);

            if (unlinkResultR.isErr()) {
                this.logger.error(`Failed to unlink Apple account for uid=${user.uid}: ${unlinkResultR.error.message}`);
                return res.sendApiError(unlinkResultR.error);
            }

            this.logger.info(`Successfully unlinked Apple account for user: [${user.uid}] - ${user.guestName}`);
            return res.sendSuccess({
                success: true,
                uid: user.uid
            });
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing unlink Apple request: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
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
     * Implementation for /login_google_v2.
     */
    private handleLoginGoogle = async (req: Request, res: Response): Promise<void> => {
        try {
            this.logger.info('Processing login_google_v2 request');

            const deviceInfo = req.headers['x-device'] as string;
            const ipAddress = req.ip || req.socket.remoteAddress || '';

            // Extract Google account info from request body
            const {email, google_id, jwt} = req.body;

            // Check if the email can be linked before proceeding
            const canBeLinkR = await this.sessionService.canEmailBeLinked(email.trim(), google_id.trim());
            if (canBeLinkR.isErr()) {
                // Email is already linked to another user
                this.logger.error(`Check email linked fail for email=${email.trim()}: ${canBeLinkR.error.message}`);
                return res.sendServerError(ErrorCode.INTERNAL_ERROR);
            }

            if (!canBeLinkR.value) {
                // Email is already linked to another user
                this.logger.warn(`Google account already linked for email=${email.trim()}, user can choose force login`);
                return res.sendSuccess({
                    code: ErrorCode.GOOGLE_ACCOUNT_ALREADY_LINKED,
                    message: 'Your Google account has been linked to another user.'
                });
            }

            // Call session service to login with Google
            const loginResultR = await this.sessionService.loginGoogle(
                email.trim(),
                google_id.trim(),
                ipAddress,
                deviceInfo,
                jwt
            );

            if (loginResultR.isErr()) {
                this.logger.error(`Failed to login with Google for email=${email.trim()}: ${loginResultR.error.message}`);
                return res.sendApiError(loginResultR.error);
            }
            // loginGoogle always creates the account - a new user_name for the community search to count.
            await this.communityService.invalidateSearchTotals();

            const userData = loginResultR.value;

            const userInfo = extractRequestContext(req);

            this.logger.info(`Successfully logged in with Google: uid=${userData.uid}, guestName=${userData.guest_name} and data: \n ${JSON.stringify(userInfo)}`);

            return res.sendSuccess({
                user_name: userData.user_name,
                guest_name: userData.guest_name,
                client_secret: userData.client_secret
            });
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing login_google request: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

}


