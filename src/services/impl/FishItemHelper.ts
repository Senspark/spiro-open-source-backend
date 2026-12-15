import {
    FishConfig,
    FishTankConfig,
    IConfig,
    LandscapeConfig,
    UserFish,
    UserFishTank,
    UserLandscape
} from '../../data/FishData';
import {IFishItemHelper} from '../IFishItemHelper';
import ILogger from "../ILogger";
import {err, ok, Result} from 'neverthrow';
import {ApiError, DataNotFoundError} from '../../types/Errors';
import {ItemType} from "../../types/ItemType";

export class FishItemHelper implements IFishItemHelper {

    //Map<itemId, config>
    private FishTankConfig: Map<number, FishTankConfig> = new Map();
    private FishConfig: Map<number, FishConfig> = new Map();
    private LandscapeConfig: Map<number, LandscapeConfig> = new Map();

    //Map<rarity, dropRate>
    // private fishDropRates: Map<number, number> = new Map();
    // private fishTankDropRates: Map<number, number> = new Map();
    // private landscapeDropRates: Map<number, number> = new Map();

    private readonly logger: ILogger;

    constructor(logger: ILogger) {
        this.logger = logger.clone("[FishItemHelper]");
    }

    get fishTankConfig(): Map<number, FishTankConfig> {
        return this.FishTankConfig;
    }

    get fishConfig(): Map<number, FishConfig> {
        return this.FishConfig;
    }

    get landscapeConfig(): Map<number, LandscapeConfig> {
        return this.LandscapeConfig;
    }

    public initialize(
        fishTankConfig: Map<number, FishTankConfig>,
        fishConfig: Map<number, FishConfig>,
        LandscapeConfig: Map<number, LandscapeConfig>
    ) {
        this.FishTankConfig = fishTankConfig;
        this.FishConfig = fishConfig;
        this.LandscapeConfig = LandscapeConfig;
        //this.createDropRates();
    }

    returnFishResponse(userFish: UserFish[]): Result<UserFish[], ApiError> {
        const mapped: UserFish[] = [];
        for (const fish of userFish) {
            if (!fish.itemId) {
                this.logger.error(`Fish itemId is undefined for fish id=${fish.id}`);
                return err(new DataNotFoundError(`Fish itemId is undefined for fish id=${fish.id}`));
            }
            const cfg = this.fishConfig.get(fish.itemId);
            if (!cfg) {
                this.logger.error(`FishConfig not found for itemId=${fish.itemId}`);
                return err(new DataNotFoundError(`FishConfig not found for itemId=${fish.itemId}`));
            }
            mapped.push({
                ...fish,
                weight: cfg.weight,
                bonusRate: cfg.bonusRate,
                decorSlot: cfg.decorSlot
            });
        }
        return ok(mapped);
    }

    returnFishTankResponse(userFishTank: UserFishTank[]): Result<UserFishTank[], ApiError> {
        const mapped: UserFishTank[] = [];
        for (const tank of userFishTank) {
            if (!tank.itemId) {
                this.logger.error(`FishTank itemId is undefined for tank id=${tank.id}`);
                return err(new DataNotFoundError(`FishTank itemId is undefined for tank id=${tank.id}`));
            }
            const cfg = this.fishTankConfig.get(tank.itemId);
            if (!cfg) {
                this.logger.error(`FishTankConfig not found for itemId=${tank.itemId}`);
                return err(new DataNotFoundError(`FishTankConfig not found for itemId=${tank.itemId}`));
            }
            mapped.push({
                ...tank,
                decorSlot: cfg.decorSlot,
                weight: cfg.weight,
                minBase: cfg.minBase,
                maxBase: cfg.maxBase,
            });
        }
        return ok(mapped);
    }

    returnLandscapeResponse(userLandscape: UserLandscape[]): Result<UserLandscape[], ApiError> {
        const mapped: UserLandscape[] = [];
        for (const landscape of userLandscape) {
            if (!landscape.itemId) {
                this.logger.error(`Landscape itemId is undefined for landscape id=${landscape.id}`);
                return err(new DataNotFoundError(`Landscape itemId is undefined for landscape id=${landscape.id}`));
            }
            const cfg = this.landscapeConfig.get(landscape.itemId);
            if (!cfg) {
                this.logger.error(`LandscapeConfig not found for itemId=${landscape.itemId}`);
                return err(new DataNotFoundError(`LandscapeConfig not found for itemId=${landscape.itemId}`));
            }
            mapped.push({
                ...landscape,
                weight: cfg.weight,
                bonusRate: cfg.bonusRate,
                slot: cfg.slot,
            });
        }
        return ok(mapped);
    }

