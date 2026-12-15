import {ToadScheduler} from "toad-scheduler";
import {AppStage} from "./AppStage";
import envConfig from "./EnvConfig";
import ConsoleLogger from "./impl/loggers/ConsoleLogger";
import DatabaseManager from "./impl/DatabaseManager";
import RedisDatabase from "./impl/RedisDatabase";
import UserRegisterService from "./impl/UserRegisterService";
import RateLimitService from "./impl/RateLimitService";
import {
    IDatabaseManager,
    ILogger,
    IRateLimitService,
    IRedisDatabase,
    ISessionService,
    IUserControllerService,
    IUserPresenceService,
    IUserRegisterService,
    IUserService
} from "./index";
import UserPresenceService from "./impl/UserPresenceService";
import UserControllerService from "./impl/UserControllerService";
import {err, ok, Result} from "neverthrow";
import {InitializationError} from "../types/Errors";
import FishService from "./impl/FishService";
import IFishService from "./IFishService";
import IRankingService from "./IRankingService";
import RankingService from "./impl/RankingService";
import {RemoteLogger} from "./impl/loggers/RemoteLogger";
import IUserBalanceService from "./IUserBalanceService";
import UserBalanceService from "./impl/UserBalanceService";
import IUserGameDataService from "./IUserGameDataService";
import UserGameDataService from "./impl/UserGameDataService";
import IUserRewardAdsService from "./IUserRewardAdsService";
import UserRewardAdsService from "./impl/UserRewardAdsService";
import IAvatarService from "./IAvatarService";
import AvatarService from "./impl/AvatarService";
import ITutorialService from "./ITutorialService";
import TutorialService from "./impl/TutorialService";
import IAchievementService from "./IAchievementService";
import AchievementService from "./impl/AchievementService";
import SessionService from "./impl/SessionService";
import UserService from "./impl/UserService";
import IShopService from "./IShopService";
import ShopService from "./impl/ShopService";
import IManualDataService from "./IManualDataService";
import ManualDataService from "./impl/ManualDataService";
import IDailyDataService from "./IDailyDataService";
import DailyDataService from "./impl/DailyDataService";
import IIapService from "./IIapService";
import AndroidIapService from "./impl/AndroidIapService";
import IosIapService from "./impl/IosIapService";
import {IosStoreKitService} from "./impl/IosStoreKitService";
import IUserDataService from "./IUserDataService";
import UserDataService from "./impl/UserDataService";
import ICommunityService from "./ICommunityService";
import CommunityService from "./impl/CommunityService";
import ICommunityPostService from "./ICommunityPostService";
import CommunityPostService from "./impl/CommunityPostService";
import IProfileOverviewService from "./IProfileOverviewService";
import ProfileOverviewService from "./impl/ProfileOverviewService";
import IUserBenefitService from "./IUserBenefitService";
import UserBenefitService from "./impl/UserBenefitService";

export type Services = {
    appStage: AppStage;
    logger: ILogger;
    envConfig: typeof envConfig;
    database: IDatabaseManager;
    redis: IRedisDatabase;
    scheduler: ToadScheduler;
    userRegisterService: IUserRegisterService;
    rateLimitService: IRateLimitService;
    userControllerService: IUserControllerService;
    userPresenceService: IUserPresenceService;
    userBalanceService: IUserBalanceService;
    fishService: IFishService;
    rankingService: IRankingService;
    userGameDataService: IUserGameDataService;
    userRewardAdsService: IUserRewardAdsService;
    avatarService: IAvatarService;
    tutorialService: ITutorialService;
    achievementService: IAchievementService;
    sessionService: ISessionService;
    userService: IUserService;
    userDataService: IUserDataService;
    shopService: IShopService;
    manualDataService: IManualDataService;
    dailyDataService: IDailyDataService;
    androidIapService: IIapService;
    iosIapService: IIapService;
    communityService: ICommunityService;
    communityPostService: ICommunityPostService;
    profileOverviewService: IProfileOverviewService;
    userBenefitService: IUserBenefitService;
}

let services: Services;

