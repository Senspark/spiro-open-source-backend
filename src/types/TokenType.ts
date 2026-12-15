export enum TokenType {
    STAR_CORE = 'star',
    SPIRIT = 'spirit',
    TOKEN = 'token',
    ZEN_POINT = 'zenPoint',
}

/**
 * V2 client contract: exposes starCore, zenPoint (stored under TokenType.ZEN_POINT), and token.
 */
export type UserBalanceDataV2 = {
    starCore: number;
    zenPoint: number;
    token: number;
};
