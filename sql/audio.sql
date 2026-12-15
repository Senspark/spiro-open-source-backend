-- Config table for audio files that can be downloaded
-- This table stores metadata for all available audio content

DROP TABLE IF EXISTS config_audio;

CREATE TABLE config_audio
(
    id             INT PRIMARY KEY,
    key            VARCHAR(100) NOT NULL UNIQUE,
    display_name   VARCHAR(200) NOT NULL,
    mode           VARCHAR(20)  NOT NULL,
    secondary_mode VARCHAR(20)  NULL,
    duration       INT,
    size           VARCHAR(50),
    tempo          INT
);

COMMENT ON COLUMN config_audio.id IS 'Unique identifier for the audio file';
COMMENT ON COLUMN config_audio.key IS 'Unique key used to reference the audio file (snake_case filename without extension)';
COMMENT ON COLUMN config_audio.display_name IS 'Human-readable name displayed to users';
COMMENT ON COLUMN config_audio.mode IS 'Playback mode category: relax, focus, calm, move, sleep, sport';
COMMENT ON COLUMN config_audio.secondary_mode IS 'Optional secondary playback mode category, can be null';
COMMENT ON COLUMN config_audio.duration IS 'Duration of the audio in seconds, can be null';
COMMENT ON COLUMN config_audio.size IS 'File size (e.g., "2.5MB"), can be null';
COMMENT ON COLUMN config_audio.tempo IS 'Tempo in BPM (beats per minute), can be null';

-- Audio track metadata rows are not bundled. Insert your own rows into `config_audio`
-- matching the `.m4a` files placed under `AUDIO_PATH` (see `public/audio/README.md`).
