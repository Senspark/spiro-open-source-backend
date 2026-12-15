import IRateLimitService from '../IRateLimitService';
import IRedisDatabase from '../IRedisDatabase';
import ILogger from '../ILogger';
import {RedisKeys} from '../../data/RedisKeys';
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../types/Errors";

const REGISTRATION_RATE_LIMIT = 5; // 5 requests per hour
const RATE_LIMIT_WINDOW = 3600; // 1 hour in seconds

export default class RateLimitService implements IRateLimitService {
    private readonly logger: ILogger;
    private readonly registrationHashKey = RedisKeys.RATE_LIMIT.REGISTRATION;

    constructor(
        private readonly redis: IRedisDatabase,
        logger: ILogger,
        private readonly whitelistedIps: string[] = ['127.0.0.1'],
    ) {
        this.logger = logger.clone('RateLimitService');
    }

    async checkRegistrationLimit(ipAddress: string): Promise<Result<boolean, ApiError>> {
        // Check whitelist first
        if (this.isWhitelisted(ipAddress)) {
            this.logger.info(`IP ${ipAddress} is whitelisted, bypassing rate limit`);
            return ok(true);
        }

        const countResult = await this.redis.hashes.readField(this.registrationHashKey, ipAddress);

        if (countResult.isErr()) {
            this.logger.error(`Error when check rate limit: ${countResult.error.message}`);
            return err(countResult.error);
        }

        const count = countResult.value;
        if (!count) {
            // First request from this IP
            return ok(true);
        }

        const currentCount = parseInt(count, 10);
        if (currentCount >= REGISTRATION_RATE_LIMIT) {
            this.logger.info(`IP ${ipAddress} exceeded rate limit: ${currentCount}/${REGISTRATION_RATE_LIMIT}`);
            return ok(false);
        }

        return ok(true);
    }

    async incrementRegistrationCount(ipAddress: string): Promise<void> {
        // Don't increment for whitelisted IPs
        if (this.isWhitelisted(ipAddress)) {
            return;
        }

        const existsResult = await this.redis.hashes.readField(this.registrationHashKey, ipAddress);

        if (existsResult.isErr()) {
            this.logger.error(`Failed to read rate limit field: ${existsResult.error.message}`);
            return; // Skip increment on error
        }

        const exists = existsResult.value;

        if (!exists) {
            // First request, set with TTL for the entire hash
            const addResult = await this.redis.hashes.addWithTTL(
                this.registrationHashKey,
                [ipAddress, '1'],
                RATE_LIMIT_WINDOW
            );

            if (addResult.isErr()) {
                this.logger.error(`Failed to set rate limit: ${addResult.error.message}`);
            } else {
                this.logger.info(`Started rate limit tracking for IP ${ipAddress}`);
            }
        } else {
            // Increment existing count
            const currentCount = parseInt(exists, 10);
            const newCount = currentCount + 1;

            // Update the field value (TTL is maintained at hash level)
            const updateResult = await this.redis.hashes.add(
                this.registrationHashKey,
                [ipAddress, newCount.toString()]
            );

            if (updateResult.isErr()) {
                this.logger.error(`Failed to update rate limit: ${updateResult.error.message}`);
            } else {
                this.logger.info(`Incremented rate limit count for IP ${ipAddress}: ${newCount}/${REGISTRATION_RATE_LIMIT}`);
            }
        }
    }

    isWhitelisted(ipAddress: string): boolean {
        // Server listens on 0.0.0.0 (dual-stack), so IPv4 clients arrive as "::ffff:x.x.x.x"
        const ip = ipAddress.startsWith('::ffff:') ? ipAddress.slice(7) : ipAddress;
        return this.whitelistedIps.includes(ip);
    }

}