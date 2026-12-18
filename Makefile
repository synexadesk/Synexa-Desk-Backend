# Short commands for everyday work. Run them from the inbox-backend folder.

.PHONY: migrate seed api test db db-reset db-shell up down

# ---------- Supabase (what we use now) ----------

migrate:       ## Create / update the tables (runs database/migrations that did not run yet)
	cd nest-service && npm run db:migrate

seed:          ## Add the demo data (database/seeds)
	cd nest-service && npm run db:seed

api:           ## Run the NestJS API on your laptop (http://localhost:4000)
	cd nest-service && npm run start:dev

test:          ## Run the API tests (they clean up after themselves)
	cd nest-service && npm run test:e2e

# ---------- Local Postgres in Docker (optional, instead of Supabase) ----------

db:            ## Start Postgres + Redis in Docker
	docker compose up -d postgres redis

db-reset:      ## Delete the local database and create it again (tables + demo data)
	docker compose down -v
	docker compose up -d postgres redis

db-shell:      ## Open psql inside the local database
	docker compose exec postgres psql -U postgres -d omnidesk

up:            ## Run everything in Docker
	docker compose --profile app up -d --build

down:          ## Stop everything
	docker compose --profile app down
