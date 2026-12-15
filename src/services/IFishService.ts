import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";
import {UserFish, UserFishTank, UserLandscape} from "../data/FishData";

export default interface IFishService {
    initialize(): Promise<boolean>;

    getFish(uid: number): Promise<Result<UserFish[], ApiError>>;

    getFishTank(uid: number): Promise<Result<UserFishTank[], ApiError>>;

    getLandscape(uid: number): Promise<Result<UserLandscape[], ApiError>>;

    pushFish(uid: number, fish: UserFish[]): Promise<Result<boolean, ApiError>>;

    pushFishTank(uid: number, tanks: UserFishTank[]): Promise<Result<boolean, ApiError>>;

    pushLandscape(uid: number, landscapes: UserLandscape[]): Promise<Result<boolean, ApiError>>;

    // createFreeFish(uid: number): Promise<Result<UserFish[], ApiError>>;
    //
    // createFreeFishTank(uid: number): Promise<Result<UserFishTank[], ApiError>>;
    //
    // createFreeLandscape(uid: number): Promise<Result<UserLandscape[], ApiError>>;
    //
    // purchaseFish(uid: number, token: TokenType, amount: number): Promise<Result<UserFish[], ApiError>>;
    //
    // purchaseFishTank(uid: number,token: TokenType, amount: number): Promise<Result<UserFishTank[], ApiError>>;
    //
    // purchaseLandscape(uid: number,token: TokenType, amount: number): Promise<Result<UserLandscape[], ApiError>>;
}
