export interface PersonalBest {
    type: string;
    count: number;
    date: string;
    isNew: boolean;
    // All-time highest count. Client defaults it to `count`; server only ever keeps the higher value.
    maxCount: number;
    // Date of the last time `count` was incremented, as reported by the client.
    lastCountDate: string;
    // Delta sync tombstone: when true, this entry is a deletion marker and only `type` is meaningful.
    isDeleted?: boolean;
}

export interface AchievementReward {
    type: string;
    count: number;
    date: string;
    isNew: boolean;
    progress: number;
    isClaimed: boolean;
    // Date of the last time `count` was incremented, as reported by the client.
    lastCountDate: string;
    // Delta sync tombstone: when true, this entry is a deletion marker and only `type` is meaningful.
    isDeleted?: boolean;
}

export interface Achievement {
    personalBests: PersonalBest[];
    rewards: AchievementReward[];
}