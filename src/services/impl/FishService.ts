import ILogger from "../ILogger";
import IDatabaseManager from "../IDatabaseManager";
import UserFishRepo from "./repo/UserFishRepo";
import {err, ok, Result} from "neverthrow";
import {ApiError, InitializationError} from "../../types/Errors";
import {UserFish, UserFishTank, UserLandscape} from "../../data/FishData";
import IFishService from "../IFishService";
import {IFishItemHelper} from "../IFishItemHelper";
import {FishItemHelper} from "./FishItemHelper";
import {IndexedExpiringMap} from "../../utils/IndexedExpiringMap";


const TTL_FISH = 5 * 60 * 1000; // 5 minutes


export default class FishService implements IFishService {
    private readonly logger: ILogger;
    private readonly userFish: UserFishRepo;
    private readonly fishItemHelper: IFishItemHelper;

    private readonly cacheFish: IndexedExpiringMap<number, UserFish[], string>;
    private readonly cacheFishTank: IndexedExpiringMap<number, UserFishTank[], string>;
    private readonly cacheLandscape: IndexedExpiringMap<number, UserLandscape[], string>;

    private isInitialized = false;
    private useCache = false;

    constructor(private readonly databaseManager: IDatabaseManager, logger: ILogger) {
        this.logger = logger.clone("[FishService]");

        this.userFish = new UserFishRepo(this.logger);
        this.fishItemHelper = new FishItemHelper(this.logger);

        // Initialize cache maps with TTL value (5 minutes)
        this.cacheFish = new IndexedExpiringMap<number, UserFish[], string>(TTL_FISH);
        this.cacheFishTank = new IndexedExpiringMap<number, UserFishTank[], string>(TTL_FISH);
        this.cacheLandscape = new IndexedExpiringMap<number, UserLandscape[], string>(TTL_FISH);
    }

    async initialize(): Promise<boolean> {
        try {
            if (this.isInitialized) {
                this.logger.warn("FishService is already initialized");
                return true;
            }
            const [tankR, fishR, landscapeR] = await Promise.all([
                this.userFish.loadFishTankConfig(this.databaseManager),
                this.userFish.loadFishConfig(this.databaseManager),
                this.userFish.loadLandscapeConfig(this.databaseManager),
            ]);
            if (tankR.isErr() || fishR.isErr() || landscapeR.isErr()) {
                const errMsg = `Failed to load configs: tank=${tankR.isErr()}, fish=${fishR.isErr()}, landscape=${landscapeR.isErr()}`;
                this.logger.error(errMsg);
                return false;
            }
            const tank = tankR.value;
            const fish = fishR.value;
            const landscape = landscapeR.value;
            this.fishItemHelper.initialize(tank, fish, landscape);
            this.isInitialized = true;
            this.logger.info(`Loaded ${tank.size} fish tank configs:\n ${JSON.stringify(Array.from(tank.entries()))}\n`);
            this.logger.info(`Loaded ${fish.size} fish configs:\n ${JSON.stringify(Array.from(fish.entries()))}\n`);
            this.logger.info(`Loaded ${landscape.size} landscape configs:\n ${JSON.stringify(Array.from(landscape.entries()))}\n`);
            this.logger.info("FishService initialized");
            return true;
        } catch (e) {
            this.logger.error(`FishService initialization failed: ${e instanceof Error ? e.message : String(e)}`);
            return false;
        }
    }

    async getFish(uid: number): Promise<Result<UserFish[], ApiError>> {
        if (!this.isInitialized) {
            return err(new InitializationError("Config is not loaded yet"));
        }

        // Try to get from cache first
        if (this.useCache) {
            const cached = this.cacheFish.get(uid);
            if (cached) {
                return ok(cached);
            }
        }

        const dataR = await this.userFish.getFishFromDb(uid, this.databaseManager);
        if (dataR.isErr()) {
            return err(dataR.error);
        }

        // Thêm 1 số weight and bonus rate trước khi gửi về client
        const response = this.fishItemHelper.returnFishResponse(dataR.value);
        if (response.isErr()) {
            return err(response.error);
        }

        // Update cache
        if (this.useCache) {
            this.cacheFish.set(uid, response.value);
        }

        return ok(response.value);
    }

