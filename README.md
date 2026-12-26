# HomePulse

A sleek, Nordic-styled dashboard for monitoring a mountain cabin, lakehouse, or remote home — combining Google Nest camera briefs, AI snow-depth analysis, real ultrasonic snowpack sensors, 60-day weather history, playable highway webcams, Caltrans chain controls, and year-round air quality / wildfire alerts.

## Features

- **Sign-In Gate & Example Preview:** Requires Google Sign-In by default to keep private cameras and addresses protected, with a dedicated **Example** tab powered by fictional sample data (`Birchwood Lakehouse`).
- **Daily Camera Brief:** Consolidates multi-camera activity (people, vehicles, wildlife) and Nest live WebRTC streams into a single readable digest with family sharing and automatic invite emails.
- **Snowpack Tracking & 60-Day History:**
  - Hourly AI snow-depth estimates against your custom reference object (deck railing, stake, patio table).
  - Real ultrasonic snow depth gauges & snow pillows (**CA CDEC** & **USDA NRCS SNOTEL**).
  - Interactive 7D / 14D / 30D / 60D snowfall, snowpack, and temperature charts (Open-Meteo Historical Archive).
- **Forecast & Year-Round Hazard Watch:**
  - 36-hour hourly + 7-day forecast + NWS narrative periods and active weather alerts.
  - Real-time **US AQI** gauge (PM2.5, PM10, ozone, UV index) and **NIFC** active wildfire watch within 100 mi.
- **Map, Routes & Playable Highway Webcams:**
  - Google Maps with Light/Dark theme sync, street-level default zoom, **NOAA NEXRAD** / **RainViewer** / **GOES** radar loops, and live traffic.
  - Saved **Default Start From** location with one-click **Usual Drive** route planning.
  - Live **Road Webcams Along the Way** (NY, NYC, MA, MN, IA, CO, MD, WA, CA Caltrans + ALERTCalifornia) with an interactive numbered route map and playback modal supporting **live HLS video**, **13-frame timelapses**, and **auto-refreshing snapshots**.
  - Direct browser-side **Caltrans Chain Controls (`R-1`/`R-2`/`R-3`) & Active Closures** banner and markers, plus toggleable **NIFC fire perimeters** and **NOAA smoke plumes**.

## Local Setup

1. **Install dependencies** (Node 22+ or Bun):
   ```bash
   bun install
   ```
2. **Create local config files** from the templates (both are gitignored):
   ```bash
   cp .env.example .env
   cp firebase-applet-config.example.json firebase-applet-config.json
   ```
3. **Fill in your values:**
   - `firebase-applet-config.json`: Your Firebase Web App config and Firestore database ID.
   - `.env`: Your referrer-restricted Maps Client Key (`VITE_GOOGLE_MAPS_API_KEY`), API-restricted Maps Server Key (`GOOGLE_MAPS_API_KEY`), Gemini API key, Nest Device Access OAuth credentials, and SMTP settings.
4. **Build & run:**
   ```bash
   bun run build
   npm start
   ```

## Security Notes

- Keep `.env`, `firebase-applet-config.json`, and `.firebaserc` out of source control.
- Restrict `VITE_GOOGLE_MAPS_API_KEY` by HTTP referrer (only Maps JavaScript API enabled). Keep `GOOGLE_MAPS_API_KEY` strictly server-side (e.g., Cloud Secret Manager).
- Firestore access is enforced in [`firestore.rules`](firestore.rules) with default-deny catch-all, strict owner-only writes, verified-email family viewer read access, and server-only credential/event collections.

## Deploy (Google Cloud Run)

1. Deploy Firestore security rules:
   ```bash
   gcloud alpha firebase security-rules release "cloud.firestore/lakehouse-brief-db" \
     --source=firestore.rules --project="<YOUR_PROJECT_ID>" --quiet
   ```
2. Build and deploy the container (with `dist/` built ahead of time):
   ```bash
   bun run build
   gcloud builds submit . --region="us-east1" \
     --tag="us-east1-docker.pkg.dev/<YOUR_PROJECT_ID>/cloud-run-source-deploy/homepulse:latest" \
     --project="<YOUR_PROJECT_ID>"
   gcloud run deploy homepulse \
     --image="us-east1-docker.pkg.dev/<YOUR_PROJECT_ID>/cloud-run-source-deploy/homepulse:latest" \
     --region="us-east1" --memory="1Gi" --timeout="180" --allow-unauthenticated
   ```
   Mount secrets (`NEST_CLIENT_SECRET`, `NEST_TOKEN_ENCRYPTION_KEY`, `OAUTH_STATE_SECRET`, `SMTP_PASS`, `GEMINI_API_KEY`, `GOOGLE_MAPS_API_KEY`) from Secret Manager.
