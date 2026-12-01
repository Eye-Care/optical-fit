# Optical Fit — Phase 1 Foundation

Version: 0.1.0

## Included
- Responsive application shell and dashboard
- English and Arabic interface switching (including RTL)
- Light and dark themes
- IndexedDB database initialization and preference persistence
- PWA manifest and service-worker app-shell caching
- Modular vanilla JavaScript foundation

## Run locally
Service workers and PWA installation require a secure context. For local testing, use `localhost`.

With Python installed:
```bash
python3 -m http.server 8080
```
Then open:
`http://localhost:8080`

Alternatively, use any local static web server. Open `index.html` directly for a basic visual preview, but IndexedDB and service-worker/PWA behavior should be tested through localhost.

## Offline behavior
Open the application once while online or through localhost, allow the service worker to install, then reload. The cached application shell should be available offline. The app itself does not require an external API.

## Data
The IndexedDB database is named `optical-fit-db`. Phase 1 creates these stores:
`frames`, `customers`, `prescriptions`, `materials`, `lens_products`, `laboratories`, `assessments`, `settings`, `backups`.

## Important
This is the Phase 1 foundation, not a finished optical calculator. No clinical or manufacturing suitability decisions are implemented yet. Later phases must implement and validate calculations against appropriate optical references, lens manufacturer data and laboratory requirements.