    async getFishTank(uid: number): Promise<Result<UserFishTank[], ApiError>> {
        if (!this.isInitialized) {
            return err(new InitializationError("Config is not loaded yet"));
        }

        // Try to get from cache first
        if (this.useCache) {
            const cached = this.cacheFishTank.get(uid);
            if (cached) {
                return ok(cached);
            }
        }

        const dataR = await this.userFish.getFishTankFromDb(uid, this.databaseManager);
        if (dataR.isErr()) {
            return err(dataR.error);
        }

        // Use returnFishTankResponse to update the UserFishTank objects with weight and waitingTime
        const response = this.fishItemHelper.returnFishTankResponse(dataR.value);
        if (response.isErr()) {
            return err(response.error);
        }

        // Update cache
        if (this.useCache) {
            this.cacheFishTank.set(uid, response.value);
        }

        return ok(response.value);
    }

    async getLandscape(uid: number): Promise<Result<UserLandscape[], ApiError>> {
        if (!this.isInitialized) {
            return err(new InitializationError("Config is not loaded yet"));
        }

        // Try to get from cache first
        if (this.useCache) {
            const cached = this.cacheLandscape.get(uid);
            if (cached) {
                return ok(cached);
            }
        }

        const dataR = await this.userFish.getLandscapeDb(uid, this.databaseManager);
        if (dataR.isErr()) {
            return err(dataR.error);
        }

        const response = this.fishItemHelper.returnLandscapeResponse(dataR.value);
        if (response.isErr()) {
            return err(response.error);
        }

        // Update cache
        if (this.useCache) {
            this.cacheLandscape.set(uid, response.value);
        }

        return ok(response.value);
    }

    async pushFish(uid: number, fish: UserFish[]): Promise<Result<boolean, ApiError>> {
        // Delta sync: tombstone entries (isDeleted === true) only carry `id` and must not be
        // upserted (they lack rarity/imageId/etc. and would violate NOT NULL columns). Route them
        // to a targeted soft-delete instead; everything else goes through the normal upsert path.
        const tombstoneIds: number[] = [];
        const upserts: UserFish[] = [];
        for (const f of fish) {
            if (f.isDeleted === true) {
                tombstoneIds.push(f.id);
            } else {
                upserts.push(f);
            }
        }

        // Hiện tại client chưa có 2 cái này nên server tự thêm, sau này sẽ đồng bộ client server
        upserts.forEach(f => {
            f.itemId ??= this.fishItemHelper.getItemId(f.rarity, 'fish');
        });

        const upsertResult = await this.userFish.setFish(uid, upserts, this.databaseManager);
        if (upsertResult.isErr()) {
            return err(upsertResult.error);
        }

        const deleteResult = await this.userFish.softDeleteFish(uid, tombstoneIds, this.databaseManager);
        if (deleteResult.isErr()) {
            return err(deleteResult.error);
        }

        // Invalidate cache
        if (this.useCache) {
            this.cacheFish.delete(uid);
        }

        return ok(true);
    }

