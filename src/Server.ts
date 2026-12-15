// Must be imported right after express: routes async handler/middleware rejections to the
// error handler below instead of leaving them as unhandledRejection (which used to exit the process).
import express, {NextFunction, Request, Response} from "express";
import "express-async-errors";
import * as http from "http";
import {AddressInfo} from "net";
import helmet from "helmet";
import {servicesInitialize, servicesShutdown} from "./services/ServicesInitializer"
import {ErrorCode, extendApiResponse} from "./middlewares/ApiResponse";
import {HmacVerificationMiddleware} from "./middlewares/HmacVerificationMiddleware";
import {RawBodyValidationMiddleware} from "./middlewares/RawBodyValidationMiddleware";
import {GoogleJwtVerificationMiddleware} from "./middlewares/GoogleJwtVerificationMiddleware";
import {AppleJwtVerificationMiddleware} from "./middlewares/AppleJwtVerificationMiddleware";
import GameHandler from "./handlers/GameHandler";
import LoginHandler from "./handlers/LoginHandler";
import SimpleHandlers from "./handlers/SimpleHandlers";
import UserHandler from "./handlers/UserHandler";
import {useCorsMiddleware} from "./middlewares/CorsMiddleware";
import os from "os";
import AudioHandler from "./handlers/AudioHandler";
import BugReportHandler from "./handlers/BugReportHandler";
import IapHandler from "./handlers/IapHandler";
import PreRegistrationHandler from "./handlers/PreRegistrationHandler";
import CommunityHandler from "./handlers/CommunityHandler";
import CommunityPostHandler from "./handlers/CommunityPostHandler";

const servicesR = await servicesInitialize();
if (servicesR.isErr()) {
    console.error('Failed to initialize services:', servicesR.error);
    process.exit(1);
}

const services = servicesR.value;
const gameHandler = new GameHandler(services);
const loginHandler = new LoginHandler(services);
const userHandler = new UserHandler(services);
const simpleHandlers = new SimpleHandlers();
const logger = services.logger;
const envConfig = services.envConfig;

const audioHandler = new AudioHandler(services.logger, services.database, services.envConfig.isProduction);
const iapHandler = new IapHandler(services);
const bugReportHandler = new BugReportHandler(services.database, services.logger);
const preRegistrationHandler = new PreRegistrationHandler(services);
const communityHandler = new CommunityHandler(services);
const communityPostHandler = new CommunityPostHandler(services);
// Initialize middlewares
const signatureMW = new HmacVerificationMiddleware(services.envConfig.registerSecret, services.userControllerService, services.sessionService, services.logger);
const bodyValidationMW = new RawBodyValidationMiddleware(services.logger);
const googleJwtMW = new GoogleJwtVerificationMiddleware(services.logger, services.envConfig.allowDevJwt, services.envConfig.googleClientId);
const appleJwtMW = new AppleJwtVerificationMiddleware(services.logger, services.envConfig.allowDevJwt, services.envConfig.appleBundleId);

const app = express();
app.disable('x-powered-by');
app.use(helmet());
app.use(useCorsMiddleware);
app.use(extendApiResponse);

app.use(bodyValidationMW.validate);

const apiRouter = express.Router();


// app.use(rateLimit({
//     windowMs: 5 * 60 * 1000, // 5 minutes
//     limit: 100, // limit each IP to 100 requests per windowMs
//     validate: {
//         xForwardedForHeader: false
//     }
// }));

apiRouter.get(`/`, simpleHandlers.healthCheck);
apiRouter.get(`/health`, simpleHandlers.healthCheck);
apiRouter.post('/register', signatureMW.verifyRegisterSignature, loginHandler.register);

// call every time client open app
apiRouter.post('/login', signatureMW.verifyGameRequestSignature, loginHandler.login);

apiRouter.post('/link_google', signatureMW.verifyGameRequestSignature, googleJwtMW.verifyGoogleToken, loginHandler.linkGoogle);
apiRouter.post('/login_google_v2', signatureMW.verifyRegisterSignature, googleJwtMW.verifyGoogleToken, loginHandler.loginGoogleV2);
apiRouter.post('/un_link_google', signatureMW.verifyGameRequestSignature, loginHandler.unlinkGoogle);
apiRouter.post('/force_login_google', signatureMW.verifyRegisterSignature, googleJwtMW.verifyGoogleToken, loginHandler.forceLoginGoogle);

apiRouter.post('/link_apple', signatureMW.verifyGameRequestSignature, appleJwtMW.verifyAppleToken, loginHandler.linkApple);
apiRouter.post('/login_apple_v2', signatureMW.verifyRegisterSignature, appleJwtMW.verifyAppleToken, loginHandler.loginAppleV2);
// force_login_google and force_login_apple are both signed with the shared register secret
// (already signed by the game client), on top of the Google/Apple token check.
apiRouter.post('/force_login_apple', signatureMW.verifyRegisterSignature, appleJwtMW.verifyAppleToken, loginHandler.forceLoginApple);
apiRouter.post('/un_link_apple', signatureMW.verifyGameRequestSignature, loginHandler.unlinkApple);


// Save data to server
apiRouter.post('/push', signatureMW.verifyGameRequestSignature, gameHandler.pushUserData);
// Get data back, only be call when user login account on new device and need pull data back
apiRouter.post('/pull', signatureMW.verifyGameRequestSignature, gameHandler.pullUserData);

// Leaderboard
apiRouter.post('/leaderboard', signatureMW.verifyGameRequestSignature, gameHandler.getLeaderboard);
apiRouter.post('/leaderboard_lifetime', signatureMW.verifyGameRequestSignature, gameHandler.getLeaderboardLifetime);

