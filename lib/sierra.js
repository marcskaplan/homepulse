/**
 * Sierra Nevada real-world telemetry:
 *  - Physical ultrasonic snowpack sensors (CA CDEC & USDA NRCS SNOTEL)
 *  - Air Quality Index & pollutants (Open-Meteo Air Quality API)
 *  - Active wildfires, fire perimeters (NIFC/USA_Wildfires_v1), & smoke forecast (NOAA NDGD)
 */
import { validateCoords } from './weather.js';

function roundTo(num, decimals = 1) {
  const f = 10 ** decimals;
  return Math.round((Number(num) || 0) * f) / f;
}

function haversineMiles(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 3958.7613 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function fmtDateUtc(dateObj) {
  return dateObj.toISOString().slice(0, 10);
}

// Verified California CDEC ultrasonic snow depth / snow pillow stations in the Sierra Nevada
const CDEC_STATIONS = [
  { id: 'GNL', name: 'Gianelli Meadow', lat: 38.2043, lon: -119.8932, elevationFt: 8400 },
  { id: 'BLS', name: 'Black Springs', lat: 38.3759, lon: -120.1950, elevationFt: 6500 },
  { id: 'RLF', name: 'Relief', lat: 38.2670, lon: -119.7330, elevationFt: 7220 },
  { id: 'SLM', name: 'Stanislaus Meadow', lat: 38.5055, lon: -119.9373, elevationFt: 7750 },
  { id: 'CAP', name: 'Caples Lake', lat: 38.7108, lon: -120.0417, elevationFt: 7920 },
  { id: 'TUM', name: 'Tuolumne Meadows', lat: 37.8762, lon: -119.3500, elevationFt: 8500 },
  { id: 'DPO', name: 'Devils Postpile', lat: 37.6294, lon: -119.0847, elevationFt: 7569 },
  { id: 'HNT', name: 'Huntington Lake', lat: 37.2275, lon: -119.2205, elevationFt: 7000 },
];

// 24-hour cache of nationwide active SNOTEL metadata
let snotelMetaCache = { expiresAt: 0, stations: [] };

async function getSnotelStations() {
  if (Date.now() < snotelMetaCache.expiresAt && snotelMetaCache.stations.length > 0) {
    return snotelMetaCache.stations;
  }
  const res = await fetch(
    'https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/stations?stationTriplets=*:*:SNTL&activeOnly=true',
    {
      headers: { 'User-Agent': 'HomePulse/1.0 (homepulse.cloud.run)', Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    }
  );
  if (!res.ok) throw new Error(`NRCS SNOTEL meta HTTP ${res.status}`);
  const rows = await res.json();
  const parsed = (Array.isArray(rows) ? rows : [])
    .filter((s) => Number.isFinite(Number(s?.latitude)) && Number.isFinite(Number(s?.longitude)))
    .map((s) => ({
      triplet: String(s.stationTriplet || ''),
      name: String(s.name || s.stationId || 'SNOTEL Station').trim(),
      lat: Number(s.latitude),
      lon: Number(s.longitude),
      elevationFt: Number.isFinite(Number(s.elevation)) ? Math.round(Number(s.elevation)) : null,
      stateCode: String(s.stateCode || ''),
    }))
    .filter((s) => s.triplet);
  snotelMetaCache = { expiresAt: Date.now() + 24 * 3600 * 1000, stations: parsed };
  return parsed;
}

function deltaFromSeries(entries, daysBack) {
  if (!Array.isArray(entries) || entries.length < 2) return null;
  const latest = entries[entries.length - 1];
  const latestMs = Date.parse(latest.date);
  if (!Number.isFinite(latestMs)) return null;
  const targetMs = latestMs - daysBack * 86400 * 1000;
  let best = null;
  let bestDiff = Infinity;
  for (let i = 0; i < entries.length - 1; i += 1) {
    const ms = Date.parse(entries[i].date);
    if (!Number.isFinite(ms)) continue;
    const diff = Math.abs(ms - targetMs);
    if (diff < bestDiff && diff <= 2 * 86400 * 1000) {
      bestDiff = diff;
      best = entries[i];
    }
  }
  if (!best) return null;
  return roundTo(latest.value - best.value, 1);
}

async function fetchCdecNear(lat, lon, startStr, endStr) {
  const nearby = CDEC_STATIONS.map((s) => ({
    ...s,
    distanceMiles: roundTo(haversineMiles(lat, lon, s.lat, s.lon), 1),
  }))
    .filter((s) => s.distanceMiles <= 55)
    .sort((a, b) => a.distanceMiles - b.distanceMiles);

  if (nearby.length === 0) return { checked: false, stations: [] };

  const ids = nearby.map((s) => s.id).join(',');
  const url = `https://cdec.water.ca.gov/dynamicapp/req/JSONDataServlet?Stations=${encodeURIComponent(
    ids
  )}&SensorNums=18,3&dur_code=D&Start=${startStr}&End=${endStr}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'HomePulse/1.0 (homepulse.cloud.run)', Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`CDEC HTTP ${res.status}`);
  const rows = await res.json();
  if (!Array.isArray(rows)) return { checked: true, stations: [] };

  const grouped = new Map();
  for (const r of rows) {
    const stId = String(r?.stationId || '').toUpperCase();
    const sensorNum = Number(r?.SENSOR_NUM);
    const val = Number(r?.value);
    if (!stId || !Number.isFinite(val) || val <= -999 || val < 0) continue;
    const dateStr = String(r?.date || '').slice(0, 10);
    if (!dateStr) continue;
    if (!grouped.has(stId)) grouped.set(stId, { depth: [], swe: [] });
    const entry = grouped.get(stId);
    if (sensorNum === 18) entry.depth.push({ date: dateStr, value: val });
    else if (sensorNum === 3) entry.swe.push({ date: dateStr, value: val });
  }

  const out = [];
  for (const meta of nearby) {
    const g = grouped.get(meta.id);
    if (!g) continue;
    g.depth.sort((a, b) => a.date.localeCompare(b.date));
    g.swe.sort((a, b) => a.date.localeCompare(b.date));
    const latestDepth = g.depth.length > 0 ? g.depth[g.depth.length - 1] : null;
    const latestSwe = g.swe.length > 0 ? g.swe[g.swe.length - 1] : null;
    if (!latestDepth && !latestSwe) continue;
    out.push({
      id: `cdec-${meta.id}`,
      stationCode: meta.id,
      name: meta.name,
      network: 'CA CDEC',
      lat: meta.lat,
      lon: meta.lon,
      elevationFt: meta.elevationFt,
      distanceMiles: meta.distanceMiles,
      snowDepthInches: latestDepth ? roundTo(latestDepth.value, 1) : null,
      sweInches: latestSwe ? roundTo(latestSwe.value, 1) : null,
      tempF: null,
      change24hInches: deltaFromSeries(g.depth, 1),
      change7dInches: deltaFromSeries(g.depth, 7),
      observedDate: latestDepth?.date || latestSwe?.date || '',
    });
  }
  return { checked: true, stations: out };
}

async function fetchSnotelNear(lat, lon, startStr, endStr) {
  const all = await getSnotelStations();
  const nearby = all
    .map((s) => ({
      ...s,
      distanceMiles: roundTo(haversineMiles(lat, lon, s.lat, s.lon), 1),
    }))
    .filter((s) => s.distanceMiles <= 65)
    .sort((a, b) => a.distanceMiles - b.distanceMiles)
    .slice(0, 4);

  if (nearby.length === 0) return { checked: false, stations: [] };

  const triplets = nearby.map((s) => s.triplet).join(',');
  const url = `https://wcc.sc.egov.usda.gov/awdbRestApi/services/v1/data?stationTriplets=${encodeURIComponent(
    triplets
  )}&elements=SNWD,WTEQ,TOBS&duration=DAILY&beginDate=${startStr}&endDate=${endStr}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'HomePulse/1.0 (homepulse.cloud.run)', Accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`SNOTEL data HTTP ${res.status}`);
  const rows = await res.json();
  if (!Array.isArray(rows)) return { checked: true, stations: [] };

  const metaByTriplet = new Map(nearby.map((s) => [s.triplet, s]));
  const out = [];
  for (const row of rows) {
    const triplet = String(row?.stationTriplet || '');
    const meta = metaByTriplet.get(triplet);
    if (!meta) continue;
    let depthSeries = [];
    let sweSeries = [];
    let tempSeries = [];
    for (const el of row?.data || []) {
      const code = el?.stationElement?.elementCode;
      const vals = (Array.isArray(el?.values) ? el.values : [])
        .filter((v) => v && v.date && Number.isFinite(Number(v.value)))
        .map((v) => ({ date: String(v.date).slice(0, 10), value: Number(v.value) }))
        .sort((a, b) => a.date.localeCompare(b.date));
      if (code === 'SNWD') depthSeries = vals.filter((v) => v.value >= 0);
      else if (code === 'WTEQ') sweSeries = vals.filter((v) => v.value >= 0);
      else if (code === 'TOBS') tempSeries = vals;
    }
    const latestDepth = depthSeries.length > 0 ? depthSeries[depthSeries.length - 1] : null;
    const latestSwe = sweSeries.length > 0 ? sweSeries[sweSeries.length - 1] : null;
    const latestTemp = tempSeries.length > 0 ? tempSeries[tempSeries.length - 1] : null;
    if (!latestDepth && !latestSwe) continue;
    out.push({
      id: `sntl-${triplet}`,
      stationCode: triplet.split(':')[0] || triplet,
      name: meta.name,
      network: 'USDA SNOTEL',
      lat: meta.lat,
      lon: meta.lon,
      elevationFt: meta.elevationFt,
      distanceMiles: meta.distanceMiles,
      snowDepthInches: latestDepth ? roundTo(latestDepth.value, 1) : null,
      sweInches: latestSwe ? roundTo(latestSwe.value, 1) : null,
      tempF: latestTemp ? roundTo(latestTemp.value, 1) : null,
      change24hInches: deltaFromSeries(depthSeries, 1),
      change7dInches: deltaFromSeries(depthSeries, 7),
      observedDate: latestDepth?.date || latestSwe?.date || '',
    });
  }
  return { checked: true, stations: out };
}

