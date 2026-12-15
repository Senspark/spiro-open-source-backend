/**
 * Data ranking config đã được xử lý và lưu ở server để sử dụng
 */
export type RankingConfig = {
    currentSeason: CurrentSeason | null;
    allSeason: RankingConfigDb;
};

export interface CurrentSeason {
    season: number;
    startDate: Date;
    endDate: Date;
    isStarted: boolean;
}

/**
 * Data leaderboard sẽ được gửi về cho client sử dụng
 */
export type Leaderboard = {
    rankingList: RankingList[],
    myData: UserRankingInfo;
    currentSeason: CurrentSeason | null;
};
export type RankingList = {
    userName: string;
    starCore: number;
    avatar?: string | null;
}

/**
 * Internal-only variant of RankingList carrying uid, used to resolve avatars by uid
 * against AvatarCache/RankingCache. Never returned to the client - uid must be
 * stripped before a RankingList[] is sent in a response.
 */
export type RankingListWithUid = RankingList & {
    uid: number;
}

export type LeaderboardLifetime = {
    rankingList: RankingList[],
    myData: UserRankingInfo;
};

/**
 * User ranking information including star_core and rank
 */
export type UserRankingInfo = {
    starCore: number;
    rank: number;
}

/**
 * Data type đc sử dụng để load ranking config từ db
 */
export type RankingConfigDb = {
    items: {
        season: number;
        startDate: Date;  // stored in db as timestamptz
        endDate: Date;    // stored in db as timestamptz
        isStarted: boolean;
    }[];
};