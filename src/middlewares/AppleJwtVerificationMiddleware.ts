import {NextFunction, Request, Response} from 'express';
import {ErrorCode} from './ApiResponse';
import {ILogger} from '../services';
import {createRemoteJWKSet, jwtVerify} from 'jose';

const APPLE_ISSUER = 'https://appleid.apple.com';
const APPLE_JWKS_URL = 'https://appleid.apple.com/auth/keys';
const DEV_TEST_TOKEN = 'dev-test-apple-jwt';

export class AppleJwtVerificationMiddleware {
    private readonly logger: ILogger;
    private readonly jwks: ReturnType<typeof createRemoteJWKSet>;
    private readonly appleAudience: string | undefined;
    private readonly allowDevJwt: boolean;

    constructor(logger: ILogger, allowDevJwt: boolean, appleAudience?: string) {
        this.logger = logger.clone('[AppleJwtVerificationMiddleware]');
        this.allowDevJwt = allowDevJwt;
        this.appleAudience = appleAudience;

        this.jwks = createRemoteJWKSet(new URL(APPLE_JWKS_URL));
        this.logger.info('Apple JWKS client initialized');
        if (allowDevJwt) {
            this.logger.warn("ALLOW_DEV_JWT is on: 'dev-test-apple-jwt' skips Apple verification. Never enable this on a public server.");
        }
    }

    verifyAppleToken = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        try {
            const {apple_id, identity_token} = req.body;

            // Validate required fields. Unlike Google, email is intentionally NOT required or
            // cross-checked here: Apple only returns email on a user's first authorization.
            if (!identity_token || typeof identity_token !== 'string' || identity_token.trim() === '') {
                this.logger.warn(`Apple token verification rejected: missing or invalid 'identity_token'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'identity_token' is required and must be a non-empty string"
                );
            }

            if (!apple_id || typeof apple_id !== 'string' || apple_id.trim() === '') {
                this.logger.warn(`Apple token verification rejected: missing or invalid 'apple_id'`);
                return res.sendClientError(
                    ErrorCode.INVALID_REQUEST_DATA,
                    "Field 'apple_id' is required and must be a non-empty string"
                );
            }

            try {
                // Local dev only (ALLOW_DEV_JWT, forced off on IS_CLOUD/IS_PROD): skip verification for web testing
                if (this.allowDevJwt && identity_token === DEV_TEST_TOKEN) {
                    this.logger.info('User is using dev test Apple JWT, skipping verification');
                    next();
                    return;
                }

                // Verify the identity token's signature against Apple's published JWKS,
                // and validate the issuer/audience/expiry in the same call.
                const {payload} = await jwtVerify(identity_token.trim(), this.jwks, {
                    issuer: APPLE_ISSUER,
                    audience: this.appleAudience
                });

                // Validate that the token's subject matches the provided apple_id
                if (payload.sub !== apple_id.trim()) {
                    this.logger.warn(`Token sub mismatch: expected ${apple_id.trim()}, got ${payload.sub}`);
                    return res.sendForbiddenError(
                        ErrorCode.INVALID_REQUEST_DATA,
                        "Apple ID does not match token"
                    );
                }

                // Apple only returns email to the client on first authorization, but the identity
                // token JWT always contains it. Inject it into req.body so handlers have it
                // regardless of whether the client was able to forward it.
                const tokenEmail = typeof payload['email'] === 'string' ? payload['email'] : undefined;
                if (tokenEmail) {
                    req.body.email = tokenEmail;
                    this.logger.info(`Extracted email from Apple token for apple_id: ${apple_id.trim()}`);
                }

                this.logger.info(`Successfully verified Apple token for apple_id: ${apple_id.trim()}`);
                next();
            } catch (error) {
                // Token verification failed
                this.logger.error(`Failed to verify Apple token: ${error instanceof Error ? error.message : 'Unknown error'}`);
                return res.sendForbiddenError(
                    ErrorCode.UNAUTHORIZED,
                    "Invalid or expired Apple identity token"
                );
            }
        } catch (error) {
            this.logger.error(`Error in Apple JWT verification: ${error instanceof Error ? error.message : 'Unknown error'}`);
            return res.sendServerError(
                ErrorCode.INTERNAL_ERROR,
                "Failed to verify Apple token"
            );
        }
    };
}
