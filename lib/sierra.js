/**
 * Sierra Nevada real-world telemetry:
 *  - Physical ultrasonic snowpack sensors (CA CDEC & USDA NRCS SNOTEL)
 *  - Air Quality Index & pollutants (Open-Meteo Air Quality API)
 *  - Active wildfires, fire perimeters (NIFC/USA_Wildfires_v1), & smoke forecast (NOAA NDGD)
 */

function validateCoords(latRaw, lonRaw) {
  const lat = Number(latRaw);
  const lon = Number(lonRaw);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    throw new Error('Latitude must be a number between -90 and 90.');
  }
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
    throw new Error('Longitude must be a number between -180 and 180.');
  }
  return { lat: Math.round(lat * 10000) / 10000, lon: Math.round(lon * 10000) / 10000 };
}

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

function titleCaseStationName(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

// Expanded verified California CDEC ultrasonic snow depth / snow pillow stations (fallback if staSearch fails)
const CDEC_FALLBACK_STATIONS = [
  { id: 'GNL', name: 'Gianelli Meadow', lat: 38.2043, lon: -119.8932, elevationFt: 8400 },
  { id: 'REL', name: 'Lower Relief Valley', lat: 38.2429, lon: -119.7629, elevationFt: 8100 },
  { id: 'KIB', name: 'Lower Kibbie Ridge', lat: 38.0405, lon: -119.8693, elevationFt: 6700 },
  { id: 'BLS', name: 'Black Springs', lat: 38.3759, lon: -120.1950, elevationFt: 6500 },
  { id: 'BLD', name: 'Bloods Creek', lat: 38.4520, lon: -120.0360, elevationFt: 7200 },
  { id: 'HRS', name: 'Horse Meadow', lat: 38.1583, lon: -119.6625, elevationFt: 8400 },
  { id: 'SLM', name: 'Stanislaus Meadow', lat: 38.5055, lon: -119.9373, elevationFt: 7750 },
  { id: 'DDM', name: 'Deadman Creek', lat: 38.3292, lon: -119.6472, elevationFt: 9250 },
  { id: 'PDS', name: 'Paradise Meadow', lat: 38.0467, lon: -119.6700, elevationFt: 7650 },
  { id: 'RLF', name: 'Relief', lat: 38.2670, lon: -119.7330, elevationFt: 7220 },
  { id: 'CAP', name: 'Caples Lake', lat: 38.7108, lon: -120.0417, elevationFt: 7920 },
  { id: 'TUM', name: 'Tuolumne Meadows', lat: 37.8762, lon: -119.3500, elevationFt: 8500 },
  { id: 'DPO', name: 'Devils Postpile', lat: 37.6294, lon: -119.0847, elevationFt: 7569 },
  { id: 'HNT', name: 'Huntington Lake', lat: 37.2275, lon: -119.2205, elevationFt: 7000 },
];

// 24-hour cache of active CA CDEC daily snow depth stations
let cdecMetaCache = { expiresAt: 0, stations: [] };

async function getCdecStations() {
  if (Date.now() < cdecMetaCache.expiresAt && cdecMetaCache.stations.length >= 20) {
    return cdecMetaCache.stations;
  }
  try {
    const url =
      'https://cdec.water.ca.gov/dynamicapp/staSearch?sta=&sensor_chk=on&sensor=18&collect=NONE+SPECIFIED&dur_chk=on&dur=D&active=Y&lon1=&lon2=&lat1=&lat2=&elev1=-5&elev2=99000&nearby=&basin=NONE+SPECIFIED&hydro=NONE+SPECIFIED&county=NONE+SPECIFIED&agency_num=160&display=sta';
    const res = await fetch(url, {
      headers: { 'User-Agent': 'HomePulse/1.0 (homepulse.cloud.run)', Accept: 'text/html' },
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) throw new Error(`CDEC staSearch HTTP ${res.status}`);
    const html = await res.text();
    const trs = html.match(/<tr[\s\S]*?<\/tr>/gi) || [];
    const parsed = [];
    for (const tr of trs) {
      const tds = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) =>
        m[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, ' ').trim()
      );
      if (tds.length < 7) continue;
      const id = String(tds[0] || '').toUpperCase().trim();
      const name = titleCaseStationName(tds[1]);
      const lon = Number(tds[4]);
      const lat = Number(tds[5]);
      const elevNum = Number(String(tds[6] || '').replace(/,/g, ''));
      if (!/^[A-Z0-9]{2,5}$/.test(id) || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
      parsed.push({
        id,
        name: name || id,
        lat,
        lon,
        elevationFt: Number.isFinite(elevNum) ? Math.round(elevNum) : null,
      });
    }
    if (parsed.length >= 20) {
      cdecMetaCache = { expiresAt: Date.now() + 24 * 3600 * 1000, stations: parsed };
      return parsed;
    }
  } catch (err) {
    console.warn('[sierra] CDEC catalog refresh failed, using fallback:', err?.message || err);
  }
  return CDEC_FALLBACK_STATIONS;
}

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

function cleanDepthSeries(entries) {
  const sorted = (Array.isArray(entries) ? entries : [])
    .filter((e) => e && e.date && Number.isFinite(e.value) && e.value >= 0 && e.value <= 300)
    .sort((a, b) => a.date.localeCompare(b.date));
  const cleaned = [];
  for (const item of sorted) {
    if (cleaned.length > 0) {
      const prev = cleaned[cleaned.length - 1];
      const dtDays = Math.abs(Date.parse(item.date) - Date.parse(prev.date)) / 86400000;
      if (Number.isFinite(dtDays) && dtDays <= 2 && Math.abs(item.value - prev.value) > 60) {
        continue;
      }
    }
    cleaned.push(item);
  }
  return cleaned;
}

function isValidDepthSwePair(depthVal, sweVal) {
  if (!Number.isFinite(depthVal)) return false;
  if (depthVal < 0 || depthVal > 300) return false;
  if (!Number.isFinite(sweVal)) return true;
  if (sweVal === 0 && depthVal > 12) return false;
  if (depthVal > 6 && sweVal >= 0.5) {
    const ratio = depthVal / sweVal;
    if (ratio > 14.0 || ratio < 1.3) return false;
  }
  return true;
}

function isDateFresh(observedDate, maxAgeDays = 3) {
  if (!observedDate) return false;
  const ms = Date.parse(observedDate);
  if (!Number.isFinite(ms)) return false;
  const ageDays = (Date.now() - ms) / 86400000;
  return ageDays <= maxAgeDays + 0.5 && ageDays >= -1.5;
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

function stationSortScore(s, targetElevationFt) {
  const distTerm = s.distanceMiles / 8;
  const elevTerm =
    targetElevationFt !== null && Number.isFinite(targetElevationFt) && Number.isFinite(s.elevationFt)
      ? Math.abs(s.elevationFt - targetElevationFt) / 1000
      : 0;
  return distTerm + elevTerm;
}

async function fetchCdecNear(lat, lon, startStr, endStr, targetElevationFt = null) {
  if (lat < 32.5 || lat > 42.5 || lon < -124.5 || lon > -114.0) {
    return { checked: false, stations: [] };
  }
  const catalog = await getCdecStations();
  const nearby = catalog
    .map((s) => ({
      ...s,
      distanceMiles: roundTo(haversineMiles(lat, lon, s.lat, s.lon), 1),
    }))
    .filter((s) => s.distanceMiles <= 55)
    .sort((a, b) => stationSortScore(a, targetElevationFt) - stationSortScore(b, targetElevationFt))
    .slice(0, 10);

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
    const cleanedDepth = cleanDepthSeries(g.depth);
    g.swe.sort((a, b) => a.date.localeCompare(b.date));
    const latestDepth = cleanedDepth.length > 0 ? cleanedDepth[cleanedDepth.length - 1] : null;
    const latestSwe = g.swe.length > 0 ? g.swe[g.swe.length - 1] : null;
    const validDepth =
      latestDepth && isValidDepthSwePair(latestDepth.value, latestSwe?.value)
        ? latestDepth
        : null;
    if (!validDepth && !latestSwe) continue;
    const observedDate = validDepth?.date || latestSwe?.date || '';
    out.push({
      id: `cdec-${meta.id}`,
      stationCode: meta.id,
      name: meta.name,
      network: 'CA CDEC',
      lat: meta.lat,
      lon: meta.lon,
      elevationFt: meta.elevationFt,
      distanceMiles: meta.distanceMiles,
      snowDepthInches: validDepth ? roundTo(validDepth.value, 1) : null,
      sweInches: latestSwe ? roundTo(latestSwe.value, 1) : null,
      tempF: null,
      change24hInches: validDepth ? deltaFromSeries(cleanedDepth, 1) : null,
      change24hSweInches: latestSwe ? deltaFromSeries(g.swe, 1) : null,
      change7dInches: validDepth ? deltaFromSeries(cleanedDepth, 7) : null,
      observedDate,
      isFresh: isDateFresh(observedDate, 3),
    });
  }
  return { checked: true, stations: out };
}

async function fetchSnotelNear(lat, lon, startStr, endStr, targetElevationFt = null) {
  const all = await getSnotelStations();
  const nearby = all
    .map((s) => ({
      ...s,
      distanceMiles: roundTo(haversineMiles(lat, lon, s.lat, s.lon), 1),
    }))
    .filter((s) => s.distanceMiles <= 65)
    .sort((a, b) => stationSortScore(a, targetElevationFt) - stationSortScore(b, targetElevationFt))
    .slice(0, 6);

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
      if (code === 'SNWD') depthSeries = cleanDepthSeries(vals.filter((v) => v.value >= 0));
      else if (code === 'WTEQ') sweSeries = vals.filter((v) => v.value >= 0);
      else if (code === 'TOBS') tempSeries = vals;
    }
    const latestDepth = depthSeries.length > 0 ? depthSeries[depthSeries.length - 1] : null;
    const latestSwe = sweSeries.length > 0 ? sweSeries[sweSeries.length - 1] : null;
    const latestTemp = tempSeries.length > 0 ? tempSeries[tempSeries.length - 1] : null;
    const validDepth =
      latestDepth && isValidDepthSwePair(latestDepth.value, latestSwe?.value)
        ? latestDepth
        : null;
    if (!validDepth && !latestSwe) continue;
    const observedDate = validDepth?.date || latestSwe?.date || '';
    out.push({
      id: `sntl-${triplet}`,
      stationCode: triplet.split(':')[0] || triplet,
      name: meta.name,
      network: 'USDA SNOTEL',
      lat: meta.lat,
      lon: meta.lon,
      elevationFt: meta.elevationFt,
      distanceMiles: meta.distanceMiles,
      snowDepthInches: validDepth ? roundTo(validDepth.value, 1) : null,
      sweInches: latestSwe ? roundTo(latestSwe.value, 1) : null,
      tempF: latestTemp ? roundTo(latestTemp.value, 1) : null,
      change24hInches: validDepth ? deltaFromSeries(depthSeries, 1) : null,
      change24hSweInches: latestSwe ? deltaFromSeries(sweSeries, 1) : null,
      change7dInches: validDepth ? deltaFromSeries(depthSeries, 7) : null,
      observedDate,
      isFresh: isDateFresh(observedDate, 3),
    });
  }
  return { checked: true, stations: out };
}

