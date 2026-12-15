export const KNOWN_PACK_KEYS = ['meditation_pack'] as const;

export type PackKey = typeof KNOWN_PACK_KEYS[number];

export interface PackItem {
    packKey: string;
    alreadyBought: boolean;
}
