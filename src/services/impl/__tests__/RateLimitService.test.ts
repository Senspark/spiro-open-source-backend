import {beforeEach, describe, expect, it, vi} from 'vitest';
import RateLimitService from '../RateLimitService';
import IRedisDatabase from '../../IRedisDatabase';
import ILogger from '../../ILogger';
import {RedisKeys} from '../../../data/RedisKeys';
import {ok} from "neverthrow";

// Mock the Redis and Logger interfaces
const mockRedis = {
    hashes: {
        readField: vi.fn(),
        add: vi.fn(),
        addWithTTL: vi.fn()
    }
} as unknown as IRedisDatabase;

const mockLogger = {
    clone: vi.fn(() => mockLogger),
    info: vi.fn(),
    error: vi.fn(),
    errors: vi.fn()
} as unknown as ILogger;

describe('RateLimitService', () => {
    let rateLimitService: RateLimitService;

    beforeEach(() => {
        // Reset all mocks
        vi.clearAllMocks();

        // Create service instance
        rateLimitService = new RateLimitService(mockRedis, mockLogger, ['127.0.0.1', '203.0.113.10']);
    });

    describe('checkRegistrationLimit', () => {
        it('should allow whitelisted IPs to bypass rate limit', async () => {
            const result = await rateLimitService.checkRegistrationLimit('127.0.0.1');

            expect(result._unsafeUnwrap()).toBe(true);
            expect(mockRedis.hashes.readField).not.toHaveBeenCalled();
        });

        it('should allow first request from non-whitelisted IP', async () => {
            const testIP = '192.168.1.100';
            (mockRedis.hashes.readField as any).mockResolvedValue(ok(null));

            const result = await rateLimitService.checkRegistrationLimit(testIP);

            expect(result._unsafeUnwrap()).toBe(true);
            expect(mockRedis.hashes.readField).toHaveBeenCalledWith(
                RedisKeys.RATE_LIMIT.REGISTRATION,
                testIP
            );
        });

        it('should allow request when under rate limit', async () => {
            const testIP = '192.168.1.100';
            (mockRedis.hashes.readField as any).mockResolvedValue(ok('3')); // 3 requests so far

            const result = await rateLimitService.checkRegistrationLimit(testIP);

            expect(result._unsafeUnwrap()).toBe(true);
            expect(mockRedis.hashes.readField).toHaveBeenCalledWith(
                RedisKeys.RATE_LIMIT.REGISTRATION,
                testIP
            );
        });

        it('should block request when rate limit exceeded', async () => {
            const testIP = '192.168.1.100';
            (mockRedis.hashes.readField as any).mockResolvedValue(ok('5')); // 5 requests (at limit)

            const result = await rateLimitService.checkRegistrationLimit(testIP);

            expect(result._unsafeUnwrap()).toBe(false);
            expect(mockRedis.hashes.readField).toHaveBeenCalledWith(
                RedisKeys.RATE_LIMIT.REGISTRATION,
                testIP
            );
        });
    });

    describe('incrementRegistrationCount', () => {
        it('should not increment count for whitelisted IPs', async () => {
            await rateLimitService.incrementRegistrationCount('127.0.0.1');

            expect(mockRedis.hashes.readField).not.toHaveBeenCalled();
            expect(mockRedis.hashes.add).not.toHaveBeenCalled();
            expect(mockRedis.hashes.addWithTTL).not.toHaveBeenCalled();
        });

        it('should create new hash field for first request', async () => {
            const testIP = '192.168.1.100';
            (mockRedis.hashes.readField as any).mockResolvedValue(ok(null));
            (mockRedis.hashes.addWithTTL as any).mockResolvedValue(ok(true));

            await rateLimitService.incrementRegistrationCount(testIP);

            expect(mockRedis.hashes.readField).toHaveBeenCalledWith(
                RedisKeys.RATE_LIMIT.REGISTRATION,
                testIP
            );
            expect(mockRedis.hashes.addWithTTL).toHaveBeenCalledWith(
                RedisKeys.RATE_LIMIT.REGISTRATION,
                [testIP, '1'],
                3600 // 1 hour TTL
            );
        });

        it('should increment existing count', async () => {
            const testIP = '192.168.1.100';
            (mockRedis.hashes.readField as any).mockResolvedValue(ok('2')); // existing count
            (mockRedis.hashes.add as any).mockResolvedValue(ok(true));

            await rateLimitService.incrementRegistrationCount(testIP);

            expect(mockRedis.hashes.readField).toHaveBeenCalledWith(
                RedisKeys.RATE_LIMIT.REGISTRATION,
                testIP
            );
            expect(mockRedis.hashes.add).toHaveBeenCalledWith(
                RedisKeys.RATE_LIMIT.REGISTRATION,
                [testIP, '3'] // incremented to 3
            );
        });
    });

    describe('isWhitelisted', () => {
        it('should return true for whitelisted localhost', () => {
            expect(rateLimitService.isWhitelisted('127.0.0.1')).toBe(true);
        });

        it('should return true for specific whitelisted IP', () => {
            expect(rateLimitService.isWhitelisted('203.0.113.10')).toBe(true);
        });

        it('should return false for non-whitelisted IP', () => {
            expect(rateLimitService.isWhitelisted('192.168.1.100')).toBe(false);
        });
    });
});