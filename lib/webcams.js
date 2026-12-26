/**
 * Public US DOT highway webcam discovery along a driving route or origin-destination corridor.
 * All feeds are free public JSON endpoints with strict HTTPS + host allowlists and 15-min caching.
 */

const CACHE_TTL_MS = 15 * 60 * 1000;
const FAILURE_COOLDOWN_MS = 10 * 60 * 1000;
const feedCache = new Map();
const feedFailureCooldown = new Map();

const CARS511_QUERY = `query MapFeatures($input: MapFeaturesArgs!) {
  mapFeaturesQuery(input: $input) {
    mapFeatures {
      title
      uri
      features { geometry }
      __typename
      ... on Camera { active views(limit: 1) { category ... on CameraView { url } } }
    }
    error { message }
  }
}`;

export function decodePolyline(encoded) {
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
    const dlat = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lat += dlat;

    shift = 0;
    result = 0;
    do {
      if (index >= encoded.length) return points;
      b = encoded.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    const dlng = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lng += dlng;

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

function isAllowedImageUrl(rawUrl, allowedHosts) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return allowedHosts.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

function boundsIntersect(a, b) {
  // Each bounds: [south, north, west, east]
  return a[0] <= b[1] && a[1] >= b[0] && a[2] <= b[3] && a[3] >= b[2];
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

async function fetchJson(url, options = {}) {
  const { timeoutMs = 8000, headers, ...rest } = options;
  const res = await fetch(url, {
    ...rest,
    headers: {
      'User-Agent': 'HomePulse/1.0 (homepulse.cloud.run)',
      Accept: 'application/json',
      ...(headers || {}),
    },
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return res.json();
}

async function fetchCars511Feed(baseUrl, idPrefix, agency, bounds, allowedHosts) {
  const [south, north, west, east] = bounds;
  const data = await fetchJson(`${baseUrl}/api/graphql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Referer: `${baseUrl}/` },
    body: JSON.stringify({
      query: CARS511_QUERY,
      variables: {
        input: {
          north,
          south,
          east,
          west,
          zoom: 16,
          layerSlugs: ['normalCameras'],
          nonClusterableUris: null,
        },
      },
    }),
  });
  const features = data?.data?.mapFeaturesQuery?.mapFeatures;
  if (!Array.isArray(features)) return [];
  const cams = [];
  for (const feat of features) {
    if (!feat?.active) continue;
    const geom = feat?.features?.[0]?.geometry;
    let coords = null;
    if (typeof geom === 'string') {
      try {
        coords = JSON.parse(geom)?.coordinates;
      } catch {
        coords = null;
      }
    } else if (geom?.coordinates) {
      coords = geom.coordinates;
    }
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const lng = Number(coords[0]);
    const lat = Number(coords[1]);
    if (!pointInBounds(lat, lng, bounds)) continue;
    const viewUrl = feat?.views?.[0]?.url;
    if (!isAllowedImageUrl(viewUrl, allowedHosts)) continue;
    cams.push({
      id: `${idPrefix}-${String(feat.uri || `${lat},${lng}`).slice(-60)}`,
      name: String(feat.title || `${agency} Camera`).trim().slice(0, 120),
      agency,
      lat,
      lng,
      imageUrl: String(viewUrl).trim(),
    });
  }
  return cams;
}

async function fetchCarsTgFeed(apiUrl, idPrefix, agency, bounds, allowedHosts) {
  const rows = await fetchJson(apiUrl);
  if (!Array.isArray(rows)) return [];
  const cams = [];
  for (const r of rows) {
    if (r?.public === false) continue;
    const lat = Number(r?.location?.latitude);
    const lng = Number(r?.location?.longitude);
    if (!pointInBounds(lat, lng, bounds)) continue;
    let imageUrl = '';
    let streamUrl = '';
    const streamHosts = [
      'video.dot.state.mn.us',
      'video.iowadot.gov',
      'cocam.carsprogram.org',
      'public.carsprogram.org',
    ];
    for (const v of r?.views || []) {
      const preview = String(v?.videoPreviewUrl || '').trim();
      const fallback = String(v?.url || '').trim();
      const cand = preview || (/\.m3u8(\?|$)/i.test(fallback) ? '' : fallback);
      if (!imageUrl && cand && isAllowedImageUrl(cand, allowedHosts)) {
        imageUrl = cand;
      }
      if (!streamUrl && /\.m3u8(\?|$)/i.test(fallback)) {
        const httpsStream = fallback.replace(/^http:\/\//i, 'https://');
        if (isAllowedImageUrl(httpsStream, streamHosts)) {
          streamUrl = httpsStream;
        }
      }
    }
    if (!imageUrl) continue;
    cams.push({
      id: `${idPrefix}-${String(r.id || `${lat},${lng}`).slice(0, 64)}`,
      name: String(r.name || `${agency} Camera`).trim().slice(0, 120),
      agency,
      lat,
      lng,
      imageUrl,
      ...(streamUrl ? { streamUrl } : {}),
    });
  }
  return cams;
}

const CALTRANS_DISTRICTS = [
  { d: 1, bounds: [38.7, 42.1, -124.5, -122.4] },
  { d: 2, bounds: [39.6, 42.1, -123.5, -119.9] },
  { d: 3, bounds: [38.0, 40.3, -122.6, -119.9] },
  { d: 4, bounds: [36.9, 38.9, -123.6, -121.2] },
  { d: 5, bounds: [34.2, 37.3, -122.3, -119.4] },
  { d: 6, bounds: [34.7, 37.5, -121.0, -118.0] },
  { d: 7, bounds: [33.7, 34.9, -119.5, -117.6] },
  { d: 8, bounds: [33.2, 35.8, -117.8, -114.1] },
  { d: 9, bounds: [35.0, 38.7, -119.7, -115.6] },
  { d: 10, bounds: [36.8, 38.8, -121.6, -119.3] },
  { d: 11, bounds: [32.5, 33.6, -117.6, -114.4] },
  { d: 12, bounds: [33.3, 34.0, -118.2, -117.4] },
];

const FEEDS = [
  {
    key: 'nysdot',
    name: 'NYSDOT 511NY',
    bounds: [40.4, 45.1, -79.9, -71.7],
    async load() {
      const data = await fetchJson('https://api-511x-nysdot.carsprogram.org/cameras/map-features');
      const feats = Array.isArray(data?.features) ? data.features : [];
      const cams = [];
      for (const f of feats) {
        const props = f?.properties || {};
        if (props.public === false) continue;
        if (String(props.cameraOwner || '').toLowerCase() === 'nyc dot') continue;
        const coords = f?.geometry?.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) continue;
        const lng = Number(coords[0]);
        const lat = Number(coords[1]);
        if (!pointInBounds(lat, lng, this.bounds)) continue;
        let imageUrl = '';
        for (const v of props.views || []) {
          if (!v || v.broken) continue;
          const cand = String(v.videoPreviewUrl || v.url || '').trim();
          if (
            cand.startsWith('https://public.carsprogram.org/cameras/NYSDOT/') &&
            isAllowedImageUrl(cand, ['public.carsprogram.org'])
          ) {
            imageUrl = cand;
            break;
          }
        }
        if (!imageUrl) continue;
        cams.push({
          id: `ny511-${props.id ?? `${lat.toFixed(4)},${lng.toFixed(4)}`}`,
          name: String(props.name || 'NYSDOT Camera').trim().slice(0, 120),
          agency: 'NYSDOT 511NY',
          lat,
          lng,
          imageUrl,
        });
      }
      return cams;
    },
  },
  {
    key: 'nycdot',
    name: 'NYC DOT',
    bounds: [40.48, 40.92, -74.26, -73.68],
    async load() {
      const rows = await fetchJson('https://webcams.nyctmc.org/api/cameras');
      if (!Array.isArray(rows)) return [];
      const cams = [];
      for (const r of rows) {
        if (String(r?.isOnline) !== 'true') continue;
        const lat = Number(r.latitude);
        const lng = Number(r.longitude);
        const imageUrl = String(r.imageUrl || '').trim();
        if (!pointInBounds(lat, lng, this.bounds)) continue;
        if (!isAllowedImageUrl(imageUrl, ['webcams.nyctmc.org'])) continue;
        cams.push({
          id: `nycdot-${String(r.id || `${lat},${lng}`).slice(0, 64)}`,
          name: String(r.name || 'NYC DOT Camera').trim().slice(0, 120),
          agency: 'NYC DOT',
          lat,
          lng,
          imageUrl,
        });
      }
      return cams;
    },
  },
  {
    key: 'massdot',
    name: 'MassDOT 511',
    bounds: [41.2, 42.9, -73.5, -69.9],
    load() {
      return fetchCars511Feed('https://mass511.com', 'ma511', 'MassDOT 511', this.bounds, [
        'public.carsprogram.org',
        'mass511.com',
      ]);
    },
  },
  {
    key: 'mn511',
    name: 'Minnesota 511',
    bounds: [43.4, 49.4, -97.3, -89.4],
    load() {
      return fetchCarsTgFeed(
        'https://mntg.carsprogram.org/cameras_v1/api/cameras',
        'mn511',
        'Minnesota 511',
        this.bounds,
        ['public.carsprogram.org']
      );
    },
  },
  {
    key: 'ia511',
    name: 'Iowa 511',
    bounds: [40.3, 43.6, -96.7, -90.1],
    load() {
      return fetchCarsTgFeed(
        'https://iatg.carsprogram.org/cameras_v1/api/cameras',
        'ia511',
        'Iowa 511',
        this.bounds,
        ['atmsqf.iowadot.gov', 'public.carsprogram.org']
      );
    },
  },
  {
    key: 'cdot',
    name: 'Colorado CDOT',
    bounds: [36.9, 41.1, -109.1, -102.0],
    load() {
      return fetchCarsTgFeed(
        'https://cotg.carsprogram.org/cameras_v1/api/cameras',
        'cdot',
        'Colorado CDOT',
        this.bounds,
        ['cocam.carsprogram.org']
      );
    },
  },
  {
    key: 'mdchart',
    name: 'Maryland CHART',
    bounds: [37.9, 39.8, -79.5, -75.0],
    async load() {
      const data = await fetchJson(
        'https://chartexp1.sha.maryland.gov/CHARTExportClientService/getCameraMapDataJSON.do'
      );
      const rows = Array.isArray(data?.data) ? data.data : [];
      const cams = [];
      for (const r of rows) {
        if (String(r?.commMode || '').toUpperCase() !== 'ONLINE') continue;
        const id = String(r?.id || '').trim();
        if (!/^[A-Za-z0-9_-]{4,80}$/.test(id)) continue;
        const lat = Number(r.lat);
        const lng = Number(r.lon);
        if (!pointInBounds(lat, lng, this.bounds)) continue;
        const imageUrl = `https://chart.maryland.gov/thumbnails/${id}.jpg`;
        if (!isAllowedImageUrl(imageUrl, ['chart.maryland.gov'])) continue;
        cams.push({
          id: `md-${id}`,
          name: String(r.name || r.description || 'MD CHART Camera').trim().slice(0, 120),
          agency: 'Maryland CHART',
          lat,
          lng,
          imageUrl,
        });
      }
      return cams;
    },
  },
  {
    key: 'wsdot',
    name: 'WSDOT',
    bounds: [45.5, 49.1, -124.8, -116.9],
    async load() {
      const url =
        'https://www.wsdot.wa.gov/arcgis/rest/services/Production/WSDOTTrafficCameras/MapServer/0/query?where=1%3D1&outFields=CameraID,CameraTitl,ImageURL&outSR=4326&f=json';
      const data = await fetchJson(url);
      const feats = Array.isArray(data?.features) ? data.features : [];
      const cams = [];
      for (const f of feats) {
        const attrs = f?.attributes || {};
        const geom = f?.geometry || {};
        const lat = Number(geom.y);
        const lng = Number(geom.x);
        const imageUrl = String(attrs.ImageURL || '').trim().replace(/^http:\/\//i, 'https://');
        if (!pointInBounds(lat, lng, this.bounds)) continue;
        if (!isAllowedImageUrl(imageUrl, ['images.wsdot.wa.gov'])) continue;
        cams.push({
          id: `wa-${attrs.CameraID ?? `${lat.toFixed(4)},${lng.toFixed(4)}`}`,
          name: String(attrs.CameraTitl || 'WSDOT Camera').trim().slice(0, 120),
          agency: 'WSDOT',
          lat,
          lng,
          imageUrl,
        });
      }
      return cams;
    },
  },
  {
    key: 'alertca',
    name: 'ALERTCalifornia',
    bounds: [32.5, 42.1, -124.5, -114.1],
    async load() {
      const data = await fetchJson(
        'https://cameras.alertcalifornia.org/public-camera-data/all_cameras-v3.json'
      );
      const feats = Array.isArray(data?.features) ? data.features : [];
      const nowSec = Math.floor(Date.now() / 1000);
      const cams = [];
      for (const f of feats) {
        const p = f?.properties || {};
        if (p.state && String(p.state).toUpperCase() !== 'CA') continue;
        const ts = Number(p.last_frame_ts);
        if (!Number.isFinite(ts) || nowSec - ts > 6 * 3600) continue;
        const sid = Array.isArray(p.stream_ids) ? String(p.stream_ids[0] || '').trim() : '';
        if (!/^[A-Za-z0-9._-]{2,80}$/.test(sid)) continue;
        const coords = f?.geometry?.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) continue;
        const lng = Number(coords[0]);
        const lat = Number(coords[1]);
        if (!pointInBounds(lat, lng, this.bounds)) continue;
        const imageUrl = `https://cameras.alertcalifornia.org/public-camera-data/${encodeURIComponent(sid)}/latest-frame.jpg`;
        if (!isAllowedImageUrl(imageUrl, ['cameras.alertcalifornia.org'])) continue;
        cams.push({
          id: `alertca-${String(p.id || sid).slice(0, 64)}`,
          name: String(p.name || 'ALERTCalifornia Camera').trim().slice(0, 120),
          agency: 'ALERTCalifornia',
          kind: 'lookout',
          lat,
          lng,
          imageUrl,
        });
      }
      return cams;
    },
  },
  ...CALTRANS_DISTRICTS.map(({ d, bounds }) => {
    const dd = String(d).padStart(2, '0');
    return {
      key: `caltrans-d${dd}`,
      name: `Caltrans D${d}`,
      caltransDistrict: d,
      bounds,
      async load() {
        const data = await fetchJson(
          `https://cwwp2.dot.ca.gov/data/d${d}/cctv/cctvStatusD${dd}.json`,
          { timeoutMs: 3500 }
        );
        const rows = Array.isArray(data?.data) ? data.data : [];
        const cams = [];
        for (const r of rows) {
          const c = r?.cctv;
          if (!c || String(c.inService) !== 'true') continue;
          const lat = Number(c?.location?.latitude);
          const lng = Number(c?.location?.longitude);
          const staticData = c?.imageData?.static || {};
          const imageUrl = String(staticData.currentImageURL || '').trim();
          if (!pointInBounds(lat, lng, bounds)) continue;
          if (!isAllowedImageUrl(imageUrl, ['cwwp2.dot.ca.gov'])) continue;

          const streamRaw = String(c?.imageData?.streamingVideoURL || '')
            .trim()
            .replace(/^http:\/\//i, 'https://');
          const streamUrl =
            streamRaw &&
            /\.m3u8(\?|$)/i.test(streamRaw) &&
            isAllowedImageUrl(streamRaw, ['wzmedia.dot.ca.gov'])
              ? streamRaw
              : '';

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
                .filter((u) => u && isAllowedImageUrl(u, ['cwwp2.dot.ca.gov']))
            )
          );

          cams.push({
            id: `ca-d${dd}-${c.index ?? `${lat.toFixed(4)},${lng.toFixed(4)}`}`,
            name: String(c?.location?.locationName || `Caltrans D${d} Camera`).trim().slice(0, 120),
            agency: `Caltrans D${d}`,
            lat,
            lng,
            imageUrl,
            ...(streamUrl ? { streamUrl } : {}),
            ...(timelapseUrls.length >= 2 ? { timelapseUrls } : {}),
          });
        }
        return cams;
      },
    };
  }),
];

async function getCachedFeedCameras(feed) {
  const hit = feedCache.get(feed.key);
  if (hit && Date.now() < hit.expiresAt) {
    return hit.cameras;
  }
  const cameras = await feed.load();
  feedCache.set(feed.key, { expiresAt: Date.now() + CACHE_TTL_MS, cameras });
  return cameras;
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

export async function findWebcamsAlongRoute({
  origin,
  destination,
  encodedPolyline = '',
  maxCameras = 12,
}) {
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

  const sampleTouchesBounds = (bounds) =>
    sampled.some((pt) =>
      pointInBounds(pt.lat, pt.lng, [
        bounds[0] - pad,
        bounds[1] + pad,
        bounds[2] - pad,
        bounds[3] + pad,
      ])
    );

  const matchingFeeds = FEEDS.filter((f) =>
    f.caltransDistrict ? sampleTouchesBounds(f.bounds) : boundsIntersect(f.bounds, routeBox)
  );
  if (matchingFeeds.length === 0) {
    return { cameras: [], sourcesChecked: [], corridorMiles: 0, clientCaltransDistricts: [] };
  }

  const nowMs = Date.now();
  const feedsToFetch = [];
  const clientCaltransDistricts = [];
  for (const feed of matchingFeeds) {
    if (feed.caltransDistrict) {
      const cooldownUntil = feedFailureCooldown.get(feed.key) || 0;
      if (nowMs < cooldownUntil) {
        clientCaltransDistricts.push(feed.caltransDistrict);
        continue;
      }
    }
    feedsToFetch.push(feed);
  }

  const settled = await Promise.allSettled(feedsToFetch.map((f) => getCachedFeedCameras(f)));
  const sourcesChecked = [];
  const seen = new Set();
  const candidates = [];

  for (let i = 0; i < feedsToFetch.length; i += 1) {
    const feed = feedsToFetch[i];
    const res = settled[i];
    if (res.status !== 'fulfilled') {
      console.warn(`[webcams] ${feed.name} failed:`, res.reason?.message || res.reason);
      if (feed.caltransDistrict) {
        feedFailureCooldown.set(feed.key, Date.now() + FAILURE_COOLDOWN_MS);
        clientCaltransDistricts.push(feed.caltransDistrict);
      }
      continue;
    }
    sourcesChecked.push(feed.name);
    for (const cam of res.value) {
      if (!pointInBounds(cam.lat, cam.lng, routeBox)) continue;
      const dedupeKey = `${cam.lat.toFixed(4)},${cam.lng.toFixed(4)}`;
      if (seen.has(dedupeKey) || seen.has(cam.id)) continue;
      seen.add(dedupeKey);
      seen.add(cam.id);

      let minMiles = Infinity;
      let closestIdx = 0;
      for (let pIdx = 0; pIdx < sampled.length; pIdx += 1) {
        const d = haversineMiles(cam.lat, cam.lng, sampled[pIdx].lat, sampled[pIdx].lng);
        if (d < minMiles) {
          minMiles = d;
          closestIdx = pIdx;
        }
      }
      candidates.push({
        ...cam,
        distanceMiles: Math.round(minMiles * 10) / 10,
        routeProgress: sampled.length > 1 ? closestIdx / (sampled.length - 1) : 0,
      });
    }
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
    return {
      cameras: [],
      sourcesChecked: Array.from(new Set(sourcesChecked)),
      corridorMiles,
      clientCaltransDistricts: Array.from(new Set(clientCaltransDistricts)),
    };
  }

  // Spread cameras evenly across routeProgress buckets (0..1), preferring highway DOT cams & live HLS streams
  const effectiveDistance = (c) =>
    c.distanceMiles + (c.kind === 'lookout' ? 1.2 : 0) - (c.streamUrl ? 1.2 : 0);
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
        .sort((a, z) => effectiveDistance(a) - effectiveDistance(z));
    const tightBucket = inBucket(inCorridor);
    const bucket = tightBucket.length > 0 ? tightBucket : inBucket(bucketPool);
    const pick = bucket.find((c) => !tooClose(c)) || bucket[0];
    if (pick) {
      chosen.push(pick);
      chosenIds.add(pick.id);
    }
  }

  // Backfill up to maxCameras if some buckets were empty
  if (chosen.length < maxCameras) {
    const rest = inCorridor
      .filter((c) => !chosenIds.has(c.id))
      .sort((a, z) => effectiveDistance(a) - effectiveDistance(z));
    for (const c of rest) {
      if (chosen.length >= maxCameras) break;
      if (!tooClose(c)) {
        chosen.push(c);
        chosenIds.add(c.id);
      }
    }
  }

  if (chosen.length < Math.min(4, maxCameras)) {
    const restWide = bucketPool
      .filter((c) => !chosenIds.has(c.id))
      .sort((a, z) => effectiveDistance(a) - effectiveDistance(z));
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

  return {
    cameras,
    sourcesChecked: Array.from(new Set(sourcesChecked)),
    corridorMiles,
    clientCaltransDistricts: Array.from(new Set(clientCaltransDistricts)),
  };
}
