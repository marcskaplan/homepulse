import { GoogleGenAI } from '@google/genai';

const MODEL = 'gemini-2.5-flash';

function getClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey.trim() === '') return null;
  return new GoogleGenAI({ apiKey: apiKey.trim() });
}

export function isGeminiConfigured() {
  return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim() !== '');
}

function parseDataUrl(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const trimmed = dataUrl.trim();
  const match = trimmed.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (match) {
    return { mimeType: match[1], data: match[2] };
  }
  // Support raw base64 string fallback (assume jpeg)
  if (/^[A-Za-z0-9+/=\s]+$/.test(trimmed) && trimmed.length > 64) {
    return { mimeType: 'image/jpeg', data: trimmed.replace(/\s+/g, '') };
  }
  return null;
}

function safeJsonParse(text) {
  if (!text || typeof text !== 'string') return null;
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function clampNum(value, min, max, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(max, Math.max(min, n)) * 10) / 10;
}

export async function analyzeSnowfall({
  baselineImageBase64,
  previousImageBase64,
  currentImageBase64,
  previousTotalDepthInches,
  previousMeasuredAt,
  isHourlyCheck = false,
  scaleReferenceNote,
  weather,
}) {
  const weatherHourlySnow = clampNum(weather?.snowfall1hInches ?? 0, 0, 24, 0);
  const weatherSnow = clampNum(weather?.snowfall24hInches ?? 0, 0, 120, 0);
  const weatherDepth = clampNum(weather?.snowDepthInches ?? 0, 0, 240, 0);
  const tempF = clampNum(weather?.temperatureF ?? 32, -80, 130, 32);
  const prevDepthNum = Number.isFinite(Number(previousTotalDepthInches))
    ? clampNum(previousTotalDepthInches, 0, 240, 0)
    : null;

  const ai = getClient();
  const baseImg = parseDataUrl(baselineImageBase64);
  const prevImg = parseDataUrl(previousImageBase64);
  const currImg = parseDataUrl(currentImageBase64);

  if (!ai || (!currImg && !prevImg && !baseImg)) {
    const reasonParts = [];
    if (!ai) {
      reasonParts.push('Visual analysis key is not yet configured, so this estimate relies on nearby station data.');
    } else {
      reasonParts.push('No camera frame was available for this check, so this estimate uses nearby station measurements.');
    }
    if (scaleReferenceNote) {
      reasonParts.push(`Saved scale reference: "${scaleReferenceNote.slice(0, 160)}".`);
    }
    reasonParts.push(
      `Nearby conditions: ${weatherHourlySnow.toFixed(1)}"/hr, ${weatherSnow.toFixed(1)}" (24h), ${weatherDepth.toFixed(1)}" snowpack at ${tempF.toFixed(1)}°F.`
    );
    return {
      hourlySnowInches: weatherHourlySnow,
      newSnowInches: weatherSnow,
      totalDepthInches: Math.max(weatherDepth, weatherSnow),
      weatherHourlySnowInches: weatherHourlySnow,
      weatherApiSnowInches: weatherSnow,
      temperatureF: tempF,
      confidence: currImg && ai ? 'Medium' : 'Station Only',
      reasoning: reasonParts.join(' ').slice(0, 780),
      mode: ai ? 'weather_fallback' : 'fallback',
    };
  }

  const prevContext = prevDepthNum !== null
    ? `Previous recorded total snowpack depth: ${prevDepthNum.toFixed(1)}"${previousMeasuredAt ? ` (at ${previousMeasuredAt})` : ''}.`
    : 'No previous snowpack reading recorded yet.';

  const parts = [
    {
      text: [
        'You are a careful winter-property analyst estimating snow accumulation from security camera snapshots.',
        isHourlyCheck
          ? 'This is an automated hourly check. Compare the provided images in order and estimate ALL THREE:'
          : 'Compare the provided images in order and estimate ALL THREE:',
        '1. hourlySnowInches: fresh snow accumulated in the last ~1 hour since the previous snapshot (0.0 if no visible increase).',
        '2. newSnowInches: fresh snow accumulated over the last ~24 hours.',
        '3. totalDepthInches: total snowpack depth on horizontal surfaces in the current frame.',
        'Avoid wild jumps on dark, infrared/night-vision, foggy, or snow-obscured frames — stay close to the previous depth and nearby weather station when visibility is poor, and lower confidence accordingly.',
        prevContext,
        `Scale reference note provided by owner: ${scaleReferenceNote || 'None provided — look for deck boards, steps, railings, furniture, or stakes.'}`,
        `Nearby weather cross-check (Open-Meteo): ${weatherHourlySnow}" last 1h snowfall, ${weatherSnow}" 24h snowfall, ${weatherDepth}" reported snow depth, ${tempF}°F, ${weather?.conditionLabel || 'unknown conditions'}.`,
        'Return ONLY strict JSON with these keys: hourlySnowInches (number, 1 decimal), newSnowInches (number, 1 decimal), totalDepthInches (number, 1 decimal), confidence ("High" | "Medium" | "Low"), reasoning (concise 1-3 sentence explanation citing visual cues and weather cross-check, under 500 chars).',
      ].join('\n'),
    },
  ];

  if (baseImg) {
    parts.push({ text: 'Image: Snow-free baseline reference (0 inches)' });
    parts.push({ inlineData: baseImg });
  }
  if (prevImg) {
    parts.push({ text: previousMeasuredAt ? `Image: Previous snapshot (${previousMeasuredAt})` : 'Image: Previous snapshot' });
    parts.push({ inlineData: prevImg });
  }
  if (currImg) {
    parts.push({ text: 'Image: Current snapshot (now)' });
    parts.push({ inlineData: currImg });
  }

  const response = await ai.models.generateContent({
    model: MODEL,
    contents: [{ role: 'user', parts }],
    config: { responseMimeType: 'application/json', temperature: 0.2 },
  });

  const parsed = safeJsonParse(response.text);
  if (!parsed) {
    return {
      hourlySnowInches: weatherHourlySnow,
      newSnowInches: weatherSnow,
      totalDepthInches: Math.max(weatherDepth, weatherSnow),
      weatherHourlySnowInches: weatherHourlySnow,
      weatherApiSnowInches: weatherSnow,
      temperatureF: tempF,
      confidence: 'Low',
      reasoning: `Could not parse visual estimate; fell back to nearby weather reading (${weatherHourlySnow}"/hr, ${weatherSnow}" 24h, ${tempF}°F).`,
      mode: 'parse_fallback',
    };
  }

  const confidenceRaw = String(parsed.confidence || 'Medium');
  const confidence = ['High', 'Medium', 'Low'].includes(confidenceRaw) ? confidenceRaw : 'Medium';

  return {
    hourlySnowInches: clampNum(parsed.hourlySnowInches, 0, 24, weatherHourlySnow),
    newSnowInches: clampNum(parsed.newSnowInches, 0, 120, weatherSnow),
    totalDepthInches: clampNum(parsed.totalDepthInches, 0, 240, Math.max(weatherDepth, weatherSnow)),
    weatherHourlySnowInches: weatherHourlySnow,
    weatherApiSnowInches: weatherSnow,
    temperatureF: tempF,
    confidence,
    reasoning: String(parsed.reasoning || 'Estimated from camera frame comparison and nearby weather cross-check.').slice(0, 780),
    mode: 'gemini',
  };
}

