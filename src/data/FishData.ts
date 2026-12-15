export interface UserFish {
    id: number; // Unique item id
    itemId?: number; // Id to identify the type of item in that type
    fishTankId: number | null; // Null do cá này chưa đc thả vô hồ nào
    rarity: number;
    imageId: number;
    isDeleted?: boolean;
    renderer: FishRenderer;

    // Data trong config, ko cần lưu trong table user, khi response cho client mới cần update
    weight?: number;
    bonusRate?: number;
    decorSlot?: number;

}

export interface FishRenderer {
    type: number;
    fin: number;
    tail: number;
    animation?: string | null;
}

export interface Creature {
    useAnimation: boolean;
    name: string;
}

export interface UserFishTank {
    id: number; // Unique item id
    itemId?: number; // Id to identify the type of item in that type
    rarity: number;
    starCoreCapacity: number;
    curStarCore: number;
    curDecorSlot: number;
    lastClaimedTime: number | null; // ISO string for TIMESTAMPTZ
    active: boolean;
    isBackground: boolean;
    canActive: boolean;
    listFish: string[];
    listLandscape: string[];
    imageId: number;
    backgroundPath: string;
    isDeleted?: boolean;
    pedestalId: number;

    // Data trong config, ko cần lưu trong table user, khi response cho client mới cần update
    decorSlot?: number;
    weight?: number;
    minBase?: number;
    maxBase?: number;
}

export interface UserLandscape {
    id: number; // Unique item id
    itemId?: number; // Id to identify the type of item in that type
    fishTankId: number | null; // Null do tiểu cảnh này chưa đc thả vô hồ nào
    rarity: number;
    name: string;
    pedestalPos: number;
    imageId: number;
    isDeleted?: boolean;
    useAnimation: boolean;
    creature: Creature | undefined;

    // Data trong config, ko cần lưu trong table user, khi response cho client mới cần update
    weight?: number;
    bonusRate?: number;
    slot?: number;
}

/**
 * Interface này do server sử dụng để load các config tử database
 */
export interface IConfig {
    itemId: number;
    itemType: number;
    rarity: number;
    weight: number;
    dropRate: number;
}

export interface FishTankConfig extends IConfig {
    minBase: number;
    maxBase: number;
    minCapacity: number;
    maxCapacity: number;
    decorSlot: number;
}

export interface FishConfig extends IConfig {
    bonusRate: number;
    decorSlot: number;
}

export interface LandscapeConfig extends IConfig {
    bonusRate: number;
    slot: number;
}
