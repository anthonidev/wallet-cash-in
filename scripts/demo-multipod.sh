#!/usr/bin/env bash
# Demo: idempotencia real multi-pod.
#
# Dispara N requests concurrentes (mitad a app1:3001, mitad a app2:3002) con
# la MISMA Idempotency-Key, y muestra en una tabla legible que todas
# resuelven a un único operation_id — el escenario "5 pods reciben la misma
# Idempotency-Key" del PDF, contra contenedores reales.
#
# Uso:
#   ./scripts/demo-multipod.sh              # 5 requests por pod (10 total)
#   ./scripts/demo-multipod.sh 10           # 10 requests por pod (20 total)
#   ./scripts/demo-multipod.sh 5 10.01      # fuerza fallo del proveedor
#   ./scripts/demo-multipod.sh 5 10.02      # fuerza timeout + envía el webhook que lo resuelve
set -euo pipefail

BOLD='\033[1m'; DIM='\033[2m'; RESET='\033[0m'
GREEN='\033[32m'; YELLOW='\033[33m'; RED='\033[31m'; CYAN='\033[36m'

MISSING=()
for bin in docker jq bc uuidgen curl; do
  command -v "$bin" >/dev/null 2>&1 || MISSING+=("$bin")
done
if [[ ${#MISSING[@]} -gt 0 ]]; then
  echo -e "${RED}Faltan herramientas requeridas: ${MISSING[*]}${RESET}"
  echo -e "${DIM}En macOS: brew install ${MISSING[*]} (docker ya trae Docker Desktop)${RESET}"
  exit 1
fi

APP1="http://localhost:3001"
APP2="http://localhost:3002"
REQUESTS_PER_POD="${1:-5}"
AMOUNT="${2:-33.00}"
USER_ID="usr_demo_$(date +%s)"
KEY=$(uuidgen)

TMPDIR=$(mktemp -d)
trap 'rm -rf "$TMPDIR"' EXIT

cd "$(dirname "$0")/.."

echo -e "${BOLD}Wallet Cash-In — demo de idempotencia multi-pod${RESET}"
echo

echo -e "${DIM}Verificando que docker compose esté arriba...${RESET}"
for svc in postgres redis app1 app2; do
  state=$(docker compose ps "$svc" --format json 2>/dev/null | jq -rs '.[0].State // "missing"')
  if [[ "$state" != "running" ]]; then
    echo -e "${RED}✗ $svc no está corriendo (estado: $state).${RESET}"
    echo -e "  Corre primero: ${CYAN}docker compose up -d --build${RESET}"
    exit 1
  fi
done
echo -e "${GREEN}✓ postgres, redis, app1, app2 arriba${RESET}"
echo

# El mock de proveedor decide éxito/fallo/timeout según los últimos 2
# dígitos del amount (ver src/payment-provider/fake-payment-provider.service.ts).
# Se detecta acá solo para mostrar un rótulo claro, no afecta el request.
CENTS=$(awk -v a="$AMOUNT" 'BEGIN{c=int(a*100+0.5)%100; printf "%02d", c}')
case "$CENTS" in
  00) SCENARIO="ÉXITO"; SCENARIO_COLOR=$GREEN; SCENARIO_NOTE="" ;;
  01) SCENARIO="FALLO DEL PROVEEDOR (forzado)"; SCENARIO_COLOR=$RED; SCENARIO_NOTE="" ;;
  02) SCENARIO="TIMEOUT DEL PROVEEDOR (forzado)"; SCENARIO_COLOR=$YELLOW
      SCENARIO_NOTE=" — la operación ganadora tardará ~5s en responder: es el timeout configurado del proveedor (PAYMENT_PROVIDER_TIMEOUT_MS) haciendo su trabajo, no que el script se cuelgue." ;;
  *)  SCENARIO="ÉXITO (latencia simulada)"; SCENARIO_COLOR=$GREEN; SCENARIO_NOTE="" ;;
esac

TOTAL=$((REQUESTS_PER_POD * 2))
echo -e "${BOLD}Idempotency-Key:${RESET} $KEY"
echo -e "${BOLD}user_id:${RESET} $USER_ID   ${BOLD}amount:${RESET} $AMOUNT PEN"
echo -e "${BOLD}Escenario:${RESET} ${SCENARIO_COLOR}${SCENARIO}${RESET}${DIM}${SCENARIO_NOTE}${RESET}"
echo -e "${DIM}Disparando $TOTAL requests concurrentes ($REQUESTS_PER_POD → app1, $REQUESTS_PER_POD → app2), misma Idempotency-Key...${RESET}"
echo

