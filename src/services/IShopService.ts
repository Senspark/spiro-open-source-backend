import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";
import {PackItem} from "../data/ShopData";

export default interface IShopService {
    getPackPurchases(uid: number): Promise<Result<PackItem[], ApiError>>;

    pushPackPurchase(uid: number, packKey: string, days: number): Promise<Result<boolean, ApiError>>;
}