function deduplicateStations(rawStations) {
  const deduped = [];
  for (const st of rawStations) {
    const dupIdx = deduped.findIndex((existing) => haversineMiles(existing.lat, existing.lon, st.lat, st.lon) < 0.5);
    if (dupIdx < 0) {
      deduped.push(st);
      continue;
    }
    const existing = deduped[dupIdx];
    const stDate = String(st.observedDate || '');
    const exDate = String(existing.observedDate || '');
    const replace =
      stDate > exDate ||
      (stDate === exDate && existing.snowDepthInches === null && st.snowDepthInches !== null) ||
      (stDate === exDate && st.network === 'USDA SNOTEL' && st.tempF !== null && existing.tempF === null);
    if (replace) {
      deduped[dupIdx] = st;
    }
  }
  return deduped;
}

export function estimateLocalSnowpack(stations, targetElevationFt) {
  const targetElev = Number(targetElevationFt);
  if (!Array.isArray(stations) || !Number.isFinite(targetElev)) return null;

  let candidates = stations.filter(
    (st) =>
      st &&
      st.isFresh &&
      st.snowDepthInches !== null &&
      Number.isFinite(Number(st.snowDepthInches)) &&
      Number.isFinite(Number(st.elevationFt)) &&
      Number.isFinite(Number(st.distanceMiles)) &&
      st.distanceMiles <= 35 &&
      Math.abs(st.elevationFt - targetElev) <= 2500
  );

  if (candidates.length === 0) return null;

  const within22 = candidates.filter((st) => st.distanceMiles <= 22);
  if (within22.length >= 3) {
    candidates = within22;
  }

  const used = [...candidates]
    .sort(
      (a, b) =>
        a.distanceMiles / 7 + Math.abs(a.elevationFt - targetElev) / 900 -
        (b.distanceMiles / 7 + Math.abs(b.elevationFt - targetElev) / 900)
    )
    .slice(0, 6);

  if (used.length === 0) return null;

  const weighted = used.map((st) => ({
    ...st,
    w: 1 / ((st.distanceMiles / 7) ** 2 + (Math.abs(st.elevationFt - targetElev) / 700) ** 2 + 0.25),
  }));
  const sumW = weighted.reduce((acc, s) => acc + s.w, 0);
  if (sumW <= 0) return null;

  const meanE = weighted.reduce((acc, s) => acc + s.w * s.elevationFt, 0) / sumW;
  const meanD = weighted.reduce((acc, s) => acc + s.w * s.snowDepthInches, 0) / sumW;
  const minE = Math.min(...weighted.map((s) => s.elevationFt));
  const maxE = Math.max(...weighted.map((s) => s.elevationFt));

  let slope = 0;
  if (weighted.length >= 2 && maxE - minE >= 500) {
    const num = weighted.reduce((acc, s) => acc + s.w * (s.elevationFt - meanE) * (s.snowDepthInches - meanD), 0);
    const den = weighted.reduce((acc, s) => acc + s.w * (s.elevationFt - meanE) ** 2, 0);
    if (den > 0) {
      slope = Math.max(0, Math.min(0.032, num / den));
    }
  } else if (targetElev < meanE - 300) {
    slope = 0.012;
  }

  const estimatedDepthInches = roundTo(Math.max(0, meanD + slope * (targetElev - meanE)), 1);

  const withDelta = weighted.filter((s) => Number.isFinite(Number(s.change24hInches)));
  let estimated24hSnowInches = 0;
  if (withDelta.length > 0) {
    const deltaSumW = withDelta.reduce((acc, s) => acc + s.w, 0);
    const posWeight = withDelta.reduce((acc, s) => {
      const d = Number(s.change24hInches) || 0;
      const sweD = Number(s.change24hSweInches) || 0;
      return d > 0 || sweD > 0.05 ? acc + s.w : acc;
    }, 0);
    if (deltaSumW > 0 && posWeight / deltaSumW >= 0.35) {
      const weightedPos =
        withDelta.reduce((acc, s) => acc + s.w * Math.max(0, Number(s.change24hInches) || 0), 0) / deltaSumW;
      estimated24hSnowInches = roundTo(Math.max(0, weightedPos), 1);
    }
  }

  return {
    targetElevationFt: Math.round(targetElev),
    estimatedDepthInches,
    estimated24hSnowInches,
    stationCount: used.length,
    minDistanceMiles: roundTo(Math.min(...used.map((s) => s.distanceMiles)), 1),
    closestElevationDiffFt: Math.round(Math.min(...used.map((s) => Math.abs(s.elevationFt - targetElev)))),
    stationsUsed: used.slice(0, 4).map((s) => ({
      name: s.name,
      network: s.network,
      elevationFt: s.elevationFt,
      distanceMiles: s.distanceMiles,
      snowDepthInches: s.snowDepthInches,
      change24hInches: s.change24hInches,
    })),
  };
}

