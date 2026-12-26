/**
 * Browser-side direct CORS fallback for Caltrans CCTV highway cameras.
 * Caltrans (cwwp2.dot.ca.gov) serves Access-Control-Allow-Origin: * on all 12 districts,
 * allowing the browser to fetch live highway cameras when GCP Cloud Run egress is blocked.
 */

const CACHE_TTL_MS = 15 * 60 * 1000;
const districtCache = new Map();

function decodePolyline(encoded) {
  if (typeof encoded !== 'string' || encoded.length === 0) return [];
  const points = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    let b;
    let shift = 0;
    let result = 0;
    do {
      if (index >= encoded.length) return points;
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lat += (result & 1) !== 0 ? ~(result >> 1) : result >> 1;

    shift = 0;
    result = 0;
    do {
      if (index >= encoded.length) return points;
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    lng += (result & 1) !== 0 ? ~(result >> 1) : result >> 1;

    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return points;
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

function isAllowedCaltransImageUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    return (
      parsed.protocol === 'https:' &&
      !parsed.username &&
      !parsed.password &&
      parsed.hostname.toLowerCase() === 'cwwp2.dot.ca.gov'
    );
  } catch {
    return false;
  }
}

function isAllowedCaltransStreamUrl(rawUrl) {
  try {
    const str = String(rawUrl || '').trim();
    if (!/\.m3u8(\?|$)/i.test(str)) return false;
    const parsed = new URL(str);
    return (
      parsed.protocol === 'https:' &&
      !parsed.username &&
      !parsed.password &&
      parsed.hostname.toLowerCase() === 'wzmedia.dot.ca.gov'
    );
  } catch {
    return false;
  }
}

function pointInBounds(lat, lng, b) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= b[0] &&
    lat <= b[1] &&
    lng >= b[2] &&
    lng <= b[3]
  );
}

function buildSampledPath(origin, destination, encodedPolyline) {
  const decoded = encodedPolyline ? decodePolyline(encodedPolyline) : [];
  if (decoded.length >= 2) {
    const target = 60;
    if (decoded.length <= target) return decoded;
    const sampled = [];
    for (let i = 0; i < target; i += 1) {
      const idx = Math.round((i / (target - 1)) * (decoded.length - 1));
      sampled.push(decoded[idx]);
    }
    return sampled;
  }
  const steps = 16;
  const sampled = [];
  for (let i = 0; i < steps; i += 1) {
    const t = i / (steps - 1);
    sampled.push({
      lat: origin.lat + (destination.lat - origin.lat) * t,
      lng: origin.lng + (destination.lng - origin.lng) * t,
    });
  }
  return sampled;
}

async function fetchDistrictCameras(d) {
  const district = Number(d);
  if (!Number.isInteger(district) || district < 1 || district > 12) return [];
  const cached = districtCache.get(district);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.cameras;
  }
  const dd = String(district).padStart(2, '0');
  const url = `https://cwwp2.dot.ca.gov/data/d${district}/cctv/cctvStatusD${dd}.json`;
  // Intentionally no custom headers to keep this a simple CORS GET with zero preflight.
  const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const data = await res.json();
  const rows = Array.isArray(data?.data) ? data.data : [];
  const cams = [];
  for (const r of rows) {
    const c = r?.cctv;
    if (!c || String(c.inService) !== 'true') continue;
    const lat = Number(c?.location?.latitude);
    const lng = Number(c?.location?.longitude);
    const staticData = c?.imageData?.static || {};
    const imageUrl = String(staticData.currentImageURL || '').trim();
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (!isAllowedCaltransImageUrl(imageUrl)) continue;

    const streamRaw = String(c?.imageData?.streamingVideoURL || '')
      .trim()
      .replace(/^http:\/\//i, 'https://');
    const streamUrl = isAllowedCaltransStreamUrl(streamRaw) ? streamRaw : '';

    const rawFrames = [];
    for (let k = 12; k >= 2; k -= 1) {
      rawFrames.push(staticData[`referenceImage${k}UpdatesAgoURL`]);
    }
    rawFrames.push(staticData.referenceImage1UpdateAgoURL);
    rawFrames.push(imageUrl);
    const timelapseUrls = Array.from(
      new Set(
        rawFrames
          .map((u) => String(u || '').trim())
          .filter((u) => u && isAllowedCaltransImageUrl(u))
      )
    );

    cams.push({
      id: `ca-d${dd}-${c.index ?? `${lat.toFixed(4)},${lng.toFixed(4)}`}`,
      name: String(c?.location?.locationName || `Caltrans D${district} Camera`).trim().slice(0, 120),
      agency: `Caltrans D${district}`,
      lat,
      lng,
      imageUrl,
      ...(streamUrl ? { streamUrl } : {}),
      ...(timelapseUrls.length >= 2 ? { timelapseUrls } : {}),
    });
  }
  districtCache.set(district, { expiresAt: Date.now() + CACHE_TTL_MS, cameras: cams });
  return cams;
}

