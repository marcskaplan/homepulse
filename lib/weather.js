/**
 * Live & 24-hour snowfall/temperature lookup and town/city search via Open-Meteo (free, no key needed).
 */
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

export async function fetchLakehouseWeather(latRaw, lonRaw) {
  const { lat, lon } = validateCoords(latRaw, lonRaw);
  const cacheKey = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const cached = currentWeatherCache.get(cacheKey);
  const now = Date.now();
  if (cached && now - cached.cachedAt < WEATHER_FRESH_TTL_MS) {
    return cached.payload;
  }

  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.searchParams.set('latitude', String(lat));
  url.searchParams.set('longitude', String(lon));
  url.searchParams.set('current', 'temperature_2m,precipitation,snowfall,weather_code,wind_speed_10m');
  url.searchParams.set('hourly', 'snowfall,snow_depth,temperature_2m');
  url.searchParams.set('past_days', '2');
  url.searchParams.set('forecast_days', '1');
  url.searchParams.set('temperature_unit', 'fahrenheit');
  url.searchParams.set('precipitation_unit', 'inch');
  url.searchParams.set('wind_speed_unit', 'mph');
  url.searchParams.set('timezone', 'auto');

  let data;
  try {
    const res = await fetch(url.toString(), { signal: AbortSignal.timeout(10000) });
    if (!res.ok) {
      throw new Error(`Weather API responded with HTTP ${res.status}`);
    }
    data = await res.json();
  } catch (err) {
    if (cached && Date.now() - cached.cachedAt < WEATHER_STALE_TTL_MS) {
      console.warn(`Open-Meteo weather fetch failed for ${cacheKey}; serving stale cached weather:`, err?.message || err);
      return cached.payload;
    }
    throw err;
  }

  const hourlyTimes = Array.isArray(data.hourly?.time) ? data.hourly.time : [];
  const hourlySnow = Array.isArray(data.hourly?.snowfall) ? data.hourly.snowfall : [];
  const hourlyDepthMeters = Array.isArray(data.hourly?.snow_depth) ? data.hourly.snow_depth : [];
  const hourlyTempF = Array.isArray(data.hourly?.temperature_2m) ? data.hourly.temperature_2m : [];

  const nowIsoPrefix = typeof data.current?.time === 'string' ? data.current.time.slice(0, 13) : '';
  let nowIdx = hourlyTimes.findIndex((t) => t.startsWith(nowIsoPrefix));
  if (nowIdx < 0) nowIdx = Math.max(0, hourlyTimes.length - 1);

  const startIdx = Math.max(0, nowIdx - 23);
  let snowfall24hInches = 0;
  for (let i = startIdx; i <= nowIdx; i += 1) {
    const val = Number(hourlySnow[i]) || 0;
    snowfall24hInches += val;
  }

  const depthToInches = data.hourly_units?.snow_depth === 'ft' ? 12 : 39.3701;

  const seriesStartIdx = Math.max(0, nowIdx - 47);
  const hourlySeries = [];
  for (let i = seriesStartIdx; i <= nowIdx; i += 1) {
    const rawDepth = Number(hourlyDepthMeters[i]) || 0;
    hourlySeries.push({
      time: String(hourlyTimes[i] || ''),
      snowfallInches: roundTo(Math.max(0, Number(hourlySnow[i]) || 0), 2),
      snowDepthInches: roundTo(Math.max(0, rawDepth * depthToInches), 1),
      temperatureF: roundTo(Number(hourlyTempF[i] ?? data.current?.temperature_2m ?? 32), 1),
    });
  }

  const snowfall1hInches = roundTo(Math.max(0, Number(hourlySnow[nowIdx] ?? data.current?.snowfall ?? 0)), 2);

  // Open-Meteo returns snow_depth in ft when precipitation_unit=inch, or meters otherwise
  const latestDepthRaw = Number(hourlyDepthMeters[nowIdx]) || 0;
  const snowDepthInches = latestDepthRaw * depthToInches;

  const currentTempF = roundTo(data.current?.temperature_2m ?? 32, 1);
  const currentWindMph = roundTo(data.current?.wind_speed_10m ?? 0, 1);
  const weatherCode = Number(data.current?.weather_code ?? 0);

  const payload = {
    latitude: lat,
    longitude: lon,
    timezone: data.timezone || 'UTC',
    observedAt: data.current?.time || new Date().toISOString(),
    temperatureF: currentTempF,
    windSpeedMph: currentWindMph,
    weatherCode,
    conditionLabel: describeWeatherCode(weatherCode),
    snowfall1hInches,
    snowfall24hInches: roundTo(Math.max(0, snowfall24hInches), 1),
    snowDepthInches: roundTo(Math.max(0, snowDepthInches), 1),
    hourlySeries,
    source: 'Open-Meteo',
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

async function fetchNwsForecast(lat, lon) {
  const pointsRes = await fetch(`https://api.weather.gov/points/${lat},${lon}`, {
    headers: NWS_HEADERS,
    redirect: 'error',
    signal: AbortSignal.timeout(7000),
  });
  if (!pointsRes.ok) {
    return { locationLabel: '', nws: null };
  }
  const pointsData = await pointsRes.json();
  const rel = pointsData?.properties?.relativeLocation?.properties;
  const locationLabel = [rel?.city, rel?.state].filter(Boolean).join(', ');
  const rawForecastUrl = String(pointsData?.properties?.forecast || '');
  if (!rawForecastUrl) {
    return { locationLabel, nws: null };
  }
  let parsed;
  try {
    parsed = new URL(rawForecastUrl);
  } catch {
    return { locationLabel, nws: null };
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'api.weather.gov') {
    return { locationLabel, nws: null };
  }
  const fcRes = await fetch(parsed.toString(), {
    headers: NWS_HEADERS,
    redirect: 'error',
    signal: AbortSignal.timeout(7000),
  });
  if (!fcRes.ok) {
    return { locationLabel, nws: null };
  }
  const fcData = await fcRes.json();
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
  return {
    locationLabel,
    nws: {
      updatedAt: String(fcData?.properties?.updated || fcData?.properties?.updateTime || ''),
      periods,
    },
  };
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

export async function fetchLakehouseForecast(latRaw, lonRaw) {
  const { lat, lon } = validateCoords(latRaw, lonRaw);

  const omUrl = new URL('https://api.open-meteo.com/v1/forecast');
  omUrl.searchParams.set('latitude', String(lat));
  omUrl.searchParams.set('longitude', String(lon));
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

  const [omSettled, nwsSettled, alertsSettled] = await Promise.allSettled([
    fetch(omUrl.toString(), { signal: AbortSignal.timeout(10000) }).then(async (res) => {
      if (!res.ok) throw new Error(`Open-Meteo responded with HTTP ${res.status}`);
      return res.json();
    }),
    fetchNwsForecast(lat, lon),
    fetchNwsAlerts(lat, lon),
  ]);

  if (omSettled.status !== 'fulfilled') {
    throw omSettled.reason || new Error('Weather forecast unavailable.');
  }
  const data = omSettled.value;
  const nwsResult = nwsSettled.status === 'fulfilled' ? nwsSettled.value : { locationLabel: '', nws: null };
  const alerts = alertsSettled.status === 'fulfilled' ? alertsSettled.value : [];

  const depthToInches = data.hourly_units?.snow_depth === 'ft' ? 12 : 39.3701;

  const hourlyTimes = Array.isArray(data.hourly?.time) ? data.hourly.time : [];
  const hourlyTemp = Array.isArray(data.hourly?.temperature_2m) ? data.hourly.temperature_2m : [];
  const hourlyFeels = Array.isArray(data.hourly?.apparent_temperature) ? data.hourly.apparent_temperature : [];
  const hourlyProb = Array.isArray(data.hourly?.precipitation_probability)
    ? data.hourly.precipitation_probability
    : [];
  const hourlyPrecip = Array.isArray(data.hourly?.precipitation) ? data.hourly.precipitation : [];
  const hourlySnow = Array.isArray(data.hourly?.snowfall) ? data.hourly.snowfall : [];
  const hourlyDepth = Array.isArray(data.hourly?.snow_depth) ? data.hourly.snow_depth : [];
  const hourlyCode = Array.isArray(data.hourly?.weather_code) ? data.hourly.weather_code : [];
  const hourlyWind = Array.isArray(data.hourly?.wind_speed_10m) ? data.hourly.wind_speed_10m : [];

  const nowIsoPrefix = typeof data.current?.time === 'string' ? data.current.time.slice(0, 13) : '';
  let nowIdx = hourlyTimes.findIndex((t) => String(t).startsWith(nowIsoPrefix));
  if (nowIdx < 0) nowIdx = 0;

  const hourly = [];
  const endIdx = Math.min(hourlyTimes.length, nowIdx + 36);
  for (let i = nowIdx; i < endIdx; i += 1) {
    const code = Number(hourlyCode[i] ?? 0);
    hourly.push({
      time: String(hourlyTimes[i] || ''),
      temperatureF: roundTo(hourlyTemp[i] ?? data.current?.temperature_2m ?? 32, 1),
      feelsLikeF: roundTo(hourlyFeels[i] ?? hourlyTemp[i] ?? data.current?.apparent_temperature ?? 32, 1),
      precipProb: Math.max(0, Math.min(100, Math.round(Number(hourlyProb[i]) || 0))),
      precipInches: roundTo(Math.max(0, Number(hourlyPrecip[i]) || 0), 2),
      snowfallInches: roundTo(Math.max(0, Number(hourlySnow[i]) || 0), 2),
      snowDepthInches: roundTo(Math.max(0, (Number(hourlyDepth[i]) || 0) * depthToInches), 1),
      weatherCode: code,
      conditionLabel: describeWeatherCode(code),
      windSpeedMph: roundTo(Math.max(0, Number(hourlyWind[i]) || 0), 1),
    });
  }

  let next24hSnowInches = 0;
  let next24hPrecipInches = 0;
  for (let i = 0; i < Math.min(24, hourly.length); i += 1) {
    next24hSnowInches += hourly[i].snowfallInches;
    next24hPrecipInches += hourly[i].precipInches;
  }

  const dailyTimes = Array.isArray(data.daily?.time) ? data.daily.time : [];
  const dailyCode = Array.isArray(data.daily?.weather_code) ? data.daily.weather_code : [];
  const dailyMax = Array.isArray(data.daily?.temperature_2m_max) ? data.daily.temperature_2m_max : [];
  const dailyMin = Array.isArray(data.daily?.temperature_2m_min) ? data.daily.temperature_2m_min : [];
  const dailyPrecip = Array.isArray(data.daily?.precipitation_sum) ? data.daily.precipitation_sum : [];
  const dailySnow = Array.isArray(data.daily?.snowfall_sum) ? data.daily.snowfall_sum : [];
  const dailyProb = Array.isArray(data.daily?.precipitation_probability_max)
    ? data.daily.precipitation_probability_max
    : [];
  const dailyWindMax = Array.isArray(data.daily?.wind_speed_10m_max) ? data.daily.wind_speed_10m_max : [];
  const dailyGustMax = Array.isArray(data.daily?.wind_gusts_10m_max) ? data.daily.wind_gusts_10m_max : [];
  const dailySunrise = Array.isArray(data.daily?.sunrise) ? data.daily.sunrise : [];
  const dailySunset = Array.isArray(data.daily?.sunset) ? data.daily.sunset : [];

  const daily = [];
  let sevenDaySnowInches = 0;
  for (let i = 0; i < dailyTimes.length; i += 1) {
    const code = Number(dailyCode[i] ?? 0);
    const snow = roundTo(Math.max(0, Number(dailySnow[i]) || 0), 1);
    sevenDaySnowInches += snow;
    daily.push({
      date: String(dailyTimes[i] || ''),
      weatherCode: code,
      conditionLabel: describeWeatherCode(code),
      tempMaxF: roundTo(dailyMax[i] ?? 32, 0),
      tempMinF: roundTo(dailyMin[i] ?? 32, 0),
      precipInches: roundTo(Math.max(0, Number(dailyPrecip[i]) || 0), 2),
      snowfallInches: snow,
      precipProbMax: Math.max(0, Math.min(100, Math.round(Number(dailyProb[i]) || 0))),
      windMaxMph: roundTo(Math.max(0, Number(dailyWindMax[i]) || 0), 0),
      windGustMaxMph: roundTo(Math.max(0, Number(dailyGustMax[i]) || 0), 0),
      sunrise: String(dailySunrise[i] || ''),
      sunset: String(dailySunset[i] || ''),
    });
  }

  const currentCode = Number(data.current?.weather_code ?? 0);
  const currentSnowDepthInches = roundTo(Math.max(0, (Number(hourlyDepth[nowIdx]) || 0) * depthToInches), 1);
  const windDirDeg = Number(data.current?.wind_direction_10m ?? 0);

  return {
    latitude: lat,
    longitude: lon,
    timezone: data.timezone || 'UTC',
    fetchedAt: new Date().toISOString(),
    locationLabel: nwsResult.locationLabel || '',
    current: {
      observedAt: String(data.current?.time || new Date().toISOString()),
      temperatureF: roundTo(data.current?.temperature_2m ?? 32, 0),
      feelsLikeF: roundTo(data.current?.apparent_temperature ?? data.current?.temperature_2m ?? 32, 0),
      humidityPct: Math.max(0, Math.min(100, Math.round(Number(data.current?.relative_humidity_2m) || 0))),
      precipInches: roundTo(Math.max(0, Number(data.current?.precipitation) || 0), 2),
      snowfallInches: roundTo(Math.max(0, Number(data.current?.snowfall) || 0), 2),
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
    },
    hourly,
    daily,
    nws: nwsResult.nws,
    alerts,
  };
}

function groupHourlySnowDepthByDate(hourlyObj, hourlyUnitsObj) {
  const times = Array.isArray(hourlyObj?.time) ? hourlyObj.time : [];
  const depths = Array.isArray(hourlyObj?.snow_depth) ? hourlyObj.snow_depth : [];
  const depthToInches = hourlyUnitsObj?.snow_depth === 'ft' ? 12 : 39.3701;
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

export async function fetchLakehouseHistory(latRaw, lonRaw, daysRaw = 60) {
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

  const res = await fetch(archiveUrl.toString(), { signal: AbortSignal.timeout(12000) });
  if (!res.ok) {
    throw new Error(`Archive API responded with HTTP ${res.status}`);
  }
  const data = await res.json();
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
    const precip = finiteOrNull(dObj.precipitation_sum?.[i]);
    const rain = finiteOrNull(dObj.rain_sum?.[i]);
    const snow = finiteOrNull(dObj.snowfall_sum?.[i]);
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
    });
  }

  // ERA5 lag resilience: patch any null trailing days from recent forecast past_days
  if (hasTrailingGap) {
    try {
      const fcUrl = new URL('https://api.open-meteo.com/v1/forecast');
      fcUrl.searchParams.set('latitude', String(lat));
      fcUrl.searchParams.set('longitude', String(lon));
      fcUrl.searchParams.set('past_days', '7');
      fcUrl.searchParams.set('forecast_days', '1');
      fcUrl.searchParams.set(
        'daily',
        'weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,rain_sum,snowfall_sum,wind_speed_10m_max,wind_gusts_10m_max'
      );
      fcUrl.searchParams.set('hourly', 'snow_depth');
      fcUrl.searchParams.set('temperature_unit', 'fahrenheit');
      fcUrl.searchParams.set('wind_speed_unit', 'mph');
      fcUrl.searchParams.set('precipitation_unit', 'inch');
      fcUrl.searchParams.set('timezone', 'auto');
      const fcRes = await fetch(fcUrl.toString(), { signal: AbortSignal.timeout(8000) });
      if (fcRes.ok) {
        const fcData = await fcRes.json();
        const fd = fcData?.daily || {};
        const fTimes = Array.isArray(fd.time) ? fd.time : [];
        const fDepthMap = groupHourlySnowDepthByDate(fcData?.hourly, fcData?.hourly_units);
        for (let i = 0; i < fTimes.length; i += 1) {
          const date = String(fTimes[i] || '').slice(0, 10);
          if (!date || date < startDate || date > endDate) continue;
          const cur = byDate.get(date);
          if (cur && cur.tempMaxF !== null && cur.precipInches !== null) continue;
          const tMax = finiteOrNull(fd.temperature_2m_max?.[i]);
          const tMin = finiteOrNull(fd.temperature_2m_min?.[i]);
          const precip = finiteOrNull(fd.precipitation_sum?.[i]);
          const rain = finiteOrNull(fd.rain_sum?.[i]);
          const snow = finiteOrNull(fd.snowfall_sum?.[i]);
          const wind = finiteOrNull(fd.wind_speed_10m_max?.[i]);
          const gust = finiteOrNull(fd.wind_gusts_10m_max?.[i]);
          const wCode = finiteOrNull(fd.weather_code?.[i]);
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
            snowfallInches: cur?.snowfallInches ?? (snow !== null ? roundTo(Math.max(0, snow), 2) : null),
            snowDepthMaxInches: cur?.snowDepthMaxInches ?? (dep ? roundTo(dep.max, 1) : null),
            snowDepthEndInches: cur?.snowDepthEndInches ?? (dep ? roundTo(dep.end, 1) : null),
            windMaxMph: cur?.windMaxMph ?? (wind !== null ? roundTo(Math.max(0, wind), 1) : null),
            gustMaxMph: cur?.gustMaxMph ?? (gust !== null ? roundTo(Math.max(0, gust), 1) : null),
          });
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
    timezone: data?.timezone || 'UTC',
    startDate: days[0]?.date || startDate,
    endDate: days[days.length - 1]?.date || endDate,
    requestedDays,
    source: 'Open-Meteo Historical Archive',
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
