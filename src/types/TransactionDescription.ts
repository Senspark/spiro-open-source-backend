export enum TransactionDescription {
    // Registration and initialization
    INITIAL_REGISTRATION_BALANCE = 'Initial user registration balance',

    // Game rewards
    LEVEL_COMPLETION_REWARD = 'Level completion reward',
    DAILY_LOGIN_BONUS = 'Daily login bonus',
    ACHIEVEMENT_REWARD = 'Achievement unlock reward',

    // Purchases and spending
    ITEM_PURCHASE = 'Item purchase',
    UPGRADE_PURCHASE = 'Upgrade purchase',

    // Administrative
    ADMIN_ADJUSTMENT = 'Administrative balance adjustment',
    SYSTEM_CORRECTION = 'System balance correction',

    // Refunds and corrections
    REFUND_TRANSACTION = 'Transaction refund',
    ERROR_CORRECTION = 'Error correction',

    // Social features
    GIFT_SENT = 'Gift sent to friend',
    GIFT_RECEIVED = 'Gift received from friend',

    // Events and promotions
    PROMOTIONAL_BONUS = 'Promotional event bonus',
    SEASONAL_REWARD = 'Seasonal event reward'
}

// Zero UUID constant for server-generated transactions
export const ZERO_UUID = '00000000-0000-0000-0000-000000000000';