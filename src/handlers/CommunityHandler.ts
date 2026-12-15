import {Request, Response} from "express";
import {ErrorCode} from "../middlewares/ApiResponse";
import {Services} from "../services/ServicesInitializer";
import {ILogger, IUserControllerService} from "../services";
import IProfileOverviewService from "../services/IProfileOverviewService";
import ICommunityService from "../services/ICommunityService";
import ICommunityPostService from "../services/ICommunityPostService";
import {User} from "../models/User";
import {err, ok, Result} from 'neverthrow';
import {ApiError, InputValidationError} from "../types/Errors";
import {CommunityUser, DailyZenPoint, ProfileData} from "../data/CommunityData";

const TAG = '[CommunityHandler]';

/**
 * Community (follow system) endpoints.
 *
 * The caller comes from the signed headers; everybody else is named by their `guest_name`,
 * which every endpoint takes in the same body field, `target_guest_name`.
 * This handler only parses the body and snake_cases the answer — every rule about who
 * may follow whom, how big a page is, and how mutual friends are counted lives in
 * ICommunityService.
 */
export default class CommunityHandler {
    private readonly logger: ILogger;
    private readonly communityService: ICommunityService;
    private readonly communityPostService: ICommunityPostService;
    private readonly userControllerService: IUserControllerService;
    private readonly profileOverviewService: IProfileOverviewService;

    constructor(services: Services) {
        this.logger = services.logger.clone(TAG);
        this.communityService = services.communityService;
        this.communityPostService = services.communityPostService;
        this.userControllerService = services.userControllerService;
        this.profileOverviewService = services.profileOverviewService;
    }

    /**
     * POST /api/community/follow_data — one page of each follow list of a profile.
     *
     * `following_cursor` / `follower_cursor` are the opaque `next_*_cursor` values of the
     * previous page; absent, null or "" asks for the first page.
     */
    followData = async (req: Request, res: Response): Promise<void> => {
        try {
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during follow_data: ${userR.error.message}`);
                return res.sendApiError(userR.error);
            }
            const user = userR.value;

            const {my_profile, target_guest_name} = req.body ?? {};

            // my_profile === true means "my own lists"; otherwise a target is required.
            let targetGuestName: string | null = null;
            if (my_profile !== true) {
                if (typeof target_guest_name !== 'string' || target_guest_name.trim() === '') {
                    this.logger.warn(`follow_data rejected for uid=${user.uid}: missing 'target_guest_name' with my_profile=false`);
                    return res.sendClientError(
                        ErrorCode.INVALID_REQUEST_DATA,
                        "Field 'target_guest_name' is required when 'my_profile' is not true"
                    );
                }
                targetGuestName = target_guest_name.trim();
            }

            const followingCursorR = readCursor(req, 'following_cursor');
            if (followingCursorR.isErr()) {
                this.logger.warn(`follow_data rejected for uid=${user.uid}: ${followingCursorR.error.message}`);
                return res.sendApiError(followingCursorR.error);
            }
            const followerCursorR = readCursor(req, 'follower_cursor');
            if (followerCursorR.isErr()) {
                this.logger.warn(`follow_data rejected for uid=${user.uid}: ${followerCursorR.error.message}`);
                return res.sendApiError(followerCursorR.error);
            }

            const dataR = await this.communityService.getFollowData(
                user.uid,
                targetGuestName,
                followingCursorR.value,
                followerCursorR.value
            );
            if (dataR.isErr()) {
                this.logger.error(`Failed to load follow data for uid=${user.uid} target=${targetGuestName ?? 'self'}: ${dataR.error.message}`);
                return res.sendApiError(dataR.error);
            }

            const data = dataR.value;
            return res.sendSuccess({
                following: data.following.map(toClientUser),
                follower: data.follower.map(toClientUser),
                following_total: data.followingTotal,
                follower_total: data.followerTotal,
                has_more_following: data.hasMoreFollowing,
                has_more_follower: data.hasMoreFollower,
                next_following_cursor: data.nextFollowingCursor,
                next_follower_cursor: data.nextFollowerCursor,
            });
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing follow_data: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    /**
     * POST /api/community/find_friend — suggested users for the discover tab.
     */
    findFriend = async (req: Request, res: Response): Promise<void> => {
        try {
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during find_friend: ${userR.error.message}`);
                return res.sendApiError(userR.error);
            }
            const user = userR.value;