export async function fetchSnowSensors(latRaw, lonRaw) {
  const { lat, lon } = validateCoords(latRaw, lonRaw);
  const endObj = new Date();
  const startObj = new Date(endObj.getTime() - 8 * 86400 * 1000);
  const startStr = fmtDateUtc(startObj);
  const endStr = fmtDateUtc(endObj);

  const [cdecRes, snotelRes] = await Promise.allSettled([
    fetchCdecNear(lat, lon, startStr, endStr),
    fetchSnotelNear(lat, lon, startStr, endStr),
  ]);

  const stations = [];
  const sourcesChecked = [];
  if (cdecRes.status === 'fulfilled') {
    if (cdecRes.value.checked) sourcesChecked.push('CA CDEC');
    stations.push(...cdecRes.value.stations);
  } else {
    console.warn('[sierra] CDEC snow sensors failed:', cdecRes.reason?.message || cdecRes.reason);
  }
  if (snotelRes.status === 'fulfilled') {
    if (snotelRes.value.checked) sourcesChecked.push('USDA SNOTEL');
    stations.push(...snotelRes.value.stations);
  } else {
    console.warn('[sierra] SNOTEL snow sensors failed:', snotelRes.reason?.message || snotelRes.reason);
  }

  stations.sort((a, b) => a.distanceMiles - b.distanceMiles);

  return {
    latitude: lat,
    longitude: lon,
    stations: stations.slice(0, 6),
    sourcesChecked,
    updatedAt: new Date().toISOString(),
  };
}