// Change user name
apiRouter.post('/change_name', signatureMW.verifyGameRequestSignature, userHandler.changeName);
// Check this client session is still valid or already be kick by other client login the same account
apiRouter.post('/check_session', signatureMW.verifyGameRequestSignature, userHandler.returnValid);

// Get all music can be download
apiRouter.get('/audio_config', audioHandler.getConfig);
// Public, unauthenticated, cache-forever download by hash of the song name - client hashes the
// song name itself and hits this URL directly so Cloudflare (or any CDN) can cache the response.
apiRouter.get('/audio/:hashName', audioHandler.downloadAudioByHash);

apiRouter.post('/premium/is_premium_v2', signatureMW.verifyGameRequestSignature, userHandler.isPremiumV2);

// IAP subscription endpoints
apiRouter.post('/iap/verify_subscription', signatureMW.verifyGameRequestSignature, iapHandler.verifySubscription);
apiRouter.post('/iap/subscription_status', signatureMW.verifyGameRequestSignature, iapHandler.getStatus);
apiRouter.post('/iap/subscription_restore', signatureMW.verifyGameRequestSignature, iapHandler.restoreSubscription);

// Community (follow system)
apiRouter.post('/community/follow_data', signatureMW.verifyGameRequestSignature, communityHandler.followData);
apiRouter.post('/community/find_friend', signatureMW.verifyGameRequestSignature, communityHandler.findFriend);
apiRouter.post('/community/search', signatureMW.verifyGameRequestSignature, communityHandler.search);
apiRouter.post('/community/dismiss_suggestion',signatureMW.verifyGameRequestSignature, communityHandler.dismissSuggestion);
apiRouter.post('/community/add_friend', signatureMW.verifyGameRequestSignature, communityHandler.addFriend);
apiRouter.post('/community/remove_friend', signatureMW.verifyGameRequestSignature, communityHandler.removeFriend);
apiRouter.post('/community/friend_profile', signatureMW.verifyGameRequestSignature, communityHandler.friendProfile);
apiRouter.post('/community/friend_count', signatureMW.verifyGameRequestSignature, communityHandler.friendCount);
apiRouter.post('/community/like_count', signatureMW.verifyGameRequestSignature, communityHandler.likeCount);
apiRouter.post('/community/my_daily_zenpoint', signatureMW.verifyGameRequestSignature, communityHandler.myDailyZenPoint);
// Community posts (the feed)
apiRouter.post('/community/post/publish', signatureMW.verifyGameRequestSignature, communityPostHandler.publish);
apiRouter.post('/community/post/feed', signatureMW.verifyGameRequestSignature, communityPostHandler.feed);
apiRouter.post('/community/post/like', signatureMW.verifyGameRequestSignature, communityPostHandler.like);
apiRouter.post('/community/post/comment', signatureMW.verifyGameRequestSignature, communityPostHandler.comment);
apiRouter.post('/community/post/comments', signatureMW.verifyGameRequestSignature, communityPostHandler.comments);

// Pre-registration reward claim and mark claimed
apiRouter.post('/pre_register/claim', signatureMW.verifyGameRequestSignature, preRegistrationHandler.claim);

apiRouter.post('/bug-report', bugReportHandler.submit);


app.use(`/api`, apiRouter);
app.get(`/`, simpleHandlers.healthCheck);
app.get(`/health`, simpleHandlers.healthCheck);

// Last in the chain: any error thrown by a route/middleware (sync, or async via express-async-errors)
// becomes a 500 for that request only. Never let one bad request take the server down.
app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    logger.error(`[EXCEPTION] ${req.method} ${req.path}: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    if (res.headersSent) {
        return next(err);
    }
    res.sendServerError(ErrorCode.INTERNAL_ERROR);
});

const getLocalIp = () => {
    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]!) {
            if (iface.family === 'IPv4' && !iface.internal) {
                return iface.address;
            }
        }
    }
    return 'localhost';
};

const restApiServer = http.createServer(app).listen(
    envConfig.port,
    '0.0.0.0',
    () => {
        const address = restApiServer.address() as AddressInfo;
        const localIp = getLocalIp();
        logger.info(`Server started at http://${localIp}:${address.port} (LAN)`);
        logger.info(`Server also accessible at http://localhost:${address.port}`);
    }
);

async function gracefulShutdown(signal: string, exitCode = 0) {
    logger.info(`Received ${signal}. Shutting down gracefully...`);

    // Stop accepting new connections
    restApiServer.close(async (err) => {
        if (err) {
            logger.error(`Error closing server: ${err}`);
        } else {
            logger.info('HTTP server closed');
        }

        await servicesShutdown();
        process.exit(exitCode);
    });

    // Force exit after 10 seconds if graceful shutdown fails
    setTimeout(() => {
        logger.error('Forced shutdown due to timeout');
        process.exit(1);
    }, 10000);
}

// Listen for shutdown signals
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// A synchronous uncaught exception leaves the process in an unknown state, so shut down with a
// non-zero code and let the container restart policy bring it back.
process.on('uncaughtException', (err) => {
    logger.error(`Uncaught Exception: ${err.stack ?? err.message}`);
    gracefulShutdown('uncaughtException', 1).catch(() => process.exit(1));
});

// A stray rejected promise (e.g. a request handler that forgot to await/catch) must not kill the
// whole API: log it and keep serving. Request handlers are covered by express-async-errors above.
process.on('unhandledRejection', (reason) => {
    logger.error(`Unhandled Rejection: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`);
});