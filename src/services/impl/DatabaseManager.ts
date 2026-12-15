import pg, {ClientConfig, PoolClient, QueryResult} from 'pg';
import IDatabaseManager, {ITransactionClient} from "../IDatabaseManager";
import ILogger from "../ILogger";
import {err, ok, Result} from "neverthrow";
import {DatabaseError} from "../../types/Errors";

const QUERY_TIMEOUT = 10 * 1000; // 10 seconds

export default class DatabaseManager implements IDatabaseManager {
    private readonly pool: pg.Pool;
    private readonly logger: ILogger;

    constructor(
        postgresConnectionString: string,
        logger: ILogger,
    ) {
        this.logger = logger.clone('[DB]')
        const url = new URL(postgresConnectionString);
        const password = decodeURIComponent(url.password);
        const config: ClientConfig = {
            user: url.username,
            host: url.hostname,
            database: url.pathname.substring(1),
            password: password,
            port: parseInt(url.port),
            ssl: false,
            query_timeout: QUERY_TIMEOUT,
        };
        this.pool = new pg.Pool(config);
        console.info(`DatabaseManager created at ${url.hostname}:${url.port}/${url.pathname.substring(1)}`);
    }

    async testConnection(): Promise<boolean> {
        const clientR = await this.getClient();
        if (clientR.isErr()) {
            return false;
        }
        const client = clientR.value;
        try {
            await client.query(`SELECT NOW()`);
            this.log(`Database connection test successful`);
            return true;
        } catch (e) {
            return false;
        } finally {
            client.release();
        }
    }

    /* eslint-disable  @typescript-eslint/no-explicit-any */
    async query(sql: string, params: any[]): Promise<Result<pg.QueryResult, DatabaseError>> {
        const clientR = await this.getClient();
        if (clientR.isErr()) {
            return err(clientR.error);
        }
        const client = clientR.value;
        try {
            const result = await client.query(sql, params);
            return ok(result);
        } catch (e) {
            return err(new DatabaseError(e));
        } finally {
            client?.release();
        }
    }

    async queryBatch(queries: Array<{ sql: string, params: any[] }>): Promise<Result<pg.QueryResult[], DatabaseError>> {
        const clientR = await this.getClient();
        if (clientR.isErr()) {
            return err(clientR.error);
        }
        const client = clientR.value;
        try {
            const results: pg.QueryResult[] = [];
            for (const {sql, params} of queries) {
                const result = await client.query(sql, params);
                results.push(result);
            }
            return ok(results);
        } catch (e) {
            return err(new DatabaseError(e));
        } finally {
            client?.release();
        }
    }

    async executeInTransaction<T>(
        operation: (client: ITransactionClient) => Promise<Result<T, DatabaseError>>
    ): Promise<Result<T, DatabaseError>> {
        const clientR = await this.getClient();
        if (clientR.isErr()) {
            return err(clientR.error);
        }

        const poolClient = clientR.value;
        const transactionClient = new TransactionClient(poolClient);

        try {
            await poolClient.query('BEGIN');

            const result = await operation(transactionClient);

            if (result.isOk()) {
                await poolClient.query('COMMIT');
                return result;
            } else {
                await poolClient.query('ROLLBACK');
                return result;
            }
        } catch (e) {
            try {
                await poolClient.query('ROLLBACK');
            } catch (rollbackError) {
                this.logError(`Failed to rollback transaction: ${rollbackError}`);
            }
            return err(new DatabaseError(e));
        } finally {
            poolClient.release();
        }
    }

    private async getClient(): Promise<Result<pg.PoolClient, DatabaseError>> {
        try {
            const client = await this.pool.connect();
            const query = client.query;
            const release = client.release;

            // set a timeout, after which we will log this client's last query
            const timeout = setTimeout(() => {
                this.logError(`Last timeout query: ${client['lastQuery']}`);
            }, QUERY_TIMEOUT);

            // monkey patch the query method to keep track of the last query executed
            client.query = (...args: any[]) => {
                client['lastQuery'] = args;
                return query.apply(client, args);
            };

            client.release = () => {
                clearTimeout(timeout);
                // set the methods back to their old un-monkey-patched version
                client.query = query;
                client.release = release;
                return release.apply(client);
            };
            return ok(client);
        } catch (e) {
            return err(new DatabaseError(e))
        }
    }

    private log(msg: unknown) {
        this.logger.info(msg)
    }

    private logError(msg: unknown) {
        this.logger.error(msg)
    }
}

export class TransactionClient implements ITransactionClient {
    constructor(private readonly client: PoolClient) {
    }

    async query(sql: string, params: any[]): Promise<Result<QueryResult, DatabaseError>> {
        try {
            const result = await this.client.query(sql, params);
            return ok(result);
        } catch (e) {
            return err(new DatabaseError(e));
        }
    }

    async queryBatch(queries: Array<{ sql: string, params: any[] }>): Promise<Result<QueryResult[], DatabaseError>> {
        try {
            const results: QueryResult[] = [];
            for (const {sql, params} of queries) {
                const result = await this.client.query(sql, params);
                results.push(result);
            }
            return ok(results);
        } catch (e) {
            return err(new DatabaseError(e));
        }
    }
}