    async pushFishTank(uid: number, tanks: UserFishTank[]): Promise<Result<boolean, ApiError>> {
        // Delta sync: tombstone entries (isDeleted === true) only carry `id` and must not be
        // upserted (they lack rarity/imageId/etc. and would violate NOT NULL columns). Route them
        // to a targeted soft-delete instead; everything else goes through the normal upsert path.
        const tombstoneIds: number[] = [];
        const upserts: UserFishTank[] = [];
        for (const t of tanks) {
            if (t.isDeleted === true) {
                tombstoneIds.push(t.id);
            } else {
                upserts.push(t);
            }
        }

        // Hiện tại client chưa có 2 cái này nên server tự thêm, sau này sẽ đồng bộ client server
        upserts.forEach(tank => {
            tank.itemId ??= this.fishItemHelper.getItemId(tank.rarity, 'fish_tank');
        });

        const upsertResult = await this.userFish.setFishTank(uid, upserts, this.databaseManager);
        if (upsertResult.isErr()) {
            return err(upsertResult.error);
        }

        const deleteResult = await this.userFish.softDeleteFishTank(uid, tombstoneIds, this.databaseManager);
        if (deleteResult.isErr()) {
            return err(deleteResult.error);
        }

        // Invalidate cache
        if (this.useCache) {
            this.cacheFishTank.delete(uid);
        }

        return ok(true);
    }

    async pushLandscape(uid: number, landscapes: UserLandscape[]): Promise<Result<boolean, ApiError>> {
        // Delta sync: tombstone entries (isDeleted === true) only carry `id` and must not be
        // upserted (they lack rarity/imageId/etc. and would violate NOT NULL columns). Route them
        // to a targeted soft-delete instead; everything else goes through the normal upsert path.
        const tombstoneIds: number[] = [];
        const upserts: UserLandscape[] = [];
        for (const l of landscapes) {
            if (l.isDeleted === true) {
                tombstoneIds.push(l.id);
            } else {
                upserts.push(l);
            }
        }

        // Hiện tại client chưa có 2 cái này nên server tự thêm, sau này sẽ đồng bộ client server
        upserts.forEach(l => {
            l.itemId ??= this.fishItemHelper.getItemId(l.rarity, 'landscape');
        });

        const upsertResult = await this.userFish.setLandscape(uid, upserts, this.databaseManager);
        if (upsertResult.isErr()) {
            return err(upsertResult.error);
        }

        const deleteResult = await this.userFish.softDeleteLandscape(uid, tombstoneIds, this.databaseManager);
        if (deleteResult.isErr()) {
            return err(deleteResult.error);
        }

        // Invalidate cache
        if (this.useCache) {
            this.cacheLandscape.delete(uid);
        }

        return ok(true);
    }