function heuristicExtractEntities(notes = '') {
  const lower = String(notes).toLowerCase();
  const entities = [];

  const vehicleMatches = [
    ['plow', 'Snowplow'],
    ['ups', 'UPS van'],
    ['fedex', 'FedEx truck'],
    ['amazon', 'Amazon van'],
    ['truck', 'Truck'],
    ['suv', 'SUV'],
    ['van', 'Delivery van'],
    ['car', 'Car'],
    ['boat', 'Boat'],
    ['snowmobile', 'Snowmobile'],
  ];
  for (const [kw, label] of vehicleMatches) {
    if (lower.includes(kw)) {
      entities.push({ type: 'vehicle', label, detail: `${label} spotted` });
      break;
    }
  }

  const animalMatches = [
    ['deer', 'Deer'],
    ['fox', 'Fox'],
    ['bear', 'Bear'],
    ['elk', 'Elk'],
    ['moose', 'Moose'],
    ['dog', 'Dog'],
    ['cat', 'Cat'],
    ['coyote', 'Coyote'],
    ['raccoon', 'Raccoon'],
    ['turkey', 'Turkey'],
    ['eagle', 'Eagle'],
    ['bird', 'Bird'],
    ['squirrel', 'Squirrel'],
  ];
  for (const [kw, label] of animalMatches) {
    if (lower.includes(kw)) {
      const numMatch = lower.match(new RegExp(`(\\d+)\\s+${kw}`));
      const count = numMatch ? Math.min(20, Math.max(1, Number(numMatch[1]))) : 1;
      for (let i = 0; i < count; i += 1) {
        entities.push({ type: 'animal', label, detail: count > 1 ? `${label} (${i + 1} of ${count})` : `${label} spotted` });
      }
    }
  }

  if (/\b(person|driver|neighbor|contractor|walker|hiker|man|woman|delivery|courier|mail|worker|plow guy|guest|kid|someone)\b/.test(lower)) {
    entities.push({ type: 'person', label: 'Person', detail: 'Person visible in frame' });
  }

  if (/\b(package|box|parcel|delivery)\b/.test(lower)) {
    entities.push({ type: 'other', label: 'Package', detail: 'Package activity noted' });
  }

  if (entities.length === 0 && lower.trim().length > 0) {
    entities.push({ type: 'other', label: 'Motion', detail: String(notes).slice(0, 80) });
  }

  const hasNotable = /\b(unusual|stranger|break|open|ajar|damage|tree|branch|leak|bear|midnight|alarm)\b/.test(lower);
  const eventType = entities.some((e) => e.type === 'person')
    ? 'person'
    : entities.some((e) => e.type === 'vehicle')
      ? 'vehicle'
      : entities.some((e) => e.type === 'animal')
        ? 'animal'
        : 'motion';

  return {
    eventType,
    entities: entities.slice(0, 12),
    summary: (String(notes).trim() || `Motion activity detected (${eventType}).`).slice(0, 480),
    notable: hasNotable,
    mode: 'heuristic',
  };
}

