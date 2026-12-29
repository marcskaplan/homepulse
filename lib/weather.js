/**
 * Live, forecast & historical snowfall/temperature lookup and town/city search via
 * Open-Meteo (best_match + ECMWF IFS), NWS official forecastGridData, and physical
 * snow sensors (CA CDEC & USDA SNOTEL).
 */
import { estimateLocalSnowpack, fetchSnowSensors } from './sierra.js';

export function validateCoords(latRaw, lonRaw) {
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

function roundTo(num, decimals = 2) {
  const f = 10 ** decimals;
  return Math.round((Number(num) || 0) * f) / f;
}

export function slrForTempF(tempF) {
  const t = Number(tempF);
  if (!Number.isFinite(t)) return 10;
  if (t >= 36) return 0;
  if (t >= 33) return 4 + ((36 - t) / 3) * 3;
  if (t >= 30) return 7 + ((33 - t) / 3) * 2.5;
  if (t >= 24) return 9.5 + ((30 - t) / 6) * 3.0;
  if (t >= 15) return 12.5 + ((24 - t) / 9) * 3.0;
  return Math.min(18, 15.5 + ((15 - t) / 10) * 2.5);
}

export function calibrateOpenMeteoSnowfall(rawSnowIn, tempF) {
  const raw = Math.max(0, Number(rawSnowIn) || 0);
  if (raw <= 0) return 0;
  const slr = slrForTempF(tempF);
  if (slr <= 0) return 0;
  return (raw / 7) * slr;
}

export function blendModelSnowDepth(depthBestIn, depthEcmwfIn) {
  const best = Math.max(0, Number(depthBestIn) || 0);
  const ecmwf = Math.max(0, Number(depthEcmwfIn) || 0);
  if (ecmwf > 0 && (best === 0 || best < ecmwf * 0.55)) {
    return ecmwf;
  }
  if (ecmwf > 0 && best > 0) {
    return ecmwf * 0.65 + best * 0.35;
  }
  return Math.max(ecmwf, best);
}

export function fuseSnowDepth(modelDepthIn, sensorEst, tempF) {
  const modelDepth = Math.max(0, Number(modelDepthIn) || 0);
  if (!sensorEst || sensorEst.estimatedDepthInches === null || !Number.isFinite(Number(sensorEst.estimatedDepthInches))) {
    return {
      depthInches: roundTo(modelDepth, 1),
      source: 'ECMWF + GFS Ensemble',
    };
  }
  const t = Number(tempF);
  if (modelDepth === 0 && Number.isFinite(t) && t >= 40 && sensorEst.closestElevationDiffFt > 1000) {
    return {
      depthInches: 0,
      source: 'Model (below snow line)',
    };
  }
  const sensorWeight =
    sensorEst.minDistanceMiles <= 18 && sensorEst.closestElevationDiffFt <= 900 ? 0.85 : 0.75;
  return {
    depthInches: roundTo(
      Math.max(0, Number(sensorEst.estimatedDepthInches) * sensorWeight + modelDepth * (1 - sensorWeight)),
      1
    ),
    source: `${sensorEst.stationCount} Nearby Snow Sensors + ECMWF`,
  };
}

function getHourlySeriesField(hourlyObj, baseName, suffix) {
  if (!hourlyObj) return [];
  const suffixed = hourlyObj[`${baseName}_${suffix}`];
  if (Array.isArray(suffixed)) return suffixed;
  const plain = hourlyObj[baseName];
  return Array.isArray(plain) ? plain : [];
}

function getDepthMultiplier(hourlyUnitsObj, suffix) {
  const unit = hourlyUnitsObj?.[`snow_depth_${suffix}`] ?? hourlyUnitsObj?.snow_depth;
  return unit === 'ft' ? 12 : 39.3701;
}

function localIsoHourToUtcMs(localIso, utcOffsetSeconds = 0) {
  const s = String(localIso || '').trim();
  if (!s) return NaN;
  const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)
    ? `${s.slice(0, 16)}:00Z`
    : /^\d{4}-\d{2}-\d{2}$/.test(s)
      ? `${s}T00:00:00Z`
      : '';
  if (!normalized) return NaN;
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) return NaN;
  return ms - (Number(utcOffsetSeconds) || 0) * 1000;
}

function parseIsoDurationHours(dur) {
  const m = String(dur || '').match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/i);
  if (!m) return 0;
  const days = Number(m[1] || 0);
  const hours = Number(m[2] || 0);
  const mins = Number(m[3] || 0);
  return days * 24 + hours + mins / 60;
}

function parseIsoInterval(validTime) {
  const parts = String(validTime || '').split('/');
  if (parts.length !== 2) return null;
  const startMs = Date.parse(parts[0]);
  const hours = parseIsoDurationHours(parts[1]);
  if (!Number.isFinite(startMs) || !Number.isFinite(hours) || hours <= 0) return null;
  return {
    startMs,
    endMs: startMs + hours * 3600 * 1000,
    hours,
  };
}

function convertGridSnowToInches(value, uom) {
  const v = Number(value);
  if (!Number.isFinite(v) || v <= 0) return 0;
  const u = String(uom || '').toLowerCase();
  if (u.includes('mm')) return v / 25.4;
  if (u.includes('cm')) return v / 2.54;
  if (u.includes('m') && !u.includes('mm') && !u.includes('cm')) return v * 39.3701;
  if (u.includes('in')) return v;
  return v / 25.4;
}

export async function searchLocations(rawQuery) {
  const query = String(rawQuery || '').trim();
  if (query.length < 2) {
    return [];
  }
  const url = new URL('https://geocoding-api.open-meteo.com/v1/search');
  url.searchParams.set('name', query.slice(0, 100));
  url.searchParams.set('count', '5');
  url.searchParams.set('language', 'en');
  url.searchParams.set('format', 'json');

  const res = await fetch(url.toString(), { signal: AbortSignal.timeout(8000) });
  if (!res.ok) {
    throw new Error(`Geocoding API responded with HTTP ${res.status}`);
  }
  const data = await res.json();
  const results = Array.isArray(data.results) ? data.results : [];
  return results.map((r) => {
    const parts = [r.name, r.admin1, r.country_code || r.country].filter(Boolean);
    return {
      name: String(r.name || ''),
      admin1: String(r.admin1 || ''),
      country: String(r.country_code || r.country || ''),
      latitude: roundTo(r.latitude, 4),
      longitude: roundTo(r.longitude, 4),
      timezone: String(r.timezone || 'America/New_York'),
      label: parts.join(', '),
    };
  });
}

const currentWeatherCache = new Map();
const WEATHER_FRESH_TTL_MS = 10 * 60 * 1000;
const WEATHER_STALE_TTL_MS = 6 * 60 * 60 * 1000;

