import {TokenType} from '../types/TokenType';

/**
 * User model representing a complete user with account info and balances.
 * Pure data type with no behavior.
 */
export type User = {
    uid: number;
    userName: string;
    guestName: string;
    nickname?: string;
    createdAt: Date;
    lastLoginAt?: Date;
    lastLogoutAt?: Date;
    clientSecret: string;
};

/**
 * Linked-account identity info from user_link. Absent (all fields undefined) when the user
 * has never linked a Google or Apple account.
 */
export type UserLink = {
    email?: string;
    googleId?: string;
    appleId?: string;
    appleEmail?: string;
};

export type UserBalances = Map<TokenType, number>;


export type ConvertibleBalances = Record<string, number>;