export async function servicesInitialize(): Promise<Result<Services, InitializationError>> {
    if (services) {
        return ok(services);
    }
    const isProduction = envConfig.isProduction;
    const isCloud = envConfig.isCloud;
    const appStage: AppStage = isProduction ? 'prod' : isCloud ? 'test' : 'local';

    const logger = new RemoteLogger({
            serviceName: 'sv-game-spiro',
            instanceId: envConfig.logName,
            stage: appStage,
            remoteHost: envConfig.logRemoteHost,
        },
        new ConsoleLogger('[D]')
    )
    const database = new DatabaseManager(envConfig.postgresConnectionString, logger);
    const redis = new RedisDatabase(logger, envConfig.redisConnectionString);
    const scheduler = new ToadScheduler();
    const sessionService = new SessionService(database, redis, logger);
    const userRegisterService = new UserRegisterService(database, sessionService, logger);
    const rateLimitService = new RateLimitService(redis, logger, envConfig.rateLimitWhitelistIps);
    const userPresenceService = new UserPresenceService(redis, logger);
    const userControllerService = new UserControllerService(database, userPresenceService, logger);
    const profileOverviewService = new ProfileOverviewService(database, redis, logger);
    const userBenefitService = new UserBenefitService(database, redis, logger);
    const userBalanceService = new UserBalanceService(database, profileOverviewService, logger);
    const fishService = new FishService(database, logger);
    const avatarService = new AvatarService(database, redis, logger);
    const tutorialService = new TutorialService(database, logger);
    const achievementService = new AchievementService(database, redis, logger);
    const rankingService = new RankingService(database, redis, isProduction, logger, avatarService);
    const userGameDataService = new UserGameDataService(database, profileOverviewService, logger);
    const userRewardAdsService = new UserRewardAdsService(database, logger);
    const userService = new UserService(database, logger);
    const userDataService = new UserDataService(database, redis, logger);
    const shopService = new ShopService(database, logger);
    const manualDataService = new ManualDataService(database, logger);
    const dailyDataService = new DailyDataService(database, logger);
    const communityService = new CommunityService(database, redis, userDataService, avatarService, achievementService, profileOverviewService, userBenefitService, logger);
    const communityPostService = new CommunityPostService(database, redis, userDataService, avatarService, userPresenceService, logger);
    const androidIapService = new AndroidIapService(database, scheduler, userBenefitService, logger);
    const iosStoreKitService = (envConfig.appleKeyId && envConfig.appleIssuerId && envConfig.applePrivateKeyPath && envConfig.appleBundleId)
        ? new IosStoreKitService(
            envConfig.appleKeyId,
            envConfig.appleIssuerId,
            envConfig.applePrivateKeyPath,
            envConfig.appleBundleId,
            logger
        )
        : null;
    if (!iosStoreKitService) logger.warn('[ServicesInit] Apple IAP credentials not configured — iOS IAP background verification disabled');
    const iosIapService = new IosIapService(database, userBenefitService, logger, iosStoreKitService);

    if (!(await database.testConnection())) return err(new InitializationError(`Database connection test failed`));
    if (!(await redis.testConnection())) return err(new InitializationError(`Redis connection test failed`));

    // A dead process can't mark its users offline, so instead of trying to clean up on
    // shutdown/crash, start every boot from a clean slate: whatever was online before this
    // process existed is not online now.
    const clearPresenceR = await userPresenceService.clearAll();
    if (clearPresenceR.isErr()) {
        logger.error(`Failed to clear presence cache on startup: ${clearPresenceR.error.message}`);
    }

    if (!(await fishService.initialize())) return err(new InitializationError(`Failed to load config for fish`));
    if (!(await avatarService.initialize())) return err(new InitializationError(`Failed to warm up avatar cache`));
    if (!(await rankingService.initialize())) return err(new InitializationError(`Failed to load leaderboard`));

    services = {
        appStage,
        logger,
        envConfig,
        database,
        redis,
        scheduler,
        userRegisterService,
        rateLimitService,
        userControllerService,
        userPresenceService,
        userBalanceService,
        fishService,
        rankingService,
        userGameDataService,
        userRewardAdsService,
        avatarService,
        tutorialService,
        achievementService,
        sessionService,
        userService,
        userDataService,
        shopService,
        manualDataService,
        dailyDataService,
        androidIapService,
        iosIapService,
        communityService,
        communityPostService,
        profileOverviewService,
        userBenefitService,
    }

    return ok(services);
}

export async function servicesShutdown(): Promise<void> {
    if (!services) {
        return;
    }

    services.logger.info('Shutting down services...');
    // Awaited: this logs every cached user out in the database and in Redis. Skipping it
    // would leave them looking permanently online.
    await services.userControllerService.shutdown();
    services.userPresenceService.destroy();
    services.scheduler.stop();
    services.logger.info('Services shutdown complete');
}