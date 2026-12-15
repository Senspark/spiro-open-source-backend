import {beforeEach, describe, expect, it, vi} from 'vitest';
import {err, ok} from 'neverthrow';
import {DatabaseError} from '../../../types/Errors';
import {restoreSubscription} from '../SubscriptionRestore';
import {SubscriptionOwnerRow} from '../repo/UserSubscriptionRepo';

const CALLER = 10;
const OTHER = 20;
const TOKEN = 'token-abcdef';
const ACTIVE = ['active', 'grace_period', 'pending'];

const row = (over: Partial<SubscriptionOwnerRow> = {}): SubscriptionOwnerRow => ({
    uid: OTHER,
    subscriptionId: 'sub_monthly',
    platform: 'android',
    status: 'active',
    expiryTime: null,
    ownerHasGoogle: false,
    ownerHasApple: false,
    ...over,
});

const repo = {
    findByTokenForUpdate: vi.fn(),
    transferOwner: vi.fn(),
};
// Runs the operation directly; the transaction client is just a marker.
const db = {executeInTransaction: vi.fn(async (op: (c: unknown) => unknown) => op('tx'))} as any;
const userBenefitService = {invalidate: vi.fn(async () => undefined)} as any;
const logger: any = {info: vi.fn(), warn: vi.fn(), error: vi.fn()};

const run = (platform = 'android') =>
    restoreSubscription({db, repo: repo as any, userBenefitService, logger}, CALLER, TOKEN, platform, ACTIVE);

describe('restoreSubscription', () => {
    beforeEach(() => vi.clearAllMocks());

    it('returns not_found when the token is unknown', async () => {
        repo.findByTokenForUpdate.mockResolvedValue(ok(null));
        const r = (await run())._unsafeUnwrap();
        expect(r).toMatchObject({outcome: 'not_found', restored: false, isSubscribed: false});
        expect(repo.transferOwner).not.toHaveBeenCalled();
    });

    it('returns not_found when the token is for the other platform', async () => {
        repo.findByTokenForUpdate.mockResolvedValue(ok(row({platform: 'ios'})));
        const r = (await run('android'))._unsafeUnwrap();
        expect(r.outcome).toBe('not_found');
    });

    it('returns already_owned when the caller owns it', async () => {
        repo.findByTokenForUpdate.mockResolvedValue(ok(row({uid: CALLER, subscriptionId: 'sub_yearly'})));
        const r = (await run())._unsafeUnwrap();
        expect(r).toMatchObject({outcome: 'already_owned', restored: true, isSubscribed: true, activeProductId: 'sub_yearly'});
        expect(repo.transferOwner).not.toHaveBeenCalled();
        expect(userBenefitService.invalidate).not.toHaveBeenCalled();
    });

    it('transfers from a guest owner and invalidates both benefit caches', async () => {
        repo.findByTokenForUpdate.mockResolvedValue(ok(row()));
        repo.transferOwner.mockResolvedValue(ok(true));
        const r = (await run())._unsafeUnwrap();
        expect(r).toMatchObject({outcome: 'transferred', restored: true, isSubscribed: true, status: 'active'});
        expect(repo.transferOwner).toHaveBeenCalledWith(TOKEN, OTHER, CALLER, 'tx');
        expect(userBenefitService.invalidate).toHaveBeenCalledWith(OTHER);
        expect(userBenefitService.invalidate).toHaveBeenCalledWith(CALLER);
    });

    it('reports an expired transferred subscription as not subscribed', async () => {
        repo.findByTokenForUpdate.mockResolvedValue(ok(row({status: 'expired'})));
        repo.transferOwner.mockResolvedValue(ok(true));
        const r = (await run())._unsafeUnwrap();
        expect(r).toMatchObject({outcome: 'transferred', restored: true, isSubscribed: false, status: 'expired', activeProductId: null});
    });

    it('refuses when the owner has Google or Apple linked', async () => {
        repo.findByTokenForUpdate.mockResolvedValue(ok(row({ownerHasGoogle: true, ownerHasApple: true})));
        const r = (await run())._unsafeUnwrap();
        expect(r).toMatchObject({
            outcome: 'owned_by_other_account', restored: false, isSubscribed: false,
            ownerLoginProviders: ['google', 'apple'],
        });
        expect(repo.transferOwner).not.toHaveBeenCalled();
    });

    it('returns a DB error from the lookup', async () => {
        repo.findByTokenForUpdate.mockResolvedValue(err(new DatabaseError('boom')));
        const r = await run();
        expect(r.isErr()).toBe(true);
    });
});
