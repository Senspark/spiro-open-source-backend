import {NextFunction, Request, Response} from 'express';
import crypto, {createHmac} from 'crypto';
import {ErrorCode} from './ApiResponse';
import {ILogger, ISessionService, IUserControllerService} from "../services";

export class HmacVerificationMiddleware {
    private readonly logger: ILogger;

    constructor(
        private readonly registerSecret: string,
        private readonly userControllerService: IUserControllerService,
        private readonly sessionService: ISessionService,
        logger: ILogger,
    ) {
        this.logger = logger.clone('[HmacVerificationMiddleware]');
    }

    verifyRegisterSignature = (req: Request, res: Response, next: NextFunction): void => {
        const deviceInfo = req.validatedHeaders?.device;
        const signature = req.validatedHeaders?.signature;
        const timestamp = req.validatedHeaders?.timestamp;
        const username = req.validatedHeaders?.username;

        if (!deviceInfo || !signature || !timestamp) {
            this.logger.warn(`Register signature check rejected for user '${username}': missing device/signature/timestamp`);
            return res.sendForbiddenError(
                ErrorCode.MISSING_REQUIRED_FIELD,
                "Missing data"
            );
        }

        const expectedSignature = generateSignature(
            this.registerSecret,
            {
                deviceInfo: deviceInfo,
                userName: username,
                timestamp: timestamp,
                body: req.bodyStr,
            }
        );

        if (!timingSafeEqual(signature, expectedSignature)) {
            this.logger.warn(`Register signature check rejected: signature mismatch for user ${username}`);
            return res.sendForbiddenError(
                ErrorCode.INVALID_REQUEST_DATA,
                "Invalid data"
            );
        }


        next();
    };

    verifyGameRequestSignature = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        const headers = req.validatedHeaders;
        const bodyStr = req.bodyStr;

        if (!headers || !bodyStr || !headers.username || !headers.signature || !headers.secret) {
            this.logger.warn(`Game request signature check rejected for user '${headers?.username}': missing headers/body/secret`);
            return res.sendForbiddenError(
                ErrorCode.MISSING_REQUIRED_FIELD,
                "Missing data"
            );
        }

        const userR = await this.userControllerService.getUserByGuestName(headers.username, headers.ipAddress, headers.device);
        if (userR.isErr()) {
            this.logger.warn(`Game request signature check rejected: failed to resolve user ${headers.username}: ${userR.error.message}`);
            return res.sendForbiddenError(
                ErrorCode.INVALID_REQUEST_DATA,
                "Invalid data"
            );
        }
        const user = userR.value;

        // Check session validity
        const sessionR = await this.sessionService.checkSession(user.uid, headers.secret);
        if (sessionR.isErr()) {
            this.logger.error(`Failed to validate session for uid=${user.uid}: ${sessionR.error.message}`);
            return res.sendServerError(
                ErrorCode.INTERNAL_ERROR,
                "Failed to validate session"
            );
        }

        if (!sessionR.value) {
            this.logger.warn(`Session displaced/invalid for uid=${user.uid}, sending kick`);
            return res.sendKick();
        }

        const expectedSignature = generateSignature(
            headers.secret,
            {
                deviceInfo: headers.device,
                userName: headers.username,
                timestamp: headers.timestamp,
                body: bodyStr
            }
        );

        if (!timingSafeEqual(headers.signature, expectedSignature)) {
            this.logger.warn(`Game request signature check rejected: signature mismatch for uid=${user.uid}`);
            return res.sendForbiddenError(
                ErrorCode.INVALID_REQUEST_DATA,
                "Invalid data."
            );
        }

        next();
    }
}

function generateSignature(secret: string, option: {
    deviceInfo?: string, userName?: string, timestamp?: string, body?: string
}): string {
    const deviceInfo = option.deviceInfo || '0';
    const userName = option.userName || '0';
    const timestamp = option.timestamp || '0';
    const body = option.body || '0';

    const signatureData = deviceInfo + userName + timestamp + body;

    return createHmac('sha256', secret)
        .update(signatureData)
        .digest('hex');
}

function timingSafeEqual(a: string, b: string): boolean {
    if (a.length !== b.length) {
        return false;
    }

    const bufferA = Buffer.from(a);
    const bufferB = Buffer.from(b);

    return crypto.timingSafeEqual(bufferA, bufferB);
}