import {beforeEach, describe, expect, it, MockedFunction, vi} from 'vitest';
import UserRegisterService from '../UserRegisterService';
import IDatabaseManager from '../../IDatabaseManager';
import ILogger from '../../ILogger';
import ConsoleLogger from "../loggers/ConsoleLogger";
import {ok} from "neverthrow";
import SessionService from "../SessionService";

// Mock dependencies
const mockDb: IDatabaseManager = {
    testConnection: vi.fn(),
    query: vi.fn(),
    queryBatch: vi.fn(),
    executeInTransaction: vi.fn()
};

const redis: any = {
    hashes: {
        addWithTTL: vi.fn().mockResolvedValue(ok(true)),
    },
};

const mockLogger: ILogger = new ConsoleLogger('');

/**
 * npm test UserRegisterService
 */
describe('UserRegisterService', () => {
    let service: UserRegisterService;

    beforeEach(() => {
        vi.clearAllMocks();
        redis.hashes.addWithTTL.mockResolvedValue(ok(true));
        // Mock default pool status for initialization
        const mockQuery = mockDb.query as MockedFunction<any>;
        mockQuery.mockResolvedValue({
            rows: [{
                available: '0',
                total: '0',
                available_percentage: '0'
            }]
        });
        service = new UserRegisterService(mockDb, new SessionService(mockDb, redis, mockLogger), mockLogger);
    });

    describe('registerUser', () => {
        it('should register a user successfully with guest name', async () => {
            const mockGuestName = 'HappyTiger42';
            const mockUid = 123;
            const mockCreatedAt = '2024-01-01T00:00:00.000Z';

            const mockQuery = mockDb.query as MockedFunction<any>;
            mockQuery.mockResolvedValue(ok({
                rows: [{
                    available: '300',
                    total: '500',
                    available_percentage: '60.00'
                }]
            })); // Mock pool status

            const mockExecuteInTransaction = mockDb.executeInTransaction as MockedFunction<any>;

            mockExecuteInTransaction.mockImplementation(async (operation) => {
                const mockClient = {
                    query: vi.fn()
                        .mockResolvedValueOnce(ok({
                            rows: [{
                                uid: mockUid,
                                guest_name: mockGuestName,
                                secret_created_at: mockCreatedAt
                            }]
                        })) // user_register_v2
                        .mockResolvedValueOnce(ok({rows: [{result: true}]})) // update_user_balance (star)
                        .mockResolvedValueOnce(ok({rows: [{result: true}]})) // update_user_balance (spirit)
                };

                // @ts-ignore
                return await operation(mockClient as any);
            });

            const result = await service.registerUser(mockGuestName);

            expect(result._unsafeUnwrap()).toEqual({
                guest_name: mockGuestName,
                client_secret: expect.stringMatching(/^[a-f0-9]{64}$/), // 32 bytes hex = 64 chars
                created_at: mockCreatedAt
            });

            expect(mockExecuteInTransaction).toHaveBeenCalledOnce();
        });

        it('should rollback transaction on failure', async () => {
            const mockError = new Error('Database error');
            const mockExecuteInTransaction = mockDb.executeInTransaction as MockedFunction<any>;

            mockExecuteInTransaction.mockRejectedValue(mockError);

            await expect(service.registerUser('TestUser')).rejects.toThrow('Database error');
        });
    });

    describe('registerUser with metadata', () => {
        it('should register user with provided guest name', async () => {
            const mockGuestName = 'SwiftEagle88';
            const mockUid = 789;
            const mockCreatedAt = '2024-01-01T00:00:00.000Z';
            const mockExecuteInTransaction = mockDb.executeInTransaction as MockedFunction<any>;

            mockExecuteInTransaction.mockImplementation(async (operation) => {
                const mockClient = {
                    query: vi.fn()
                        .mockResolvedValueOnce(ok({
                            rows: [{
                                uid: mockUid,
                                guest_name: mockGuestName,
                                secret_created_at: mockCreatedAt
                            }]
                        })) // user_register_v2
                        .mockResolvedValueOnce(ok({rows: [{result: true}]})) // update_user_balance (star)
                        .mockResolvedValueOnce(ok({rows: [{result: true}]})) // update_user_balance (spirit)
                };

                // @ts-ignore
                return await operation(mockClient as any);
            });

            // Mock getPoolStatus for refill check
            const mockQuery = mockDb.query as MockedFunction<any>;
            mockQuery.mockResolvedValue(ok({
                rows: [{
                    available: '300',
                    total: '500',
                    available_percentage: '60.00'
                }]
            }));

            const result = await service.registerUser(mockGuestName);

            expect(result._unsafeUnwrap().guest_name).toBe(mockGuestName);
        });

        it('should register user successfully with ip and device info', async () => {
            const mockGuestName = 'BraveDragon123';
            const mockUid = 101112;
            const mockCreatedAt = '2024-01-01T00:00:00.000Z';
            const mockExecuteInTransaction = mockDb.executeInTransaction as MockedFunction<any>;

            let capturedClientQuery: ReturnType<typeof vi.fn> | undefined;
            mockExecuteInTransaction.mockImplementation(async (operation) => {
                const mockClient = {
                    query: vi.fn()
                        .mockResolvedValueOnce(ok({
                            rows: [{
                                uid: mockUid,
                                guest_name: mockGuestName,
                                secret_created_at: mockCreatedAt
                            }]
                        })) // user_register_v2
                        .mockResolvedValueOnce(ok({rows: [{result: true}]})) // update_user_balance (star)
                        .mockResolvedValueOnce(ok({rows: [{result: true}]})) // update_user_balance (spirit)
                };
                capturedClientQuery = mockClient.query;

                // @ts-ignore
                return await operation(mockClient as any);
            });

            const result = await service.registerUser(mockGuestName, '192.168.1.1', 'iOS 17.0');

            expect(result.isOk()).toBe(true);
            expect(capturedClientQuery).toHaveBeenCalledWith(
                expect.stringContaining('user_register_v2'),
                [mockGuestName, expect.any(String), '192.168.1.1', 'iOS 17.0']
            );
        });
    });

    describe('error handling', () => {
        it('should handle database errors during registration', async () => {
            const mockExecuteInTransaction = mockDb.executeInTransaction as MockedFunction<any>;
            mockExecuteInTransaction.mockRejectedValue(new Error('Connection failed'));

            await expect(service.registerUser('TestUser')).rejects.toThrow('Connection failed');
        });
    });

    describe('concurrent access', () => {
        it('should handle concurrent registration requests', async () => {
            const mockGuestNames = ['User1Tiger42', 'User2Eagle88', 'User3Dragon123'];
            const mockUids = [1001, 1002, 1003];
            const mockCreatedAt = '2024-01-01T00:00:00.000Z';
            let usernameIndex = 0;

            const mockExecuteInTransaction = mockDb.executeInTransaction as MockedFunction<any>;

            mockExecuteInTransaction.mockImplementation(async (operation) => {
                const currentIndex = usernameIndex++;
                const mockClient = {
                    query: vi.fn()
                        .mockResolvedValueOnce(ok({
                            rows: [{
                                uid: mockUids[currentIndex],
                                guest_name: mockGuestNames[currentIndex],
                                secret_created_at: mockCreatedAt
                            }]
                        })) // user_register_v2
                        .mockResolvedValueOnce(ok({rows: [{result: true}]})) // update_user_balance (star)
                        .mockResolvedValueOnce(ok({rows: [{result: true}]})) // update_user_balance (spirit)
                };

                // @ts-ignore
                return await operation(mockClient as any);
            });

            // Mock pool status
            const mockQuery = mockDb.query as MockedFunction<any>;
            mockQuery.mockResolvedValue(ok({
                rows: [{
                    available: '300',
                    total: '500',
                    available_percentage: '60.00'
                }]
            }));

            const promises = [
                service.registerUser(mockGuestNames[0]),
                service.registerUser(mockGuestNames[1]),
                service.registerUser(mockGuestNames[2])
            ];

            const results = await Promise.all(promises);

            expect(results).toHaveLength(3);
            results.forEach((result, index) => {
                expect(result._unsafeUnwrap().guest_name).toBe(mockGuestNames[index]);
            });
        });
    });
});