const PROBE_CACHE_TTL_MS = 10 * 60 * 1000;
const probeCache = new Map();

export function isCaltransImageHost(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === 'cwwp2.dot.ca.gov'
    );
  } catch {
    return false;
  }
}

/**
 * Detects Caltrans "Temporarily Unavailable" white placeholder cards (and completely blank frames)
 * using a fast 40x32 offscreen canvas check. Zero false positives on real snow/fog road scenes.
 */
export function isCaltransUnavailableImage(img) {
  if (!img || !img.complete || !img.naturalWidth || !img.naturalHeight) return false;
  if (typeof document === 'undefined') return false;
  try {
    const w = 40;
    const h = 32;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return false;
    ctx.drawImage(img, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);

    const isWhitePixel = (x, y) => {
      const i = (y * w + x) * 4;
      return data[i] >= 244 && data[i + 1] >= 244 && data[i + 2] >= 244;
    };

    // Caltrans "Temporarily Unavailable" cards have pure #FFFFFF across all 4 borders above the bottom bar
    let borderTotal = 0;
    let borderWhite = 0;
    for (let y = 1; y <= 24; y += 1) {
      for (let x = 1; x <= 38; x += 1) {
        const isBorder = y <= 4 || y >= 21 || x <= 4 || x >= 35;
        if (!isBorder) continue;
        borderTotal += 1;
        if (isWhitePixel(x, y)) borderWhite += 1;
      }
    }

    let upperTotal = 0;
    let upperWhite = 0;
    let sumLum = 0;
    let sumLumSq = 0;
    for (let y = 1; y <= 24; y += 1) {
      for (let x = 1; x <= 38; x += 1) {
        const i = (y * w + x) * 4;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        upperTotal += 1;
        if (r >= 244 && g >= 244 && b >= 244) upperWhite += 1;
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        sumLum += lum;
        sumLumSq += lum * lum;
      }
    }

    const borderWhiteRatio = borderTotal > 0 ? borderWhite / borderTotal : 0;
    const upperWhiteRatio = upperTotal > 0 ? upperWhite / upperTotal : 0;
    const meanLum = upperTotal > 0 ? sumLum / upperTotal : 0;
    const variance = upperTotal > 0 ? Math.max(0, sumLumSq / upperTotal - meanLum * meanLum) : 0;
    const lumStdDev = Math.sqrt(variance);

    if (borderWhiteRatio >= 0.9 && upperWhiteRatio >= 0.65) return true;
    if (lumStdDev < 2.5) return true;
    return false;
  } catch {
    return false;
  }
}

function probeCameraImage(cam, timeoutMs = 3500) {
  const rawUrl = String(cam?.imageUrl || '').trim();
  if (!rawUrl || typeof Image === 'undefined') {
    return Promise.resolve({ ok: true, width: 0, height: 0, isHd: false });
  }
  const cacheKey = rawUrl;
  const cached = probeCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return Promise.resolve(cached);
  }

  const isCaltrans = isCaltransImageHost(rawUrl);
  const sep = rawUrl.includes('?') ? '&' : '?';
  const probeUrl = `${rawUrl}${sep}hp_probe=${Math.floor(Date.now() / 60000)}`;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const entry = { expiresAt: Date.now() + PROBE_CACHE_TTL_MS, ...result };
      probeCache.set(cacheKey, entry);
      resolve(entry);
    };

    const timer = setTimeout(() => {
      finish({ ok: false, width: 0, height: 0, isHd: false });
    }, timeoutMs);

    const img = new Image();
    img.referrerPolicy = 'no-referrer';
    if (isCaltrans) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => {
      const w = img.naturalWidth || 0;
      const h = img.naturalHeight || 0;
      if (isCaltrans) {
        const unavailable = w < 100 || isCaltransUnavailableImage(img);
        finish({ ok: !unavailable, width: w, height: h, isHd: w >= 600 });
      } else {
        const ok = w >= 120;
        finish({ ok, width: w, height: h, isHd: w >= 600 || cam?.kind === 'lookout' });
      }
    };
    img.onerror = () => {
      finish({ ok: false, width: 0, height: 0, isHd: false });
    };
    img.src = probeUrl;
  });
}

