// 'walk'/'meditation' are real per-day activities. 'freeze', 'days' and 'recovery' are
// pseudo-types pushed alongside them in the same push_streak list:
//   'freeze'   -> owned streak-freeze item count, carried in streakCount.
//   'days'     -> latest-7-days status history, carried in daysStatus.
//   'recovery' -> current recovery progress, carried in recoveryStartDate / recoveryTimeAccumulated.
export type Activity = 'walk' | 'meditation' | 'freeze' | 'days' | 'recovery';

export type UserStreak = {
    type: Activity
    streakCount: number
    lastActivityDate: number | null // timestamp
    claimed: boolean
    // Only meaningful for the 'days' row: status of the latest 7 days, oldest -> newest.
    // Each entry is a StreakDayStatus: 0=UnChecked, 1=Checked, 2=Freeze, 3=Recovery.
    daysStatus: number[]
    // Only meaningful for the 'recovery' row.
    // Timestamp (ms) when the current recovery period started, or null if not recovering.
    recoveryStartDate: number | null
    // Accumulated recovery time (seconds) toward completing a recovery.
    recoveryTimeAccumulated: number
}