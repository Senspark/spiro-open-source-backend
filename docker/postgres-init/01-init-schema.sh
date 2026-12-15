#!/bin/bash
set -e

SQL_FILES=(
  "game_data.sql"
  "account.sql"
  "fish.sql"
  "ranking.sql"
  "audio.sql"
  "shop.sql"
  "manual_data.sql"
  "subscription.sql"
  "report.sql"
  "community.sql"
)

for f in "${SQL_FILES[@]}"; do
  echo "Applying /sql/$f ..."
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -f "/sql/$f"
done

echo "All SQL initialization scripts completed."
