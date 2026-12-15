import {Result} from "neverthrow";
import {ApiError} from "../types/Errors";
import {CommunityUser, FollowData, ProfileData, SearchData} from "../data/CommunityData";

/**
 * Community (follow system) service interface.
 *
 * The caller is always identified by uid (already resolved from the signed request);
 * everybody else is named by their public `guest_name`, which is the only user
 * identifier the client ever sees. Page size is owned by this service, not the client.
 */
export default interface ICommunityService {
    /**
     * Follow a user. Idempotent — following somebody already followed succeeds.
     * @returns always `true` (the resulting `is_following` state)
     */
    followUser(meUid: number, targetGuestName: string): Promise<Result<boolean, ApiError>>;

    /**
     * Unfollow a user. Idempotent — unfollowing somebody not followed succeeds.
     * @returns always `false` (the resulting `is_following` state)
     */
    unfollowUser(meUid: number, targetGuestName: string): Promise<Result<boolean, ApiError>>;

    /**
     * How many friends (mutual follows) the caller has. `allFriend` counts everybody that was
     * ever a friend, even if they are not any more; false counts only the current friends.
     */
    getFriendCount(meUid: number, allFriend: boolean): Promise<Result<number, ApiError>>;

    /**
     * One page of each of a user's follow lists, plus the totals for the tab badges.
     *
     * `targetGuestName` is null for the caller's own profile. The relationship fields on
     * every returned row are relative to the caller, never to the profile being viewed.
     *
     * The two lists page independently, each by an opaque cursor: null asks for the first
     * page, and the next page is asked for with the `nextFollowingCursor` /
     * `nextFollowerCursor` the previous page returned (null once there is no next page).
     * Cursors are keyset positions, so a follow or unfollow between two page loads never
     * makes a later page skip or repeat a row, and the page size stays server-owned.
     * A cursor this service did not hand out is rejected with an `InputValidationError`.
     */
    getFollowData(
        meUid: number,
        targetGuestName: string | null,
        followingCursor: string | null,
        followerCursor: string | null
    ): Promise<Result<FollowData, ApiError>>;

    /**
     * Users the caller does not follow yet and has not dismissed (`dismissSuggestion`),
     * for the discover tab. Ranked by mutual
     * friends and topped up with the newest accounts, so the list is never empty.
     */
    findFriends(meUid: number): Promise<Result<CommunityUser[], ApiError>>;

    /**
     * One page of the users whose `user_name` contains `keyword`, ignoring case and
     * surrounding whitespace. The caller is never in the result; people they already follow
     * or have dismissed are.
     *
     * Ordered by how well the name matches - exact, then starting with the keyword, then
     * containing it - and by name inside each group. Paged by an opaque cursor like
     * `getFollowData`: null asks for the first page, `nextCursor` (null once there is no
     * next page) for the one after, and a later page never repeats a user of an earlier one.
     * Every page also carries `total`, the number of users matching the keyword in all.
     *
     * An `InputValidationError` for an empty or over-long keyword, or for a cursor this
     * service did not hand out.
     */
    searchUsers(meUid: number, keyword: string, cursor: string | null): Promise<Result<SearchData, ApiError>>;

    /**
     * Drop the cached `total` of every search keyword. Call this right after a write that adds
     * a `user_name` or changes one - a registration (guest, Google, Apple) or a rename - so the
     * next search counts the new name instead of answering from the cache.
     */
    invalidateSearchTotals(): Promise<void>;

    /**
     * Remove a user from the caller's discover tab for good: `findFriends` never suggests
     * them to the caller again. Following them is still possible. Idempotent — dismissing
     * somebody already dismissed succeeds. Dismissing yourself is an `InputValidationError`.
     */
    dismissSuggestion(meUid: number, targetGuestName: string): Promise<Result<void, ApiError>>;

    /**
     * A single user's public profile: display names, follow counts, and the caller's
     * relationship to them. The caller may look up their own profile; `mutualFriends` is
     * then 0 and both relationship flags are false.
     */
    getProfile(meUid: number, targetGuestName: string): Promise<Result<ProfileData, ApiError>>;
}
