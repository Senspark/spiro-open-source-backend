import {FishConfig, FishTankConfig, LandscapeConfig, UserFish, UserFishTank, UserLandscape} from '../data/FishData';
import {Result} from 'neverthrow';
import {ApiError} from '../types/Errors';
import {ItemType} from "../types/ItemType";

export interface IFishItemHelper {
    initialize(
        fishTankConfig: Map<number, FishTankConfig>,
        fishConfig: Map<number, FishConfig>,
        LandscapeConfig: Map<number, LandscapeConfig>
    ): void

    get fishTankConfig(): Map<number, FishTankConfig>

    get fishConfig(): Map<number, FishConfig>

    get landscapeConfig(): Map<number, LandscapeConfig>

    getItemId(rarity: number, itemType: ItemType): number

    returnFishTankResponse(userFishTank: UserFishTank[]): Result<UserFishTank[], ApiError>

    returnFishResponse(userFish: UserFish[]): Result<UserFish[], ApiError>

    returnLandscapeResponse(userLandscape: UserLandscape[]): Result<UserLandscape[], ApiError>

    // createTempFish(quantity: number): Result<UserFish[], ApiError>;
    //
    // createTempFishTank(quantity: number): Result<UserFishTank[], ApiError>;
    //
    // createTempLandscape(quantity: number): Result<UserLandscape[], ApiError>;
    //
    // createTempFishFree(): Result<UserFish[], ApiError>;
    //
    // createTempFishTankFree(): Result<UserFishTank[], ApiError>;
    //
    // createTempLandscapeFree(): Result<UserLandscape[], ApiError>;
}
