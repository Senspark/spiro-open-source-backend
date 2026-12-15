import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";

export interface RegisterResult {
    guest_name: string;
    client_secret: string;
    created_at: string;
}

export default interface IUserRegisterService {
    /**
     * Register a new user with guest name and secure client secret
     */
    registerUser(guestName: string, ipAddress?: string, deviceInfo?: string): Promise<Result<RegisterResult, ApiError>>;
}