import ILogger from "../ILogger";
import IDatabaseManager from "../IDatabaseManager";
import {err, ok, Result} from "neverthrow";
import {ApiError} from "../../types/Errors";
import {KNOWN_PACK_KEYS, PackItem} from "../../data/ShopData";
import IShopService from "../IShopService";
import UserPackPurchasesRepo from "./repo/UserPackPurchasesRepo";

export default class ShopService implements IShopService {
    private readonly logger: ILogger;
    private readonly repo: UserPackPurchasesRepo;

    constructor(private readonly databaseManager: IDatabaseManager, logger: ILogger) {
        this.logger = logger.clone("[ShopService]");
        this.repo = new UserPackPurchasesRepo(this.logger);
    }

    async getPackPurchases(uid: number): Promise<Result<PackItem[], ApiError>> {
        this.logger.info(`Getting pack purchases for uid: ${uid}`);
        const resR = await this.repo.getActivePackKeys(this.databaseManager, uid);
        if (resR.isErr()) {
            return err(resR.error);
        }

        const activeKeys = resR.value;
        return ok(KNOWN_PACK_KEYS.map(packKey => ({
            packKey,
            alreadyBought: activeKeys.has(packKey),
        })));
    }

    async pushPackPurchase(uid: number, packKey: string, days: number): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing pack purchase for uid: ${uid}, packKey: ${packKey}, days: ${days}`);
        return await this.repo.recordPurchase(this.databaseManager, uid, packKey, days);
    }
}
