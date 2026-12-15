/**
 *  Item type dùng để phân biệt đây là loại item nào: fish, Fíh Tank, Sneaker,...
 *  Đc lưu trong database là number
 */

export type ItemType = 'fish_tank' | 'fish' | 'landscape' | 'sneaker' | 'insole';

const ITEM_TYPE_MAP = {
    'fish_tank': 1,
    'fish': 2,
    'landscape': 3,
    'sneaker': 4,
    'insole': 5
} as const;

const ITEM_TYPE_NUMBER_MAP = Object.fromEntries(
    Object.entries(ITEM_TYPE_MAP).map(([key, value]) => [value, key as ItemType])
) as Record<number, ItemType>;

export function itemTypeToNumber(itemType: ItemType): number | undefined {
    return ITEM_TYPE_MAP[itemType];
}

export function numberToItemType(num: number): ItemType | undefined {
    return ITEM_TYPE_NUMBER_MAP[num];
}