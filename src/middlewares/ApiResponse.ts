import {NextFunction, Request, Response} from 'express';
import {ApiError} from "../types/Errors";

export const ErrorStatusCode = {
    ClientError: 400,
    Unauthorized: 401,
    Forbidden: 403,
    AlreadyExists: 409,
    ServerError: 500
};

export enum ErrorCode {
    //Kick because this account already login other device
    KICK = 'KICK',
    // Client Errors (400)
    INVALID_REQUEST_DATA = 'INVALID_REQUEST_DATA',
    MISSING_REQUIRED_FIELD = 'MISSING_REQUIRED_FIELD',
    INSUFFICIENT_BALANCE = 'INSUFFICIENT_BALANCE',
    TRANSACTION_ALREADY_PROCESSED = 'TRANSACTION_ALREADY_PROCESSED',
    INVALID_GAME_STATE = 'INVALID_GAME_STATE',
    ITEM_NOT_AVAILABLE = 'ITEM_NOT_AVAILABLE',
    RATE_LIMIT_EXCEEDED = 'SOMETHING_WENT_WRONG',
    GOOGLE_ACCOUNT_ALREADY_LINKED = 'GOOGLE_ACCOUNT_ALREADY_LINKED',
    APPLE_ACCOUNT_ALREADY_LINKED = 'APPLE_ACCOUNT_ALREADY_LINKED',
    USERNAME_EXISTS = 'USERNAME_EXISTS',

    // Authentication Errors (403)
    UNAUTHORIZED = 'UNAUTHORIZED',

    // Server Errors (500)
    INTERNAL_ERROR = 'INTERNAL_ERROR',
}

export interface SuccessResponse<T> {
    data: T;
}

export interface ErrorResponse {
    error: {
        code: string;
        message: string;
    };
}

// Extension for Express Response
declare module 'express-serve-static-core' {
    interface Response {
        sendSuccess<T>(data: T): void;

        sendApiError(error: ApiError): void;

        sendClientError(code: ErrorCode, message: string): void;

        sendForbiddenError(code: ErrorCode, message: string): void;

        sendServerError(code?: ErrorCode, message?: string): void;

        sendForceLogin(): void;

        sendKick(message?: string): void;
    }
}

export function extendApiResponse(req: Request, res: Response, next: NextFunction): void {
    res.sendSuccess = function <T>(data: T): void {
        res.status(200).json({
            data
        } as SuccessResponse<T>);
    };

    res.sendApiError = function (err: ApiError): void {
        res.status(err.statusCode).json({
            error: {
                code: err.errorCode,
                message: err.message,
            }
        } as ErrorResponse);
    }

    res.sendClientError = function (code: ErrorCode, message: string): void {
        res.status(ErrorStatusCode.ClientError).json({
            error: {
                code,
                message
            }
        } as ErrorResponse);
    };

    res.sendForbiddenError = function (code: ErrorCode, message: string): void {
        res.status(ErrorStatusCode.Forbidden).json({
            error: {
                code,
                message
            }
        } as ErrorResponse);
    };

    res.sendServerError = function (code?: ErrorCode, message?: string): void {
        res.status(ErrorStatusCode.ServerError).json({
            error: {
                code,
                message
            }
        } as ErrorResponse);
    };

    res.sendForceLogin = function (message?: string): void {
        res.status(ErrorStatusCode.AlreadyExists).json({
            error: {
                code: ErrorCode.GOOGLE_ACCOUNT_ALREADY_LINKED,
                message: message || 'Your Google account has been linked to another user.'
            }
        })
    }

    res.sendKick = function (message?: string): void {
        res.status(ErrorStatusCode.Unauthorized).json({
            error: {
                code: ErrorCode.KICK,
                message: message || 'Your account has been logged in from another device.'
            }
        })
    }

    next();
}