export async function analyzeEventFrame({ cameraName, imageBase64, notes, occurredAt }) {
  const ai = getClient();
  const img = parseDataUrl(imageBase64);

  if (!ai) {
    return heuristicExtractEntities(notes || `Activity captured on ${cameraName || 'camera'}.`);
  }

  const parts = [
    {
      text: [
        `Analyze this lakehouse camera event from camera "${cameraName || 'Camera'}" at ${occurredAt || 'unknown time'}.`,
        notes ? `Additional event context/notes: ${notes}` : '',
        'Extract all visible or described entities cleanly. Allowed entity types: "person", "vehicle", "animal", "other".',
        'For animals, set label to the species (e.g., "Deer", "Fox", "Bear"). For vehicles, set concise descriptor (e.g., "White pickup", "UPS van", "Snowplow").',
        'Return ONLY strict JSON: { "eventType": "person|vehicle|animal|motion", "entities": [{ "type": "person|vehicle|animal|other", "label": "short label", "detail": "brief distinguishing detail for cross-camera matching" }], "summary": "1 concise sentence (max 240 chars)", "notable": boolean }.',
      ]
        .filter(Boolean)
        .join('\n'),
    },
  ];
  if (img) {
    parts.push({ inlineData: img });
  }

  const response = await ai.models.generateContent({
    model: MODEL,
    contents: [{ role: 'user', parts }],
    config: { responseMimeType: 'application/json', temperature: 0.1 },
  });

  const parsed = safeJsonParse(response.text);
  if (!parsed) {
    return heuristicExtractEntities(notes || `Activity captured on ${cameraName || 'camera'}.`);
  }

  const allowedTypes = new Set(['person', 'vehicle', 'animal', 'other']);
  const entities = Array.isArray(parsed.entities)
    ? parsed.entities.slice(0, 12).map((e) => ({
        type: allowedTypes.has(e?.type) ? e.type : 'other',
        label: String(e?.label || 'Item').slice(0, 48),
        detail: String(e?.detail || '').slice(0, 120),
      }))
    : [];

  return {
    eventType: String(parsed.eventType || 'motion').slice(0, 40),
    entities,
    summary: String(parsed.summary || 'Activity detected.').slice(0, 480),
    notable: Boolean(parsed.notable),
    mode: 'gemini',
  };
}

