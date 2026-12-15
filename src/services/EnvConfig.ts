import 'dotenv/config'
import {bool, cleanEnv, port, str, url} from "envalid";

const env = cleanEnv(process.env, {
    IS_CLOUD: bool({default: false}),
    IS_PROD: bool({default: false}),
    ALLOW_DEV_JWT: bool({
        default: false,
        desc: "Accept the 'dev-test-jwt' / 'dev-test-apple-jwt' placeholder tokens instead of a real Google/Apple token. LOCAL ONLY: ignored when IS_CLOUD or IS_PROD is true"
    }),
    PORT: port({default: 8333}),

    ALLOWED_DOMAINS: str(),

    LOG_NAME: str({default: undefined}),
    LOG_REMOTE_HOST: str({default: undefined}),

    AUDIO_PATH: str({default: './public/audio'}),

    REDIS_CONNECTION_STRING: url(),
    POSTGRES_CONNECTION_STRING: url(),

    REGISTER_SECRET: str({desc: '64 hex characters for HMAC signing'}),

    GOOGLE_CLIENT_ID: str({default: undefined, desc: 'Google OAuth2 Client ID for JWT verification'}),
    GOOGLE_PLAY_PACKAGE_NAME: str({
        default: undefined,
        desc: 'Android app package name for Google Play IAP verification'
    }),

    APPLE_KEY_ID: str({default: undefined, desc: 'App Store Connect API key ID for iOS IAP'}),
    APPLE_ISSUER_ID: str({default: undefined, desc: 'App Store Connect Issuer ID for iOS IAP'}),
    APPLE_PRIVATE_KEY_PATH: str({default: undefined, desc: 'Path to .p8 private key for iOS IAP JWT signing'}),
    APPLE_BUNDLE_ID: str({
        default: undefined,
        desc: 'iOS app bundle ID. Used for App Store Connect IAP auth and as the Sign in with Apple identity_token audience claim'
    }),

    IAP_TREAT_PENDING_AS_ACTIVE: bool({
        default: true,
        desc: 'Treat pending subscription status as active (isSubscribed=true) in status checks'
    }),
    SKIP_CHECK_IAP: bool({default: false, desc: 'Skip scheduling the Android IAP PubSub poll/ack loop'}),

    RATE_LIMIT_WHITELIST_IPS: str({
        default: '127.0.0.1',
        desc: 'Comma-separated IPs exempt from registration rate limiting'
    }),
    IAP_PUBSUB_SUBSCRIPTION: str({
        default: undefined,
        desc: 'Full GCP Pub/Sub subscription resource name for Android IAP notifications (e.g. projects/<project-id>/subscriptions/<sub-name>)'
    }),
});

const envConfig = {
    isProduction: env.IS_PROD,
    isCloud: env.IS_CLOUD,
    // Never honoured on a deployed server: the dev placeholder tokens skip Google/Apple
    // verification entirely, which on a public API lets anyone log in as any email.
    allowDevJwt: env.ALLOW_DEV_JWT && !env.IS_CLOUD && !env.IS_PROD,
    port: env.PORT,

    allowedDomains: env.ALLOWED_DOMAINS.split(',').map(domain => domain.trim()),

    logName: env.LOG_NAME,
    logRemoteHost: env.LOG_REMOTE_HOST,

    audioPath: env.AUDIO_PATH,

    postgresConnectionString: env.POSTGRES_CONNECTION_STRING,
    redisConnectionString: env.REDIS_CONNECTION_STRING,

    registerSecret: env.REGISTER_SECRET,

    googleClientId: env.GOOGLE_CLIENT_ID,
    googlePlayPackageName: env.GOOGLE_PLAY_PACKAGE_NAME,

    appleKeyId: env.APPLE_KEY_ID,
    appleIssuerId: env.APPLE_ISSUER_ID,
    applePrivateKeyPath: env.APPLE_PRIVATE_KEY_PATH,
    appleBundleId: env.APPLE_BUNDLE_ID,

    iapTreatPendingAsActive: env.IAP_TREAT_PENDING_AS_ACTIVE,
    skipCheckIap: env.SKIP_CHECK_IAP,

    rateLimitWhitelistIps: env.RATE_LIMIT_WHITELIST_IPS.split(',').map(ip => ip.trim()).filter(Boolean),
    iapPubSubSubscription: env.IAP_PUBSUB_SUBSCRIPTION,
};

export default envConfig;