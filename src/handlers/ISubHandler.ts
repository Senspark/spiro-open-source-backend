import {Result} from 'neverthrow';
import {User} from '../models/User';
import {ApiError} from '../types/Errors';

/**
 * Base interface for all sub-handlers that process specific request types.
 * Sub-handlers receive a user and payload, and return response data or error.
 */
export default interface ISubHandler<TPayload = any, TResponse = any> {
    /**
     * The request type this handler processes (e.g., 'get_balances')
     */
    readonly requestType: string;

    /**
     * Handle the request for the given user and payload
     */
    handle(user: User, payload: TPayload): Promise<Result<TResponse, ApiError>>;

    /**
     * Validate the payload structure before processing
     */
    validatePayload(payload: any): Result<TPayload, ApiError>;
}