function deterministicSynthesize({ lakehouseName, dateKey, events, snowMeasurement, weather }) {
  const sorted = [...events].sort((a, b) => String(a.occurredAt || '').localeCompare(String(b.occurredAt || '')));

  // Simple time-window cross-camera visit clustering (within 10 minutes sharing a primary entity category)
  const clusters = [];
  for (const ev of sorted) {
    const evTime = Date.parse(ev.occurredAt || ev.createdAt || '') || 0;
    const primaryTypes = new Set((ev.entities || []).map((e) => e.type));
    const labels = (ev.entities || []).map((e) => e.label.toLowerCase());

    let matched = null;
    for (let i = clusters.length - 1; i >= 0; i -= 1) {
      const c = clusters[i];
      const deltaMin = evTime && c.lastTime ? Math.abs(evTime - c.lastTime) / 60000 : 999;
      if (deltaMin <= 12) {
        const sharesType = [...primaryTypes].some((t) => c.types.has(t));
        const sharesLabel = labels.some((l) => c.labels.has(l));
        if (sharesType && (sharesLabel || c.cameras.size >= 1)) {
          matched = c;
          break;
        }
      }
    }

    if (matched) {
      matched.lastTime = Math.max(matched.lastTime, evTime);
      matched.endTimeStr = ev.occurredAt || matched.endTimeStr;
      matched.cameras.add(ev.cameraName || ev.cameraId || 'Camera');
      matched.summaries.push(ev.summary);
      for (const e of ev.entities || []) {
        matched.types.add(e.type);
        matched.labels.add(e.label.toLowerCase());
        const key = `${e.type}:${e.label.toLowerCase()}`;
        const prevCount = matched.maxEntityCounts.get(key) || 0;
        const currCount = (ev.entities || []).filter((x) => `${x.type}:${x.label.toLowerCase()}` === key).length;
        matched.maxEntityCounts.set(key, Math.max(prevCount, currCount));
      }
      if (ev.notable) matched.notable = true;
    } else {
      const maxEntityCounts = new Map();
      for (const e of ev.entities || []) {
        const key = `${e.type}:${e.label.toLowerCase()}`;
        const currCount = (ev.entities || []).filter((x) => `${x.type}:${x.label.toLowerCase()}` === key).length;
        maxEntityCounts.set(key, Math.max(maxEntityCounts.get(key) || 0, currCount));
      }
      clusters.push({
        startTimeStr: ev.occurredAt || '',
        endTimeStr: ev.occurredAt || '',
        lastTime: evTime,
        cameras: new Set([ev.cameraName || ev.cameraId || 'Camera']),
        types: primaryTypes,
        labels: new Set(labels),
        summaries: [ev.summary],
        maxEntityCounts,
        notable: Boolean(ev.notable),
      });
    }
  }

  let countPeople = 0;
  let countVehicles = 0;
  let countAnimals = 0;
  let countOther = 0;
  const animalCounts = new Map();

  const fmtTime = (iso) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(11, 16) || iso;
    return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  };

  const deduplicatedVisits = clusters.map((c) => {
    for (const [key, cnt] of c.maxEntityCounts.entries()) {
      const [type, label] = key.split(':');
      if (type === 'person') countPeople += cnt;
      else if (type === 'vehicle') countVehicles += cnt;
      else if (type === 'animal') {
        countAnimals += cnt;
        const niceLabel = label.charAt(0).toUpperCase() + label.slice(1);
        animalCounts.set(niceLabel, (animalCounts.get(niceLabel) || 0) + cnt);
      } else {
        countOther += cnt;
      }
    }

    const startLbl = fmtTime(c.startTimeStr);
    const endLbl = fmtTime(c.endTimeStr);
    const timeRange = startLbl === endLbl ? startLbl : `${startLbl} – ${endLbl}`;
    const category = c.types.has('person')
      ? 'person'
      : c.types.has('vehicle')
        ? 'vehicle'
        : c.types.has('animal')
          ? 'animal'
          : 'other';

    return {
      timeRange,
      cameras: [...c.cameras].slice(0, 6),
      category,
      summary: c.summaries[0] + (c.cameras.size > 1 ? ` (Seen across ${c.cameras.size} cameras.)` : ''),
    };
  });

  const animalBreakdown = [...animalCounts.entries()].map(([species, count]) => ({ species, count }));
  const snowNew = clampNum(snowMeasurement?.newSnowInches ?? weather?.snowfall24hInches ?? 0, 0, 120, 0);
  const snowTotal = clampNum(snowMeasurement?.totalDepthInches ?? weather?.snowDepthInches ?? snowNew, 0, 240, snowNew);
  const snowWeather = clampNum(snowMeasurement?.weatherApiSnowInches ?? weather?.snowfall24hInches ?? 0, 0, 120, 0);

  const headline =
    events.length === 0
      ? snowNew > 0
        ? `Quiet day with ~${snowNew.toFixed(1)}" fresh snow`
        : 'Quiet day at the lakehouse'
      : `${deduplicatedVisits.length} visit${deduplicatedVisits.length === 1 ? '' : 's'} logged · ~${snowNew.toFixed(1)}" fresh snow`;

  const parts = [];
  if (snowNew > 0 || snowTotal > 0) {
    parts.push(`Estimated ${snowNew.toFixed(1)}" of fresh snow (${snowTotal.toFixed(1)}" total snowpack; nearby station reports ${snowWeather.toFixed(1)}").`);
  } else {
    parts.push(`No measurable new snow recorded on ${dateKey}.`);
  }

  if (events.length === 0) {
    parts.push(`All cameras at ${lakehouseName} reported a calm day with no notable visitors, vehicles, or wildlife.`);
  } else {
    const camDiff = events.length - deduplicatedVisits.length;
    parts.push(
      `Across ${events.length} raw camera trigger${events.length === 1 ? '' : 's'}, activity consolidated into ${deduplicatedVisits.length} distinct visit${deduplicatedVisits.length === 1 ? '' : 's'}${camDiff > 0 ? ` (deduplicating ${camDiff} overlapping multi-camera sighting${camDiff === 1 ? '' : 's'})` : ''}: ${countVehicles} vehicle${countVehicles === 1 ? '' : 's'}, ${countPeople} person${countPeople === 1 ? '' : 's'}, and ${countAnimals} animal${countAnimals === 1 ? '' : 's'}.`
    );
  }

  return {
    headline: headline.slice(0, 150),
    overviewNarrative: parts.join(' ').slice(0, 1750),
    snowNewInches: snowNew,
    snowTotalInches: snowTotal,
    snowWeatherCrossCheckInches: snowWeather,
    snowNote: String(snowMeasurement?.reasoning || `Cross-checked with nearby station (${snowWeather.toFixed(1)}" / 24h).`).slice(0, 580),
    countPeople,
    countVehicles,
    countAnimals,
    countOther,
    animalBreakdown,
    deduplicatedVisits: deduplicatedVisits.slice(0, 30),
  };
}

