import {NextFunction, Request, Response} from 'express';
import {ErrorCode} from './ApiResponse';
import {ILogger} from '../services';
import {OAuth2Client} from 'google-auth-library';

export class GoogleJwtVerificationMiddleware {
    private readonly logger: ILogger;
    private readonly oauth2Client: OAuth2Client;
    private readonly googleClientId: string | undefined = undefined;
    private readonly allowDevJwt: boolean;

    constructor(logger: ILogger, allowDevJwt: boolean, googleClientId?: string) {
        this.logger = logger.clone('[GoogleJwtVerificationMiddleware]');
        this.allowDevJwt = allowDevJwt;

        if (googleClientId) {
            this.googleClientId = googleClientId;
        }

        // Initialize Google OAuth2 client
        this.oauth2Client = new OAuth2Client(googleClientId);
        this.logger.info('Google OAuth2 client initialized');
        if (allowDevJwt) {
            this.logger.warn("ALLOW_DEV_JWT is on: 'dev-test-jwt' skips Google verification. Never enable this on a public server.");
        }
    }

    verifyGoogleToken = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const {email, google_id, jwt} = req.body;

            // Validate required fields
            if (!jwt || typeof jwt !== 'string' || jwt.trim() === '') {
                this.logger.warn(`Google token verification rejected: missing or invalid 'jwt'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'jwt' is required and must be a non-empty string"
                );
            }

            if (!email || typeof email !== 'string' || email.trim() === '') {
                this.logger.warn(`Google token verification rejected: missing or invalid 'email'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'email' is required and must be a non-empty string"
                );
            }

            if (!google_id || typeof google_id !== 'string' || google_id.trim() === '') {
                this.logger.warn(`Google token verification rejected for email=${email.trim()}: missing or invalid 'google_id'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'google_id' is required and must be a non-empty string"
                );
            }

            try {
                // Local dev only (ALLOW_DEV_JWT, forced off on IS_CLOUD/IS_PROD): skip verification for web testing
                if (this.allowDevJwt && jwt === 'dev-test-jwt') {
                    this.logger.info('User is using dev test JWT, skipping verification');
                    next();
                    return;
                }
                // Verify the JWT token with Google Auth Library
                const ticket = await this.oauth2Client.verifyIdToken({
                    idToken: jwt.trim(),
                    audience: this.googleClientId
                });

                const payload = ticket.getPayload();

                if (!payload) {
                    this.logger.warn('Token payload is empty');
                    return res.sendForbiddenError(
                        ErrorCode.INVALID_REQUEST_DATA,
                        "Invalid token payload"
                    );
                }

                // Validate that the token's subject (user ID) matches the provided google_id
                if (payload.sub !== google_id.trim()) {
                    this.logger.warn(`Token sub mismatch: expected ${google_id.trim()}, got ${payload.sub}`);
                    return res.sendForbiddenError(
                        ErrorCode.INVALID_REQUEST_DATA,
                        "Google ID does not match token"
                    );
                }

                // Validate that the token's email matches the provided email
                if (payload.email !== email.trim()) {
                    this.logger.warn(`Token email mismatch: expected ${email.trim()}, got ${payload.email}`);
                    return res.sendForbiddenError(
                        ErrorCode.INVALID_REQUEST_DATA,
                        "Email does not match token"
                    );
                }

                // Verify email is verified
                if (!payload.email_verified) {
                    this.logger.warn(`Email not verified for user: ${email.trim()}`);
                    return res.sendForbiddenError(
                        ErrorCode.INVALID_REQUEST_DATA,
                        "Email is not verified"
                    );
                }

                this.logger.info(`Successfully verified Google token for user: ${email.trim()}`);
                next();
            } catch (error) {
                // Token verification failed
                this.logger.error(`Failed to verify Google token: ${error instanceof Error ? error.message : 'Unknown error'}`);
                return res.sendForbiddenError(
                    ErrorCode.UNAUTHORIZED,
                    "Invalid or expired Google token"
                );
            }
        } catch (error) {
            this.logger.error(`Error in Google JWT verification: ${error instanceof Error ? error.message : 'Unknown error'}`);
            return res.sendServerError(
                ErrorCode.INTERNAL_ERROR,
                "Failed to verify Google token"
            );
        }
    };
}