function classifyAqi(aqiRaw) {
  const aqi = Number(aqiRaw);
  if (!Number.isFinite(aqi)) return { category: 'Unknown', level: 'unknown', advice: '' };
  if (aqi <= 50) {
    return { category: 'Good', level: 'good', advice: 'Clean mountain air — ideal for outdoor activity.' };
  }
  if (aqi <= 100) {
    return { category: 'Moderate', level: 'moderate', advice: 'Acceptable air quality for most people.' };
  }
  if (aqi <= 150) {
    return {
      category: 'Unhealthy for Sensitive Groups',
      level: 'sensitive',
      advice: 'Sensitive groups should reduce prolonged outdoor exertion.',
    };
  }
  if (aqi <= 200) {
    return { category: 'Unhealthy', level: 'unhealthy', advice: 'Limit outdoor activity and keep windows closed.' };
  }
  if (aqi <= 300) {
    return { category: 'Very Unhealthy', level: 'very_unhealthy', advice: 'Avoid outdoor exertion; run indoor air filtration.' };
  }
  return { category: 'Hazardous', level: 'hazardous', advice: 'Stay indoors with filtered air.' };
}

export async function fetchAirQuality(latRaw, lonRaw) {
  const { lat, lon } = validateCoords(latRaw, lonRaw);
  const url = new URL('https://air-quality-api.open-meteo.com/v1/air-quality');
  url.searchParams.set('latitude', String(lat));
  url.searchParams.set('longitude', String(lon));
  url.searchParams.set('current', 'us_aqi,pm2_5,pm10,ozone,uv_index,dust');
  url.searchParams.set('hourly', 'us_aqi,pm2_5');
  url.searchParams.set('forecast_days', '2');
  url.searchParams.set('timezone', 'auto');

  const res = await fetch(url.toString(), { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Air Quality API HTTP ${res.status}`);
  const data = await res.json();
  const cur = data?.current || {};
  const usAqi = Number.isFinite(Number(cur.us_aqi)) ? Math.round(Number(cur.us_aqi)) : null;
  const cls = classifyAqi(usAqi);

  const times = Array.isArray(data?.hourly?.time) ? data.hourly.time : [];
  const aqis = Array.isArray(data?.hourly?.us_aqi) ? data.hourly.us_aqi : [];
  const pm25s = Array.isArray(data?.hourly?.pm2_5) ? data.hourly.pm2_5 : [];
  const curPrefix = typeof cur.time === 'string' ? cur.time.slice(0, 13) : '';
  let startIdx = curPrefix ? times.findIndex((t) => String(t).startsWith(curPrefix)) : 0;
  if (startIdx < 0) startIdx = 0;

  const hourly = [];
  let peak24hAqi = usAqi ?? 0;
  for (let i = startIdx; i < Math.min(times.length, startIdx + 24); i += 1) {
    const hAqi = Number.isFinite(Number(aqis[i])) ? Math.round(Number(aqis[i])) : null;
    if (hAqi !== null && hAqi > peak24hAqi) peak24hAqi = hAqi;
    hourly.push({
      time: String(times[i] || ''),
      usAqi: hAqi,
      pm25: Number.isFinite(Number(pm25s[i])) ? roundTo(Number(pm25s[i]), 1) : null,
    });
  }

  return {
    usAqi,
    category: cls.category,
    level: cls.level,
    advice: cls.advice,
    pm25: Number.isFinite(Number(cur.pm2_5)) ? roundTo(Number(cur.pm2_5), 1) : null,
    pm10: Number.isFinite(Number(cur.pm10)) ? roundTo(Number(cur.pm10), 1) : null,
    ozone: Number.isFinite(Number(cur.ozone)) ? Math.round(Number(cur.ozone)) : null,
    uvIndex: Number.isFinite(Number(cur.uv_index)) ? roundTo(Number(cur.uv_index), 1) : null,
    dust: Number.isFinite(Number(cur.dust)) ? roundTo(Number(cur.dust), 1) : null,
    peak24hAqi: hourly.length > 0 || usAqi !== null ? peak24hAqi : null,
    hourly,
    observedAt: String(cur.time || new Date().toISOString()),
    source: 'Open-Meteo Air Quality',
  };
}

function mapFireCategory(code) {
  const c = String(code || '').toUpperCase();
  if (c === 'WF') return 'Wildfire';
  if (c === 'RX') return 'Prescribed Burn';
  if (c === 'CX') return 'Complex';
  return 'Fire Incident';
}

export async function fetchWildfiresAndSmoke(latRaw, lonRaw) {
  const { lat, lon } = validateCoords(latRaw, lonRaw);
  const fireBox = `${(lon - 2.2).toFixed(3)},${(lat - 2.2).toFixed(3)},${(lon + 2.2).toFixed(3)},${(lat + 2.2).toFixed(3)}`;
  const smokeBox = `${(lon - 2.5).toFixed(3)},${(lat - 2.5).toFixed(3)},${(lon + 2.5).toFixed(3)},${(lat + 2.5).toFixed(3)}`;

  const incUrl =
    `https://services9.arcgis.com/RHVPKKiFTONKtxq3/arcgis/rest/services/USA_Wildfires_v1/FeatureServer/0/query` +
    `?geometry=${encodeURIComponent(fireBox)}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects` +
    `&outFields=OBJECTID,IncidentName,IncidentTypeCategory,DailyAcres,CalculatedAcres,PercentContained,FireDiscoveryDateTime,ModifiedOnDateTime,POOState,POOCounty,FireCause` +
    `&outSR=4326&f=json`;

  const perimUrl =
    `https://services9.arcgis.com/RHVPKKiFTONKtxq3/arcgis/rest/services/USA_Wildfires_v1/FeatureServer/1/query` +
    `?geometry=${encodeURIComponent(fireBox)}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects` +
    `&outFields=OBJECTID,IncidentName,GISAcres,Label,DateCurrent,IncidentTypeCategory` +
    `&outSR=4326&maxAllowableOffset=0.002&f=geojson`;

  const smokeUrl =
    `https://services9.arcgis.com/RHVPKKiFTONKtxq3/arcgis/rest/services/NDGD_SmokeForecast_v1/FeatureServer/0/query` +
    `?geometry=${encodeURIComponent(smokeBox)}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects` +
    `&outFields=OBJECTID,referencedate,todate,smoke_classdesc` +
    `&outSR=4326&maxAllowableOffset=0.01&f=geojson`;

  const headers = { 'User-Agent': 'HomePulse/1.0 (homepulse.cloud.run)', Accept: 'application/json' };
  const [incRes, perimRes, smokeRes] = await Promise.allSettled([
    fetch(incUrl, { headers, signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.json() : null)),
    fetch(perimUrl, { headers, signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.json() : null)),
    fetch(smokeUrl, { headers, signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.json() : null)),
  ]);

  const wildfires = [];
  if (incRes.status === 'fulfilled' && Array.isArray(incRes.value?.features)) {
    for (const f of incRes.value.features) {
      const a = f?.attributes || {};
      const g = f?.geometry || {};
      const fLat = Number(g.y);
      const fLon = Number(g.x);
      if (!Number.isFinite(fLat) || !Number.isFinite(fLon)) continue;
      const distanceMiles = roundTo(haversineMiles(lat, lon, fLat, fLon), 1);
      if (distanceMiles > 150) continue;
      const acresRaw = a.CalculatedAcres ?? a.DailyAcres;
      const acres = Number.isFinite(Number(acresRaw)) ? Math.round(Number(acresRaw)) : null;
      const containment = Number.isFinite(Number(a.PercentContained))
        ? Math.round(Number(a.PercentContained))
        : null;
      const categoryCode = String(a.IncidentTypeCategory || '').toUpperCase();
      wildfires.push({
        id: `wf-${a.OBJECTID ?? `${fLat.toFixed(3)},${fLon.toFixed(3)}`}`,
        name: String(a.IncidentName || 'Unnamed Fire').trim().slice(0, 120),
        categoryCode,
        categoryLabel: mapFireCategory(categoryCode),
        acres,
        percentContained: containment,
        county: String(a.POOCounty || '').trim().slice(0, 60),
        state: String(a.POOState || '').replace(/^US-/, '').trim().slice(0, 10),
        cause: String(a.FireCause || '').trim().slice(0, 40),
        lat: fLat,
        lon: fLon,
        distanceMiles,
        discoveredAt: Number.isFinite(Number(a.FireDiscoveryDateTime))
          ? new Date(Number(a.FireDiscoveryDateTime)).toISOString()
          : '',
        updatedAt: Number.isFinite(Number(a.ModifiedOnDateTime))
          ? new Date(Number(a.ModifiedOnDateTime)).toISOString()
          : '',
      });
    }
    wildfires.sort((a, b) => a.distanceMiles - b.distanceMiles);
  } else if (incRes.status === 'rejected') {
    console.warn('[sierra] NIFC wildfires failed:', incRes.reason?.message || incRes.reason);
  }

  let firePerimeters = [];
  if (perimRes.status === 'fulfilled' && Array.isArray(perimRes.value?.features)) {
    firePerimeters = perimRes.value.features
      .filter((f) => f?.geometry && (f.geometry.type === 'Polygon' || f.geometry.type === 'MultiPolygon'))
      .slice(0, 20)
      .map((f) => ({
        id: `perim-${f?.properties?.OBJECTID ?? Math.random()}`,
        name: String(f?.properties?.IncidentName || f?.properties?.Label || 'Fire Perimeter').trim(),
        acres: Number.isFinite(Number(f?.properties?.GISAcres))
          ? Math.round(Number(f.properties.GISAcres))
          : null,
        categoryCode: String(f?.properties?.IncidentTypeCategory || '').toUpperCase(),
        geometry: f.geometry,
      }));
  }

  let smokePlumes = [];
  if (smokeRes.status === 'fulfilled' && Array.isArray(smokeRes.value?.features)) {
    const validFeats = smokeRes.value.features.filter(
      (f) => f?.geometry && (f.geometry.type === 'Polygon' || f.geometry.type === 'MultiPolygon')
    );
    let latestToDate = 0;
    for (const f of validFeats) {
      const td = Number(f?.properties?.todate) || 0;
      if (td > latestToDate) latestToDate = td;
    }
    const filtered = latestToDate
      ? validFeats.filter((f) => Number(f?.properties?.todate) === latestToDate)
      : validFeats;
    smokePlumes = filtered.slice(0, 30).map((f) => ({
      id: `smoke-${f?.properties?.OBJECTID ?? Math.random()}`,
      smokeClass: String(f?.properties?.smoke_classdesc || 'Light').trim(),
      validAt: Number.isFinite(Number(f?.properties?.todate))
        ? new Date(Number(f.properties.todate)).toISOString()
        : '',
      geometry: f.geometry,
    }));
  }

  return {
    wildfires: wildfires.slice(0, 25),
    firePerimeters,
    smokePlumes,
  };
}

export async function fetchLakehouseHazards(latRaw, lonRaw) {
  const { lat, lon } = validateCoords(latRaw, lonRaw);
  const [aqRes, wfRes] = await Promise.allSettled([
    fetchAirQuality(lat, lon),
    fetchWildfiresAndSmoke(lat, lon),
  ]);

  const airQuality = aqRes.status === 'fulfilled' ? aqRes.value : null;
  if (aqRes.status === 'rejected') {
    console.warn('[sierra] Air quality failed:', aqRes.reason?.message || aqRes.reason);
  }
  const fireData =
    wfRes.status === 'fulfilled'
      ? wfRes.value
      : { wildfires: [], firePerimeters: [], smokePlumes: [] };

  return {
    latitude: lat,
    longitude: lon,
    airQuality,
    wildfires: fireData.wildfires,
    firePerimeters: fireData.firePerimeters,
    smokePlumes: fireData.smokePlumes,
    updatedAt: new Date().toISOString(),
  };
}