    getItemId(rarity: number, itemType: ItemType): number {
        let config: Map<number, IConfig>;
        switch (itemType) {
            case "fish":
                config = this.FishConfig;
                break;
            case "fish_tank":
                config = this.FishTankConfig;
                break;
            case "landscape":
                config = this.LandscapeConfig;
                break;
            default:
                this.logger.error(`Invalid itemType: ${itemType}`);
                return 1;
        }

        for (const [key, value] of config.entries()) {
            if (value.rarity === rarity) {
                return key;
            }
        }
        // Fallback: return first key if not found
        this.logger.error(`Failed to generate item id for rarity ${rarity}`);
        return Array.from(config.keys())[0];
    }

    // createTempFish(quantity: number): Result<UserFish[], ApiError> {
    //     const userFishList: UserFish[] = [];
    //     for (let i = 0; i < quantity; i++) {
    //         // gacha rarity
    //         const rarity = this.getRarity(this.fishDropRates);
    //         const fish: UserFish = {
    //             id: 0, // để tạm là 0 lát insert vào db sẽ có id thật
    //             itemType: convertItemTypeToNumber('fish') ?? 2, // Fish có item type là 2
    //             fishTankId: undefined, // Cá này chưa đc thả vô hồ nào
    //             rarity: rarity,
    //             isFreeMint: false,
    //             itemId: this.getItemId(rarity, this.FishConfig),
    //         }
    //         userFishList.push(fish)
    //     }
    //     return ok(userFishList);
    // }
    //
    // createTempFishTank(quantity: number): Result<UserFishTank[], ApiError> {
    //     const userFishTankList: UserFishTank[] = [];
    //     for (let i = 0; i < quantity; i++) {
    //         const rarity = this.getRarity(this.fishTankDropRates); // Gacha rarity
    //         const itemId = this.getItemId(rarity, this.FishTankConfig); // Chọn đúng itemType
    //         let capacity: number;
    //         try {
    //             capacity = this.randomCapacityForFishTank(itemId); // Gacha capacity
    //         } catch (e) {
    //             const msg = `FishTankConfig not found when generating capacity for itemId=${itemId}`;
    //             this.logger.error(msg);
    //             return err(new DataNotFoundError(msg));
    //         }
    //         const decorSlot = this.fishTankConfig.get(itemId)?.decorSlot;
    //         if (decorSlot === undefined) {
    //             const msg = `FishTankConfig not found for itemId=${itemId}`;
    //             this.logger.error(msg);
    //             return err(new DataNotFoundError(msg));
    //         }
    //         const fishTank: UserFishTank = {
    //             id: 0, // temporary id, will be set by DB
    //             itemId: itemId,
    //             rarity: rarity,
    //             starCoreCapacity: capacity,
    //             curStarCore: 0,
    //             curDecorSlot: 0,
    //             lastClaimTime: null,
    //             active: false,
    //             isBackGround: false,
    //             canActive: true,
    //             listFish: [],
    //             listLandscape: [],
    //             imageId: 1, // Default image id
    //             backgroundPath: '', // Default empty background path
    //         };
    //         userFishTankList.push(fishTank);
    //     }
    //     return ok(userFishTankList);
    // }
    //
    // createTempLandscape(quantity: number): Result<UserLandscape[], ApiError> {
    //     const userLandscapeList: UserLandscape[] = [];
    //     for (let i = 0; i < quantity; i++) {
    //         const rarity = this.getRarity(this.landscapeDropRates);
    //         const itemId = this.getItemId(rarity, this.LandscapeConfig);
    //         const landscape: UserLandscape = {
    //             id: 0, // temporary id, will be set by DB
    //             itemType: convertItemTypeToNumber('landscape') ?? 3, // Landscape itemType is 3
    //             fishTankId: undefined, // Tiểu cảnh này chưa có bỏ vô hồ nào
    //             rarity: rarity,
    //             position: '0,0',
    //             isFreeMint: false,
    //             itemId: itemId,
    //         };
    //         userLandscapeList.push(landscape);
    //     }
    //     return ok(userLandscapeList);
    // }
    //
    // createTempFishFree(): Result<UserFish[], ApiError> {
    //     const fishR = this.createTempFish(1);
    //     if (fishR.isErr()) {
    //         return err(fishR.error);
    //     }
    //     if (fishR.value.length <= 0) {
    //         this.logger.error("createTempFishFree: fishR.value.length <= 0")
    //         return err(new ServerError());
    //     }
    //     fishR.value[0].isFreeMint = true;
    //     fishR.value[0].rarity = this.getFixedRarity();
    //     return ok([fishR.value[0]]);
    // }
    //
    // createTempFishTankFree(): Result<UserFishTank[], ApiError> {
    //     const tankR = this.createTempFishTank(1);
    //     if (tankR.isErr()) {
    //         return err(tankR.error);
    //     }
    //     if (tankR.value.length <= 0) {
    //         this.logger.error("createTempFishTankFree: tankR.value.length <= 0")
    //         return err(new ServerError());
    //     }
    //     tankR.value[0].isFreeMint = true;
    //     tankR.value[0].rarity = this.getFixedRarity();
    //     return ok([tankR.value[0]]);
    // }
    //
    // createTempLandscapeFree(): Result<UserLandscape[], ApiError> {
    //     const landR = this.createTempLandscape(1);
    //     if (landR.isErr()) {
    //         return err(landR.error);
    //     }
    //     if (landR.value.length <= 0) {
    //         this.logger.error("createTempLandscapeFree: landR.value.length <= 0")
    //         return err(new ServerError());
    //     }
    //     landR.value[0].isFreeMint = true;
    //     landR.value[0].rarity = this.getFixedRarity();
    //     return ok([landR.value[0]]);
    // }
    //
    // private getFixedRarity(): number {
    //     // Hiện tại auto return common rarity
    //     return 0;
    // }
    //
    // private getRarity(dropRates: Map<number, number>): number {
    //     const rand = Math.random() * 100;
    //     let cumulative = 0;
    //     for (const [type, rate] of dropRates.entries()) {
    //         cumulative += rate;
    //         if (rand < cumulative) {
    //             return type;
    //         }
    //     }
    //     // Fallback in case of rounding errors
    //     this.logger.error(`Failed to generate rarity for dropRates: ${JSON.stringify(Array.from(dropRates.entries()))}`);
    //     return Array.from(dropRates.keys())[0];
    // }
    //
    // private getItemId(rarity: number, config: Map<number, IConfig>): number {
    //     for (const [key, value] of config.entries()) {
    //         if (value.rarity === rarity) {
    //             return key;
    //         }
    //     }
    //     // Fallback: return first key if not found
    //     this.logger.error(`Failed to generate item id for rarity ${rarity}`);
    //     return Array.from(config.keys())[0];
    // }
    //
    // private randomCapacityForFishTank(itemId: number): number {
    //     const config = this.fishTankConfig.get(itemId);
    //     if (!config) {
    //         this.logger.error(`FishTankConfig not found for rarity ${itemId}`);
    //         throw new Error(`FishTankConfig not found for rarity ${itemId}`);
    //     }
    //     return Math.floor(Math.random() * (config.maxCapacity - config.minCapacity + 1)) + config.minCapacity;
    // }
    //
    // private createDropRates() {
    //     this.fishDropRates.clear();
    //     this.fishTankDropRates.clear();
    //     this.landscapeDropRates.clear();
    //
    //     // Populate fishDropRates from FishConfig
    //     for (const [key, config] of this.FishConfig.entries()) {
    //         if (config.dropRate !== undefined) {
    //             this.fishDropRates.set(key, config.dropRate);
    //         }
    //     }
    //     // Populate fishTankDropRates from FishTankConfig
    //     for (const [key, config] of this.FishTankConfig.entries()) {
    //         if (config.dropRate !== undefined) {
    //             this.fishTankDropRates.set(key, config.dropRate);
    //         }
    //     }
    //     // Populate landscapeDropRates from LandscapeConfig
    //     for (const [key, config] of this.LandscapeConfig.entries()) {
    //         if (config.dropRate !== undefined) {
    //             this.landscapeDropRates.set(key, config.dropRate);
    //         }
    //     }
    // }
}
