import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {err, ok, Result} from "neverthrow";
import {ApiError, InputValidationError} from "../../../types/Errors";
import IShopService from "../../../services/IShopService";
import {KNOWN_PACK_KEYS} from "../../../data/ShopData";

interface PushPackPurchasePayload {
    packKey: string;
    days: number;
}

export default class PushPackPurchasesHandler implements ISubHandler<PushPackPurchasePayload, boolean> {
    public readonly requestType = HandlersType.PushPackPurchases;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly shopService: IShopService,
    ) {
        this.logger = logger.clone('[PUSH_PACK_PURCHASES]');
    }

    async handle(user: User, payload: PushPackPurchasePayload): Promise<Result<boolean, ApiError>> {
        this.logger.info(`Pushing pack purchase for user: uid=${user.uid}, username=${user.userName}, packKey=${payload.packKey}, days=${payload.days}`);
        return await this.shopService.pushPackPurchase(user.uid, payload.packKey, payload.days);
    }

    validatePayload(payload: PushPackPurchasePayload): Result<PushPackPurchasePayload, ApiError> {
        const packKey = payload?.packKey;
        if (!packKey || !(KNOWN_PACK_KEYS as readonly string[]).includes(packKey)) {
            this.logger.warn(`Invalid pack key: ${packKey}`);
            return err(new InputValidationError(`Invalid pack key: ${packKey}`));
        }

        const days = payload?.days;
        if (!Number.isInteger(days) || days < 1) {
            this.logger.warn(`Invalid days: ${days}`);
            return err(new InputValidationError(`Invalid days: ${days}`));
        }

        return ok({packKey, days});
    }
}
