import crypto from 'crypto';
import IUserRegisterService, {RegisterResult} from '../IUserRegisterService';
import IDatabaseManager, {ITransactionClient} from '../IDatabaseManager';
import ILogger from '../ILogger';
import {TokenType} from '../../types/TokenType';
import {TransactionDescription, ZERO_UUID} from '../../types/TransactionDescription';
import {err, ok, Result} from "neverthrow";
import {ApiError, DatabaseError} from "../../types/Errors";
import ISessionService from "../ISessionService";

export default class UserRegisterService implements IUserRegisterService {
    private readonly logger: ILogger;

    constructor(
        private readonly databaseManager: IDatabaseManager,
        private readonly sessionService: ISessionService,
        logger: ILogger
    ) {
        this.logger = logger.clone('[REGISTER]');
    }

    async registerUser(guestName: string, ipAddress?: string, deviceInfo?: string): Promise<Result<RegisterResult, ApiError>> {
        this.logger.info('Starting user registration process');

        return await this.databaseManager.executeInTransaction<RegisterResult>(async (client: ITransactionClient) => {
            this.logger.info(`Registering user with guest_name: ${guestName}`);

            // 1. Generate cryptographically secure 256-bit secret
            const clientSecret = this.generateClientSecret();

            // 2. Use the user_register_v2 function to create account
            const userResultR = await client.query(`
                SELECT *
                FROM user_register_v2($1, $2, $3, $4)
            `, [
                guestName,
                clientSecret,
                ipAddress || null,
                deviceInfo || null
            ]);

            if (userResultR.isErr()) {
                this.logger.error(`Failed to register user: ${userResultR.error.message}`);
                return err(userResultR.error);
            }

            const userData = userResultR.value.rows[0];
            const uid = userData.uid;

            // 3. Initialize default user data (balances, etc.)
            const initBalanceResultR = await this.initializeUserDefaults(client, uid);
            if (initBalanceResultR.isErr()) {
                this.logger.error(`Failed to initialize user defaults: ${initBalanceResultR.error.message}`);
                return err(initBalanceResultR.error);
            }

            this.logger.info(`User registered successfully: ${guestName} (uid: ${uid})`);

            // 4. Cache session in Redis before returning
            const cacheSessionResultR = await this.sessionService.cacheSession(uid, clientSecret);
            if (cacheSessionResultR.isErr()) {
                this.logger.error(`Failed to cache session for user ${uid}: ${cacheSessionResultR.error.message}`);
                // Don't fail registration if caching fails, just log the error
            } else {
                this.logger.info(`Session cached successfully for user ${uid}`);
            }

            return ok({
                guest_name: userData.guest_name,
                client_secret: clientSecret,
                created_at: userData.secret_created_at || new Date().toISOString()
            });
        });
    }

    private generateClientSecret(): string {
        // Generate cryptographically secure 256-bit (32 bytes) secret
        return crypto.randomBytes(32).toString('hex');
    }

    private async initializeUserDefaults(client: ITransactionClient, uid: number): Promise<Result<void, DatabaseError>> {
        // Initialize default user balances using the existing update_user_balance function
        this.logger.info(`Initializing default data for user uid: ${uid}`);

        // Initialize default token balances (0 amounts for all token types)
        // According to schema, default balances are 'star' and 'spirit'
        const defaultTokens = [TokenType.STAR_CORE, TokenType.SPIRIT];

        for (const tokenType of defaultTokens) {
            // Use the existing update_user_balance function to initialize balances
            // Use Zero UUID for server-generated transactions and predefined description
            const resultR = await client.query(`
                    SELECT update_user_balance($1, $2, $3, $4, $5)
                `, [
                uid,
                tokenType,
                0, // Initial amount (0)
                ZERO_UUID, // Zero UUID for server-generated transactions
                TransactionDescription.INITIAL_REGISTRATION_BALANCE
            ]);
            if (resultR.isOk()) {
                this.logger.info(`Initialized ${tokenType} balance for user uid: ${uid}`);
            } else {
                return err(resultR.error);
            }
        }

        this.logger.info(`Default data initialized successfully for user uid: ${uid}`);
        return ok(undefined);
    }
}