import {NextFunction, Request, Response} from 'express';
import {ErrorCode} from './ApiResponse';
import {Services} from '../services/ServicesInitializer';
import {ILogger, IRateLimitService} from '../services';

export class RateLimitMiddleware {
    private readonly rateLimitService: IRateLimitService;
    private readonly logger: ILogger;
    private readonly isProd: boolean;

    constructor(services: Services) {
        this.rateLimitService = services.rateLimitService;
        this.logger = services.logger.clone('[RLM]');
        this.isProd = services.envConfig.isProduction
    }

    checkRegistrationLimit = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
        if (!this.isProd) {
            next();
            return;
        }
        const ip = req.headers['x-forwarded-for'];
        this.logger.info(`Checking registration limit for IP: ${JSON.stringify(ip)}`);
        if (!ip) {
            this.logger.error('Missing IP address in request headers');
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
        let ipAddress = '';
        if (typeof ip === 'string') {
            ipAddress = ip.split(',')[0].trim();
        } else if (Array.isArray(ip)) {
            ipAddress = ip[0].toString().split(',')[0].trim();
        } else {
            this.logger.error('Invalid IP address format');
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }

        this.logger.info(`Parsed IP address: ${ipAddress}`);

        const isAllowedR = await this.rateLimitService.checkRegistrationLimit(ipAddress);
        if (isAllowedR.isErr()) {
            this.logger.error(`Failed to check registration limit for IP ${ipAddress}: ${isAllowedR.error.message}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
        const isAllowed = isAllowedR.value;

        if (!isAllowed) {
            this.logger.warn(`Registration rate limit exceeded for IP: ${ipAddress}`);
            return res.sendClientError(
                ErrorCode.RATE_LIMIT_EXCEEDED,
                "Something went wrong, please try again later."
            );
        }

        await this.rateLimitService.incrementRegistrationCount(ipAddress);

        next();
    };
}