            const usersR = await this.communityService.findFriends(user.uid);
            if (usersR.isErr()) {
                this.logger.error(`Failed to find friends for uid=${user.uid}: ${usersR.error.message}`);
                return res.sendApiError(usersR.error);
            }

            return res.sendSuccess({users: usersR.value.map(toClientUser)});
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing find_friend: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    /**
     * POST /api/community/search — one page of the users whose name matches `keyword`,
     * plus `max_user`, how many match in all.
     *
     * `cursor` is the opaque `next_cursor` of the previous page; absent, null or "" asks
     * for the first page.
     */
    search = async (req: Request, res: Response): Promise<void> => {
        try {
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during search: ${userR.error.message}`);
                return res.sendApiError(userR.error);
            }
            const user = userR.value;

            const keyword = req.body?.keyword;
            if (typeof keyword !== 'string' || keyword.trim() === '') {
                this.logger.warn(`search rejected for uid=${user.uid}: missing 'keyword'`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'keyword' is required and must be a non-empty string");
            }

            const cursorR = readCursor(req, 'cursor');
            if (cursorR.isErr()) {
                this.logger.warn(`search rejected for uid=${user.uid}: ${cursorR.error.message}`);
                return res.sendApiError(cursorR.error);
            }

            const dataR = await this.communityService.searchUsers(user.uid, keyword.trim(), cursorR.value);
            if (dataR.isErr()) {
                this.logger.error(`Failed to search '${keyword}' for uid=${user.uid}: ${dataR.error.message}`);
                return res.sendApiError(dataR.error);
            }

            const data = dataR.value;
            return res.sendSuccess({
                users: data.users.map(toClientUser),
                max_user: data.total,
                has_more: data.hasMore,
                next_cursor: data.nextCursor,
            });
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing search: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    /**
     * POST /api/community/dismiss_suggestion — never suggest this user to the caller again
     * in find_friend. Idempotent.
     */
    dismissSuggestion = async (req: Request, res: Response): Promise<void> => {
        try {
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during dismiss_suggestion: ${userR.error.message}`);
                return res.sendApiError(userR.error);
            }
            const user = userR.value;