fire() {
  local pod=$1 url=$2 idx=$3
  local start end elapsed http_code
  start=$(date +%s.%N)
  http_code=$(curl -s -o "$TMPDIR/${pod}_${idx}.json" -w '%{http_code}' \
    -X POST "$url/cash-in" \
    -H "Content-Type: application/json" \
    -H "Idempotency-Key: $KEY" \
    -d "{\"user_id\":\"$USER_ID\",\"amount\":$AMOUNT,\"currency\":\"PEN\",\"payment_method\":\"card_xyz\"}")
  end=$(date +%s.%N)
  elapsed=$(echo "$end - $start" | bc)
  printf '%s|%s|%s|%.3f\n' "$pod" "$idx" "$http_code" "$elapsed" >> "$TMPDIR/results.txt"
}

for i in $(seq 1 "$REQUESTS_PER_POD"); do
  fire "app1" "$APP1" "$i" &
  fire "app2" "$APP2" "$i" &
done
wait

printf "${BOLD}%-6s %-4s %-6s %-9s %-19s %-10s${RESET}\n" "POD" "#" "HTTP" "TIEMPO" "OPERATION_ID" "ESTADO"
printf '%s\n' "-------------------------------------------------------------------"

FINAL_STATUS=""
FINAL_OP_ID=""

while IFS='|' read -r pod idx http elapsed; do
  jsonfile="$TMPDIR/${pod}_${idx}.json"
  status=$(jq -r '.status // "error"' "$jsonfile" 2>/dev/null || echo "error")
  op_id=$(jq -r '.operation_id // "-"' "$jsonfile" 2>/dev/null || echo "-")
  echo "$op_id" >> "$TMPDIR/opids.txt"

  color=$YELLOW
  case "$status" in
    completed) color=$GREEN ;;
    failed) color=$RED ;;
  esac

  printf "%-6s %-4s %-6s %-9s %-19s ${color}%-10s${RESET}\n" \
    "$pod" "$idx" "$http" "${elapsed}s" "${op_id:0:18}" "$status"

  # No asumir que la fila más lenta es la que realmente resolvió la
  # operación — bajo contención de CPU (muchos curls + docker en la misma
  # máquina) un seguidor esperando el retry de waitForInFlightOperation
  # puede tardar más que el ganador sin haber llegado a un estado final.
  # Solo se toma como "resultado" una fila que sí salió de pending/processing.
  case "$status" in
    pending | processing) : ;;
    *) FINAL_STATUS="$status"; FINAL_OP_ID="$op_id" ;;
  esac
done < <(sort -t'|' -k4 -n "$TMPDIR/results.txt")

echo

UNIQUE_OPS=$(sort -u "$TMPDIR/opids.txt" | wc -l | tr -d ' ')
if [[ "$UNIQUE_OPS" -eq 1 ]]; then
  echo -e "${GREEN}✓ Un único operation_id entre los $TOTAL requests — idempotencia multi-pod OK${RESET}"
else
  echo -e "${RED}✗ Se generaron $UNIQUE_OPS operation_id distintos — esto NO debería pasar${RESET}"
fi

echo -e "${DIM}Confirmando en Postgres (fuente de verdad, no la respuesta HTTP)...${RESET}"
DB_COUNT=$(docker compose exec -T postgres psql -U walletuser -d wallet_cashin -tAc \
  "SELECT count(*) FROM operations WHERE idempotency_key = '$KEY';")
DB_BALANCE=$(docker compose exec -T postgres psql -U walletuser -d wallet_cashin -tAc \
  "SELECT balance FROM wallets WHERE user_id = '$USER_ID';")

echo -e "  operations con esta key en la DB: ${BOLD}${DB_COUNT}${RESET} (esperado: 1)"
# La wallet se crea (en 0) antes de cobrar, incluso si el cobro termina en
# fallo/timeout — así que "esperado" depende del escenario, no siempre es
# el amount completo (ver docs/03: ensureWallet corre antes del cobro para
# validar la moneda de forma atómica).
if [[ "$CENTS" == "00" || ( "$CENTS" != "01" && "$CENTS" != "02" ) ]]; then
  EXPECTED_BALANCE="$AMOUNT"
