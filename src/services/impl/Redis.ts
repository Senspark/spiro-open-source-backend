import {createClient, RedisClientType} from "redis";
import ILogger from "../ILogger";

let redisClient: RedisClientType | null = null;
let lastLogMsg: string;

const CONNECT_TIMEOUT = 5000; // 5 seconds
const PING_INTERVAL = 30000; // 30 seconds
const MAX_RECONNECT_ATTEMPTS = 10;
const MAX_RECONNECT_DELAY = 5000; // 5 seconds

export default function getRedisClient(
    redisConnectionString: string,
    logger: ILogger,
) {
    if (!redisClient) {
        redisClient = createClient({
            url: redisConnectionString,
            socket: {
                connectTimeout: CONNECT_TIMEOUT,
                reconnectStrategy: (retries, cause) => {
                    if (retries >= MAX_RECONNECT_ATTEMPTS) {
                        error(logger, `Max reconnection attempts (${MAX_RECONNECT_ATTEMPTS}) reached. Giving up.`);
                        return false;
                    }

                    const jitter = Math.floor(Math.random() * 200);
                    const delay = Math.min(Math.pow(2, retries) * 50, MAX_RECONNECT_DELAY);
                    const totalDelay = delay + jitter;

                    log(logger, `Reconnecting to Redis (attempt ${retries + 1}/${MAX_RECONNECT_ATTEMPTS}) in ${totalDelay}ms...`);
                    return totalDelay;
                }
            },
            pingInterval: PING_INTERVAL
        });
        redisClient.on('error', e => {
            e['message'] && error(logger, e['message']);
        });
        redisClient.on('ready', e => {
            log(logger, "Redis connected!");
        });
        redisClient.on('reconnecting', e => {
            log(logger, "Redis reconnecting...!");
        });
        redisClient.connect().catch(e => e?.messsage && error(logger, e.message));
    }
    return redisClient;
}

function log(logger: ILogger, msg: string) {
    if (msg !== lastLogMsg) {
        logger.info(msg);
        lastLogMsg = msg;
    }
}

function error(logger: ILogger, msg: string) {
    if (msg !== lastLogMsg) {
        logger.error(msg);
        lastLogMsg = msg;
    }
}