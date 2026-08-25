.PHONY: help install infra-up migrate dev build lint test test-db test-e2e demo-up demo demo-fail demo-timeout logs down clean

.DEFAULT_GOAL := help

help: ## Muestra esta ayuda
	@grep -E '^[a-zA-Z0-9_-]+:.*## .*$$' $(MAKEFILE_LIST) | sort | awk 'BEGIN {FS = ":.*## "}; {printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

install: ## Instala dependencias (pnpm)
	pnpm install

infra-up: ## Levanta solo Postgres + Redis (desarrollo local) y espera a que pasen sus healthchecks
	docker compose up -d --wait postgres redis

migrate: ## Aplica migraciones a la DB de desarrollo
	pnpm exec prisma migrate deploy

dev: infra-up migrate ## Levanta infra + corre la app en modo watch
	pnpm run start:dev

build: ## Compila el proyecto (tsc)
	pnpm run build

lint: ## Lint + type-check
	pnpm run lint

test: ## Tests unitarios (máquina de estados)
	pnpm test

test-db: infra-up ## Crea y migra la DB de test (wallet_cashin_test), si hace falta
	@docker compose exec -T postgres psql -U walletuser -d wallet_cashin -tc \
		"SELECT 1 FROM pg_database WHERE datname = 'wallet_cashin_test'" | grep -q 1 || \
		docker compose exec -T postgres psql -U walletuser -d wallet_cashin -c "CREATE DATABASE wallet_cashin_test;"
	@DATABASE_URL="postgresql://walletuser:walletpass@localhost:5432/wallet_cashin_test?schema=public" pnpm exec prisma migrate deploy

test-e2e: test-db ## Tests e2e (idempotencia, concurrencia, webhooks, fallos)
	pnpm run test:e2e

demo-up: ## Levanta el stack completo: Postgres + Redis + migración + app1/app2
	docker compose up -d --build --wait

demo: ## Demo de idempotencia multi-pod (escenario de éxito)
	./scripts/demo-multipod.sh

demo-fail: ## Demo forzando fallo del proveedor
	./scripts/demo-multipod.sh 5 10.01

demo-timeout: ## Demo forzando timeout + reconciliación por webhook
	./scripts/demo-multipod.sh 5 10.02

logs: ## Logs en vivo de app1 y app2
	docker compose logs -f app1 app2

down: ## Detiene los contenedores (conserva los datos)
	docker compose down

clean: ## Detiene y borra contenedores + volúmenes (reset total, simula un clon nuevo)
	docker compose down -v