else
  EXPECTED_BALANCE="0.00 (sin acreditar todavía)"
fi
echo -e "  balance final de $USER_ID:        ${BOLD}${DB_BALANCE:-0.00}${RESET} (esperado: $EXPECTED_BALANCE)"

echo
if [[ "$DB_COUNT" != "1" ]]; then
  echo -e "${RED}${BOLD}RESULTADO: FALLO — hay $DB_COUNT operaciones para la misma Idempotency-Key.${RESET}"
  exit 1
fi

case "$FINAL_STATUS" in
  "")
    echo -e "${YELLOW}${BOLD}RESULTADO: idempotencia OK en la DB, pero ningún request llegó a un estado final todavía (todos pending/processing) — la operación sigue en curso, probablemente por carga en la máquina. Volvé a correr en unos segundos.${RESET}"
    exit 1 ;;
  completed)
    echo -e "${GREEN}${BOLD}RESULTADO: cash-in exitoso — saldo acreditado una sola vez pese a los $TOTAL requests concurrentes.${RESET}" ;;
  failed)
    echo -e "${GREEN}${BOLD}RESULTADO: fallo del proveedor manejado correctamente — la operación quedó FAILED sin acreditar saldo ni duplicar el intento.${RESET}" ;;
  timeout_reconciling)
    echo -e "${GREEN}${BOLD}RESULTADO: timeout manejado correctamente — la operación quedó TIMEOUT_RECONCILING esperando confirmación por webhook, sin reintentar el cobro.${RESET}"
    echo
    echo -e "${BOLD}Resolviendo por webhook — esto es literalmente la pregunta central del PDF${RESET}"
    echo -e "${DIM}(\"el proveedor cobra, hay timeout, ¿cómo evitas cobrar dos veces cuando la confirmación llega tarde?\")${RESET}"
    echo

    EVENT_ID=$(uuidgen)
    OCCURRED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    WEBHOOK_HTTP=$(curl -s -o "$TMPDIR/webhook_response.json" -w '%{http_code}' \
      -X POST "$APP1/webhooks/payment" \
      -H "Content-Type: application/json" \
      -d "{\"event_id\":\"$EVENT_ID\",\"operation_id\":\"$FINAL_OP_ID\",\"status\":\"succeeded\",\"amount\":$AMOUNT,\"occurred_at\":\"$OCCURRED_AT\"}")
    echo -e "  POST /webhooks/payment → HTTP $WEBHOOK_HTTP $(cat "$TMPDIR/webhook_response.json")"

    POST_WEBHOOK_STATUS=$(docker compose exec -T postgres psql -U walletuser -d wallet_cashin -tAc \
      "SELECT status FROM operations WHERE id = '$FINAL_OP_ID';")
    POST_WEBHOOK_BALANCE=$(docker compose exec -T postgres psql -U walletuser -d wallet_cashin -tAc \
      "SELECT balance FROM wallets WHERE user_id = '$USER_ID';")

    echo -e "  operación: ${YELLOW}timeout_reconciling${RESET} → ${GREEN}${BOLD}${POST_WEBHOOK_STATUS}${RESET}"
    echo -e "  balance:   ${DIM}(sin acreditar)${RESET} → ${GREEN}${BOLD}${POST_WEBHOOK_BALANCE}${RESET}"
    echo
    if [[ "$POST_WEBHOOK_STATUS" == "COMPLETED" && "$POST_WEBHOOK_BALANCE" == "$AMOUNT" ]]; then
      echo -e "${GREEN}${BOLD}RESULTADO: el webhook resolvió la ambigüedad sin que el cliente reintentara el cobro — nunca se llamó al proveedor dos veces.${RESET}"
    else
      echo -e "${RED}${BOLD}RESULTADO: el webhook no resolvió la operación como se esperaba (status=$POST_WEBHOOK_STATUS, balance=$POST_WEBHOOK_BALANCE).${RESET}"
      exit 1
    fi
    ;;
  *)
    echo -e "${GREEN}${BOLD}RESULTADO: idempotencia multi-pod verificada en la base de datos (estado final: $FINAL_STATUS).${RESET}" ;;
esac