export async function synthesizeDailyBrief({ lakehouseName, dateKey, cameras, events, snowMeasurement, weather }) {
  const ai = getClient();
  const baseSnow = deterministicSynthesize({ lakehouseName, dateKey, events, snowMeasurement, weather });

  if (!ai || events.length === 0) {
    return baseSnow;
  }

  const prompt = [
    `You write a crisp, cohesive daily property brief for "${lakehouseName || 'Lakehouse'}" on ${dateKey}.`,
    'CRITICAL TASK — CROSS-CAMERA DEDUPLICATION:',
    'Multiple cameras often catch the same visitor, delivery driver, vehicle, or animal within minutes of each other.',
    'Cluster overlapping sightings across cameras into single distinct visits so counts are NOT double-counted.',
    `Configured cameras: ${(cameras || []).map((c) => `${c.name} (${c.location})`).join(', ') || 'Lakehouse cameras'}.`,
    `Latest snowfall estimate: ${baseSnow.snowNewInches}" fresh, ${baseSnow.snowTotalInches}" total snowpack, weather station ${baseSnow.snowWeatherCrossCheckInches}" (${snowMeasurement?.reasoning || 'no note'}).`,
    `Raw chronological camera events (${events.length} total):`,
    JSON.stringify(
      events.map((e) => ({
        time: e.occurredAt,
        camera: e.cameraName,
        eventType: e.eventType,
        entities: e.entities,
        summary: e.summary,
        notable: e.notable,
      })),
      null,
      2
    ),
    'Return ONLY strict JSON matching:',
    '{ "headline": "short punchy line (<120 chars)", "overviewNarrative": "2-4 sentence property-level overview (<900 chars) weaving snow + activity together cleanly", "snowNote": "1-2 sentences on snowfall & weather cross-check (<350 chars)", "countPeople": int, "countVehicles": int, "countAnimals": int, "countOther": int, "animalBreakdown": [{ "species": "Deer", "count": int }], "deduplicatedVisits": [{ "timeRange": "2:02 PM – 2:05 PM", "cameras": ["Driveway", "Front Porch"], "category": "person|vehicle|animal|other", "summary": "concise unified visit summary" }] }',
  ].join('\n');

  const response = await ai.models.generateContent({
    model: MODEL,
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    config: { responseMimeType: 'application/json', temperature: 0.25 },
  });

  const parsed = safeJsonParse(response.text);
  if (!parsed) return baseSnow;

  return {
    headline: String(parsed.headline || baseSnow.headline).slice(0, 150),
    overviewNarrative: String(parsed.overviewNarrative || baseSnow.overviewNarrative).slice(0, 1750),
    snowNewInches: baseSnow.snowNewInches,
    snowTotalInches: baseSnow.snowTotalInches,
    snowWeatherCrossCheckInches: baseSnow.snowWeatherCrossCheckInches,
    snowNote: String(parsed.snowNote || baseSnow.snowNote).slice(0, 580),
    countPeople: Math.max(0, Math.round(Number(parsed.countPeople ?? baseSnow.countPeople) || 0)),
    countVehicles: Math.max(0, Math.round(Number(parsed.countVehicles ?? baseSnow.countVehicles) || 0)),
    countAnimals: Math.max(0, Math.round(Number(parsed.countAnimals ?? baseSnow.countAnimals) || 0)),
    countOther: Math.max(0, Math.round(Number(parsed.countOther ?? baseSnow.countOther) || 0)),
    animalBreakdown: Array.isArray(parsed.animalBreakdown)
      ? parsed.animalBreakdown.slice(0, 12).map((a) => ({
          species: String(a?.species || 'Wildlife').slice(0, 40),
          count: Math.max(0, Math.round(Number(a?.count) || 0)),
        }))
      : baseSnow.animalBreakdown,
    deduplicatedVisits: Array.isArray(parsed.deduplicatedVisits)
      ? parsed.deduplicatedVisits.slice(0, 30).map((v) => ({
          timeRange: String(v?.timeRange || 'Today').slice(0, 48),
          cameras: Array.isArray(v?.cameras) ? v.cameras.slice(0, 6).map((c) => String(c).slice(0, 60)) : [],
          category: ['person', 'vehicle', 'animal', 'other'].includes(v?.category) ? v.category : 'other',
          summary: String(v?.summary || '').slice(0, 280),
        }))
      : baseSnow.deduplicatedVisits,
  };
}
