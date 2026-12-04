# Projektnamn

## APIer som används

Dessa APIer används i projektet, applikationsanvändaren i WSO2 måste prenumerera på dessa.

| API             | Version |
| --------------- |--------:|
| metaadmin       |     1.0 |
| employee        |     2.0 |
| citizen         |     3.0 |

## Utveckling

### Krav

- Node >= 20 LTS
- Yarn

### Steg för steg

1. Klona ner repot till en mapp och skapa nytt git repo

```
npx tiged --mode=git git@github.com:Sundsvallskommun/web-app-starter.git <web-app-projektnamn>
cd <web-app-projektnamn>
git init
```

2. Installera dependencies för både `backend` och `frontend`

```
cd frontend
yarn install

cd backend
yarn install
```

3. Skapa .env-fil för `frontend`

```
cd frontend
cp .env-example .env
```

Redigera `.env` för behov, för utveckling bör exempelvärdet fungera.

4. Skapa .env-fil för `backend`

```
cd backend
cp .env.example.local .env.development.local
cp .env.example.local .env.test.local
```

redigera `.env.development.local` för behov. URLer, nycklar och cert behöver fyllas i korrekt.

- `CLIENT_KEY` och `CLIENT_SECRET` måste fyllas i för att APIerna ska fungera, du måste ha en applikation från WSO2-portalen
- `SAML_ENTRY_SSO` behöver pekas till en SAML IDP
- `SAML_IDP_PUBLIC_CERT` ska stämma överens med IDPens cert
- `SAML_PRIVATE_KEY` och `SAML_PUBLIC_KEY` behöver bara fyllas i korrekt om man kör mot en riktig IDP

## Liveness-routes

Backend svarar på `GET /health` (utan `BASE_URL_PREFIX`) och frontend på `GET /api/health` med `{ "status": "OK" }` utan att anropa några beroenden. Dessa används som liveness-probes i OpenShift.

`GET /health/up` i backend kontrollerar hela kedjan: Redis (om det är konfigurerat) och API-gatewayen via `GET <API_BASE_URL>/services/Version`. Eftersom adressen bygger på `API_BASE_URL` kontrollerar varje miljö sin egen gateway. `GET /api/health/up` i frontend anropar backendens `/health/up`.

`INTERNAL_API_URL` används bara server-side av `/api/health/up` och bör peka direkt på backend-servicen i namespacet (t.ex. `http://<app>-backend:3000/api`). Om den saknas används `NEXT_PUBLIC_API_URL`. Timeout för anropet styrs med `HEALTH_REQUEST_TIMEOUT_MS` (default 3000).
