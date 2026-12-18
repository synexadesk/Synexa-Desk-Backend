#!/bin/sh
# Runs ONCE, the first time the Postgres container starts with an empty database.
# 1) creates every table (migrations/*.sql, in order)
# 2) loads the demo data (seeds/*.sql) when LOAD_DEMO_DATA=true
# To run it again from scratch:  make db-reset
set -e

for file in /database/migrations/*.sql; do
  echo "OmniDesk migration: $file"
  psql -v ON_ERROR_STOP=1 -v app_password="$APP_DB_PASSWORD" -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f "$file"
done

if [ "$LOAD_DEMO_DATA" = "true" ]; then
  for file in /database/seeds/*.sql; do
    echo "OmniDesk demo data: $file"
    psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f "$file"
  done
fi