            const guestName = readTargetGuestName(req);
            if (!guestName) {
                this.logger.warn(`dismiss_suggestion rejected for uid=${user.uid}: missing 'target_guest_name'`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'target_guest_name' is required and must be a non-empty string");
            }

            const resultR = await this.communityService.dismissSuggestion(user.uid, guestName);
            if (resultR.isErr()) {
                this.logger.error(`Failed dismiss_suggestion '${guestName}' for uid=${user.uid}: ${resultR.error.message}`);
                return res.sendApiError(resultR.error);
            }

            return res.sendSuccess({is_dismissed: true});
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing dismiss_suggestion: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    /**
     * POST /api/community/add_friend — follow a user. Idempotent.
     */
    addFriend = async (req: Request, res: Response): Promise<void> => {
        return this.setFollow(req, res, true);
    }

    /**
     * POST /api/community/remove_friend — unfollow a user. Idempotent.
     */
    removeFriend = async (req: Request, res: Response): Promise<void> => {
        return this.setFollow(req, res, false);
    }

    /**
     * POST /api/community/friend_profile — one user's public profile.
     */
    friendProfile = async (req: Request, res: Response): Promise<void> => {
        try {
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during friend_profile: ${userR.error.message}`);
                return res.sendApiError(userR.error);
            }
            const user = userR.value;

            const guestName = readTargetGuestName(req);
            if (!guestName) {
                this.logger.warn(`friend_profile rejected for uid=${user.uid}: missing 'target_guest_name'`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'target_guest_name' is required and must be a non-empty string");
            }

            const profileR = await this.communityService.getProfile(user.uid, guestName);
            if (profileR.isErr()) {
                this.logger.error(`Failed to load profile '${guestName}' for uid=${user.uid}: ${profileR.error.message}`);
                return res.sendApiError(profileR.error);
            }

            return res.sendSuccess(toClientProfile(profileR.value));
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing friend_profile: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    /**
     * POST /api/community/friend_count — how many friends (mutual follows) the caller has.
     * `all_friend` (default true): true counts everybody that was ever a friend, false only
     * the current friends.
     */
    friendCount = async (req: Request, res: Response): Promise<void> => {
        try {
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during friend_count: ${userR.error.message}`);
                return res.sendApiError(userR.error);
            }
            const user = userR.value;

            const allFriend = req.body?.all_friend;
            if (allFriend !== undefined && allFriend !== null && typeof allFriend !== 'boolean') {
                this.logger.warn(`friend_count rejected for uid=${user.uid}: 'all_friend' is not a boolean`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'all_friend' must be a boolean");
            }

            const countR = await this.communityService.getFriendCount(user.uid, allFriend ?? true);
            if (countR.isErr()) {
                this.logger.error(`Failed to count friends for uid=${user.uid}: ${countR.error.message}`);
                return res.sendApiError(countR.error);
            }

            return res.sendSuccess({friend_count: countR.value});
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing friend_count: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    /**
     * POST /api/community/like_count — how many likes all of the caller's posts ever got.
     * `all_like` (default true): true counts every like their posts ever received, even ones
     * taken back, false only the likes that still stand. The all-count never goes down, so the
     * client uses it for an achievement.
     */
    likeCount = async (req: Request, res: Response): Promise<void> => {
        try {
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during like_count: ${userR.error.message}`);
                return res.sendApiError(userR.error);
            }
            const user = userR.value;

            const allLike = req.body?.all_like;
            if (allLike !== undefined && allLike !== null && typeof allLike !== 'boolean') {
                this.logger.warn(`like_count rejected for uid=${user.uid}: 'all_like' is not a boolean`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'all_like' must be a boolean");
            }

            const countR = await this.communityPostService.getLikeCount(user.uid, allLike ?? true);
            if (countR.isErr()) {
                this.logger.error(`Failed to count post likes for uid=${user.uid}: ${countR.error.message}`);
                return res.sendApiError(countR.error);
            }

            return res.sendSuccess({like_count: countR.value});
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing like_count: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    /**
     * POST /api/community/my_daily_zenpoint — the caller's own zen points of the last 7 days,
     * the same `weekly_progress` list `friend_profile` carries.
     */
    myDailyZenPoint = async (req: Request, res: Response): Promise<void> => {
        try {
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during my_daily_zenpoint: ${userR.error.message}`);
                return res.sendApiError(userR.error);
            }
            const user = userR.value;

            const weeklyR = await this.profileOverviewService.getWeeklyZenPoint(user.uid);
            if (weeklyR.isErr()) {
                this.logger.error(`Failed to load daily zen points for uid=${user.uid}: ${weeklyR.error.message}`);
                return res.sendApiError(weeklyR.error);
            }

            return res.sendSuccess({weekly_progress: weeklyR.value.map(toClientDailyZenPoint)});
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing my_daily_zenpoint: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    /**
     * add_friend and remove_friend differ only in which way the edge goes, so they share
     * one body: same validation, same answer shape, same idempotency.
     */
    private async setFollow(req: Request, res: Response, follow: boolean): Promise<void> {
        const endpoint = follow ? 'add_friend' : 'remove_friend';
        try {
            const userR = await this.resolveUser(req);
            if (userR.isErr()) {
                this.logger.error(`Failed to resolve user '${req.validatedHeaders?.username}' during ${endpoint}: ${userR.error.message}`);
                return res.sendApiError(userR.error);
            }
            const user = userR.value;

            const guestName = readTargetGuestName(req);
            if (!guestName) {
                this.logger.warn(`${endpoint} rejected for uid=${user.uid}: missing 'target_guest_name'`);
                return res.sendClientError(ErrorCode.INVALID_REQUEST_DATA, "Field 'target_guest_name' is required and must be a non-empty string");
            }

            const resultR = follow
                ? await this.communityService.followUser(user.uid, guestName)
                : await this.communityService.unfollowUser(user.uid, guestName);
            if (resultR.isErr()) {
                this.logger.error(`Failed ${endpoint} '${guestName}' for uid=${user.uid}: ${resultR.error.message}`);
                return res.sendApiError(resultR.error);
            }

            return res.sendSuccess({is_following: resultR.value});
        } catch (error) {
            this.logger.error(`[EXCEPTION]: Error processing ${endpoint}: ${error instanceof Error ? error.message : 'Unexpected error'}`);
            return res.sendServerError(ErrorCode.INTERNAL_ERROR);
        }
    }

    /**
     * Resolve the caller from pre-validated headers (signature already verified).
     */
    private async resolveUser(req: Request): Promise<Result<User, ApiError>> {
        const validatedHeaders = req.validatedHeaders;
        if (!validatedHeaders?.username) {
            return err(new InputValidationError("Header 'X-Username' is required"));
        }

        return await this.userControllerService.getUserByGuestName(
            validatedHeaders.username,
            undefined,
            validatedHeaders.device || undefined
        );
    }
}

/** The list-entry user shape for community follow lists. */
function toClientUser(user: CommunityUser) {
    return {
        user_name: user.userName,
        guest_name: user.guestName,
        mutual_friends: user.mutualFriends,
        is_following: user.isFollowing,
        is_follow_me: user.isFollowMe,
        avatar: user.avatar,
    };
}

/** The `friend_profile` shape. */
function toClientProfile(profile: ProfileData) {
    return {
        user_name: profile.userName,
        guest_name: profile.guestName,
        following: profile.following,
        follower: profile.follower,
        mutual_friends: profile.mutualFriends,
        is_following: profile.isFollowing,
        is_follow_me: profile.isFollowMe,
        avatar: profile.avatar,
        session: profile.session,
        overview: {
            streak: profile.overview.streak,
            zen_point: profile.overview.zenPoint,
            star_core: profile.overview.starCore,
            total_playtime: profile.overview.totalPlaytime,
        },
        // Already trimmed to the display fields; keys stay camelCase like the `user_achievement` pull.
        achievement: profile.achievement,
        have_benefit: profile.haveBenefit,
        weekly_progress: profile.weeklyProgress.map(toClientDailyZenPoint),
    };
}

function toClientDailyZenPoint(day: DailyZenPoint) {
    return {date: day.date, zen_point: day.zenPoint};
}

function readTargetGuestName(req: Request): string | null {
    const guestName = req.body?.target_guest_name;
    if (typeof guestName !== 'string' || guestName.trim() === '') {
        return null;
    }
    return guestName.trim();
}

/**
 * A paging cursor is an opaque string the previous page handed out. Absent, null and ""
 * all mean "the first page" - "" because Unity's JsonUtility writes a null string that
 * way. What the cursor contains is the service's business; only its type is checked here.
 */
export function readCursor(req: Request, field: string): Result<string | null, ApiError> {
    const cursor = req.body?.[field];
    if (cursor === undefined || cursor === null || cursor === '') {
        return ok(null);
    }
    if (typeof cursor !== 'string') {
        return err(new InputValidationError(`Field '${field}' must be a string or null`));
    }
    return ok(cursor);
}