export async function fetchLakehouseWeather(latRaw, lonRaw, { forceRefresh = false } = {}) {
  const { lat, lon } = validateCoords(latRaw, lonRaw);
  const cacheKey = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const cached = currentWeatherCache.get(cacheKey);
  const now = Date.now();
  if (!forceRefresh && cached && now - cached.cachedAt < WEATHER_FRESH_TTL_MS) {
    return cached.payload;
  }

  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.searchParams.set('latitude', String(lat));
  url.searchParams.set('longitude', String(lon));
  url.searchParams.set('models', 'best_match,ecmwf_ifs025');
  url.searchParams.set('current', 'temperature_2m,precipitation,snowfall,weather_code,wind_speed_10m');
  url.searchParams.set('hourly', 'snowfall,snow_depth,temperature_2m');
  url.searchParams.set('past_days', '2');
  url.searchParams.set('forecast_days', '1');
  url.searchParams.set('temperature_unit', 'fahrenheit');
  url.searchParams.set('precipitation_unit', 'inch');
  url.searchParams.set('wind_speed_unit', 'mph');
  url.searchParams.set('timezone', 'auto');

  let data;
  let sensors = null;
  try {
    const [omRes, sensorRes] = await Promise.all([
      fetch(url.toString(), { signal: AbortSignal.timeout(10000) }),
      fetchSnowSensors(lat, lon, { forceRefresh }).catch((err) => {
        console.warn(`Snow sensor lookup failed for ${cacheKey}:`, err?.message || err);
        return null;
      }),
    ]);
    if (!omRes.ok) {
      throw new Error(`Weather API responded with HTTP ${omRes.status}`);
    }
    data = await omRes.json();
    sensors = sensorRes;
  } catch (err) {
    if (cached && Date.now() - cached.cachedAt < WEATHER_STALE_TTL_MS) {
      console.warn(`Open-Meteo weather fetch failed for ${cacheKey}; serving stale cached weather:`, err?.message || err);
      return cached.payload;
    }
    throw err;
  }

  const elevationFt = Number.isFinite(Number(data?.elevation))
    ? Math.round(Number(data.elevation) * 3.28084)
    : null;
  const sensorEst =
    elevationFt !== null && Array.isArray(sensors?.stations)
      ? estimateLocalSnowpack(sensors.stations, elevationFt)
      : null;

  const hourlyTimes = Array.isArray(data.hourly?.time) ? data.hourly.time : [];
  const hourlySnowBest = getHourlySeriesField(data.hourly, 'snowfall', 'best_match');
  const hourlyDepthBest = getHourlySeriesField(data.hourly, 'snow_depth', 'best_match');
  const hourlyDepthEcmwf = getHourlySeriesField(data.hourly, 'snow_depth', 'ecmwf_ifs025');
  const hourlyTempBest = getHourlySeriesField(data.hourly, 'temperature_2m', 'best_match');
  const depthMultBest = getDepthMultiplier(data.hourly_units, 'best_match');
  const depthMultEcmwf = getDepthMultiplier(data.hourly_units, 'ecmwf_ifs025');

  const nowIsoPrefix = typeof data.current?.time === 'string' ? data.current.time.slice(0, 13) : '';
  let nowIdx = hourlyTimes.findIndex((t) => String(t).startsWith(nowIsoPrefix));
  if (nowIdx < 0) nowIdx = Math.max(0, hourlyTimes.length - 1);

  const currentTempF = roundTo(data.current?.temperature_2m ?? 32, 1);
  const currentWindMph = roundTo(data.current?.wind_speed_10m ?? 0, 1);
  const weatherCode = Number(data.current?.weather_code ?? 0);

  const latestBestDepthIn = (Number(hourlyDepthBest[nowIdx]) || 0) * depthMultBest;
  const latestEcmwfDepthIn = (Number(hourlyDepthEcmwf[nowIdx]) || 0) * depthMultEcmwf;
  const currentModelDepth = blendModelSnowDepth(latestBestDepthIn, latestEcmwfDepthIn);
  const { depthInches: snowDepthInches, source: snowDepthSource } = fuseSnowDepth(
    currentModelDepth,
    sensorEst,
    currentTempF
  );

  const seriesStartIdx = Math.max(0, nowIdx - 47);
  const hourlySeries = [];
  for (let i = seriesStartIdx; i <= nowIdx; i += 1) {
    const temp = roundTo(Number(hourlyTempBest[i] ?? data.current?.temperature_2m ?? 32), 1);
    const calSnow = calibrateOpenMeteoSnowfall(hourlySnowBest[i], temp);
    const hourBestDepth = (Number(hourlyDepthBest[i]) || 0) * depthMultBest;
    const hourEcmwfDepth = (Number(hourlyDepthEcmwf[i]) || 0) * depthMultEcmwf;
    const hourModelDepth = blendModelSnowDepth(hourBestDepth, hourEcmwfDepth);
    const calibratedDepth =
      currentModelDepth > 0.5
        ? Math.max(0, hourModelDepth * (snowDepthInches / currentModelDepth))
        : Math.max(0, hourModelDepth + (snowDepthInches - currentModelDepth));
    hourlySeries.push({
      time: String(hourlyTimes[i] || ''),
      snowfallInches: roundTo(Math.max(0, calSnow), 2),
      snowDepthInches: roundTo(calibratedDepth, 1),
      temperatureF: temp,
    });
  }

  const last24Slice = hourlySeries.slice(-24);
  const modelCal24h = last24Slice.reduce((acc, h) => acc + (Number(h.snowfallInches) || 0), 0);

  let snowfall24hInches = roundTo(Math.max(0, modelCal24h), 1);
  if (
    sensorEst &&
    Number(sensorEst.estimated24hSnowInches) > 0 &&
    (modelCal24h > 0.05 || Number(sensorEst.estimated24hSnowInches) >= 1.0)
  ) {
    const s24 = Number(sensorEst.estimated24hSnowInches);
    snowfall24hInches = modelCal24h > 0.05 ? roundTo(s24 * 0.6 + modelCal24h * 0.4, 1) : roundTo(s24, 1);
    if (modelCal24h > 0.05) {
      const ratio = snowfall24hInches / modelCal24h;
      const start24 = Math.max(0, hourlySeries.length - 24);
      for (let i = start24; i < hourlySeries.length; i += 1) {
        hourlySeries[i].snowfallInches = roundTo(Math.max(0, hourlySeries[i].snowfallInches * ratio), 2);
      }
    }
  }

  const snowfall1hInches =
    hourlySeries.length > 0
      ? roundTo(Math.max(0, hourlySeries[hourlySeries.length - 1].snowfallInches), 2)
      : roundTo(calibrateOpenMeteoSnowfall(data.current?.snowfall ?? 0, currentTempF), 2);

  const payload = {
    latitude: lat,
    longitude: lon,
    elevationFt,
    timezone: data.timezone || 'UTC',
    observedAt: data.current?.time || new Date().toISOString(),
    temperatureF: currentTempF,
    windSpeedMph: currentWindMph,
    weatherCode,
    conditionLabel: describeWeatherCode(weatherCode),
    snowfall1hInches,
    snowfall24hInches,
    snowDepthInches,
    modelDepthInches: roundTo(currentModelDepth, 1),
    snowSource: snowDepthSource,
    sensorEstimate: sensorEst,
    hourlySeries,
    source: sensorEst ? 'CDEC/SNOTEL Sensors + ECMWF/GFS' : 'ECMWF + GFS Ensemble',
  };

  currentWeatherCache.set(cacheKey, { cachedAt: Date.now(), payload });
  if (currentWeatherCache.size > 100) {
    const oldestKey = currentWeatherCache.keys().next().value;
    if (oldestKey !== undefined) currentWeatherCache.delete(oldestKey);
  }
  return payload;
}

const COMPASS_DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

