# Audio Files

Audio tracks are not bundled in this repository.

To enable the audio download endpoint (`GET /api/audio/:hashName`):

1. Place `.m4a` files inside mode subdirectories under this directory (or point `AUDIO_PATH` in `.env` to an external directory):
   - `relax/`
   - `focus/`
   - `calm/`
   - `move/`
   - `sleep/`
   - `sport/`
   - `meditation/`
   - `walk/`
2. Insert matching track metadata rows into the `config_audio` table and ensure each `.m4a` filename matches its `key` column (for example, `my_track.m4a`).
3. On startup, `AudioService` hashes each filename (`sha256(name.trim().toLowerCase())`) and indexes the available tracks.