export async function fetchAndMergeCaltransWebcams({
  districts = [],
  origin,
  destination,
  encodedPolyline = '',
  existingCameras = [],
  maxCameras = 12,
}) {
  const uniqueDistricts = Array.from(
    new Set(
      (Array.isArray(districts) ? districts : [])
        .map((d) => Number(d))
        .filter((d) => Number.isInteger(d) && d >= 1 && d <= 12)
    )
  );
  if (uniqueDistricts.length === 0 || !origin || !destination) {
    return { cameras: existingCameras, addedSources: [], filteredUnavailableCount: 0 };
  }

  const settled = await Promise.allSettled(uniqueDistricts.map((d) => fetchDistrictCameras(d)));
  const addedSources = [];
  const fetchedCams = [];
  for (let i = 0; i < uniqueDistricts.length; i += 1) {
    const d = uniqueDistricts[i];
    const res = settled[i];
    if (res.status === 'fulfilled') {
      addedSources.push(`Caltrans D${d}`);
      for (const cam of res.value) {
        fetchedCams.push(cam);
      }
    }
  }
  if (addedSources.length === 0) {
    return { cameras: existingCameras, addedSources: [], filteredUnavailableCount: 0 };
  }

  const sampled = buildSampledPath(origin, destination, encodedPolyline);
  let south = Infinity;
  let north = -Infinity;
  let west = Infinity;
  let east = -Infinity;
  for (const pt of sampled) {
    if (pt.lat < south) south = pt.lat;
    if (pt.lat > north) north = pt.lat;
    if (pt.lng < west) west = pt.lng;
    if (pt.lng > east) east = pt.lng;
  }
  const pad = 0.22;
  const routeBox = [south - pad, north + pad, west - pad, east + pad];

  const seen = new Set();
  const candidates = [];
  const combined = [
    ...(Array.isArray(existingCameras) ? existingCameras : []),
    ...fetchedCams,
  ];

  for (const cam of combined) {
    const lat = Number(cam.lat);
    const lng = Number(cam.lng);
    if (!pointInBounds(lat, lng, routeBox)) continue;
    const dedupeKey = `${lat.toFixed(4)},${lng.toFixed(4)}`;
    if (seen.has(dedupeKey) || seen.has(cam.id)) continue;
    seen.add(dedupeKey);
    seen.add(cam.id);

    let minMiles = Infinity;
    let closestIdx = 0;
    for (let pIdx = 0; pIdx < sampled.length; pIdx += 1) {
      const dist = haversineMiles(lat, lng, sampled[pIdx].lat, sampled[pIdx].lng);
      if (dist < minMiles) {
        minMiles = dist;
        closestIdx = pIdx;
      }
    }
    candidates.push({
      ...cam,
      lat,
      lng,
      distanceMiles: Math.round(minMiles * 10) / 10,
      routeProgress: sampled.length > 1 ? closestIdx / (sampled.length - 1) : 0,
    });
  }

  const hasPolyline = Boolean(encodedPolyline && decodePolyline(encodedPolyline).length >= 2);
  let corridorMiles = hasPolyline ? 2.5 : 6;
  const maxBucketMiles = hasPolyline ? 8 : 6;
  let inCorridor = candidates.filter((c) => c.distanceMiles <= corridorMiles);
  let bucketPool = candidates.filter((c) => c.distanceMiles <= maxBucketMiles);
  if (bucketPool.length < 4) {
    corridorMiles = 15;
    inCorridor = candidates.filter((c) => c.distanceMiles <= corridorMiles);
    bucketPool = inCorridor;
  }
  if (bucketPool.length === 0) {
    return { cameras: existingCameras, addedSources, filteredUnavailableCount: 0 };
  }

  const effectiveDistance = (c) =>
    c.distanceMiles + (c.kind === 'lookout' ? 1.2 : 0) - (c.streamUrl ? 1.2 : 0);

  // Gather up to 4 top candidates per route bucket + corridor backfill (capped at 36) to probe in parallel
  const probeMap = new Map();
  const MAX_PROBE_POOL = 36;
  for (let b = 0; b < maxCameras; b += 1) {
    const bStart = b / maxCameras;
    const bEnd = (b + 1) / maxCameras;
    const inBucket = (arr) =>
      arr
        .filter(
          (c) =>
            c.routeProgress >= bStart &&
            (b === maxCameras - 1 ? c.routeProgress <= bEnd : c.routeProgress < bEnd)
        )
        .sort((a, z) => effectiveDistance(a) - effectiveDistance(z));
    const tightBucket = inBucket(inCorridor);
    const wideBucket = inBucket(bucketPool);
    const combinedBucket = [...tightBucket];
    for (const c of wideBucket) {
      if (!combinedBucket.some((ex) => ex.id === c.id)) combinedBucket.push(c);
    }
    for (const c of combinedBucket.slice(0, 4)) {
      if (probeMap.size >= MAX_PROBE_POOL) break;
      probeMap.set(c.id, c);
    }
  }
  const backfillSorted = [...bucketPool].sort((a, z) => effectiveDistance(a) - effectiveDistance(z));
  for (const c of backfillSorted) {
    if (probeMap.size >= MAX_PROBE_POOL) break;
    if (!probeMap.has(c.id)) probeMap.set(c.id, c);
  }

  const poolToProbe = Array.from(probeMap.values());
  const probeResults = await Promise.all(poolToProbe.map((c) => probeCameraImage(c)));

  let filteredUnavailableCount = 0;
  const probeById = new Map();
  for (let i = 0; i < poolToProbe.length; i += 1) {
    const cam = poolToProbe[i];
    const res = probeResults[i];
    if (res.ok) {
      probeById.set(cam.id, res);
    } else {
      filteredUnavailableCount += 1;
    }
  }

  const workingCandidates = poolToProbe.filter((c) => probeById.has(c.id));
  const workingInCorridor = workingCandidates.filter((c) => c.distanceMiles <= corridorMiles);
  const workingPool = workingCandidates.length > 0 ? workingCandidates : bucketPool;
  const workingCorridor = workingCandidates.length > 0 ? workingInCorridor : inCorridor;

  const qualityScore = (c) => {
    const p = probeById.get(c.id);
    return effectiveDistance(c) - (p?.isHd ? 0.55 : 0);
  };

  const chosen = [];
  const chosenIds = new Set();
  const tooClose = (cand) =>
    chosen.some((ex) => haversineMiles(ex.lat, ex.lng, cand.lat, cand.lng) < 1.5);

  for (let b = 0; b < maxCameras; b += 1) {
    const bStart = b / maxCameras;
    const bEnd = (b + 1) / maxCameras;
    const inBucket = (arr) =>
      arr
        .filter(
          (c) =>
            !chosenIds.has(c.id) &&
            c.routeProgress >= bStart &&
            (b === maxCameras - 1 ? c.routeProgress <= bEnd : c.routeProgress < bEnd)
        )
        .sort((a, z) => qualityScore(a) - qualityScore(z));
    const tightBucket = inBucket(workingCorridor);
    const bucket = tightBucket.length > 0 ? tightBucket : inBucket(workingPool);
    const pick = bucket.find((c) => !tooClose(c)) || bucket[0];
    if (pick) {
      chosen.push(pick);
      chosenIds.add(pick.id);
    }
  }

  if (chosen.length < maxCameras) {
    const rest = workingCorridor
      .filter((c) => !chosenIds.has(c.id))
      .sort((a, z) => qualityScore(a) - qualityScore(z));
    for (const c of rest) {
      if (chosen.length >= maxCameras) break;
      if (!tooClose(c)) {
        chosen.push(c);
        chosenIds.add(c.id);
      }
    }
  }

  if (chosen.length < Math.min(4, maxCameras)) {
    const restWide = workingPool
      .filter((c) => !chosenIds.has(c.id))
      .sort((a, z) => qualityScore(a) - qualityScore(z));
    for (const c of restWide) {
      if (chosen.length >= Math.min(4, maxCameras)) break;
      if (!tooClose(c)) {
        chosen.push(c);
        chosenIds.add(c.id);
      }
    }
  }

  chosen.sort((a, b) => a.routeProgress - b.routeProgress);
  const cameras = chosen.map((c) => ({
    ...c,
    sectionLabel:
      c.routeProgress <= 0.2 ? 'Near Start' : c.routeProgress >= 0.8 ? 'Near Home' : 'Along Route',
  }));

  return { cameras, addedSources, filteredUnavailableCount };
}
