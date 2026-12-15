import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";

export default interface IRateLimitService {
    /**
     * Check if an IP address has exceeded the rate limit for registration
     * @param ipAddress The IP address to check
     * @returns true if allowed, false if rate limited
     */
    checkRegistrationLimit(ipAddress: string): Promise<Result<boolean, ApiError>>;

    /**
     * Increment the request count for an IP address
     * @param ipAddress The IP address to increment
     */
    incrementRegistrationCount(ipAddress: string): Promise<void>;

    /**
     * Check if an IP address is whitelisted
     * @param ipAddress The IP address to check
     * @returns true if whitelisted, false otherwise
     */
    isWhitelisted(ipAddress: string): boolean;
}