export function degreesToCompass(deg) {
  const n = Number(deg);
  if (!Number.isFinite(n)) return '';
  const idx = Math.round((((n % 360) + 360) % 360) / 45) % 8;
  return COMPASS_DIRS[idx];
}

const NWS_HEADERS = {
  'User-Agent': 'HomePulse/1.0 (homepulse.cloud.run)',
  Accept: 'application/geo+json',
};

function isValidNwsUrl(rawUrl) {
  if (!rawUrl) return '';
  try {
    const parsed = new URL(String(rawUrl));
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'api.weather.gov') {
      return '';
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

async function fetchNwsForecast(lat, lon) {
  const pointsRes = await fetch(`https://api.weather.gov/points/${lat},${lon}`, {
    headers: NWS_HEADERS,
    redirect: 'error',
    signal: AbortSignal.timeout(7000),
  });
  if (!pointsRes.ok) {
    return { locationLabel: '', nws: null, grid: null };
  }
  const pointsData = await pointsRes.json();
  const rel = pointsData?.properties?.relativeLocation?.properties;
  const locationLabel = [rel?.city, rel?.state].filter(Boolean).join(', ');
  const forecastUrl = isValidNwsUrl(pointsData?.properties?.forecast);
  const gridUrl = isValidNwsUrl(pointsData?.properties?.forecastGridData);
  if (!forecastUrl && !gridUrl) {
    return { locationLabel, nws: null, grid: null };
  }

  const [fcSettled, gridSettled] = await Promise.allSettled([
    forecastUrl
      ? fetch(forecastUrl, { headers: NWS_HEADERS, redirect: 'error', signal: AbortSignal.timeout(7000) }).then((r) =>
          r.ok ? r.json() : null
        )
      : Promise.resolve(null),
    gridUrl
      ? fetch(gridUrl, { headers: NWS_HEADERS, redirect: 'error', signal: AbortSignal.timeout(8000) }).then((r) =>
          r.ok ? r.json() : null
        )
      : Promise.resolve(null),
  ]);

  let nws = null;
  if (fcSettled.status === 'fulfilled' && fcSettled.value) {
    const fcData = fcSettled.value;
    const periods = (Array.isArray(fcData?.properties?.periods) ? fcData.properties.periods : [])
      .slice(0, 14)
      .map((p) => ({
        number: Number(p?.number ?? 0),
        name: String(p?.name || '').slice(0, 60),
        isDaytime: Boolean(p?.isDaytime),
        temperature: Number.isFinite(Number(p?.temperature)) ? Number(p.temperature) : null,
        temperatureUnit: String(p?.temperatureUnit || 'F').slice(0, 4),
        windSpeed: String(p?.windSpeed || '').slice(0, 40),
        windDirection: String(p?.windDirection || '').slice(0, 16),
        precipChance: Number.isFinite(Number(p?.probabilityOfPrecipitation?.value))
          ? Number(p.probabilityOfPrecipitation.value)
          : null,
        shortForecast: String(p?.shortForecast || '').slice(0, 120),
        detailedForecast: String(p?.detailedForecast || '').slice(0, 1200),
      }));
    nws = {
      updatedAt: String(fcData?.properties?.updated || fcData?.properties?.updateTime || ''),
      periods,
    };
  }

  let grid = null;
  if (gridSettled.status === 'fulfilled' && gridSettled.value) {
    const gp = gridSettled.value?.properties || {};
    const gridElevM = Number(gp?.elevation?.value);
    const gridElevFt = Number.isFinite(gridElevM) ? Math.round(gridElevM * 3.28084) : null;
    const snowUom = gp?.snowfallAmount?.uom;
    const rawSnowVals = Array.isArray(gp?.snowfallAmount?.values) ? gp.snowfallAmount.values : [];
    const snowIntervals = rawSnowVals
      .map((item) => {
        const iv = parseIsoInterval(item?.validTime);
        if (!iv) return null;
        return {
          ...iv,
          inches: convertGridSnowToInches(item?.value, snowUom),
        };
      })
      .filter(Boolean);

    const snowLevelUom = String(gp?.snowLevel?.uom || '').toLowerCase();
    const rawLevelVals = Array.isArray(gp?.snowLevel?.values) ? gp.snowLevel.values : [];
    const snowLevelIntervals = rawLevelVals
      .map((item) => {
        const iv = parseIsoInterval(item?.validTime);
        const v = Number(item?.value);
        if (!iv || !Number.isFinite(v) || v < 0) return null;
        const feet = snowLevelUom.includes('ft') ? Math.round(v) : Math.round(v * 3.28084);
        return {
          startMs: iv.startMs,
          endMs: iv.endMs,
          feet,
        };
      })
      .filter(Boolean);

    grid = {
      elevationFt: gridElevFt,
      snowIntervals,
      snowLevelIntervals,
    };
  }

  return { locationLabel, nws, grid };
}

async function fetchNwsAlerts(lat, lon) {
  const resp = await fetch(`https://api.weather.gov/alerts/active?point=${lat},${lon}`, {
    headers: NWS_HEADERS,
    redirect: 'error',
    signal: AbortSignal.timeout(7000),
  });
  if (!resp.ok) return [];
  const data = await resp.json();
  const features = Array.isArray(data?.features) ? data.features : [];
  return features.slice(0, 10).map((f) => {
    const p = f?.properties || {};
    return {
      id: String(f?.id || p?.id || '').slice(0, 160),
      event: String(p?.event || 'Weather Alert').slice(0, 120),
      severity: String(p?.severity || 'Unknown').slice(0, 40),
      headline: String(p?.headline || p?.event || '').slice(0, 280),
      description: String(p?.description || '').slice(0, 1200),
      instruction: String(p?.instruction || '').slice(0, 600),
      onset: String(p?.onset || '').slice(0, 40),
      ends: String(p?.ends || p?.expires || '').slice(0, 40),
    };
  });
}

export async function fetchLakehouseForecast(latRaw, lonRaw, { forceRefresh = false } = {}) {
  const { lat, lon } = validateCoords(latRaw, lonRaw);

  const omUrl = new URL('https://api.open-meteo.com/v1/forecast');
  omUrl.searchParams.set('latitude', String(lat));
  omUrl.searchParams.set('longitude', String(lon));
  omUrl.searchParams.set('models', 'best_match,ecmwf_ifs025');
  omUrl.searchParams.set(
    'current',
    'temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,snowfall,weather_code,wind_speed_10m,wind_gusts_10m,wind_direction_10m'
  );
  omUrl.searchParams.set(
    'hourly',
    'temperature_2m,apparent_temperature,precipitation_probability,precipitation,snowfall,snow_depth,weather_code,wind_speed_10m'
  );
  omUrl.searchParams.set(
    'daily',
    'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,snowfall_sum,precipitation_probability_max,wind_speed_10m_max,wind_gusts_10m_max,sunrise,sunset'
  );
  omUrl.searchParams.set('forecast_days', '7');
  omUrl.searchParams.set('temperature_unit', 'fahrenheit');
  omUrl.searchParams.set('precipitation_unit', 'inch');
  omUrl.searchParams.set('wind_speed_unit', 'mph');
  omUrl.searchParams.set('timezone', 'auto');

  const [omSettled, nwsSettled, alertsSettled, sensorsSettled] = await Promise.allSettled([
    fetch(omUrl.toString(), { signal: AbortSignal.timeout(10000) }).then(async (res) => {
      if (!res.ok) throw new Error(`Open-Meteo responded with HTTP ${res.status}`);
      return res.json();
    }),
    fetchNwsForecast(lat, lon),
    fetchNwsAlerts(lat, lon),
    fetchSnowSensors(lat, lon, { forceRefresh }),
  ]);

  if (omSettled.status !== 'fulfilled') {
    throw omSettled.reason || new Error('Weather forecast unavailable.');
  }
  const data = omSettled.value;
  const nwsResult =
    nwsSettled.status === 'fulfilled'
      ? nwsSettled.value
      : { locationLabel: '', nws: null, grid: null };
  const alerts = alertsSettled.status === 'fulfilled' ? alertsSettled.value : [];
  const sensors = sensorsSettled.status === 'fulfilled' ? sensorsSettled.value : null;

  const elevationFt = Number.isFinite(Number(data?.elevation))
    ? Math.round(Number(data.elevation) * 3.28084)
    : nwsResult.grid?.elevationFt ?? null;
  const sensorEst =
    elevationFt !== null && Array.isArray(sensors?.stations)
      ? estimateLocalSnowpack(sensors.stations, elevationFt)
      : null;

  const utcOffsetSeconds = Number(data?.utc_offset_seconds) || 0;
  const hourlyTimes = Array.isArray(data.hourly?.time) ? data.hourly.time : [];
  const hourlyTemp = getHourlySeriesField(data.hourly, 'temperature_2m', 'best_match');
  const hourlyFeels = getHourlySeriesField(data.hourly, 'apparent_temperature', 'best_match');
  const hourlyProb = getHourlySeriesField(data.hourly, 'precipitation_probability', 'best_match');
  const hourlyPrecip = getHourlySeriesField(data.hourly, 'precipitation', 'best_match');
  const hourlySnowBest = getHourlySeriesField(data.hourly, 'snowfall', 'best_match');
  const hourlyDepthBest = getHourlySeriesField(data.hourly, 'snow_depth', 'best_match');
  const hourlyDepthEcmwf = getHourlySeriesField(data.hourly, 'snow_depth', 'ecmwf_ifs025');
  const hourlyCode = getHourlySeriesField(data.hourly, 'weather_code', 'best_match');
  const hourlyWind = getHourlySeriesField(data.hourly, 'wind_speed_10m', 'best_match');
  const depthMultBest = getDepthMultiplier(data.hourly_units, 'best_match');
  const depthMultEcmwf = getDepthMultiplier(data.hourly_units, 'ecmwf_ifs025');

  const nowIsoPrefix = typeof data.current?.time === 'string' ? data.current.time.slice(0, 13) : '';
  let nowIdx = hourlyTimes.findIndex((t) => String(t).startsWith(nowIsoPrefix));
  if (nowIdx < 0) nowIdx = 0;

  const curTempF = roundTo(data.current?.temperature_2m ?? 32, 0);
  const latestBestDepthIn = (Number(hourlyDepthBest[nowIdx]) || 0) * depthMultBest;
  const latestEcmwfDepthIn = (Number(hourlyDepthEcmwf[nowIdx]) || 0) * depthMultEcmwf;
  const currentModelDepth = blendModelSnowDepth(latestBestDepthIn, latestEcmwfDepthIn);
  const { depthInches: currentSnowDepthInches, source: snowDepthSource } = fuseSnowDepth(
    currentModelDepth,
    sensorEst,
    curTempF
  );

  // Build SLR-calibrated hourly snowfall across the full 7-day forecast for fallback daily aggregation
  const calDailyFromOm = new Map();
  for (let i = 0; i < hourlyTimes.length; i += 1) {
    const tStr = String(hourlyTimes[i] || '');
    const dKey = tStr.slice(0, 10);
    if (!dKey) continue;
    const hTemp = Number(hourlyTemp[i] ?? curTempF);
    const cal = calibrateOpenMeteoSnowfall(hourlySnowBest[i], hTemp);
    calDailyFromOm.set(dKey, (calDailyFromOm.get(dKey) || 0) + cal);
  }

  const hourly = [];
  const hourlyUtcStarts = [];
  const endIdx = Math.min(hourlyTimes.length, nowIdx + 36);
  for (let i = nowIdx; i < endIdx; i += 1) {
    const code = Number(hourlyCode[i] ?? 0);
    const hTemp = roundTo(hourlyTemp[i] ?? data.current?.temperature_2m ?? 32, 1);
    const hBestDepth = (Number(hourlyDepthBest[i]) || 0) * depthMultBest;
    const hEcmwfDepth = (Number(hourlyDepthEcmwf[i]) || 0) * depthMultEcmwf;
    const hModelDepth = blendModelSnowDepth(hBestDepth, hEcmwfDepth);
    const anchoredDepth =
      currentModelDepth > 0.5
        ? Math.max(0, hModelDepth * (currentSnowDepthInches / currentModelDepth))
        : Math.max(0, hModelDepth + (currentSnowDepthInches - currentModelDepth));
    const hStartMs = localIsoHourToUtcMs(hourlyTimes[i], utcOffsetSeconds);
    hourlyUtcStarts.push(hStartMs);
    hourly.push({
      time: String(hourlyTimes[i] || ''),
      temperatureF: hTemp,
      feelsLikeF: roundTo(hourlyFeels[i] ?? hourlyTemp[i] ?? data.current?.apparent_temperature ?? 32, 1),
      precipProb: Math.max(0, Math.min(100, Math.round(Number(hourlyProb[i]) || 0))),
      precipInches: roundTo(Math.max(0, Number(hourlyPrecip[i]) || 0), 2),
      snowfallInches: roundTo(Math.max(0, calibrateOpenMeteoSnowfall(hourlySnowBest[i], hTemp)), 2),
      snowDepthInches: roundTo(anchoredDepth, 1),
      snowLevelFt: null,
      weatherCode: code,
      conditionLabel: describeWeatherCode(code),
      windSpeedMph: roundTo(Math.max(0, Number(hourlyWind[i]) || 0), 1),
    });
  }

  // Apply official NWS forecastGridData snowfallAmount & snowLevel when available
  const nwsSnowIntervals = nwsResult.grid?.snowIntervals || [];
  const nwsSnowLevelIntervals = nwsResult.grid?.snowLevelIntervals || [];
  const hasNwsSnowGrid = nwsSnowIntervals.length > 0;
  let snowSource = 'SLR-Calibrated Multi-Model';

  if (hasNwsSnowGrid) {
    snowSource = 'NWS Official Grid';
    const nwsHourlyTotals = new Array(hourly.length).fill(0);
    const nwsCovered = new Array(hourly.length).fill(false);
    for (const iv of nwsSnowIntervals) {
      const idxs = [];
      for (let i = 0; i < hourly.length; i += 1) {
        const hStart = hourlyUtcStarts[i];
        if (!Number.isFinite(hStart)) continue;
        const hEnd = hStart + 3600 * 1000;
        if (hEnd > iv.startMs && hStart < iv.endMs) {
          idxs.push(i);
          nwsCovered[i] = true;
        }
      }
      if (idxs.length === 0 || iv.inches <= 0) continue;
      // Weight NWS multi-hour snowfall totals by Open-Meteo hourly snow/precip shape
      const weights = idxs.map((idx) => {
        const omSnow = Number(hourly[idx].snowfallInches) || 0;
        const omPrecip = Number(hourly[idx].precipInches) || 0;
        return omSnow > 0 ? omSnow : omPrecip;
      });
      const weightSum = weights.reduce((acc, w) => acc + w, 0);
      for (let k = 0; k < idxs.length; k += 1) {
        const share = weightSum > 0 ? weights[k] / weightSum : 1 / idxs.length;
        nwsHourlyTotals[idxs[k]] += iv.inches * share;
      }
    }
    for (let i = 0; i < hourly.length; i += 1) {
      if (nwsCovered[i]) {
        hourly[i].snowfallInches = roundTo(Math.max(0, nwsHourlyTotals[i]), 2);
      }
    }
  }

  let currentSnowLevelFt = null;
  if (nwsSnowLevelIntervals.length > 0) {
    const nowUtcMs = localIsoHourToUtcMs(data.current?.time, utcOffsetSeconds);
    const refMs = Number.isFinite(nowUtcMs) ? nowUtcMs : Date.now();
    const active = nwsSnowLevelIntervals.find((iv) => refMs >= iv.startMs && refMs < iv.endMs);
    const upcoming = nwsSnowLevelIntervals.find((iv) => iv.startMs >= refMs);
    currentSnowLevelFt = (active || upcoming || null)?.feet ?? null;

    for (let i = 0; i < hourly.length; i += 1) {
      const hStart = hourlyUtcStarts[i];
      if (!Number.isFinite(hStart)) continue;
      const mid = hStart + 1800 * 1000;
      const match = nwsSnowLevelIntervals.find((iv) => mid >= iv.startMs && mid < iv.endMs);
      if (match) hourly[i].snowLevelFt = match.feet;
    }
  }

  let next24hSnowInches = 0;
  let next24hPrecipInches = 0;
  for (let i = 0; i < Math.min(24, hourly.length); i += 1) {
    next24hSnowInches += hourly[i].snowfallInches;
    next24hPrecipInches += hourly[i].precipInches;
  }

  const dailyTimes = Array.isArray(data.daily?.time) ? data.daily.time : [];
  const dailyCode = getHourlySeriesField(data.daily, 'weather_code', 'best_match');
  const dailyMax = getHourlySeriesField(data.daily, 'temperature_2m_max', 'best_match');
  const dailyMin = getHourlySeriesField(data.daily, 'temperature_2m_min', 'best_match');
  const dailyPrecip = getHourlySeriesField(data.daily, 'precipitation_sum', 'best_match');
  const dailySnow = getHourlySeriesField(data.daily, 'snowfall_sum', 'best_match');
  const dailyProb = getHourlySeriesField(data.daily, 'precipitation_probability_max', 'best_match');
  const dailyWindMax = getHourlySeriesField(data.daily, 'wind_speed_10m_max', 'best_match');
  const dailyGustMax = getHourlySeriesField(data.daily, 'wind_gusts_10m_max', 'best_match');
  const dailySunrise = getHourlySeriesField(data.daily, 'sunrise', 'best_match');
  const dailySunset = getHourlySeriesField(data.daily, 'sunset', 'best_match');

  const nwsGridStartMs = hasNwsSnowGrid ? Math.min(...nwsSnowIntervals.map((iv) => iv.startMs)) : Infinity;
  const nwsGridEndMs = hasNwsSnowGrid ? Math.max(...nwsSnowIntervals.map((iv) => iv.endMs)) : -Infinity;

  const daily = [];
  let sevenDaySnowInches = 0;
  for (let i = 0; i < dailyTimes.length; i += 1) {
    const dateStr = String(dailyTimes[i] || '');
    const code = Number(dailyCode[i] ?? 0);
    let snow = calDailyFromOm.has(dateStr)
      ? calDailyFromOm.get(dateStr)
      : calibrateOpenMeteoSnowfall(
          dailySnow[i],
          (Number(dailyMax[i] ?? 32) + Number(dailyMin[i] ?? 32)) / 2
        );

    if (hasNwsSnowGrid && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      const dayStartMs = localIsoHourToUtcMs(dateStr, utcOffsetSeconds);
      const dayEndMs = dayStartMs + 24 * 3600 * 1000;
      if (dayEndMs > nwsGridStartMs && dayStartMs < nwsGridEndMs) {
        let dayNwsSnow = 0;
        let overlapMs = 0;
        for (const iv of nwsSnowIntervals) {
          const ovStart = Math.max(dayStartMs, iv.startMs);
          const ovEnd = Math.min(dayEndMs, iv.endMs);
          if (ovEnd > ovStart) {
            const frac = (ovEnd - ovStart) / (iv.endMs - iv.startMs);
            dayNwsSnow += iv.inches * frac;
            overlapMs += ovEnd - ovStart;
          }
        }
        // Only swap in NWS day total when grid covers a meaningful share of the day
        if (overlapMs >= 6 * 3600 * 1000) {
          snow = dayNwsSnow;
        }
      }
    }

    const roundedSnow = roundTo(Math.max(0, snow), 1);
    sevenDaySnowInches += roundedSnow;
    daily.push({
      date: dateStr,
      weatherCode: code,
      conditionLabel: describeWeatherCode(code),
      tempMaxF: roundTo(dailyMax[i] ?? 32, 0),
      tempMinF: roundTo(dailyMin[i] ?? 32, 0),
      precipInches: roundTo(Math.max(0, Number(dailyPrecip[i]) || 0), 2),
      snowfallInches: roundedSnow,
      precipProbMax: Math.max(0, Math.min(100, Math.round(Number(dailyProb[i]) || 0))),
      windMaxMph: roundTo(Math.max(0, Number(dailyWindMax[i]) || 0), 0),
      windGustMaxMph: roundTo(Math.max(0, Number(dailyGustMax[i]) || 0), 0),
      sunrise: String(dailySunrise[i] || ''),
      sunset: String(dailySunset[i] || ''),
    });
  }

  const currentCode = Number(data.current?.weather_code ?? 0);
  const windDirDeg = Number(data.current?.wind_direction_10m ?? 0);

  return {
    latitude: lat,
    longitude: lon,
    elevationFt,
    timezone: data.timezone || 'UTC',
    fetchedAt: new Date().toISOString(),
    locationLabel: nwsResult.locationLabel || '',
    sensorEstimate: sensorEst,
    current: {
      observedAt: String(data.current?.time || new Date().toISOString()),
      temperatureF: curTempF,
      feelsLikeF: roundTo(data.current?.apparent_temperature ?? data.current?.temperature_2m ?? 32, 0),
      humidityPct: Math.max(0, Math.min(100, Math.round(Number(data.current?.relative_humidity_2m) || 0))),
      precipInches: roundTo(Math.max(0, Number(data.current?.precipitation) || 0), 2),
      snowfallInches: roundTo(
        Math.max(0, calibrateOpenMeteoSnowfall(data.current?.snowfall ?? 0, curTempF)),
        2
      ),
      weatherCode: currentCode,
      conditionLabel: describeWeatherCode(currentCode),
      windSpeedMph: roundTo(Math.max(0, Number(data.current?.wind_speed_10m) || 0), 0),
      windGustsMph: roundTo(Math.max(0, Number(data.current?.wind_gusts_10m) || 0), 0),
      windDirectionDeg: Number.isFinite(windDirDeg) ? Math.round(windDirDeg) : 0,
      windDirectionCompass: degreesToCompass(windDirDeg),
    },
    summary: {
      next24hSnowInches: roundTo(next24hSnowInches, 1),
      next24hPrecipInches: roundTo(next24hPrecipInches, 2),
      sevenDaySnowInches: roundTo(sevenDaySnowInches, 1),
      currentSnowDepthInches,
      currentSnowLevelFt,
      snowSource,
      snowDepthSource,
    },
    hourly,
    daily,
    nws: nwsResult.nws,
    alerts,
  };
}

function groupHourlySnowDepthByDate(hourlyObj, hourlyUnitsObj, modelSuffix = '') {
  const times = Array.isArray(hourlyObj?.time) ? hourlyObj.time : [];
  const depths = modelSuffix
    ? getHourlySeriesField(hourlyObj, 'snow_depth', modelSuffix)
    : Array.isArray(hourlyObj?.snow_depth)
      ? hourlyObj.snow_depth
      : [];
  const depthToInches = modelSuffix
    ? getDepthMultiplier(hourlyUnitsObj, modelSuffix)
    : hourlyUnitsObj?.snow_depth === 'ft'
      ? 12
      : 39.3701;
  const byDate = new Map();
  for (let i = 0; i < times.length; i += 1) {
    const t = String(times[i] || '');
    if (t.length < 10) continue;
    const raw = depths[i];
    if (raw === null || raw === undefined) continue;
    const num = Number(raw);
    if (!Number.isFinite(num)) continue;
    const inches = Math.max(0, num * depthToInches);
    const dateKey = t.slice(0, 10);
    const existing = byDate.get(dateKey);
    if (!existing) {
      byDate.set(dateKey, { max: inches, end: inches });
    } else {
      if (inches > existing.max) existing.max = inches;
      existing.end = inches;
    }
  }
  return byDate;
}

function finiteOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export async function fetchLakehouseHistory(latRaw, lonRaw, daysRaw = 60, { forceRefresh = false } = {}) {
  const { lat, lon } = validateCoords(latRaw, lonRaw);
  const parsedDays = Math.round(Number(daysRaw));
  const requestedDays = Number.isFinite(parsedDays) ? Math.min(90, Math.max(7, parsedDays)) : 60;

  const endObj = new Date();
  const startObj = new Date(endObj.getTime() - requestedDays * 86400 * 1000);
  const endDate = endObj.toISOString().slice(0, 10);
  const startDate = startObj.toISOString().slice(0, 10);

  const archiveUrl = new URL('https://archive-api.open-meteo.com/v1/archive');
  archiveUrl.searchParams.set('latitude', String(lat));
  archiveUrl.searchParams.set('longitude', String(lon));
  archiveUrl.searchParams.set('start_date', startDate);
  archiveUrl.searchParams.set('end_date', endDate);
  archiveUrl.searchParams.set(
    'daily',
    'weather_code,temperature_2m_max,temperature_2m_min,temperature_2m_mean,precipitation_sum,rain_sum,snowfall_sum,wind_speed_10m_max,wind_gusts_10m_max'
  );
  archiveUrl.searchParams.set('hourly', 'snow_depth');
  archiveUrl.searchParams.set('temperature_unit', 'fahrenheit');
  archiveUrl.searchParams.set('wind_speed_unit', 'mph');
  archiveUrl.searchParams.set('precipitation_unit', 'inch');
  archiveUrl.searchParams.set('timezone', 'auto');

  const [archRes, sensorsSettled] = await Promise.all([
    fetch(archiveUrl.toString(), { signal: AbortSignal.timeout(12000) }),
    fetchSnowSensors(lat, lon, { forceRefresh }).catch(() => null),
  ]);
  if (!archRes.ok) {
    throw new Error(`Archive API responded with HTTP ${archRes.status}`);
  }
  const data = await archRes.json();
  const sensors = sensorsSettled;
  const elevationFt = Number.isFinite(Number(data?.elevation))
    ? Math.round(Number(data.elevation) * 3.28084)
    : null;
  const sensorEst =
    elevationFt !== null && Array.isArray(sensors?.stations)
      ? estimateLocalSnowpack(sensors.stations, elevationFt)
      : null;

  const dObj = data?.daily || {};
  const times = Array.isArray(dObj.time) ? dObj.time : [];
  const depthMap = groupHourlySnowDepthByDate(data?.hourly, data?.hourly_units);

  const byDate = new Map();
  let hasTrailingGap = false;
  for (let i = 0; i < times.length; i += 1) {
    const date = String(times[i] || '').slice(0, 10);
    if (!date) continue;
    const tMax = finiteOrNull(dObj.temperature_2m_max?.[i]);
    const tMin = finiteOrNull(dObj.temperature_2m_min?.[i]);
    const tMean = finiteOrNull(dObj.temperature_2m_mean?.[i]);
    const effectiveMean =
      tMean !== null ? tMean : tMax !== null && tMin !== null ? (tMax + tMin) / 2 : 30;
    const precip = finiteOrNull(dObj.precipitation_sum?.[i]);
    const rain = finiteOrNull(dObj.rain_sum?.[i]);
    const rawSnow = finiteOrNull(dObj.snowfall_sum?.[i]);
    const snow = rawSnow !== null ? calibrateOpenMeteoSnowfall(rawSnow, effectiveMean) : null;
    const wind = finiteOrNull(dObj.wind_speed_10m_max?.[i]);
    const gust = finiteOrNull(dObj.wind_gusts_10m_max?.[i]);
    const wCode = finiteOrNull(dObj.weather_code?.[i]);
    const dep = depthMap.get(date);
    if (i >= Math.max(0, times.length - 7) && (tMax === null || precip === null)) {
      hasTrailingGap = true;
    }
    byDate.set(date, {
      date,
      weatherCode: wCode ?? 0,
      conditionLabel: describeWeatherCode(wCode ?? 0),
      tempMaxF: tMax !== null ? roundTo(tMax, 1) : null,
      tempMinF: tMin !== null ? roundTo(tMin, 1) : null,
      tempMeanF:
        tMean !== null
          ? roundTo(tMean, 1)
          : tMax !== null && tMin !== null
            ? roundTo((tMax + tMin) / 2, 1)
            : null,
      precipInches: precip !== null ? roundTo(Math.max(0, precip), 2) : null,
      rainInches: rain !== null ? roundTo(Math.max(0, rain), 2) : null,
      snowfallInches: snow !== null ? roundTo(Math.max(0, snow), 2) : null,
      snowDepthMaxInches: dep ? roundTo(dep.max, 1) : null,
      snowDepthEndInches: dep ? roundTo(dep.end, 1) : null,
      windMaxMph: wind !== null ? roundTo(Math.max(0, wind), 1) : null,
      gustMaxMph: gust !== null ? roundTo(Math.max(0, gust), 1) : null,
      isPartialToday: false,
    });
  }

  // Always pull recent 7d multi-model forecast so today uses ONLY elapsed hours (no future snow!)
  // and trailing ERA5 lag gaps are filled cleanly with calibrated snowpack depth.
  const recentCheckNeeded =
    hasTrailingGap || endDate >= new Date(Date.now() - 86400 * 1000).toISOString().slice(0, 10);
  if (recentCheckNeeded) {
    try {
      const fcUrl = new URL('https://api.open-meteo.com/v1/forecast');
      fcUrl.searchParams.set('latitude', String(lat));
      fcUrl.searchParams.set('longitude', String(lon));
      fcUrl.searchParams.set('models', 'best_match,ecmwf_ifs025');
      fcUrl.searchParams.set('past_days', '7');
      fcUrl.searchParams.set('forecast_days', '1');
      fcUrl.searchParams.set('current', 'temperature_2m');
      fcUrl.searchParams.set(
        'daily',
        'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,rain_sum,snowfall_sum,wind_speed_10m_max,wind_gusts_10m_max'
      );
      fcUrl.searchParams.set(
        'hourly',
        'temperature_2m,precipitation,rain,snowfall,snow_depth,wind_speed_10m,wind_gusts_10m'
      );
      fcUrl.searchParams.set('temperature_unit', 'fahrenheit');
      fcUrl.searchParams.set('wind_speed_unit', 'mph');
      fcUrl.searchParams.set('precipitation_unit', 'inch');
      fcUrl.searchParams.set('timezone', 'auto');

      const fcRes = await fetch(fcUrl.toString(), { signal: AbortSignal.timeout(9000) });
      if (fcRes.ok) {
        const fcData = await fcRes.json();
        const fd = fcData?.daily || {};
        const fTimes = Array.isArray(fd.time) ? fd.time : [];
        const fhTimes = Array.isArray(fcData?.hourly?.time) ? fcData.hourly.time : [];
        const fhTemp = getHourlySeriesField(fcData?.hourly, 'temperature_2m', 'best_match');
        const fhPrecip = getHourlySeriesField(fcData?.hourly, 'precipitation', 'best_match');
        const fhRain = getHourlySeriesField(fcData?.hourly, 'rain', 'best_match');
        const fhSnow = getHourlySeriesField(fcData?.hourly, 'snowfall', 'best_match');
        const fhDepthBest = getHourlySeriesField(fcData?.hourly, 'snow_depth', 'best_match');
        const fhDepthEcmwf = getHourlySeriesField(fcData?.hourly, 'snow_depth', 'ecmwf_ifs025');
        const fhWind = getHourlySeriesField(fcData?.hourly, 'wind_speed_10m', 'best_match');
        const fhGust = getHourlySeriesField(fcData?.hourly, 'wind_gusts_10m', 'best_match');
        const dMultBest = getDepthMultiplier(fcData?.hourly_units, 'best_match');
        const dMultEcmwf = getDepthMultiplier(fcData?.hourly_units, 'ecmwf_ifs025');

        const currentLocalHour = String(fcData?.current?.time || '').slice(0, 13);
        const todayLocalDate = currentLocalHour.slice(0, 10);
        const curTempF = Number(fcData?.current?.temperature_2m ?? 32);

        const fCode = getHourlySeriesField(fd, 'weather_code', 'best_match');
        const fMax = getHourlySeriesField(fd, 'temperature_2m_max', 'best_match');
        const fMin = getHourlySeriesField(fd, 'temperature_2m_min', 'best_match');
        const fPrecip = getHourlySeriesField(fd, 'precipitation_sum', 'best_match');
        const fRain = getHourlySeriesField(fd, 'rain_sum', 'best_match');
        const fSnow = getHourlySeriesField(fd, 'snowfall_sum', 'best_match');
        const fWind = getHourlySeriesField(fd, 'wind_speed_10m_max', 'best_match');
        const fGust = getHourlySeriesField(fd, 'wind_gusts_10m_max', 'best_match');
        const fDepthMap = groupHourlySnowDepthByDate(fcData?.hourly, fcData?.hourly_units, 'ecmwf_ifs025');

        // Fill any missing past days in the trailing week
        for (let i = 0; i < fTimes.length; i += 1) {
          const date = String(fTimes[i] || '').slice(0, 10);
          if (!date || date < startDate || date > endDate || date === todayLocalDate) continue;
          const cur = byDate.get(date);
          if (cur && cur.tempMaxF !== null && cur.precipInches !== null) continue;
          const tMax = finiteOrNull(fMax[i]);
          const tMin = finiteOrNull(fMin[i]);
          const effMean = tMax !== null && tMin !== null ? (tMax + tMin) / 2 : 30;
          const precip = finiteOrNull(fPrecip[i]);
          const rain = finiteOrNull(fRain[i]);
          const rawSnow = finiteOrNull(fSnow[i]);
          const calSnow = rawSnow !== null ? calibrateOpenMeteoSnowfall(rawSnow, effMean) : null;
          const wind = finiteOrNull(fWind[i]);
          const gust = finiteOrNull(fGust[i]);
          const wCode = finiteOrNull(fCode[i]);
          const dep = fDepthMap.get(date);
          byDate.set(date, {
            date,
            weatherCode: wCode ?? cur?.weatherCode ?? 0,
            conditionLabel: describeWeatherCode(wCode ?? cur?.weatherCode ?? 0),
            tempMaxF: cur?.tempMaxF ?? (tMax !== null ? roundTo(tMax, 1) : null),
            tempMinF: cur?.tempMinF ?? (tMin !== null ? roundTo(tMin, 1) : null),
            tempMeanF:
              cur?.tempMeanF ??
              (tMax !== null && tMin !== null ? roundTo((tMax + tMin) / 2, 1) : null),
            precipInches: cur?.precipInches ?? (precip !== null ? roundTo(Math.max(0, precip), 2) : null),
            rainInches: cur?.rainInches ?? (rain !== null ? roundTo(Math.max(0, rain), 2) : null),
            snowfallInches: cur?.snowfallInches ?? (calSnow !== null ? roundTo(Math.max(0, calSnow), 2) : null),
            snowDepthMaxInches: cur?.snowDepthMaxInches ?? (dep ? roundTo(dep.max, 1) : null),
            snowDepthEndInches: cur?.snowDepthEndInches ?? (dep ? roundTo(dep.end, 1) : null),
            windMaxMph: cur?.windMaxMph ?? (wind !== null ? roundTo(Math.max(0, wind), 1) : null),
            gustMaxMph: cur?.gustMaxMph ?? (gust !== null ? roundTo(Math.max(0, gust), 1) : null),
            isPartialToday: false,
          });
        }

        // Aggregate TODAY using ONLY elapsed hours (<= currentLocalHour) so future forecast snow is excluded
        if (todayLocalDate && todayLocalDate >= startDate && todayLocalDate <= endDate) {
          let tMax = -Infinity;
          let tMin = Infinity;
          let tSum = 0;
          let tCnt = 0;
          let pSum = 0;
          let rSum = 0;
          let sSum = 0;
          let wMax = 0;
          let gMax = 0;
          let dMax = 0;
          let latestModelDepth = 0;
          let foundHour = false;

          for (let i = 0; i < fhTimes.length; i += 1) {
            const hStr = String(fhTimes[i] || '').slice(0, 13);
            if (!hStr.startsWith(todayLocalDate)) continue;
            if (currentLocalHour && hStr > currentLocalHour) continue;
            foundHour = true;
            const ht = finiteOrNull(fhTemp[i]);
            if (ht !== null) {
              if (ht > tMax) tMax = ht;
              if (ht < tMin) tMin = ht;
              tSum += ht;
              tCnt += 1;
            }
            pSum += Math.max(0, Number(fhPrecip[i]) || 0);
            rSum += Math.max(0, Number(fhRain[i]) || 0);
            sSum += calibrateOpenMeteoSnowfall(fhSnow[i], ht ?? curTempF);
            wMax = Math.max(wMax, Number(fhWind[i]) || 0);
            gMax = Math.max(gMax, Number(fhGust[i]) || 0);
            const md = blendModelSnowDepth(
              (Number(fhDepthBest[i]) || 0) * dMultBest,
              (Number(fhDepthEcmwf[i]) || 0) * dMultEcmwf
            );
            if (md > dMax) dMax = md;
            latestModelDepth = md;
          }

          if (foundHour) {
            const { depthInches: fusedDepth } = fuseSnowDepth(latestModelDepth, sensorEst, curTempF);
            const cur = byDate.get(todayLocalDate);
            const todayDailyIdx = fTimes.findIndex((t) => String(t).slice(0, 10) === todayLocalDate);
            const wCode = todayDailyIdx >= 0 ? finiteOrNull(fCode[todayDailyIdx]) : null;
            byDate.set(todayLocalDate, {
              date: todayLocalDate,
              weatherCode: wCode ?? cur?.weatherCode ?? 0,
              conditionLabel: describeWeatherCode(wCode ?? cur?.weatherCode ?? 0),
              tempMaxF: Number.isFinite(tMax) ? roundTo(tMax, 1) : cur?.tempMaxF ?? null,
              tempMinF: Number.isFinite(tMin) ? roundTo(tMin, 1) : cur?.tempMinF ?? null,
              tempMeanF: tCnt > 0 ? roundTo(tSum / tCnt, 1) : cur?.tempMeanF ?? null,
              precipInches: roundTo(pSum, 2),
              rainInches: roundTo(rSum, 2),
              snowfallInches: roundTo(Math.max(0, sSum), 2),
              snowDepthMaxInches: roundTo(Math.max(dMax, fusedDepth), 1),
              snowDepthEndInches: roundTo(fusedDepth, 1),
              windMaxMph: roundTo(wMax, 1),
              gustMaxMph: roundTo(gMax, 1),
              isPartialToday: true,
            });
          }
        }
      }
    } catch {
      // fail soft; keep archive data
    }
  }

  const days = Array.from(byDate.values())
    .filter((d) => d.tempMaxF !== null || d.tempMinF !== null)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((d) => ({
      ...d,
      precipInches: d.precipInches ?? 0,
      rainInches: d.rainInches ?? 0,
      snowfallInches: d.snowfallInches ?? 0,
      snowDepthMaxInches: d.snowDepthMaxInches ?? 0,
      snowDepthEndInches: d.snowDepthEndInches ?? 0,
      windMaxMph: d.windMaxMph ?? 0,
      gustMaxMph: d.gustMaxMph ?? 0,
    }));

  let totalSnowfallInches = 0;
  let totalPrecipInches = 0;
  let totalRainInches = 0;
  let snowDays = 0;
  let precipDays = 0;
  let freezingDays = 0;
  let peakSnowDepthInches = 0;
  let peakSnowDepthDate = '';
  let biggestSnowDayInches = 0;
  let biggestSnowDayDate = '';
  let highestTempF = -Infinity;
  let highestTempDate = '';
  let lowestTempF = Infinity;
  let lowestTempDate = '';
  let highSum = 0;
  let highCount = 0;
  let lowSum = 0;
  let lowCount = 0;
  let maxWindGustMph = 0;
  let maxWindGustDate = '';

  for (const d of days) {
    totalSnowfallInches += d.snowfallInches;
    totalPrecipInches += d.precipInches;
    totalRainInches += d.rainInches;
    if (d.snowfallInches >= 0.1) snowDays += 1;
    if (d.precipInches >= 0.01) precipDays += 1;
    if (d.tempMinF !== null && d.tempMinF <= 32) freezingDays += 1;
    if (d.snowDepthMaxInches >= peakSnowDepthInches && d.snowDepthMaxInches > 0) {
      peakSnowDepthInches = d.snowDepthMaxInches;
      peakSnowDepthDate = d.date;
    }
    if (d.snowfallInches > biggestSnowDayInches) {
      biggestSnowDayInches = d.snowfallInches;
      biggestSnowDayDate = d.date;
    }
    if (d.tempMaxF !== null) {
      highSum += d.tempMaxF;
      highCount += 1;
      if (d.tempMaxF > highestTempF) {
        highestTempF = d.tempMaxF;
        highestTempDate = d.date;
      }
    }
    if (d.tempMinF !== null) {
      lowSum += d.tempMinF;
      lowCount += 1;
      if (d.tempMinF < lowestTempF) {
        lowestTempF = d.tempMinF;
        lowestTempDate = d.date;
      }
    }
    if (d.gustMaxMph > maxWindGustMph) {
      maxWindGustMph = d.gustMaxMph;
      maxWindGustDate = d.date;
    }
  }

  return {
    latitude: lat,
    longitude: lon,
    elevationFt,
    sensorEstimate: sensorEst,
    timezone: data?.timezone || 'UTC',
    startDate: days[0]?.date || startDate,
    endDate: days[days.length - 1]?.date || endDate,
    requestedDays,
    source: sensorEst
      ? 'Open-Meteo Archive (SLR-calibrated) + CDEC/SNOTEL Sensors'
      : 'Open-Meteo Historical Archive (SLR-calibrated)',
    days,
    summary: {
      totalSnowfallInches: roundTo(totalSnowfallInches, 1),
      totalPrecipInches: roundTo(totalPrecipInches, 2),
      totalRainInches: roundTo(totalRainInches, 2),
      snowDays,
      precipDays,
      freezingDays,
      peakSnowDepthInches: roundTo(peakSnowDepthInches, 1),
      peakSnowDepthDate,
      biggestSnowDayInches: roundTo(biggestSnowDayInches, 1),
      biggestSnowDayDate,
      highestTempF: Number.isFinite(highestTempF) ? roundTo(highestTempF, 1) : null,
      highestTempDate,
      lowestTempF: Number.isFinite(lowestTempF) ? roundTo(lowestTempF, 1) : null,
      lowestTempDate,
      avgHighF: highCount > 0 ? roundTo(highSum / highCount, 1) : null,
      avgLowF: lowCount > 0 ? roundTo(lowSum / lowCount, 1) : null,
      maxWindGustMph: roundTo(maxWindGustMph, 1),
      maxWindGustDate,
    },
  };
}

export function describeWeatherCode(code) {
  const c = Number(code);
  if (c === 0) return 'Clear skies';
  if (c <= 3) return 'Partly cloudy';
  if (c === 45 || c === 48) return 'Fog / rime';
  if (c >= 51 && c <= 57) return 'Light drizzle';
  if (c >= 61 && c <= 67) return 'Rain';
  if (c === 71) return 'Light snow';
  if (c === 73) return 'Moderate snow';
  if (c === 75) return 'Heavy snow';
  if (c === 77) return 'Snow grains';
  if (c >= 80 && c <= 82) return 'Rain showers';
  if (c === 85 || c === 86) return 'Snow showers';
  if (c >= 95) return 'Thunderstorm';
  return 'Mixed conditions';
}
