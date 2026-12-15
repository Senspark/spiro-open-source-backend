import ISubHandler from "../../ISubHandler";
import {HandlersType} from "../../HandlersType";
import ILogger from "../../../services/ILogger";
import {User} from "../../../models/User";
import {ok, Result} from "neverthrow";
import {ApiError} from "../../../types/Errors";
import IShopService from "../../../services/IShopService";
import {PackItem} from "../../../data/ShopData";

export default class GetPackPurchasesHandler implements ISubHandler<void, PackItem[]> {
    public readonly requestType = HandlersType.PullPackPurchases;
    private readonly logger: ILogger;

    constructor(
        logger: ILogger,
        private readonly shopService: IShopService,
    ) {
        this.logger = logger.clone('[GET_PACK_PURCHASES]');
    }

    async handle(user: User, _payload: undefined): Promise<Result<PackItem[], ApiError>> {
        this.logger.info(`Getting pack purchases for user: uid=${user.uid}, username=${user.userName}`);
        return await this.shopService.getPackPurchases(user.uid);
    }

    validatePayload(_payload: undefined): Result<void, ApiError> {
        return ok(undefined);
    }
}