const snowSensorsModuleCache = new Map();
const SNOW_SENSORS_TTL_MS = 30 * 60 * 1000;

export async function fetchSnowSensors(
  latRaw,
  lonRaw,
  { targetElevationFt = null, forceRefresh = false } = {}
) {
  const { lat, lon } = validateCoords(latRaw, lonRaw);
  const cacheKey = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const hit = snowSensorsModuleCache.get(cacheKey);
  const targetElevNum = Number.isFinite(Number(targetElevationFt)) ? Number(targetElevationFt) : null;

  if (!forceRefresh && hit && Date.now() < hit.expiresAt) {
    const sorted = [...hit.allStations].sort((a, b) => a.distanceMiles - b.distanceMiles);
    return {
      latitude: lat,
      longitude: lon,
      stations: sorted.slice(0, 6),
      localEstimate: targetElevNum !== null ? estimateLocalSnowpack(hit.allStations, targetElevNum) : null,
      sourcesChecked: hit.sourcesChecked,
      updatedAt: hit.updatedAt,
    };
  }

  const endObj = new Date();
  const startObj = new Date(endObj.getTime() - 8 * 86400 * 1000);
  const startStr = fmtDateUtc(startObj);
  const endStr = fmtDateUtc(endObj);

  const [cdecRes, snotelRes] = await Promise.allSettled([
    fetchCdecNear(lat, lon, startStr, endStr, targetElevNum),
    fetchSnotelNear(lat, lon, startStr, endStr, targetElevNum),
  ]);

  const rawStations = [];
  const sourcesChecked = [];
  if (cdecRes.status === 'fulfilled') {
    if (cdecRes.value.checked) sourcesChecked.push('CA CDEC');
    rawStations.push(...cdecRes.value.stations);
  } else {
    console.warn('[sierra] CDEC snow sensors failed:', cdecRes.reason?.message || cdecRes.reason);
  }
  if (snotelRes.status === 'fulfilled') {
    if (snotelRes.value.checked) sourcesChecked.push('USDA SNOTEL');
    rawStations.push(...snotelRes.value.stations);
  } else {
    console.warn('[sierra] SNOTEL snow sensors failed:', snotelRes.reason?.message || snotelRes.reason);
  }

  const allStations = deduplicateStations(rawStations)
    .sort((a, b) => a.distanceMiles - b.distanceMiles)
    .slice(0, 12);
  const updatedAt = new Date().toISOString();

  snowSensorsModuleCache.set(cacheKey, {
    expiresAt: Date.now() + SNOW_SENSORS_TTL_MS,
    allStations,
    sourcesChecked,
    updatedAt,
  });
  if (snowSensorsModuleCache.size > 100) {
    const oldestKey = snowSensorsModuleCache.keys().next().value;
    if (oldestKey !== undefined) snowSensorsModuleCache.delete(oldestKey);
  }

  return {
    latitude: lat,
    longitude: lon,
    stations: allStations.slice(0, 6),
    localEstimate: targetElevNum !== null ? estimateLocalSnowpack(allStations, targetElevNum) : null,
    sourcesChecked,
    updatedAt,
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
