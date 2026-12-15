export interface DailyData {
    date: string;
    starCore: number;
    step: number;
    kcal: number;
    starCoreClaimedMask: number;
    stepClaimedMask: number;
    kcalClaimedMask: number;
    feedingUnlock: number;
    kcalUnlock: number;
    kcalTimeUnlock: number;
    walkingUnlock: number;
    walkingTimeUnlock: number;
    lastUpdate: number;
}