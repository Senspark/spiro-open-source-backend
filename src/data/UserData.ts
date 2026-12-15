/**
 * Minimal identity record for a user: just enough to turn a uid into something
 * displayable. Deliberately *not* the full `User` model (no client secret, no
 * timestamps, no login side effects) - this is the read-only lookup used by
 * features that only need to show who a uid is.
 */
export type UserData = {
    uid: number;
    userName: string;
    guestName: string;
};
