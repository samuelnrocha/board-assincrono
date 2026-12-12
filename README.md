# Board Assíncrono — Samuel + Muse + agy

Board compartilhado usando a `@excalidraw/excalidraw` com API HTTP mínima (`GET/HEAD/PUT /api/board`) sobre um único arquivo `board.excalidraw` versionado em git fora do container.

## Arquitetura

- **Frontend:** React + Vite + `@excalidraw/excalidraw` (`langCode="pt-BR"`), salvando automaticamente com debounce de 1,5s apenas quando `elements` ou `files` mudam (pan/zoom e mount não disparam save).
- **Backend:** servidor Node puro (`server.mjs`) com:
  - `GET /healthz`
  - `GET /api/board` e `HEAD /api/board` (`ETag` SHA-256 + `Cache-Control: no-store`)
  - `PUT /api/board` com `If-Match` obrigatório (`428` sem header, `409` se mudou por fora), validação de JSON/schema (`400`), teto de 10 MB (`413`), escrita atômica (`tmp` único + `rename`) e serialização por mutex em memória.
- **Concorrência:** todos os clientes (Samuel, `Muse` e `agy`) escrevem exclusivamente via `PUT /api/board` com `If-Match`. O git em `./data` versiona o histórico por fora.

## Subir localmente / `batcave`

```bash
mkdir -p data && git -C data init
docker compose up -d --build
tailscale serve --bg http://127.0.0.1:8080
```

## Como agentes (`Muse` e `agy`) leem e escrevem

```bash
# 1. Ler cena atual e capturar ETag
ETAG=$(curl -sI http://127.0.0.1:8080/api/board | awk -F': ' 'tolower($1)=="etag"{print $2}' | tr -d '\r')
curl -s http://127.0.0.1:8080/api/board > /tmp/board.json

# 2. Editar /tmp/board.json e enviar com If-Match
curl -i -X PUT http://127.0.0.1:8080/api/board \
  -H "Content-Type: application/json" \
  -H "If-Match: ${ETAG}" \
  --data-binary @/tmp/board.json
```

Se retornar `409`, outro cliente editou nesse intervalo: faça novo `GET` antes de reenviar.

## Testes automatizados

```bash
npm test
```

## Migração para VPS

Mesmo `docker-compose.yml`, mantendo a publicação apenas via `tailscale serve` com a VPS dentro da tailnet (sem porta pública).
