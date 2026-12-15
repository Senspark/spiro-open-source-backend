export enum AudioMode {
    RELAX = 'relax',
    FOCUS = 'focus',
    CALM = 'calm',
    MOVE = 'move',
    SLEEP = 'sleep',
    SPORT = 'sport',
}

export type AudioConfig = {
    id: number;
    key: string;
    display_name: string;
    mode: AudioMode;
    secondary_mode: AudioMode | null;
    duration: number | null;
    size: string | null;
    tempo: number | null;
}