    // async createFreeFish(uid: number): Promise<Result<UserFish[], ApiError>> {
    //     const freeLeftR = await this.userFish.getFreeFish(uid, this.databaseManager);
    //     if (freeLeftR.isErr()) {
    //         return err(freeLeftR.error);
    //     }
    //     if (freeLeftR.value >= FREE_LIMIT) {
    //         return err(new InputValidationError(`You have no free sneakers left. Please purchase a sneaker.`));
    //     }
    //     const fishFree = this.fishItemHelper.createTempFishFree()
    //     if (fishFree.isErr()) {
    //         this.logger.error("Fail to create free fish");
    //         return err(fishFree.error)
    //     }
    //     const resultR = await this.databaseManager.executeInTransaction(async (client) => {
    //         return this.insertFish(client, uid, fishFree.value);
    //     });
    //     if (resultR.isErr()) {
    //         this.logger.error(`Failed to create fish: ${resultR.error.message}`);
    //         return err(resultR.error);
    //     }
    //
    //     const newFishResponse = this.fishItemHelper.returnFishResponse(resultR.value)
    //     if (newFishResponse.isErr()) {
    //         this.logger.error("Fail to convert UserFish to UserFishResponse");
    //         return err(newFishResponse.error)
    //     }
    //     this.logger.info(`User ${uid} successfully created ${1} fish`);
    //
    //     return ok(newFishResponse.value);
    // }
    //
    // async createFreeFishTank(uid: number): Promise<Result<UserFishTank[], ApiError>> {
    //     const freeLeftR = await this.userFish.getFreeFishTank(uid, this.databaseManager);
    //     if (freeLeftR.isErr()) {
    //         return err(freeLeftR.error);
    //     }
    //     if (freeLeftR.value >= FREE_LIMIT) {
    //         return err(new InputValidationError(`You have no free fish tanks left. Please purchase a fish tank.`));
    //     }
    //     const tankFree = this.fishItemHelper.createTempFishTankFree();
    //     if (tankFree.isErr()) {
    //         this.logger.error("Fail to create free fish tank");
    //         return err(tankFree.error);
    //     }
    //     const resultR = await this.databaseManager.executeInTransaction(async (client) => {
    //         return this.insertFishTank(client, uid, tankFree.value);
    //     });
    //     if (resultR.isErr()) {
    //         this.logger.error(`Failed to create fish tank: ${resultR.error.message}`);
    //         return err(resultR.error);
    //     }
    //
    //     const updatedTanks = this.fishItemHelper.returnFishTankResponse(resultR.value);
    //     if (updatedTanks.isErr()) {
    //         this.logger.error("Fail to update UserFishTank with weight and config data");
    //         return err(updatedTanks.error);
    //     }
    //     this.logger.info(`User ${uid} successfully created ${1} fish tank`);
    //
    //     return ok(updatedTanks.value);
    // }
    //
    // async createFreeLandscape(uid: number): Promise<Result<UserLandscape[], ApiError>> {
    //     const freeLeftR = await this.userFish.getFreeLandscape(uid, this.databaseManager);
    //     if (freeLeftR.isErr()) {
    //         return err(freeLeftR.error);
    //     }
    //     if (freeLeftR.value >= FREE_LIMIT) {
    //         return err(new InputValidationError(`You have no free landscapes left. Please purchase a landscape.`));
    //     }
    //     const landscapeFree = this.fishItemHelper.createTempLandscapeFree();
    //     if (landscapeFree.isErr()) {
    //         this.logger.error("Fail to create free landscape");
    //         return err(landscapeFree.error);
    //     }
    //     const resultR = await this.databaseManager.executeInTransaction(async (client) => {
    //         return this.insertLandscape(client, uid, landscapeFree.value);
    //     });
    //     if (resultR.isErr()) {
    //         this.logger.error(`Failed to create landscape: ${resultR.error.message}`);
    //         return err(resultR.error);
    //     }
    //
    //     // No conversion needed, just return UserLandscape
    //     this.logger.info(`User ${uid} successfully created ${1} landscape`);
    //
    //     return ok(resultR.value);
    // }
    //
    // async purchaseFish(uid: number, token: TokenType, amount: number): Promise<Result<UserFish[], ApiError>> {
    //     const price = this.itemPriceService.getPrice('fish', token)
    //     if (price.isErr()) {
    //         // Khả năng item này ko cho phép mua bằng token này, đã có log chi tiết
    //         return err(price.error)
    //     }
    //     const totalPrice = price.value * amount;
    //     if (totalPrice <= 0) {
    //         return err(new InputValidationError(`Invalid total price for fish purchase: ${totalPrice}`));
    //     }
    //
    //     // Check if user has enough balance
    //     const balanceR = await this.balanceRepo.getBalances(uid, this.databaseManager);
    //     if (balanceR.isErr()) {
    //         return err(balanceR.error);
    //     }
    //
    //     const balances = balanceR.value;
    //     const currentBalance = balances.get(token) || 0;
    //     this.logger.info(`User ${uid} current balance: ${currentBalance}`);
    //
    //     if (currentBalance < totalPrice) {
    //         return err(new InputValidationError(`Insufficient balance to buy a fish. Current balance: ${currentBalance}`));
    //     }
    //
    //     const tempFish = this.fishItemHelper.createTempFish(amount);
    //     if (tempFish.isErr()) {
    //         this.logger.error("Fail to create a temp fish for purchase");
    //         return err(tempFish.error)
    //     }
    //
    //     const resultR = await this.databaseManager.executeInTransaction(async (client) => {
    //         const deductResult = await this.balanceRepo.addBalances(
    //             uid,
    //             [[token, -totalPrice]],
    //             `purchaseFish_${amount}`,
    //             `purchaseFish: ${amount}`,
    //             client
    //         );
    //
    //         if (deductResult.isErr()) {
    //             return err(deductResult.error);
    //         }
    //
    //         return this.insertFish(client, uid, tempFish.value);
    //     });
    //
    //     if (resultR.isErr()) {
    //         this.logger.error(`Failed to purchase fish: ${resultR.error.message}`);
    //         return err(resultR.error);
    //     }
    //
    //     const newFishResponse = this.fishItemHelper.returnFishResponse(resultR.value)
    //     if (newFishResponse.isErr()) {
    //         this.logger.error("Fail to convert UserFish to UserFishResponse");
    //         return err(newFishResponse.error)
    //     }
    //     this.logger.info(`User ${uid} successfully purchased ${amount} fish`);
    //
    //     return ok(newFishResponse.value);
    // }
    //
    // async purchaseFishTank(uid: number, token: TokenType, amount: number): Promise<Result<UserFishTank[], ApiError>> {
    //     const price = this.itemPriceService.getPrice('fish_tank', token);
    //     if (price.isErr()) {
    //         // Khả năng item này ko cho phép mua bằng token này, đã có log chi tiết
    //         return err(price.error);
    //     }
    //     const totalPrice = price.value * amount;
    //     if (totalPrice <= 0) {
    //         return err(new InputValidationError(`Invalid total price for fish tank purchase: ${totalPrice}`));
    //     }
    //
    //     // Check if user has enough balance
    //     const balanceR = await this.balanceRepo.getBalances(uid, this.databaseManager);
    //     if (balanceR.isErr()) {
    //         return err(balanceR.error);
    //     }
    //
    //     const balances = balanceR.value;
    //     const currentBalance = balances.get(token) || 0;
    //     this.logger.info(`User ${uid} current balance: ${currentBalance}`);
    //
    //     if (currentBalance < totalPrice) {
    //         return err(new InputValidationError(`Insufficient balance to buy a fish tank. Current balance: ${currentBalance}`));
    //     }
    //
    //     const tempFishTank = this.fishItemHelper.createTempFishTank(amount);
    //     if (tempFishTank.isErr()) {
    //         this.logger.error("Fail to create a temp fish tank for purchase");
    //         return err(tempFishTank.error);
    //     }
    //
    //     const resultR = await this.databaseManager.executeInTransaction(async (client) => {
    //         const deductResult = await this.balanceRepo.addBalances(
    //             uid,
    //             [[token, -totalPrice]],
    //             `purchaseFishTank_${amount}`,
    //             `purchaseFishTank: ${amount}`,
    //             client
    //         );
    //
    //         if (deductResult.isErr()) {
    //             return err(deductResult.error);
    //         }
    //
    //         return this.insertFishTank(client, uid, tempFishTank.value);
    //     });
    //
    //     if (resultR.isErr()) {
    //         this.logger.error(`Failed to purchase fish tank: ${resultR.error.message}`);
    //         return err(resultR.error);
    //     }
    //
    //     const newFishTankResponse = this.fishItemHelper.returnFishTankResponse(resultR.value);
    //     if (newFishTankResponse.isErr()) {
    //         this.logger.error("Fail to convert UserFishTank to UserFishTankResponse");
    //         return err(newFishTankResponse.error);
    //     }
    //     this.logger.info(`User ${uid} successfully purchased ${amount} fish tank`);
    //
    //     return ok(newFishTankResponse.value);
    // }
    //
    // async purchaseLandscape(uid: number, token: TokenType, amount: number): Promise<Result<UserLandscape[], ApiError>> {
    //     const price = this.itemPriceService.getPrice('landscape', token);
    //     if (price.isErr()) {
    //         // Khả năng item này ko cho phép mua bằng token này, đã có log chi tiết
    //         return err(price.error);
    //     }
    //     const totalPrice = price.value * amount;
    //     if (totalPrice <= 0) {
    //         return err(new InputValidationError(`Invalid total price for landscape purchase: ${totalPrice}`));
    //     }
    //
    //     // Check if user has enough balance
    //     const balanceR = await this.balanceRepo.getBalances(uid, this.databaseManager);
    //     if (balanceR.isErr()) {
    //         return err(balanceR.error);
    //     }
    //
    //     const balances = balanceR.value;
    //     const currentBalance = balances.get(token) || 0;
    //     this.logger.info(`User ${uid} current balance: ${currentBalance}`);
    //
    //     if (currentBalance < totalPrice) {
    //         return err(new InputValidationError(`Insufficient balance to buy a landscape. Current balance: ${currentBalance}`));
    //     }
    //
    //     const tempLandscape = this.fishItemHelper.createTempLandscape(amount);
    //     if (tempLandscape.isErr()) {
    //         this.logger.error("Fail to create a temp landscape for purchase");
    //         return err(tempLandscape.error);
    //     }
    //
    //     const resultR = await this.databaseManager.executeInTransaction(async (client) => {
    //         const deductResult = await this.balanceRepo.addBalances(
    //             uid,
    //             [[token, -totalPrice]],
    //             `purchaseLandscape_${amount}`,
    //             `purchaseLandscape: ${amount}`,
    //             client
    //         );
    //
    //         if (deductResult.isErr()) {
    //             return err(deductResult.error);
    //         }
    //
    //         return this.insertLandscape(client, uid, tempLandscape.value);
    //     });
    //
    //     if (resultR.isErr()) {
    //         this.logger.error(`Failed to purchase landscape: ${resultR.error.message}`);
    //         return err(resultR.error);
    //     }
    //
    //     // No conversion needed, just return UserLandscape
    //     this.logger.info(`User ${uid} successfully purchased ${amount} landscape`);
    //
    //     return ok(resultR.value);
    // }
    //
    //
    // private async insertFish(client: ITransactionClient, uid: number, fishData: UserFish[]): Promise<Result<UserFish[], ApiError>> {
    //     const addFishesResult: UserFish[] = [];
    //
    //     for (const fish of fishData) {
    //         const addFishResultR = await this.userFish.addFish(fish, uid, client);
    //         if (addFishResultR.isErr()) {
    //             return err(addFishResultR.error);
    //         }
    //         addFishesResult.push(addFishResultR.value);
    //     }
    //
    //     return ok(addFishesResult);
    // }
    //
    // private async insertFishTank(client: ITransactionClient, uid: number, tankData: UserFishTank[]): Promise<Result<UserFishTank[], ApiError>> {
    //     const addTanksResult: UserFishTank[] = [];
    //     for (const tank of tankData) {
    //         const addTankResultR = await this.userFish.addFishTank(tank, uid, client);
    //         if (addTankResultR.isErr()) {
    //             return err(addTankResultR.error);
    //         }
    //         addTanksResult.push(addTankResultR.value);
    //     }
    //     return ok(addTanksResult);
    // }
    //
    // private async insertLandscape(client: ITransactionClient, uid: number, landscapeData: UserLandscape[]): Promise<Result<UserLandscape[], ApiError>> {
    //     const addLandscapesResult: UserLandscape[] = [];
    //     for (const land of landscapeData) {
    //         const addLandscapeResultR = await this.userFish.addLandscape(land, uid, client);
    //         if (addLandscapeResultR.isErr()) {
    //             return err(addLandscapeResultR.error);
    //         }
    //         addLandscapesResult.push(addLandscapeResultR.value);
    //     }
    //     return ok(addLandscapesResult);
    // }
}
