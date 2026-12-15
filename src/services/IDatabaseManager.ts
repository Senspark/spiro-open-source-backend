import {QueryResult} from "pg";
import {Result} from "neverthrow";
import {DatabaseError} from "../types/Errors";

export default interface IDatabaseManager extends IQueryExecutor {
    testConnection(): Promise<boolean>;

    /* eslint-disable  @typescript-eslint/no-explicit-any */
    query(sql: string, params: any[]): Promise<Result<QueryResult, DatabaseError>>;

    // Batch query support for multiple queries in a single operation
    queryBatch(queries: Array<{ sql: string, params: any[] }>): Promise<Result<QueryResult[], DatabaseError>>;

    // Helper method for atomic operations with automatic rollback on failure
    executeInTransaction<T>(
        operation: (client: ITransactionClient) => Promise<Result<T, DatabaseError>>
    ): Promise<Result<T, DatabaseError>>;
}

export interface IQueryExecutor {
    query(sql: string, params: any[]): Promise<Result<QueryResult, DatabaseError>>;

    queryBatch(queries: Array<{ sql: string, params: any[] }>): Promise<Result<QueryResult[], DatabaseError>>;
}

export interface ITransactionClient extends IQueryExecutor {
    query(sql: string, params: any[]): Promise<Result<QueryResult, DatabaseError>>;

    queryBatch(queries: Array<{ sql: string, params: any[] }>): Promise<Result<QueryResult[], DatabaseError>>;
}