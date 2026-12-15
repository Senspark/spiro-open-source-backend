# SQL Initialization Order

Run the SQL scripts in this order when initializing a new database manually (automated automatically by `docker/postgres-init/01-init-schema.sh` when using Docker Compose):

1. `game_data.sql`
2. `account.sql`
3. Remaining SQL files (`fish.sql`, `ranking.sql`, `audio.sql`, `shop.sql`, `manual_data.sql`, `subscription.sql`, `report.sql`, `community.sql`)

## Note on `ranking.sql`

- Each ranking season runs from day 1 to day 27 of the month.
- `ranking.sql` inserts a seed season row (`season = 1`); on startup `RankingService` automatically creates the current season configuration if the seed dates are in the past.
- To pre-create multiple future seasons manually, see `tests/integration/SetupMultipleNextSeason.test.ts`.
