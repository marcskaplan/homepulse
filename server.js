import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { OAuth2Client } from 'google-auth-library';
import { fetchLakehouseForecast, fetchLakehouseHistory, fetchLakehouseWeather, searchLocations, validateCoords } from './lib/weather.js';
import { fetchLakehouseHazards, fetchSnowSensors } from './lib/sierra.js';
import {
  analyzeEventFrame,
  analyzeSnowfall,
  getGeminiHealth,
  isGeminiConfigured,
  isGeminiVisionActive,
  synthesizeDailyBrief,
} from './lib/gemini.js';
import {
  ValidationError,
  escapeHtml,
  isEmailConfigured,
  renderBriefHtml,
  renderBriefText,
  renderFamilyInviteEmail,
  sendBriefEmail,
  sendNtfyNotification,
} from './lib/notify.js';
import { findWebcamsAlongRoute } from './lib/webcams.js';
import {
  buildPartnerConnectionsUrl,
  decodePubSubEvent,
  downloadClipPreview,
  downloadEventImage,
  exchangeNestAuthCode,
  extendWebRtcStream,
  generateEventImage,
  generateWebRtcStream,
  getNestAccessToken,
  isNestOAuthReady,
  listNestDevices,
  stopWebRtcStream,
} from './lib/nestSdm.js';
import {
  captureNestFrameServerSide,
  extractFrameFromMp4Buffer,
  launchCaptureBrowser,
} from './lib/nestCapture.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
try {
  process.loadEnvFile?.(path.join(__dirname, '.env'));
} catch (err) {
  if (err?.code !== 'ENOENT') throw err;
}

const firebaseConfigPath = path.join(__dirname, 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(firebaseConfigPath, 'utf8'));

const adminApp = getApps().length
  ? getApps()[0]
  : initializeApp({ projectId: firebaseConfig.projectId });

const adminAuth = getAuth(adminApp);
const db = getFirestore(adminApp, firebaseConfig.firestoreDatabaseId);
const oidcClient = new OAuth2Client();

const app = express();
if (process.env.K_SERVICE) {
  app.set('trust proxy', 1);
}
const smallJson = express.json({ limit: '100kb' });
const largeJson = express.json({ limit: '15mb' });

const OAUTH_NONCE_COOKIE = 'nest_oauth_nonce';

function timingSafeEquals(a, b) {
  if (!a || !b) return false;
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isValidSingleSegmentId(val, maxLen = 128) {
  return typeof val === 'string' && val.length >= 1 && val.length <= maxLen && !val.includes('/');
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      // Skip malformed cookie values safely
    }
  }
  return out;
}

function sanitizeThumbnailDataUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 150000) return '';
  if (!/^data:image\/(jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) return '';
  return trimmed;
}

function getOAuthStateKey() {
  const raw = process.env.OAUTH_STATE_SECRET || process.env.NEST_CLIENT_SECRET;
  if (!raw) return null;
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      Buffer.from(raw, 'utf8'),
      Buffer.alloc(0),
      Buffer.from('lakehouse-brief-nest-oauth-state-v1', 'utf8'),
      32
    )
  );
}

function getTokenEncryptionKey() {
  const raw = process.env.NEST_TOKEN_ENCRYPTION_KEY;
  if (!raw) return null;
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      Buffer.from(raw, 'utf8'),
      Buffer.alloc(0),
      Buffer.from('lakehouse-brief-nest-token-enc-v1', 'utf8'),
      32
    )
  );
}

function encryptRefreshToken(plaintext) {
  const key = getTokenEncryptionKey();
  if (!key) return plaintext;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${ct.toString('base64url')}`;
}

function decryptRefreshToken(stored) {
  if (!stored || typeof stored !== 'string') return '';
  if (!stored.startsWith('enc:v1:')) return stored;
  const key = getTokenEncryptionKey();
  if (!key) return '';
  const parts = stored.split(':');
  if (parts.length !== 5) return '';
  try {
    const iv = Buffer.from(parts[2], 'base64url');
    const tag = Buffer.from(parts[3], 'base64url');
    const ct = Buffer.from(parts[4], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

function hashNonce(nonce) {
  return crypto.createHash('sha256').update(String(nonce)).digest('hex');
}

function signOAuthState({ uid, projectId, nonce }) {
  const key = getOAuthStateKey();
  if (!key) throw new Error('OAuth state key not configured.');
  const payload = Buffer.from(
    JSON.stringify({ uid, projectId, nonce, exp: Date.now() + 10 * 60 * 1000 }),
    'utf8'
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', key).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyOAuthState(stateStr) {
  const key = getOAuthStateKey();
  if (!key || typeof stateStr !== 'string') return null;
  const dot = stateStr.indexOf('.');
  if (dot <= 0) return null;
  const payload = stateStr.slice(0, dot);
  const sig = stateStr.slice(dot + 1);
  const expected = crypto.createHmac('sha256', key).update(payload).digest('base64url');
  if (!timingSafeEquals(sig, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (
      !parsed ||
      !isValidSingleSegmentId(parsed.uid, 128) ||
      typeof parsed.nonce !== 'string' ||
      parsed.nonce.length < 16 ||
      !parsed.exp ||
      Date.now() > parsed.exp
    ) {
      return null;
    }
    return {
      uid: parsed.uid,
      projectId: String(parsed.projectId || '').trim(),
      nonce: parsed.nonce,
    };
  } catch {
    return null;
  }
}

function getPinnedCallbackUrl() {
  const configured = String(process.env.NEST_REDIRECT_URI || '').trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      const isHttps = parsed.protocol === 'https:';
      const isLocalDev = !process.env.K_SERVICE && parsed.protocol === 'http:' && parsed.hostname === 'localhost';
      if ((isHttps || isLocalDev) && parsed.pathname === '/api/nest/oauth/callback' && !parsed.search && !parsed.hash) {
        return parsed.toString();
      }
      return null;
    } catch {
      return null;
    }
  }
  if (!process.env.K_SERVICE) {
    const port = Number(process.env.PORT || 8080);
    return `http://localhost:${port}/api/nest/oauth/callback`;
  }
  return null;
}

function setNonceCookie(res, nonce, redirectUri) {
  const secureFlag = String(redirectUri || '').startsWith('https://') ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${OAUTH_NONCE_COOKIE}=${encodeURIComponent(nonce)}; Path=/api/nest/oauth/callback; HttpOnly; SameSite=Lax; Max-Age=600${secureFlag}`
  );
}

function clearNonceCookie(res) {
  const secureFlag = process.env.K_SERVICE ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${OAUTH_NONCE_COOKIE}=; Path=/api/nest/oauth/callback; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`
  );
}

// Strict per-tenant Nest credential resolution:
// Env var fallback is permitted ONLY when ownerId matches NEST_OWNER_UID.
async function resolveNestCredentialForOwner(ownerId) {
  if (!isValidSingleSegmentId(ownerId, 128)) return null;
  const credSnap = await db.collection('nestCredentials').doc(ownerId).get().catch(() => null);
  if (credSnap && credSnap.exists) {
    const data = credSnap.data();
    const refreshToken = decryptRefreshToken(data?.refreshToken);
    const projectId = String(data?.projectId || '').trim();
    if (refreshToken && projectId) {
      return { projectId, refreshToken };
    }
  }

  const designatedOwner = process.env.NEST_OWNER_UID;
  if (
    designatedOwner &&
    ownerId === designatedOwner &&
    process.env.NEST_REFRESH_TOKEN &&
    process.env.NEST_PROJECT_ID
  ) {
    return {
      projectId: String(process.env.NEST_PROJECT_ID).trim(),
      refreshToken: String(process.env.NEST_REFRESH_TOKEN).trim(),
    };
  }

  return null;
}

async function syncNestCamerasForOwner(ownerId, projectId, accessToken) {
  const discovered = await listNestDevices(projectId, accessToken);
  const existingSnap = await db.collection('cameras').where('ownerId', '==', ownerId).limit(100).get();
  const byDeviceId = new Map();
  let hasSnowRef = false;
  for (const d of existingSnap.docs) {
    const data = d.data();
    if (data.sdmDeviceId) byDeviceId.set(data.sdmDeviceId, { id: d.id, ...data });
    if (data.isSnowReference) hasSnowRef = true;
  }

  const nowIso = new Date().toISOString();
  const saved = [];
  for (let i = 0; i < discovered.length; i += 1) {
    const cam = discovered[i];
    const existing = byDeviceId.get(cam.sdmDeviceId);
    if (existing) {
      await db.collection('cameras').doc(existing.id).update({
        name: cam.name,
        location: cam.location,
        captureMode: cam.captureMode,
      });
      saved.push({ ...existing, name: cam.name, location: cam.location, captureMode: cam.captureMode });
    } else {
      const makeSnowRef = !hasSnowRef && i === 0;
      if (makeSnowRef) hasSnowRef = true;
      const docData = {
        ownerId,
        name: cam.name,
        location: cam.location,
        sdmDeviceId: cam.sdmDeviceId,
        captureMode: cam.captureMode,
        isSnowReference: makeSnowRef,
        scaleReferenceNote: makeSnowRef ? 'Deck railing bottom gap is 4 in.' : '',
        createdAt: nowIso,
      };
      const ref = await db.collection('cameras').add(docData);
      saved.push({ id: ref.id, ...docData });
    }
  }
  return { syncedCount: saved.length, cameras: saved };
}

function getTodayDateKey(timezone = 'America/New_York', date = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function getLocalHourKey(timezone = 'America/New_York', date = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const get = (type) => parts.find((p) => p.type === type)?.value || '00';
    const rawHour = get('hour');
    const hour = rawHour === '24' ? '00' : rawHour;
    return `${get('year')}-${get('month')}-${get('day')}T${hour}:00`;
  } catch {
    return `${date.toISOString().slice(0, 13)}:00`;
  }
}

function isValidDateKey(val) {
  if (typeof val !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(val)) return false;
  const [y, m, d] = val.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function sanitizeSubject(subject) {
  return String(subject ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 180);
}

async function resolveOwnedCameraId(ownerId, rawCameraId, fallbackId) {
  const candidate = String(rawCameraId || '').trim();
  if (!candidate || candidate === fallbackId || candidate.length > 128 || candidate.includes('/')) {
    return fallbackId;
  }
  const snap = await db.collection('cameras').doc(candidate).get().catch(() => null);
  if (snap && snap.exists && snap.data()?.ownerId === ownerId) {
    return candidate;
  }
  return fallbackId;
}

const EMAIL_RE = /^[a-zA-Z0-9._%+-]+@([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/;

function normalizeEmail(raw) {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().toLowerCase();
  if (cleaned.length === 0 || cleaned.length > 160) return '';
  if (cleaned.includes('/') || cleaned.includes('..')) return '';
  if (!EMAIL_RE.test(cleaned)) return '';
  return cleaned;
}

async function getFamilyGrantForUser(reqUser) {
  if (!reqUser || reqUser.email_verified !== true || !reqUser.email) return null;
  const emailKey = normalizeEmail(reqUser.email);
  if (!emailKey) return null;
  const snap = await db.collection('familyAccess').doc(emailKey).get().catch(() => null);
  if (!snap || !snap.exists) return null;
  const data = snap.data();
  if (!data || !isValidSingleSegmentId(data.ownerId, 128)) return null;
  return { emailKey, ...data };
}

async function canAccessOwnerResources(reqUser, targetOwnerId) {
  if (!reqUser || !isValidSingleSegmentId(targetOwnerId, 128)) {
    return { allowed: false, isOwner: false };
  }
  if (reqUser.uid === targetOwnerId) {
    return { allowed: true, isOwner: true };
  }
  const grant = await getFamilyGrantForUser(reqUser);
  if (grant && grant.ownerId === targetOwnerId) {
    return { allowed: true, isOwner: false };
  }
  return { allowed: false, isOwner: false };
}

async function resolveAccessContext(reqUser) {
  const uid = reqUser.uid;
  const [ownSettingsSnap, ownCamSnap, grant] = await Promise.all([
    db.collection('lakehouseSettings').doc(uid).get().catch(() => null),
    db.collection('cameras').where('ownerId', '==', uid).limit(1).get().catch(() => null),
    getFamilyGrantForUser(reqUser),
  ]);

  const ownerOwnsLakehouse = Boolean(
    (ownSettingsSnap && ownSettingsSnap.exists) || (ownCamSnap && !ownCamSnap.empty)
  );

  // If user has their own lakehouse settings or cameras, default to owner role.
  if (ownerOwnsLakehouse) {
    const s = ownSettingsSnap?.exists ? ownSettingsSnap.data() : {};
    return {
      role: 'owner',
      activeOwnerId: uid,
      lakehouseName: String(s.lakehouseName || 'Lakehouse').slice(0, 80),
      latitude: Number.isFinite(Number(s.latitude)) ? Number(s.latitude) : 44.31,
      longitude: Number.isFinite(Number(s.longitude)) ? Number(s.longitude) : -74.13,
      timezone: String(s.timezone || 'America/New_York').slice(0, 64),
      ownerOwnsLakehouse: true,
    };
  }

  // Otherwise, if invited as a verified family viewer, return only safe display fields (no secrets/topics/emails).
  if (grant && grant.ownerId !== uid) {
    const sharedSettingsSnap = await db.collection('lakehouseSettings').doc(grant.ownerId).get().catch(() => null);
    const s = sharedSettingsSnap?.exists ? sharedSettingsSnap.data() : {};
    return {
      role: 'family',
      activeOwnerId: grant.ownerId,
      lakehouseName: String(s.lakehouseName || 'Lakehouse').slice(0, 80),
      latitude: Number.isFinite(Number(s.latitude)) ? Number(s.latitude) : 44.31,
      longitude: Number.isFinite(Number(s.longitude)) ? Number(s.longitude) : -74.13,
      timezone: String(s.timezone || 'America/New_York').slice(0, 64),
      ownerOwnsLakehouse: false,
    };
  }

  return {
    role: 'owner',
    activeOwnerId: uid,
    lakehouseName: 'Lakehouse',
    latitude: 44.31,
    longitude: -74.13,
    timezone: 'America/New_York',
    ownerOwnsLakehouse: false,
  };
}

function createRateLimiter({ maxRequests, windowMs }) {
  const buckets = new Map();
  return (req, res, next) => {
    const key = req.user?.uid || req.ip || 'anon';
    const now = Date.now();
    const cutoff = now - windowMs;
    const prev = buckets.get(key) || [];
    const active = prev.filter((ts) => ts > cutoff);
    if (active.length >= maxRequests) {
      return res.status(429).json({
        error: 'Too many requests. Please wait a few minutes before trying again.',
      });
    }
    active.push(now);
    buckets.set(key, active);
    if (buckets.size > 2000) {
      for (const [k, list] of buckets.entries()) {
        const kept = list.filter((ts) => ts > cutoff);
        if (kept.length === 0) buckets.delete(k);
        else buckets.set(k, kept);
      }
    }
    return next();
  };
}

const weatherRateLimit = createRateLimiter({ maxRequests: 60, windowMs: 15 * 60 * 1000 });
const oauthCallbackRateLimit = createRateLimiter({ maxRequests: 20, windowMs: 15 * 60 * 1000 });
const notifyRateLimit = createRateLimiter({ maxRequests: 10, windowMs: 15 * 60 * 1000 });
const briefRateLimit = createRateLimiter({ maxRequests: 15, windowMs: 15 * 60 * 1000 });
const analyzeRateLimit = createRateLimiter({ maxRequests: 30, windowMs: 15 * 60 * 1000 });

async function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing Authorization Bearer token.' });
  }
  const idToken = header.slice(7).trim();
  if (!idToken) {
    return res.status(401).json({ error: 'Empty ID token.' });
  }
  try {
    req.user = await adminAuth.verifyIdToken(idToken);
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired sign-in token.' });
  }
}

function requireWebhookSecret(envVarName) {
  return (req, res, next) => {
    const expected = process.env[envVarName];
    if (!expected) {
      return res.status(503).json({
        error: `${envVarName} is not configured on this server.`,
      });
    }
    const provided =
      req.headers['x-webhook-secret'] ||
      req.headers['x-cron-secret'] ||
      '';
    if (!timingSafeEquals(provided, expected)) {
      return res.status(403).json({ error: 'Forbidden: invalid token.' });
    }
    return next();
  };
}

async function requireCronAuth(req, res, next) {
  const audience = process.env.CRON_AUDIENCE;
  const expectedEmail = process.env.CRON_SERVICE_ACCOUNT_EMAIL;
  const sharedSecret = process.env.CRON_SECRET;
  const oidcEnabled = Boolean(audience && expectedEmail);

  if (!oidcEnabled && !sharedSecret) {
    return res.status(503).json({
      error: 'Scheduler authentication is not configured on this server.',
    });
  }

  const authHeader = req.headers.authorization || '';
  if (oidcEnabled && authHeader.startsWith('Bearer ')) {
    const idToken = authHeader.slice(7).trim();
    try {
      const ticket = await oidcClient.verifyIdToken({ idToken, audience });
      const payload = ticket.getPayload();
      const validIssuer =
        payload?.iss === 'https://accounts.google.com' ||
        payload?.iss === 'accounts.google.com';
      if (!payload || !validIssuer || payload.email_verified !== true) {
        return res.status(403).json({ error: 'Forbidden: invalid scheduler token claims.' });
      }
      if (payload.email !== expectedEmail) {
        return res.status(403).json({ error: 'Forbidden: unexpected scheduler caller.' });
      }
      return next();
    } catch (err) {
      console.error('Cron OIDC verification failed:', err.message);
      return res.status(403).json({ error: 'Forbidden: invalid scheduler bearer token.' });
    }
  }

  if (sharedSecret) {
    const provided =
      req.headers['x-webhook-secret'] ||
      req.headers['x-cron-secret'] ||
      '';
    if (timingSafeEquals(provided, sharedSecret)) {
      return next();
    }
  }

  return res.status(403).json({ error: 'Forbidden: unauthorized scheduler request.' });
}

async function requirePubSubAuth(req, res, next) {
  const audience = process.env.PUBSUB_PUSH_AUDIENCE;
  const expectedEmail = process.env.PUBSUB_SERVICE_ACCOUNT_EMAIL;
  const sharedSecret = process.env.PUBSUB_VERIFICATION_TOKEN;
  const oidcEnabled = Boolean(audience && expectedEmail);

  if (!oidcEnabled && !sharedSecret) {
    return res.status(503).json({
      error: 'Pub/Sub authentication is not configured on this server.',
    });
  }

  const authHeader = req.headers.authorization || '';
  if (oidcEnabled && authHeader.startsWith('Bearer ')) {
    const idToken = authHeader.slice(7).trim();
    try {
      const ticket = await oidcClient.verifyIdToken({ idToken, audience });
      const payload = ticket.getPayload();
      const validIssuer =
        payload?.iss === 'https://accounts.google.com' ||
        payload?.iss === 'accounts.google.com';
      if (!payload || !validIssuer || payload.email_verified !== true) {
        return res.status(403).json({ error: 'Forbidden: invalid Pub/Sub token claims.' });
      }
      if (payload.email !== expectedEmail) {
        return res.status(403).json({ error: 'Forbidden: unexpected Pub/Sub sender.' });
      }
      return next();
    } catch (err) {
      console.error('Pub/Sub OIDC verification failed:', err.message);
      return res.status(403).json({ error: 'Forbidden: invalid Pub/Sub bearer token.' });
    }
  }

  if (sharedSecret) {
    const provided = req.headers['x-webhook-secret'] || '';
    if (timingSafeEquals(provided, sharedSecret)) {
      return next();
    }
  }

  return res.status(403).json({ error: 'Forbidden: unauthorized Pub/Sub request.' });
}

function sendSafeError(res, err, fallbackMessage, defaultStatus = 500) {
  if (err instanceof ValidationError) {
    return res.status(err.statusCode || 400).json({ error: err.message });
  }
  return res.status(defaultStatus).json({ error: fallbackMessage });
}

// Mount large JSON body parser ONLY on image-upload endpoints BEFORE smallJson
app.post('/api/snow/analyze', requireAuth, analyzeRateLimit, largeJson, async (req, res) => {
  try {
    const ownerId = req.user.uid;
    const {
      baselineImageBase64,
      previousImageBase64,
      currentImageBase64,
      currentThumbnail,
      baselineThumbnail,
      scaleReferenceNote,
      cameraId = 'primary-snow',
      cameraName = '',
      latitude,
      longitude,
      dateKey,
    } = req.body || {};

    const settingsSnap = await db.collection('lakehouseSettings').doc(ownerId).get();
    const settings = settingsSnap.exists ? settingsSnap.data() : {};

    let coords;
    try {
      coords = validateCoords(
        latitude ?? settings.latitude ?? 44.31,
        longitude ?? settings.longitude ?? -74.13
      );
    } catch (err) {
      return res.status(400).json({ error: err.message || 'Invalid coordinates.' });
    }

    const [weather, prevSnowSnap] = await Promise.all([
      fetchLakehouseWeather(coords.lat, coords.lon).catch(() => ({
        snowfall1hInches: 0,
        snowfall24hInches: 0,
        snowDepthInches: 0,
        temperatureF: 32,
        conditionLabel: 'Unavailable',
      })),
      db.collection('snowMeasurements').where('ownerId', '==', ownerId).limit(20).get().catch(() => null),
    ]);
    const prevRows = prevSnowSnap
      ? prevSnowSnap.docs
          .map((d) => d.data())
          .sort((a, b) => String(b.measuredAt || '').localeCompare(String(a.measuredAt || '')))
      : [];
    const latestPrevSnow = prevRows[0] || null;

    const analysis = await analyzeSnowfall({
      baselineImageBase64,
      previousImageBase64,
      currentImageBase64,
      previousTotalDepthInches: latestPrevSnow?.totalDepthInches,
      previousMeasuredAt: latestPrevSnow?.measuredAt,
      scaleReferenceNote: scaleReferenceNote || settings.snowReferenceNote || '',
      weather,
    });

    const verifiedCameraId = await resolveOwnedCameraId(ownerId, cameraId, 'primary-snow');
    const safeThumb = sanitizeThumbnailDataUrl(currentThumbnail || currentImageBase64);
    const safeBaseThumb = sanitizeThumbnailDataUrl(baselineThumbnail || baselineImageBase64);
    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    const record = {
      ownerId,
      dateKey: isValidDateKey(dateKey) ? dateKey : getTodayDateKey(settings.timezone),
      hourKey: getLocalHourKey(settings.timezone, nowDate),
      measuredAt: nowIso,
      cameraId: verifiedCameraId,
      cameraName: String(cameraName || '').trim().slice(0, 80),
      hourlySnowInches: analysis.hourlySnowInches,
      newSnowInches: analysis.newSnowInches,
      totalDepthInches: analysis.totalDepthInches,
      weatherHourlySnowInches: analysis.weatherHourlySnowInches,
      weatherApiSnowInches: analysis.weatherApiSnowInches,
      weatherDepthInches: Number(weather?.snowDepthInches ?? 0),
      temperatureF: analysis.temperatureF,
      confidence: analysis.confidence,
      reasoning: analysis.reasoning,
      captureSource: currentImageBase64 ? 'manual_camera_ai' : 'manual_upload',
      thumbnailUrl: safeThumb,
      baselineThumbnailUrl: safeBaseThumb,
      createdAt: nowIso,
    };

    const ref = await db.collection('snowMeasurements').add(record);
    return res.json({ id: ref.id, ...record, weather, mode: analysis.mode });
  } catch (err) {
    console.error('snow/analyze error:', err);
    return sendSafeError(res, err, 'Snowfall analysis failed.');
  }
});

async function pruneCameraSnapshotsForOwner(ownerId, keepPerCamera = 4) {
  try {
    const snap = await db.collection('cameraSnapshots').where('ownerId', '==', ownerId).limit(150).get();
    if (snap.empty) return;
    const byCam = new Map();
    for (const d of snap.docs) {
      const data = d.data() || {};
      const key = String(data.cameraId || 'unknown');
      if (!byCam.has(key)) byCam.set(key, []);
      byCam.get(key).push({ ref: d.ref, capturedAt: String(data.capturedAt || '') });
    }
    const toDelete = [];
    for (const rows of byCam.values()) {
      rows.sort((a, b) => b.capturedAt.localeCompare(a.capturedAt));
      for (let i = keepPerCamera; i < rows.length; i += 1) {
        toDelete.push(rows[i].ref);
      }
    }
    for (let i = 0; i < toDelete.length; i += 400) {
      const batch = db.batch();
      for (const ref of toDelete.slice(i, i + 400)) {
        batch.delete(ref);
      }
      await batch.commit();
    }
  } catch (err) {
    console.warn(`Snapshot prune skipped for owner=${ownerId}:`, err?.message || 'error');
  }
}

app.post('/api/cameras/snapshot', requireAuth, analyzeRateLimit, largeJson, async (req, res) => {
  try {
    const ownerId = req.user.uid;
    const { cameraId = 'manual', cameraName = 'Lakehouse Camera', thumbnailDataUrl } = req.body || {};
    const safeThumb = sanitizeThumbnailDataUrl(thumbnailDataUrl);
    if (!safeThumb) {
      return res.status(400).json({ error: 'A valid JPEG or WebP snapshot thumbnail is required.' });
    }
    const verifiedCameraId = await resolveOwnedCameraId(ownerId, cameraId, 'manual');
    const settingsSnap = await db.collection('lakehouseSettings').doc(ownerId).get();
    const settings = settingsSnap.exists ? settingsSnap.data() : {};
    const nowIso = new Date().toISOString();
    const record = {
      ownerId,
      cameraId: verifiedCameraId,
      cameraName: (String(cameraName || '').trim() || 'Lakehouse Camera').slice(0, 80),
      dateKey: getTodayDateKey(settings.timezone),
      capturedAt: nowIso,
      thumbnailDataUrl: safeThumb,
      createdAt: nowIso,
    };
    const ref = await db.collection('cameraSnapshots').add(record);
    pruneCameraSnapshotsForOwner(ownerId, 4).catch(() => null);
    return res.json({ id: ref.id, ...record });
  } catch (err) {
    console.error('cameras/snapshot error:', err);
    return sendSafeError(res, err, 'Could not save camera snapshot.');
  }
});

const MAX_EVENT_CLIP_BYTES = 650 * 1024;

async function pruneCameraEventMediaForOwner(ownerId, keepCount = 30) {
  try {
    const snap = await db.collection('cameraEventMedia').where('ownerId', '==', ownerId).limit(120).get();
    if (snap.empty || snap.size <= keepCount) return;
    const rows = snap.docs.map((d) => {
      const data = d.data() || {};
      return {
        ref: d.ref,
        sortKey: String(data.occurredAt || data.createdAt || ''),
      };
    });
    rows.sort((a, b) => b.sortKey.localeCompare(a.sortKey));
    const toDelete = rows.slice(keepCount).map((r) => r.ref);
    for (let i = 0; i < toDelete.length; i += 400) {
      const batch = db.batch();
      for (const ref of toDelete.slice(i, i + 400)) {
        batch.delete(ref);
      }
      await batch.commit();
    }
  } catch (err) {
    console.warn(`Event media prune skipped for owner=${ownerId}:`, err?.message || 'error');
  }
}

async function saveEventMedia({ eventDocId, ownerId, cameraId, cameraName, occurredAt, mp4Buffer, thumbnailDataUrl }) {
  try {
    const safeThumb = sanitizeThumbnailDataUrl(thumbnailDataUrl);
    const hasValidMp4 =
      Buffer.isBuffer(mp4Buffer) &&
      mp4Buffer.length >= 256 &&
      mp4Buffer.length <= MAX_EVENT_CLIP_BYTES;

    if (!hasValidMp4 && !safeThumb) {
      return { hasMedia: false, hasClip: false, mediaType: '' };
    }

    const mediaRef = db.collection('cameraEventMedia').doc(eventDocId);
    const nowIso = new Date().toISOString();

    if (hasValidMp4) {
      await mediaRef.set(
        {
          ownerId,
          cameraId: String(cameraId || '').slice(0, 128),
          cameraName: (String(cameraName || '').trim() || 'Lakehouse Camera').slice(0, 80),
          occurredAt: occurredAt || nowIso,
          mediaType: 'video/mp4',
          clipBase64: mp4Buffer.toString('base64'),
          ...(safeThumb ? { thumbnailDataUrl: safeThumb } : {}),
          createdAt: nowIso,
        },
        { merge: true }
      );
      pruneCameraEventMediaForOwner(ownerId, 30).catch(() => null);
      return { hasMedia: true, hasClip: true, mediaType: 'video/mp4' };
    }

    // Still image: do not downgrade an existing MP4 clip preview for the same session.
    const existing = await mediaRef.get();
    if (existing.exists && existing.data()?.mediaType === 'video/mp4') {
      return { hasMedia: true, hasClip: true, mediaType: 'video/mp4' };
    }

    await mediaRef.set(
      {
        ownerId,
        cameraId: String(cameraId || '').slice(0, 128),
        cameraName: (String(cameraName || '').trim() || 'Lakehouse Camera').slice(0, 80),
        occurredAt: occurredAt || nowIso,
        mediaType: 'image/jpeg',
        thumbnailDataUrl: safeThumb,
        createdAt: nowIso,
      },
      { merge: true }
    );
    pruneCameraEventMediaForOwner(ownerId, 30).catch(() => null);
    return { hasMedia: true, hasClip: false, mediaType: 'image/jpeg' };
  } catch (err) {
    console.warn(`saveEventMedia skipped for event=${eventDocId}:`, err?.message || 'error');
    return { hasMedia: false, hasClip: false, mediaType: '' };
  }
}

app.get('/api/events/:eventId/media', requireAuth, weatherRateLimit, async (req, res) => {
  try {
    const eventId = String(req.params.eventId || '').trim();
    if (!isValidSingleSegmentId(eventId, 128)) {
      return res.status(400).json({ error: 'Invalid eventId.' });
    }
    const snap = await db.collection('cameraEventMedia').doc(eventId).get();
    if (!snap.exists) {
      return res.status(404).json({ error: 'Event media not found.' });
    }
    const media = snap.data() || {};
    const access = await canAccessOwnerResources(req.user, media.ownerId);
    if (!access.allowed) {
      return res.status(404).json({ error: 'Event media not found.' });
    }

    const wantThumb = req.query.kind === 'thumb';
    if (wantThumb || media.mediaType !== 'video/mp4' || !media.clipBase64) {
      const dataUrl = String(media.thumbnailDataUrl || '');
      const match = dataUrl.match(/^data:(image\/(?:jpeg|webp));base64,(.+)$/i);
      if (!match) {
        return res.status(404).json({ error: 'Snapshot not available.' });
      }
      const imgBuf = Buffer.from(match[2], 'base64');
      res.setHeader('Content-Type', match[1].toLowerCase());
      res.setHeader('Content-Length', String(imgBuf.length));
      res.setHeader('Cache-Control', 'private, max-age=3600');
      return res.status(200).send(imgBuf);
    }

    const mp4Buf = Buffer.from(String(media.clipBase64), 'base64');
    const totalLength = mp4Buf.length;
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=3600');

    const rangeHeader = req.headers.range;
    if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=')) {
      const rangeParts = rangeHeader.slice(6).split('-');
      const start = rangeParts[0] === '' ? 0 : Number.parseInt(rangeParts[0], 10);
      const endRaw = rangeParts[1] === '' ? totalLength - 1 : Number.parseInt(rangeParts[1], 10);
      const end = Math.min(Number.isFinite(endRaw) ? endRaw : totalLength - 1, totalLength - 1);
      if (!Number.isFinite(start) || start < 0 || start > end || start >= totalLength) {
        res.setHeader('Content-Range', `bytes */${totalLength}`);
        return res.status(416).end();
      }
      const chunk = mp4Buf.subarray(start, end + 1);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${totalLength}`);
      res.setHeader('Content-Length', String(chunk.length));
      return res.status(206).send(chunk);
    }

    res.setHeader('Content-Length', String(totalLength));
    return res.status(200).send(mp4Buf);
  } catch (err) {
    console.error('events/media error:', err?.message || err);
    return res.status(500).json({ error: 'Could not load event media.' });
  }
});

app.post('/api/events/analyze', requireAuth, analyzeRateLimit, largeJson, async (req, res) => {
  try {
    const ownerId = req.user.uid;
    const {
      cameraId = 'manual',
      cameraName = 'Lakehouse Camera',
      imageBase64,
      notes = '',
      occurredAt,
      dateKey,
    } = req.body || {};

    const settingsSnap = await db.collection('lakehouseSettings').doc(ownerId).get();
    const settings = settingsSnap.exists ? settingsSnap.data() : {};

    const eventIso = occurredAt && !Number.isNaN(Date.parse(occurredAt))
      ? new Date(occurredAt).toISOString()
      : new Date().toISOString();

    const verifiedCameraId = await resolveOwnedCameraId(ownerId, cameraId, 'manual');
    const extracted = await analyzeEventFrame({
      cameraName: String(cameraName).slice(0, 80),
      imageBase64,
      notes: String(notes).slice(0, 500),
      occurredAt: eventIso,
    });

    const nowIso = new Date().toISOString();
    const evRef = db.collection('cameraEvents').doc();
    const safeThumb = sanitizeThumbnailDataUrl(imageBase64);
    let mediaMeta = { hasMedia: false, hasClip: false, mediaType: '' };
    if (safeThumb) {
      mediaMeta = await saveEventMedia({
        eventDocId: evRef.id,
        ownerId,
        cameraId: verifiedCameraId,
        cameraName: String(cameraName).slice(0, 80),
        occurredAt: eventIso,
        thumbnailDataUrl: safeThumb,
      });
    }

    const record = {
      ownerId,
      cameraId: verifiedCameraId,
      cameraName: String(cameraName).slice(0, 80),
      dateKey: isValidDateKey(dateKey) ? dateKey : getTodayDateKey(settings.timezone),
      occurredAt: eventIso,
      eventType: extracted.eventType,
      entities: extracted.entities,
      summary: extracted.summary,
      notable: Boolean(extracted.notable),
      source: 'manual',
      hasMedia: mediaMeta.hasMedia,
      hasClip: mediaMeta.hasClip,
      mediaType: mediaMeta.mediaType,
      createdAt: nowIso,
    };

    await evRef.set(record);
    return res.json({ id: evRef.id, ...record, mode: extracted.mode });
  } catch (err) {
    console.error('events/analyze error:', err);
    return sendSafeError(res, err, 'Event analysis failed.');
  }
});

// Strict 100kb JSON limit for all remaining endpoints
app.use(smallJson);

app.get('/api/health', (_req, res) => {
  const gemHealth = getGeminiHealth();
  res.json({
    status: 'ok',
    geminiConfigured: isGeminiConfigured(),
    geminiVisionActive: gemHealth.visionActive,
    geminiApiKeyStatus: gemHealth.apiKeyStatus,
    geminiVertexStatus: gemHealth.vertexStatus,
    emailConfigured: isEmailConfigured(),
    nestOAuthReady: Boolean(isNestOAuthReady() && getPinnedCallbackUrl()),
    ntfyReady: true,
    pubsubTokenConfigured: Boolean(
      (process.env.PUBSUB_PUSH_AUDIENCE && process.env.PUBSUB_SERVICE_ACCOUNT_EMAIL) ||
      process.env.PUBSUB_VERIFICATION_TOKEN
    ),
    cronSecretConfigured: Boolean(process.env.CRON_SECRET),
    hourlySnowReady: Boolean(
      (process.env.CRON_AUDIENCE && process.env.CRON_SERVICE_ACCOUNT_EMAIL) ||
      process.env.CRON_SECRET
    ),
    mapsConfigured: Boolean(process.env.GOOGLE_MAPS_API_KEY && process.env.GOOGLE_MAPS_API_KEY.trim()),
  });
});

app.get('/api/weather', weatherRateLimit, async (req, res) => {
  let coords;
  try {
    coords = validateCoords(req.query.lat ?? 44.31, req.query.lon ?? -74.13);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Invalid coordinates.' });
  }
  try {
    const forceRefresh = req.query.refresh === '1';
    const weather = await fetchLakehouseWeather(coords.lat, coords.lon, { forceRefresh });
    return res.json(weather);
  } catch (err) {
    console.error('weather error:', err);
    return res.status(502).json({ error: 'Could not load nearby weather data right now.' });
  }
});

app.get('/api/geocode', weatherRateLimit, async (req, res) => {
  if (typeof req.query.q !== 'string') {
    return res.json({ results: [] });
  }
  const q = req.query.q.trim().slice(0, 100);
  if (q.length < 2) {
    return res.json({ results: [] });
  }
  try {
    const results = await searchLocations(q);
    return res.json({ results });
  } catch (err) {
    console.error('geocode error:', err);
    return res.status(502).json({ error: 'Could not search locations right now.' });
  }
});

// Open-source RainViewer radar frames (3-minute in-memory cache)
let radarCache = { expiresAt: 0, payload: null };

app.get('/api/weather/radar', weatherRateLimit, async (_req, res) => {
  if (radarCache.payload && Date.now() < radarCache.expiresAt) {
    return res.json(radarCache.payload);
  }
  try {
    const resp = await fetch('https://api.rainviewer.com/public/weather-maps.json', {
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) {
      return res.status(502).json({ error: 'Radar metadata unavailable right now.' });
    }
    const data = await resp.json();
    let parsedHost;
    try {
      parsedHost = new URL(String(data?.host || ''));
    } catch {
      return res.status(502).json({ error: 'Invalid radar host returned.' });
    }
    if (parsedHost.protocol !== 'https:' || !parsedHost.hostname.toLowerCase().endsWith('.rainviewer.com')) {
      return res.status(502).json({ error: 'Unexpected radar tile host.' });
    }
    const mapFrames = (arr) =>
      (Array.isArray(arr) ? arr : [])
        .filter((f) => Number.isFinite(Number(f?.time)) && typeof f?.path === 'string' && f.path.startsWith('/'))
        .map((f) => ({ time: Number(f.time), path: f.path.slice(0, 200) }));

    const payload = {
      host: parsedHost.origin,
      generated: Number(data?.generated || Math.floor(Date.now() / 1000)),
      past: mapFrames(data?.radar?.past),
      nowcast: mapFrames(data?.radar?.nowcast),
    };
    radarCache = { expiresAt: Date.now() + 3 * 60 * 1000, payload };
    return res.json(payload);
  } catch (err) {
    console.error('weather/radar error:', err?.message || err);
    return res.status(502).json({ error: 'Could not load RainViewer radar right now.' });
  }
});

// Active NWS weather alerts for the property (3-minute cache per rounded coord)
const alertsCache = new Map();

app.get('/api/weather/alerts', weatherRateLimit, async (req, res) => {
  let coords;
  try {
    coords = validateCoords(req.query.lat ?? 44.31, req.query.lon ?? -74.13);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Invalid coordinates.' });
  }
  const cacheKey = `${coords.lat.toFixed(2)},${coords.lon.toFixed(2)}`;
  const hit = alertsCache.get(cacheKey);
  if (hit && Date.now() < hit.expiresAt) {
    return res.json(hit.payload);
  }
  try {
    const resp = await fetch(`https://api.weather.gov/alerts/active?point=${coords.lat},${coords.lon}`, {
      headers: {
        'User-Agent': 'HomePulse/1.0 (homepulse.cloud.run)',
        Accept: 'application/geo+json',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) {
      return res.json({ alerts: [] });
    }
    const data = await resp.json();
    const features = Array.isArray(data?.features) ? data.features : [];
    const alerts = features.slice(0, 10).map((f) => {
      const p = f?.properties || {};
      return {
        id: String(f?.id || p?.id || '').slice(0, 160),
        event: String(p?.event || 'Weather Alert').slice(0, 120),
        severity: String(p?.severity || 'Unknown').slice(0, 40),
        urgency: String(p?.urgency || 'Unknown').slice(0, 40),
        headline: String(p?.headline || p?.event || '').slice(0, 280),
        description: String(p?.description || '').slice(0, 1200),
        instruction: String(p?.instruction || '').slice(0, 600),
        ends: String(p?.ends || p?.expires || '').slice(0, 40),
        areaDesc: String(p?.areaDesc || '').slice(0, 240),
      };
    });
    const payload = { alerts };
    alertsCache.set(cacheKey, { expiresAt: Date.now() + 3 * 60 * 1000, payload });
    if (alertsCache.size > 200) {
      for (const [k, v] of alertsCache.entries()) {
        if (Date.now() >= v.expiresAt) alertsCache.delete(k);
      }
    }
    return res.json(payload);
  } catch (err) {
    console.error('weather/alerts error:', err?.message || err);
    return res.json({ alerts: [] });
  }
});

const forecastCache = new Map();

app.get('/api/weather/forecast', weatherRateLimit, async (req, res) => {
  let coords;
  try {
    coords = validateCoords(req.query.lat ?? 44.3125, req.query.lon ?? -74.1292);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Invalid coordinates.' });
  }
  const cacheKey = `${coords.lat.toFixed(2)},${coords.lon.toFixed(2)}`;
  const forceRefresh = req.query.refresh === '1';
  const hit = forecastCache.get(cacheKey);
  if (!forceRefresh && hit && Date.now() < hit.expiresAt) {
    return res.json(hit.payload);
  }
  try {
    const payload = await fetchLakehouseForecast(coords.lat, coords.lon, { forceRefresh });
    forecastCache.set(cacheKey, { expiresAt: Date.now() + 5 * 60 * 1000, payload });
    if (forecastCache.size > 100) {
      const oldestKey = forecastCache.keys().next().value;
      if (oldestKey !== undefined) forecastCache.delete(oldestKey);
    }
    return res.json(payload);
  } catch (err) {
    console.error('weather/forecast error:', err?.message || err);
    return res.status(502).json({ error: 'Could not load forecast data right now.' });
  }
});

const historyCache = new Map();

app.get('/api/weather/history', weatherRateLimit, async (req, res) => {
  let coords;
  try {
    coords = validateCoords(req.query.lat ?? 44.3125, req.query.lon ?? -74.1292);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Invalid coordinates.' });
  }
  const days = Math.min(90, Math.max(7, Math.round(Number(req.query.days) || 60)));
  const cacheKey = `${coords.lat.toFixed(2)},${coords.lon.toFixed(2)}:${days}`;
  const forceRefresh = req.query.refresh === '1';
  const hit = historyCache.get(cacheKey);
  if (!forceRefresh && hit && Date.now() < hit.expiresAt) {
    return res.json(hit.payload);
  }
  try {
    const payload = await fetchLakehouseHistory(coords.lat, coords.lon, days, { forceRefresh });
    historyCache.set(cacheKey, { expiresAt: Date.now() + 30 * 60 * 1000, payload });
    if (historyCache.size > 100) {
      const oldestKey = historyCache.keys().next().value;
      if (oldestKey !== undefined) historyCache.delete(oldestKey);
    }
    return res.json(payload);
  } catch (err) {
    console.error('weather/history error:', err?.message || err);
    return res.status(502).json({ error: 'Could not load historical weather right now.' });
  }
});

const snowSensorsCache = new Map();

app.get('/api/weather/snow-sensors', weatherRateLimit, async (req, res) => {
  let coords;
  try {
    coords = validateCoords(req.query.lat ?? 44.3125, req.query.lon ?? -74.1292);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Invalid coordinates.' });
  }
  const elevRaw = req.query.elevFt;
  const targetElevationFt =
    elevRaw !== undefined && elevRaw !== '' && Number.isFinite(Number(elevRaw))
      ? Math.round(Number(elevRaw))
      : null;
  const cacheKey = `${coords.lat.toFixed(2)},${coords.lon.toFixed(2)}:${targetElevationFt ?? 'auto'}`;
  const forceRefresh = req.query.refresh === '1';
  const hit = snowSensorsCache.get(cacheKey);
  if (!forceRefresh && hit && Date.now() < hit.expiresAt) {
    return res.json(hit.payload);
  }
  try {
    const payload = await fetchSnowSensors(coords.lat, coords.lon, { targetElevationFt, forceRefresh });
    snowSensorsCache.set(cacheKey, { expiresAt: Date.now() + 30 * 60 * 1000, payload });
    if (snowSensorsCache.size > 100) {
      const oldestKey = snowSensorsCache.keys().next().value;
      if (oldestKey !== undefined) snowSensorsCache.delete(oldestKey);
    }
    return res.json(payload);
  } catch (err) {
    console.error('weather/snow-sensors error:', err?.message || err);
    return res.status(502).json({ error: 'Could not load snow sensor data right now.' });
  }
});

const hazardsCache = new Map();

app.get('/api/weather/hazards', weatherRateLimit, async (req, res) => {
  let coords;
  try {
    coords = validateCoords(req.query.lat ?? 44.3125, req.query.lon ?? -74.1292);
  } catch (err) {
    return res.status(400).json({ error: err.message || 'Invalid coordinates.' });
  }
  const cacheKey = `${coords.lat.toFixed(2)},${coords.lon.toFixed(2)}`;
  const forceRefresh = req.query.refresh === '1';
  const hit = hazardsCache.get(cacheKey);
  if (!forceRefresh && hit && Date.now() < hit.expiresAt) {
    return res.json(hit.payload);
  }
  try {
    const payload = await fetchLakehouseHazards(coords.lat, coords.lon);
    hazardsCache.set(cacheKey, { expiresAt: Date.now() + 10 * 60 * 1000, payload });
    if (hazardsCache.size > 100) {
      const oldestKey = hazardsCache.keys().next().value;
      if (oldestKey !== undefined) hazardsCache.delete(oldestKey);
    }
    return res.json(payload);
  } catch (err) {
    console.error('weather/hazards error:', err?.message || err);
    return res.status(502).json({ error: 'Could not load air quality and wildfire data right now.' });
  }
});

// Narrow Google Maps Platform REST proxies (Server Key strictly stays server-side via Secret Manager)
const PLACE_ID_RE = /^[A-Za-z0-9_-]{1,256}$/;
const MAPS_TRAVEL_MODES = new Set(['DRIVE', 'WALK', 'BICYCLE', 'TRANSIT']);

function toMapsLatLng(raw) {
  const latitude = Number(raw?.latitude ?? raw?.lat);
  const longitude = Number(raw?.longitude ?? raw?.lng);
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90) return null;
  if (!Number.isFinite(longitude) || Math.abs(longitude) > 180) return null;
  return { latitude, longitude };
}

function toMapsWaypoint(raw) {
  if (typeof raw === 'string') {
    const addr = raw.trim();
    return addr && addr.length <= 300 ? { address: addr } : null;
  }
  const pid = typeof raw?.placeId === 'string' ? raw.placeId.replace(/^places\//, '').trim() : '';
  if (pid && PLACE_ID_RE.test(pid)) return { placeId: pid };
  const latLng = toMapsLatLng(raw);
  return latLng ? { location: { latLng } } : null;
}

function parseDurationSeconds(durStr) {
  if (typeof durStr !== 'string') return null;
  const m = durStr.match(/^(\d+(?:\.\d+)?)s$/);
  return m ? Math.round(Number(m[1])) : null;
}

async function forwardMapsRequest(res, { url, fieldMask, body }) {
  const apiKey = String(process.env.GOOGLE_MAPS_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(503).json({ error: 'Maps server key is not configured.' });
  }
  try {
    const resp = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: {
        'X-Goog-Api-Key': apiKey,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(fieldMask ? { 'X-Goog-FieldMask': fieldMask } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(12000),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return res.status(resp.status).json({
        error: data?.error?.message || `Maps request failed (HTTP ${resp.status}).`,
      });
    }
    return res.status(200).json(data);
  } catch (err) {
    console.error('Maps proxy error:', err?.message || err);
    return res.status(502).json({ error: 'Failed to reach Google Maps API.' });
  }
}

app.post('/api/places/autocomplete', requireAuth, weatherRateLimit, async (req, res) => {
  const input = typeof req.body?.input === 'string' ? req.body.input.trim() : '';
  if (input.length < 2 || input.length > 200) {
    return res.status(400).json({ error: 'input (2-200 chars) required.' });
  }
  const sessionToken =
    typeof req.body?.sessionToken === 'string' && req.body.sessionToken.length <= 128
      ? req.body.sessionToken
      : undefined;
  const center = toMapsLatLng(req.body?.locationBias?.center);
  const radius = Math.min(Math.max(Number(req.body?.locationBias?.radiusMeters) || 50000, 1000), 50000);
  return forwardMapsRequest(res, {
    url: 'https://places.googleapis.com/v1/places:autocomplete',
    fieldMask:
      'suggestions.placePrediction.placeId,suggestions.placePrediction.text.text,suggestions.placePrediction.structuredFormat.mainText.text,suggestions.placePrediction.structuredFormat.secondaryText.text',
    body: {
      input,
      ...(sessionToken ? { sessionToken } : {}),
      ...(center ? { locationBias: { circle: { center, radius } } } : {}),
    },
  });
});

app.get('/api/places/:placeId', requireAuth, weatherRateLimit, async (req, res) => {
  const placeId = String(req.params.placeId || '').replace(/^places\//, '').trim();
  if (!PLACE_ID_RE.test(placeId)) {
    return res.status(400).json({ error: 'Invalid placeId.' });
  }
  const u = new URL(`https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`);
  if (typeof req.query?.sessionToken === 'string' && req.query.sessionToken.length <= 128) {
    u.searchParams.set('sessionToken', req.query.sessionToken);
  }
  return forwardMapsRequest(res, {
    url: u.toString(),
    fieldMask: 'id,displayName,formattedAddress,location,viewport',
  });
});

app.post('/api/routes/plan', requireAuth, weatherRateLimit, async (req, res) => {
  const origin = toMapsWaypoint(req.body?.origin);
  const destination = toMapsWaypoint(req.body?.destination);
  const rawMode = typeof req.body?.travelMode === 'string' ? req.body.travelMode.toUpperCase() : 'DRIVE';
  const travelMode = MAPS_TRAVEL_MODES.has(rawMode) ? rawMode : 'DRIVE';
  if (!origin || !destination) {
    return res.status(400).json({ error: 'Valid origin and destination are required.' });
  }
  const body = {
    origin,
    destination,
    travelMode,
    units: 'IMPERIAL',
    ...(travelMode === 'DRIVE'
      ? {
          routingPreference: 'TRAFFIC_AWARE',
          routeModifiers: {
            avoidTolls: Boolean(req.body?.avoidTolls),
            avoidHighways: Boolean(req.body?.avoidHighways),
          },
        }
      : {}),
  };
  return forwardMapsRequest(res, {
    url: 'https://routes.googleapis.com/directions/v2:computeRoutes',
    fieldMask:
      'routes.distanceMeters,routes.duration,routes.staticDuration,routes.description,routes.polyline.encodedPolyline,routes.viewport,routes.legs.steps.navigationInstruction,routes.legs.steps.distanceMeters,routes.legs.steps.staticDuration',
    body,
  });
});

app.post('/api/routes/matrix', requireAuth, weatherRateLimit, async (req, res) => {
  const apiKey = String(process.env.GOOGLE_MAPS_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(503).json({ error: 'Maps server key is not configured.' });
  }
  const rawOrigins = Array.isArray(req.body?.origins) ? req.body.origins : [];
  const destLatLng = toMapsLatLng(req.body?.destination);
  if (rawOrigins.length === 0 || rawOrigins.length > 10 || !destLatLng) {
    return res.status(400).json({ error: 'Provide 1-10 valid origins and a destination.' });
  }
  const normalizedOrigins = rawOrigins
    .map((o) => {
      const ll = toMapsLatLng(o);
      if (!ll) return null;
      return {
        id: String(o?.id || '').slice(0, 128),
        name: String(o?.name || 'Origin').slice(0, 60),
        waypoint: { location: { latLng: ll } },
      };
    })
    .filter(Boolean);
  if (normalizedOrigins.length === 0) {
    return res.status(400).json({ error: 'No valid origin coordinates provided.' });
  }

  try {
    const resp = await fetch('https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix', {
      method: 'POST',
      headers: {
        'X-Goog-Api-Key': apiKey,
        'Content-Type': 'application/json',
        'X-Goog-FieldMask': 'originIndex,destinationIndex,duration,staticDuration,distanceMeters,status,condition',
      },
      body: JSON.stringify({
        origins: normalizedOrigins.map((o) => ({ waypoint: o.waypoint })),
        destinations: [{ waypoint: { location: { latLng: destLatLng } } }],
        travelMode: 'DRIVE',
        routingPreference: 'TRAFFIC_AWARE',
        units: 'IMPERIAL',
      }),
      signal: AbortSignal.timeout(12000),
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok) {
      return res.status(resp.status).json({
        error: data?.error?.message || `Traffic matrix failed (HTTP ${resp.status}).`,
      });
    }
    const items = Array.isArray(data) ? data : [];
    const results = items.map((entry) => {
      const idx = Number(entry?.originIndex ?? 0);
      const src = normalizedOrigins[idx] || { id: '', name: 'Origin' };
      const durationSeconds = parseDurationSeconds(entry?.duration);
      const staticDurationSeconds = parseDurationSeconds(entry?.staticDuration);
      const delaySeconds =
        durationSeconds !== null && staticDurationSeconds !== null
          ? Math.max(0, durationSeconds - staticDurationSeconds)
          : 0;
      return {
        id: src.id,
        name: src.name,
        distanceMeters: Number.isFinite(Number(entry?.distanceMeters)) ? Number(entry.distanceMeters) : null,
        durationSeconds,
        staticDurationSeconds,
        delaySeconds,
        condition: String(entry?.condition || 'ROUTE_NOT_FOUND'),
      };
    });
    return res.json({ results, checkedAt: new Date().toISOString() });
  } catch (err) {
    console.error('routes/matrix error:', err?.message || err);
    return res.status(502).json({ error: 'Could not check live traffic right now.' });
  }
});

// Public US DOT highway webcams along a planned route or Start->Home corridor
app.post('/api/routes/webcams', requireAuth, weatherRateLimit, async (req, res) => {
  let origin;
  let destination;
  try {
    origin = validateCoords(req.body?.origin?.latitude, req.body?.origin?.longitude);
    destination = validateCoords(req.body?.destination?.latitude, req.body?.destination?.longitude);
  } catch (err) {
    return res.status(400).json({ error: err?.message || 'Valid origin and destination coordinates are required.' });
  }
  const encodedPolyline =
    typeof req.body?.encodedPolyline === 'string' && req.body.encodedPolyline.length <= 120000
      ? req.body.encodedPolyline
      : '';
  try {
    const result = await findWebcamsAlongRoute({
      origin: { lat: origin.lat, lng: origin.lon },
      destination: { lat: destination.lat, lng: destination.lon },
      encodedPolyline,
      maxCameras: 12,
    });
    return res.json(result);
  } catch (err) {
    console.error('routes/webcams error:', err?.message || err);
    return res.json({
      cameras: [],
      sourcesChecked: [],
      corridorMiles: 0,
      error: 'Could not load road webcams right now.',
    });
  }
});

// Role & safe lakehouse context (never leaks owner settings, ntfy topics, or emails to family viewers)
app.get('/api/lakehouse/context', requireAuth, async (req, res) => {
  try {
    const context = await resolveAccessContext(req.user);
    return res.json(context);
  } catch (err) {
    console.error('lakehouse/context error:', err);
    return res.status(500).json({ error: 'Could not load lakehouse access.' });
  }
});

// Owner-only Family Sharing management (Admin SDK writes; clients cannot mutate familyAccess directly)
app.get('/api/family/members', requireAuth, async (req, res) => {
  try {
    const snap = await db.collection('familyAccess').where('ownerId', '==', req.user.uid).limit(20).get();
    const members = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => String(a.addedAt || '').localeCompare(String(b.addedAt || '')));
    return res.json({ members });
  } catch (err) {
    console.error('family/members GET error:', err);
    return res.status(500).json({ error: 'Could not load family members.' });
  }
});

app.post('/api/family/members', requireAuth, analyzeRateLimit, async (req, res) => {
  try {
    if (req.user.email_verified !== true || !req.user.email) {
      return res.status(403).json({ error: 'A verified sign-in email is required to invite family members.' });
    }
    const ownerId = req.user.uid;
    const ownerEmail = normalizeEmail(req.user.email || '');
    const emailKey = normalizeEmail(req.body?.email);
    if (!emailKey) {
      return res.status(400).json({ error: 'Enter a valid Google email address.' });
    }
    if (ownerEmail && emailKey === ownerEmail) {
      return res.status(400).json({ error: 'You already have owner access to this lakehouse.' });
    }

    const label = String(req.body?.label || '').trim().slice(0, 60);
    const receiveBriefEmail = Boolean(req.body?.receiveBriefEmail);

    const docRef = db.collection('familyAccess').doc(emailKey);
    const existingSnap = await docRef.get();
    if (existingSnap.exists) {
      const existingData = existingSnap.data();
      if (existingData?.ownerId !== ownerId) {
        return res.status(409).json({ error: 'That email is already linked to another lakehouse.' });
      }
    } else {
      const currentSnap = await db.collection('familyAccess').where('ownerId', '==', ownerId).limit(11).get();
      if (currentSnap.size >= 10) {
        return res.status(400).json({ error: 'You can invite up to 10 family members.' });
      }
    }

    const isNewMember = !existingSnap.exists;
    const resendInvite = req.body?.resendInvite === true;
    const nowIso = existingSnap.exists
      ? String(existingSnap.data()?.addedAt || new Date().toISOString())
      : new Date().toISOString();

    const record = {
      ownerId,
      memberEmail: emailKey,
      label,
      role: 'viewer',
      receiveBriefEmail,
      addedAt: nowIso,
    };

    await docRef.set(record);

    let inviteEmail = { sent: false, skipped: true };
    if ((isNewMember || resendInvite) && isEmailConfigured()) {
      try {
        const settingsSnap = await db.collection('lakehouseSettings').doc(ownerId).get();
        const lakehouseName = String(settingsSnap.data()?.lakehouseName || 'Lakehouse').trim() || 'Lakehouse';
        const { subject, text, html } = renderFamilyInviteEmail({
          lakehouseName,
          inviterEmail: ownerEmail,
          memberLabel: label,
          receiveBriefEmail,
          appUrl: 'https://homepulse.cloud.run',
        });
        const sendRes = await sendBriefEmail({ to: emailKey, subject, html, text });
        inviteEmail = { sent: Boolean(sendRes?.sent) };
      } catch (mailErr) {
        console.error('family invite email error:', mailErr?.message || mailErr);
        inviteEmail = { sent: false, error: mailErr?.message || 'Invite email could not be sent.' };
      }
    } else if (isNewMember || resendInvite) {
      inviteEmail = { sent: false, error: 'Email provider is not configured on the server.' };
    }

    return res.json({ member: { id: emailKey, ...record }, inviteEmail });
  } catch (err) {
    console.error('family/members POST error:', err);
    return res.status(500).json({ error: 'Could not save family member.' });
  }
});

app.post('/api/family/members/remove', requireAuth, analyzeRateLimit, async (req, res) => {
  try {
    if (req.user.email_verified !== true || !req.user.email) {
      return res.status(403).json({ error: 'A verified sign-in email is required to manage family members.' });
    }
    const ownerId = req.user.uid;
    const emailKey = normalizeEmail(req.body?.email);
    if (!emailKey) {
      return res.status(400).json({ error: 'A valid member email is required.' });
    }
    const docRef = db.collection('familyAccess').doc(emailKey);
    const snap = await docRef.get();
    if (!snap.exists || snap.data()?.ownerId !== ownerId) {
      return res.status(404).json({ error: 'Family member not found.' });
    }
    await docRef.delete();
    return res.json({ removed: true, email: emailKey });
  } catch (err) {
    console.error('family/members/remove error:', err);
    return res.status(500).json({ error: 'Could not remove family member.' });
  }
});

// Per-user Nest connection status (never exposes global owner credentials to other tenants)
app.get('/api/nest/status', requireAuth, async (req, res) => {
  try {
    const cred = await resolveNestCredentialForOwner(req.user.uid);
    return res.json({
      connected: Boolean(cred),
      oauthReady: Boolean(isNestOAuthReady() && getPinnedCallbackUrl()),
    });
  } catch (err) {
    console.error('nest/status error:', err);
    return res.status(500).json({ error: 'Could not check Google Home status.' });
  }
});

// Nest OAuth & Automatic Camera Import (CSRF-bound with HttpOnly cookie + single-use Firestore nonce)
app.get('/api/nest/oauth/start', requireAuth, analyzeRateLimit, async (req, res) => {
  try {
    const ownerId = req.user.uid;
    const settingsSnap = await db.collection('lakehouseSettings').doc(ownerId).get();
    const settings = settingsSnap.exists ? settingsSnap.data() : {};
    const isDesignatedOwner = Boolean(process.env.NEST_OWNER_UID && ownerId === process.env.NEST_OWNER_UID);
    const projectId = String(
      isDesignatedOwner
        ? (process.env.NEST_PROJECT_ID || settings.nestProjectId || '')
        : (settings.nestProjectId || process.env.NEST_PROJECT_ID || '')
    ).trim();
    const clientId = process.env.NEST_CLIENT_ID;
    const clientSecret = process.env.NEST_CLIENT_SECRET;
    const redirectUri = getPinnedCallbackUrl();

    if (!clientId || !clientSecret || !projectId || !redirectUri) {
      return res.json({
        configured: false,
        message: 'Google Home camera link is not set up on this app yet. Add cameras from the dropdown below for now.',
      });
    }

    if (!/^[A-Za-z0-9._-]{1,128}$/.test(projectId)) {
      return res.status(400).json({ error: 'Invalid Device Access Project ID.' });
    }

    const nonce = crypto.randomBytes(24).toString('base64url');
    const nonceHash = hashNonce(nonce);
    await db.collection('nestOAuthStates').doc(nonceHash).set({
      uid: ownerId,
      projectId,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });

    setNonceCookie(res, nonce, redirectUri);
    const state = signOAuthState({ uid: ownerId, projectId, nonce });
    const authUrl = buildPartnerConnectionsUrl({ projectId, clientId, redirectUri, state });
    return res.json({ configured: true, authUrl });
  } catch (err) {
    console.error('nest/oauth/start error:', err);
    return res.status(500).json({ error: 'Could not start Google Home camera link.' });
  }
});

app.get('/api/nest/oauth/callback', oauthCallbackRateLimit, async (req, res) => {
  try {
    const cookies = parseCookies(req);
    const cookieNonce = cookies[OAUTH_NONCE_COOKIE] || '';
    clearNonceCookie(res);

    const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
    const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';
    const parsedState = verifyOAuthState(state);
    if (!code || !parsedState || !cookieNonce || !timingSafeEquals(cookieNonce, parsedState.nonce)) {
      return res.redirect('/?nest=error');
    }

    const clientId = process.env.NEST_CLIENT_ID;
    const clientSecret = process.env.NEST_CLIENT_SECRET;
    const redirectUri = getPinnedCallbackUrl();
    if (!clientId || !clientSecret || !parsedState.projectId || !redirectUri) {
      return res.redirect('/?nest=error');
    }

    // Atomically consume single-use state nonce to prevent replay
    const stateRef = db.collection('nestOAuthStates').doc(hashNonce(parsedState.nonce));
    const consumed = await db.runTransaction(async (tx) => {
      const snap = await tx.get(stateRef);
      if (!snap.exists) return false;
      const data = snap.data();
      tx.delete(stateRef);
      if (
        !data ||
        data.uid !== parsedState.uid ||
        data.projectId !== parsedState.projectId ||
        !data.expiresAt ||
        Date.now() > data.expiresAt
      ) {
        return false;
      }
      return true;
    });

    if (!consumed) {
      return res.redirect('/?nest=error');
    }

    const { accessToken, refreshToken } = await exchangeNestAuthCode({
      code,
      clientId,
      clientSecret,
      redirectUri,
    });

    if (refreshToken) {
      await db.collection('nestCredentials').doc(parsedState.uid).set({
        ownerId: parsedState.uid,
        refreshToken: encryptRefreshToken(refreshToken),
        projectId: parsedState.projectId,
        updatedAt: new Date().toISOString(),
      });
    }

    await syncNestCamerasForOwner(parsedState.uid, parsedState.projectId, accessToken);
    return res.redirect('/?nest=connected');
  } catch (err) {
    console.error('nest/oauth/callback error:', err);
    return res.redirect('/?nest=error');
  }
});

app.post('/api/nest/sync-cameras', requireAuth, analyzeRateLimit, async (req, res) => {
  try {
    const ownerId = req.user.uid;
    const cred = await resolveNestCredentialForOwner(ownerId);

    if (!process.env.NEST_CLIENT_ID || !process.env.NEST_CLIENT_SECRET || !cred) {
      return res.status(400).json({
        error: 'Connect your Google Home account first before syncing cameras.',
      });
    }

    const accessToken = await getNestAccessToken(cred.refreshToken);
    const result = await syncNestCamerasForOwner(ownerId, cred.projectId, accessToken);
    return res.json(result);
  } catch (err) {
    console.error('nest/sync-cameras error:', err);
    return res.status(500).json({ error: 'Could not sync cameras right now.' });
  }
});

// Live WebRTC signaling for snapshots & live feeds (accessible to owner and verified family viewers)
app.post('/api/nest/webrtc-offer', requireAuth, analyzeRateLimit, async (req, res) => {
  try {
    const { cameraId, offerSdp } = req.body || {};
    if (!isValidSingleSegmentId(cameraId, 128)) {
      return res.status(400).json({ error: 'A valid cameraId is required.' });
    }
    if (typeof offerSdp !== 'string' || offerSdp.length <= 20 || offerSdp.length > 20000) {
      return res.status(400).json({ error: 'A valid WebRTC offer SDP is required.' });
    }

    const camSnap = await db.collection('cameras').doc(cameraId).get();
    if (!camSnap.exists) {
      return res.status(404).json({ error: 'Camera not found.' });
    }
    const cam = camSnap.data();
    const access = await canAccessOwnerResources(req.user, cam.ownerId);
    if (!access.allowed) {
      return res.status(404).json({ error: 'Camera not found.' });
    }
    if (!cam.sdmDeviceId) {
      return res.status(400).json({ error: 'Import this camera from Google Home first to watch live.' });
    }

    const cred = await resolveNestCredentialForOwner(cam.ownerId);
    if (!cred || !String(cam.sdmDeviceId).startsWith(`enterprises/${cred.projectId}/devices/`)) {
      return res.status(400).json({ error: 'Google Home camera connection is not ready.' });
    }

    const accessToken = await getNestAccessToken(cred.refreshToken);
    const streamRes = await generateWebRtcStream(cam.sdmDeviceId, offerSdp, accessToken);
    const results = streamRes?.results || {};
    if (!results.answerSdp) {
      return res.status(502).json({ error: 'Camera did not return a WebRTC answer.' });
    }
    return res.json({
      answerSdp: results.answerSdp,
      mediaSessionId: results.mediaSessionId || '',
    });
  } catch (err) {
    console.error('nest/webrtc-offer error:', err);
    return res.status(502).json({ error: 'Could not start live stream for this camera.' });
  }
});

app.post('/api/nest/webrtc-extend', requireAuth, analyzeRateLimit, async (req, res) => {
  try {
    const { cameraId, mediaSessionId } = req.body || {};
    if (!isValidSingleSegmentId(cameraId, 128) || typeof mediaSessionId !== 'string' || !mediaSessionId.trim()) {
      return res.status(400).json({ error: 'cameraId and mediaSessionId are required.' });
    }
    const camSnap = await db.collection('cameras').doc(cameraId).get();
    if (!camSnap.exists) return res.status(404).json({ error: 'Camera not found.' });
    const cam = camSnap.data();
    const access = await canAccessOwnerResources(req.user, cam.ownerId);
    if (!access.allowed) return res.status(404).json({ error: 'Camera not found.' });
    if (!cam.sdmDeviceId) return res.json({ extended: false });

    const cred = await resolveNestCredentialForOwner(cam.ownerId);
    if (!cred || !String(cam.sdmDeviceId).startsWith(`enterprises/${cred.projectId}/devices/`)) {
      return res.json({ extended: false });
    }
    const accessToken = await getNestAccessToken(cred.refreshToken);
    const extendedRes = await extendWebRtcStream(cam.sdmDeviceId, mediaSessionId.trim().slice(0, 500), accessToken);
    return res.json({
      extended: true,
      mediaSessionId: extendedRes?.results?.mediaSessionId || mediaSessionId.trim(),
    });
  } catch (err) {
    console.error('nest/webrtc-extend error:', err);
    return res.json({ extended: false });
  }
});

app.post('/api/nest/webrtc-stop', requireAuth, analyzeRateLimit, async (req, res) => {
  try {
    const { cameraId, mediaSessionId } = req.body || {};
    if (!isValidSingleSegmentId(cameraId, 128) || typeof mediaSessionId !== 'string' || !mediaSessionId.trim()) {
      return res.status(400).json({ error: 'cameraId and mediaSessionId are required.' });
    }
    const camSnap = await db.collection('cameras').doc(cameraId).get();
    if (!camSnap.exists) return res.status(404).json({ error: 'Camera not found.' });
    const cam = camSnap.data();
    const access = await canAccessOwnerResources(req.user, cam.ownerId);
    if (!access.allowed) return res.status(404).json({ error: 'Camera not found.' });
    if (!cam.sdmDeviceId) return res.json({ stopped: false });

    const cred = await resolveNestCredentialForOwner(cam.ownerId);
    if (!cred || !String(cam.sdmDeviceId).startsWith(`enterprises/${cred.projectId}/devices/`)) {
      return res.json({ stopped: false });
    }
    const accessToken = await getNestAccessToken(cred.refreshToken);
    await stopWebRtcStream(cam.sdmDeviceId, mediaSessionId.trim().slice(0, 500), accessToken);
    return res.json({ stopped: true });
  } catch (err) {
    console.error('nest/webrtc-stop error:', err);
    return res.json({ stopped: false });
  }
});

async function generateBriefForOwner(ownerId, requestedDateKey, { useAi = true } = {}) {
  const settingsSnap = await db.collection('lakehouseSettings').doc(ownerId).get();
  const settings = settingsSnap.exists ? settingsSnap.data() : {};
  const dateKey = isValidDateKey(requestedDateKey)
    ? requestedDateKey
    : getTodayDateKey(settings.timezone);

  const [camSnap, evSnap, snowSnap] = await Promise.all([
    db.collection('cameras').where('ownerId', '==', ownerId).limit(50).get(),
    db.collection('cameraEvents').where('ownerId', '==', ownerId).limit(500).get(),
    db.collection('snowMeasurements').where('ownerId', '==', ownerId).limit(50).get(),
  ]);

  const cameras = camSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const events = evSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((e) => e.dateKey === dateKey)
    .sort((a, b) => String(a.occurredAt || '').localeCompare(String(b.occurredAt || '')));

  const snowRows = snowSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => String(b.measuredAt || '').localeCompare(String(a.measuredAt || '')));
  const weather = await fetchLakehouseWeather(
    settings.latitude ?? 44.31,
    settings.longitude ?? -74.13
  ).catch(() => null);

  const isCameraAiMeasurement = (m) =>
    Boolean(
      m &&
        (m.captureSource === 'hourly_camera_ai' ||
          m.captureSource === 'manual_camera_ai' ||
          (m.thumbnailUrl && m.confidence && m.confidence !== 'Station Only'))
    );
  const dateSnowRows = snowRows.filter((s) => s.dateKey === dateKey);
  const latestCameraSnow = dateSnowRows.find(isCameraAiMeasurement) || null;
  const snowMeasurement = latestCameraSnow || (!weather ? dateSnowRows[0] || snowRows[0] || null : null);
  const latestSnowThumbnail = snowRows.find((s) => s.thumbnailUrl)?.thumbnailUrl || '';
  const baselineSnowThumbnail = snowRows.find((s) => s.baselineThumbnailUrl)?.baselineThumbnailUrl || '';

  const synth = await synthesizeDailyBrief({
    lakehouseName: settings.lakehouseName || 'Lakehouse',
    dateKey,
    cameras,
    events,
    snowMeasurement,
    weather,
    useAi,
  });

  const nowIso = new Date().toISOString();
  const docId = `${ownerId}_${dateKey}`;
  const briefRecord = {
    ownerId,
    dateKey,
    headline: synth.headline,
    overviewNarrative: synth.overviewNarrative,
    snowNewInches: synth.snowNewInches,
    snowTotalInches: synth.snowTotalInches,
    snowWeatherCrossCheckInches: synth.snowWeatherCrossCheckInches,
    snowNote: synth.snowNote,
    countPeople: synth.countPeople,
    countVehicles: synth.countVehicles,
    countAnimals: synth.countAnimals,
    countOther: synth.countOther,
    animalBreakdown: synth.animalBreakdown,
    deduplicatedVisits: synth.deduplicatedVisits,
    emailSent: false,
    ntfySent: false,
    sentAt: '',
    latestSnowThumbnail,
    baselineSnowThumbnail,
    createdAt: nowIso,
  };

  await db.collection('dailyBriefs').doc(docId).set(briefRecord);
  return { id: docId, ...briefRecord, settings };
}

app.post('/api/briefs/generate', requireAuth, briefRateLimit, async (req, res) => {
  try {
    const ownerId = req.user.uid;
    const { dateKey } = req.body || {};
    const generated = await generateBriefForOwner(ownerId, dateKey);
    const { settings: _settings, ...brief } = generated;
    return res.json({ brief, delivery: {} });
  } catch (err) {
    console.error('briefs/generate error:', err);
    return sendSafeError(res, err, 'Could not generate daily brief.');
  }
});

app.post('/api/notify/send', requireAuth, notifyRateLimit, async (req, res) => {
  try {
    const ownerId = req.user.uid;
    const { channel, briefId, isTest = false, overrideTopic, overrideServer, overrideEmail } = req.body || {};

    const settingsSnap = await db.collection('lakehouseSettings').doc(ownerId).get();
    const settings = settingsSnap.exists ? settingsSnap.data() : {};
    const lakehouseName = String(settings.lakehouseName || 'Lakehouse').trim().slice(0, 80);

    let brief = null;
    if (!isTest) {
      const safeBriefId = typeof briefId === 'string' ? briefId.trim() : '';
      if (!isValidSingleSegmentId(safeBriefId, 200)) {
        return res.status(400).json({ error: 'A valid briefId is required to send a brief.' });
      }
      const briefSnap = await db.collection('dailyBriefs').doc(safeBriefId).get();
      if (!briefSnap.exists) {
        return res.status(404).json({ error: 'Daily brief not found.' });
      }
      const data = briefSnap.data();
      if (data.ownerId !== ownerId) {
        return res.status(403).json({ error: 'Forbidden.' });
      }
      brief = { id: briefSnap.id, ...data };
    }

    if (channel === 'ntfy') {
      const topic = overrideTopic || settings.ntfyTopic;
      const server = overrideServer || settings.ntfyServer || 'https://ntfy.sh';
      if (!topic) {
        return res.status(400).json({ error: 'Save a private ntfy topic first.' });
      }
      const title = isTest
        ? `${lakehouseName} - Test Alert`
        : `${lakehouseName} Brief (${brief.dateKey})`;
      const message = isTest
        ? 'Your HomePulse Android push channel is connected and working.'
        : `${brief.headline}\nSnow: ~${Number(brief.snowNewInches).toFixed(1)}" fresh (${Number(brief.snowTotalInches).toFixed(1)}" total)\nCounts: ${brief.countPeople} people, ${brief.countVehicles} vehicles, ${brief.countAnimals} animals\n${brief.overviewNarrative}`;
      const result = await sendNtfyNotification({
        server,
        topic,
        title,
        message,
        tags: isTest ? ['white_check_mark', 'house'] : ['snowflake', 'house'],
      });
      if (brief) {
        await db.collection('dailyBriefs').doc(brief.id).update({
          ntfySent: true,
          sentAt: new Date().toISOString(),
        });
      }
      return res.json(result);
    }

    if (channel === 'email') {
      if (req.user.email_verified !== true || !req.user.email) {
        return res.status(403).json({
          error: 'A verified sign-in email is required to send email briefs.',
        });
      }
      const verifiedEmail = String(req.user.email).trim().toLowerCase();
      const requestedEmail = String(overrideEmail || settings.recipientEmail || verifiedEmail)
        .trim()
        .toLowerCase();
      if (requestedEmail !== verifiedEmail) {
        return res.status(403).json({
          error: 'For security, emails can only be sent to your signed-in verified email address.',
        });
      }

      const payload = isTest
        ? {
            to: verifiedEmail,
            subject: sanitizeSubject(`HomePulse (${lakehouseName}) - Test Email`),
            html: `<p>Your HomePulse email delivery is connected for <strong>${escapeHtml(lakehouseName)}</strong>.</p>`,
            text: `Your HomePulse email delivery is connected for ${lakehouseName}.`,
          }
        : {
            to: verifiedEmail,
            subject: sanitizeSubject(`${lakehouseName} Brief (${brief.dateKey}): ${brief.headline}`),
            html: renderBriefHtml(brief, lakehouseName),
            text: renderBriefText(brief, lakehouseName),
          };
      const result = await sendBriefEmail(payload);
      if (result.sent && brief) {
        await db.collection('dailyBriefs').doc(brief.id).update({
          emailSent: true,
          sentAt: new Date().toISOString(),
        });
      }
      if (!isTest && result.sent && brief) {
        const famSnap = await db.collection('familyAccess').where('ownerId', '==', ownerId).limit(10).get();
        let familySent = 0;
        for (const docSnap of famSnap.docs) {
          const fam = docSnap.data();
          const famEmail = normalizeEmail(fam?.memberEmail || '');
          if (!fam?.receiveBriefEmail || !famEmail || famEmail === verifiedEmail) continue;
          try {
            const famRes = await sendBriefEmail({
              to: famEmail,
              subject: payload.subject,
              html: payload.html,
              text: payload.text,
            });
            if (famRes.sent) familySent += 1;
          } catch (famErr) {
            console.error('family brief email error:', famErr?.message || famErr);
          }
        }
        return res.json({ ...result, familySent });
      }
      return res.json(result);
    }

    return res.status(400).json({ error: 'Channel must be "ntfy" or "email".' });
  } catch (err) {
    console.error('notify/send error:', err);
    return sendSafeError(res, err, 'Notification delivery failed.', 400);
  }
});

const activeEventCaptures = new Set();
const lastAiBriefAt = new Map();
const AI_BRIEF_COOLDOWN_MS = 15 * 60 * 1000;

const EVENT_TYPE_RANK = {
  person: 3,
  vehicle: 3,
  animal: 3,
  sound: 1,
  motion: 1,
};

function mergeEventEntities(prevList = [], nextList = []) {
  const combined = [];
  const seen = new Set();
  for (const item of [...(Array.isArray(prevList) ? prevList : []), ...(Array.isArray(nextList) ? nextList : [])]) {
    const type = String(item?.type || 'other');
    const label = String(item?.label || '').trim();
    if (!label) continue;
    const key = `${type}:${label.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    combined.push({
      type,
      label: label.slice(0, 48),
      detail: String(item?.detail || '').slice(0, 120),
    });
  }
  const specific = combined.filter((e) => e.type !== 'other');
  return (specific.length > 0 ? specific : combined).slice(0, 12);
}

// Live Google Nest SDM Pub/Sub Push Webhook (fail-closed OIDC JWT or proxy header token)
app.post('/api/nest/pubsub', requirePubSubAuth, async (req, res) => {
  try {
    const events = decodePubSubEvent(req.body);
    if (!events || events.length === 0) {
      return res.status(204).end();
    }

    const tokenCache = new Map();
    const settingsCache = new Map();
    const touchedOwnerDates = new Set();

    const getSettingsFor = async (oid) => {
      if (settingsCache.has(oid)) return settingsCache.get(oid);
      const snap = await db.collection('lakehouseSettings').doc(oid).get().catch(() => null);
      const data = snap?.exists ? snap.data() : {};
      settingsCache.set(oid, data);
      return data;
    };

    const credCache = new Map();
    const getCredFor = async (oid) => {
      if (credCache.has(oid)) return credCache.get(oid);
      const cred = await resolveNestCredentialForOwner(oid);
      credCache.set(oid, cred || null);
      return cred || null;
    };

    const getTokenFor = async (oid) => {
      if (tokenCache.has(oid)) return tokenCache.get(oid);
      const cred = await getCredFor(oid);
      if (!cred) {
        tokenCache.set(oid, null);
        return null;
      }
      const tok = await getNestAccessToken(cred.refreshToken).catch(() => null);
      tokenCache.set(oid, tok);
      return tok;
    };

    let processed = 0;
    const visionActive = isGeminiVisionActive();

    for (const ev of events) {
      try {
        const devMatch = String(ev.deviceName || '').match(/^enterprises\/([^/]+)\/devices\/[^/]+$/);
        const eventProjectId = devMatch ? devMatch[1] : '';
        let ownerId = '';
        let cam = null;

        if (ev.deviceName && eventProjectId) {
          const camQuery = await db
            .collection('cameras')
            .where('sdmDeviceId', '==', ev.deviceName)
            .limit(10)
            .get()
            .catch(() => null);
          if (camQuery && !camQuery.empty) {
            for (const docSnap of camQuery.docs) {
              const data = docSnap.data();
              const candidateOwnerId = String(data?.ownerId || '');
              if (!isValidSingleSegmentId(candidateOwnerId, 128)) continue;
              const cred = await getCredFor(candidateOwnerId);
              if (cred && cred.projectId === eventProjectId) {
                ownerId = candidateOwnerId;
                cam = { id: docSnap.id, ...data };
                break;
              }
            }
          }
        }

        if (!ownerId && isValidSingleSegmentId(process.env.NEST_OWNER_UID, 128)) {
          const fallbackUid = process.env.NEST_OWNER_UID;
          const fallbackCred = await getCredFor(fallbackUid);
          if (!eventProjectId || (fallbackCred && fallbackCred.projectId === eventProjectId)) {
            ownerId = fallbackUid;
          }
        }
        if (!isValidSingleSegmentId(ownerId, 128)) {
          continue;
        }

        if (!cam) {
          cam = {
            id: 'nest-unknown',
            name: ev.deviceName.split('/').pop()?.slice(0, 24) || 'Nest Camera',
            sdmDeviceId: ev.deviceName,
          };
        }

        const parsedTs = ev.timestamp ? Date.parse(ev.timestamp) : NaN;
        const eventDate = Number.isFinite(parsedTs) ? new Date(parsedTs) : new Date();
        const occurredIso = eventDate.toISOString();
        const isFreshEvent = Math.abs(Date.now() - eventDate.getTime()) <= 45000;

        const settings = await getSettingsFor(ownerId);
        const dateKey = getTodayDateKey(settings.timezone, eventDate);
        const todayKey = getTodayDateKey(settings.timezone);
        const accessToken = await getTokenFor(ownerId);
        let imageBase64 = null;
        let clipMp4Buffer = null;

        if (accessToken && ev.kind === 'clip_preview' && ev.previewUrl) {
          try {
            const mp4Buf = await downloadClipPreview(ev.previewUrl, accessToken);
            clipMp4Buffer = mp4Buf;
            imageBase64 = await extractFrameFromMp4Buffer(mp4Buf, 15000);
            const safeThumb = sanitizeThumbnailDataUrl(imageBase64);
            if (safeThumb) {
              const snapIso = new Date().toISOString();
              await db.collection('cameraSnapshots').add({
                ownerId,
                cameraId: cam.id,
                cameraName: (cam.name || 'Lakehouse Camera').slice(0, 80),
                dateKey,
                capturedAt: occurredIso,
                thumbnailDataUrl: safeThumb,
                source: 'clip_preview',
                createdAt: snapIso,
              });
              pruneCameraSnapshotsForOwner(ownerId, 4).catch(() => null);
            }
          } catch (clipErr) {
            console.error('pubsub clip preview extract skipped:', clipErr?.message || clipErr);
          }
        } else if (accessToken && ev.eventId && cam.sdmDeviceId && cam.captureMode !== 'webrtc' && visionActive) {
          try {
            const imgRes = await generateEventImage(cam.sdmDeviceId, ev.eventId, accessToken);
            const url = imgRes?.results?.url;
            const imgToken = imgRes?.results?.token;
            if (url && imgToken) {
              const imgBuf = await downloadEventImage(url, imgToken);
              if (imgBuf.length >= 128 && imgBuf.length <= 2 * 1024 * 1024) {
                imageBase64 = `data:image/jpeg;base64,${imgBuf.toString('base64')}`;
                const safeThumb = sanitizeThumbnailDataUrl(imageBase64);
                if (safeThumb) {
                  const snapIso = new Date().toISOString();
                  await db.collection('cameraSnapshots').add({
                    ownerId,
                    cameraId: cam.id,
                    cameraName: (cam.name || 'Lakehouse Camera').slice(0, 80),
                    dateKey,
                    capturedAt: occurredIso,
                    thumbnailDataUrl: safeThumb,
                    source: 'event_image',
                    createdAt: snapIso,
                  });
                  pruneCameraSnapshotsForOwner(ownerId, 4).catch(() => null);
                }
              }
            }
          } catch {
            // WebRTC-only cameras do not support CameraEventImage.GenerateImage; fall back to live frame / metadata.
          }
        } else if (
          !imageBase64 &&
          isFreshEvent &&
          visionActive &&
          accessToken &&
          cam.sdmDeviceId &&
          !activeEventCaptures.has(cam.sdmDeviceId)
        ) {
          activeEventCaptures.add(cam.sdmDeviceId);
          try {
            const captured = await captureNestFrameServerSide({
              deviceName: cam.sdmDeviceId,
              accessToken,
              timeoutMs: 16000,
            });
            const safeThumb = sanitizeThumbnailDataUrl(captured?.dataUrl);
            if (safeThumb) {
              imageBase64 = safeThumb;
              const snapIso = new Date().toISOString();
              await db.collection('cameraSnapshots').add({
                ownerId,
                cameraId: cam.id,
                cameraName: (cam.name || 'Lakehouse Camera').slice(0, 80),
                dateKey,
                capturedAt: snapIso,
                thumbnailDataUrl: safeThumb,
                source: 'event_auto',
                createdAt: snapIso,
              });
              pruneCameraSnapshotsForOwner(ownerId, 4).catch(() => null);
            }
          } catch (liveErr) {
            console.warn('pubsub fresh live frame capture skipped:', liveErr?.message || liveErr);
          } finally {
            activeEventCaptures.delete(cam.sdmDeviceId);
          }
        }

        const zoneSuffix =
          Array.isArray(ev.zones) && ev.zones.length > 0
            ? ` (zone: ${ev.zones.join(', ')})`
            : '';

        const note =
          ev.kind === 'clip_preview'
            ? `Clip preview recorded on ${cam.name}${zoneSuffix}.`
            : ev.kind === 'person'
              ? `Person detected on ${cam.name}${zoneSuffix}.`
              : ev.kind === 'chime'
                ? `Doorbell pressed on ${cam.name}${zoneSuffix}.`
                : ev.kind === 'sound'
                  ? `Sound detected on ${cam.name}${zoneSuffix}.`
                  : `Motion detected on ${cam.name}${zoneSuffix}.`;

        const extracted = await analyzeEventFrame({
          cameraName: cam.name,
          imageBase64: imageBase64 || undefined,
          notes: note,
          occurredAt: occurredIso,
          eventKind: ev.kind,
        });

        const nowIso = new Date().toISOString();
        const sessionKey = String(ev.eventSessionId || ev.eventThreadId || '').slice(0, 200);
        const dedupSeed = sessionKey || String(ev.eventId || ev.messageId || '');
        const evRef = dedupSeed
          ? db.collection('cameraEvents').doc(
              `nest_${crypto
                .createHash('sha256')
                .update(`${ownerId}:${cam.id}:${dedupSeed}`)
                .digest('hex')
                .slice(0, 28)}`
            )
          : db.collection('cameraEvents').doc();

        let mediaMeta = { hasMedia: false, hasClip: false, mediaType: '' };
        if (clipMp4Buffer || imageBase64) {
          mediaMeta = await saveEventMedia({
            eventDocId: evRef.id,
            ownerId,
            cameraId: cam.id,
            cameraName: cam.name,
            occurredAt: occurredIso,
            mp4Buffer: clipMp4Buffer,
            thumbnailDataUrl: sanitizeThumbnailDataUrl(imageBase64),
          });
        }

        if (dedupSeed) {
          await db.runTransaction(async (tx) => {
            const snap = await tx.get(evRef);
            if (!snap.exists) {
              tx.set(evRef, {
                ownerId,
                cameraId: cam.id,
                cameraName: cam.name,
                dateKey,
                occurredAt: occurredIso,
                eventType: extracted.eventType,
                entities: extracted.entities,
                summary: extracted.summary,
                notable: Boolean(extracted.notable),
                source: 'nest_pubsub',
                analysisMode: extracted.mode || '',
                hasMedia: mediaMeta.hasMedia,
                hasClip: mediaMeta.hasClip,
                mediaType: mediaMeta.mediaType,
                ...(sessionKey ? { eventSessionId: sessionKey } : {}),
                createdAt: nowIso,
              });
              return;
            }

            const prev = snap.data() || {};
            const prevRank = EVENT_TYPE_RANK[String(prev.eventType || 'motion')] ?? 0;
            const nextRank = EVENT_TYPE_RANK[String(extracted.eventType || 'motion')] ?? 0;
            const preferNext =
              nextRank > prevRank ||
              (nextRank === prevRank && Boolean(imageBase64));

            const mergedEntities = mergeEventEntities(prev.entities, extracted.entities);
            const mergedEventType =
              mergedEntities.some((e) => e.type === 'person') && !['vehicle', 'animal'].includes(prev.eventType) && !['vehicle', 'animal'].includes(extracted.eventType)
                ? 'person'
                : preferNext
                  ? extracted.eventType
                  : prev.eventType;

            const prevTs = Date.parse(prev.occurredAt || '') || Infinity;
            const nextTs = Date.parse(occurredIso) || Infinity;
            const earliestOccurredAt = nextTs < prevTs ? occurredIso : (prev.occurredAt || occurredIso);
            const mergedHasClip = Boolean(prev.hasClip || mediaMeta.hasClip);
            const mergedHasMedia = Boolean(prev.hasMedia || mediaMeta.hasMedia || mergedHasClip);
            const mergedMediaType =
              mergedHasClip
                ? 'video/mp4'
                : (prev.mediaType || mediaMeta.mediaType || '');

            tx.update(evRef, {
              eventType: mergedEventType,
              entities: mergedEntities,
              summary: preferNext ? extracted.summary : (prev.summary || extracted.summary),
              notable: Boolean(prev.notable || extracted.notable),
              occurredAt: earliestOccurredAt,
              hasMedia: mergedHasMedia,
              hasClip: mergedHasClip,
              mediaType: mergedMediaType,
              ...(preferNext && extracted.mode ? { analysisMode: extracted.mode } : {}),
            });
          });
        } else {
          await evRef.set({
            ownerId,
            cameraId: cam.id,
            cameraName: cam.name,
            dateKey,
            occurredAt: occurredIso,
            eventType: extracted.eventType,
            entities: extracted.entities,
            summary: extracted.summary,
            notable: Boolean(extracted.notable),
            source: 'nest_pubsub',
            analysisMode: extracted.mode || '',
            hasMedia: mediaMeta.hasMedia,
            hasClip: mediaMeta.hasClip,
            mediaType: mediaMeta.mediaType,
            createdAt: nowIso,
          });
        }

        touchedOwnerDates.add(`${ownerId}|${dateKey}`);
        touchedOwnerDates.add(`${ownerId}|${todayKey}`);
        processed += 1;
      } catch (eventErr) {
        console.error('nest/pubsub single-event error:', eventErr?.message || eventErr);
      }
    }

    // Refresh affected dailyBriefs counts live; throttle AI narrative rewrites to once per 15 min.
    const refreshPairs = Array.from(touchedOwnerDates).slice(0, 6);
    const nowMs = Date.now();
    if (lastAiBriefAt.size > 500) {
      for (const [k, ts] of lastAiBriefAt.entries()) {
        if (nowMs - ts >= AI_BRIEF_COOLDOWN_MS) lastAiBriefAt.delete(k);
      }
    }
    for (const pair of refreshPairs) {
      const sepIdx = pair.indexOf('|');
      const oid = pair.slice(0, sepIdx);
      const dKey = pair.slice(sepIdx + 1);
      const allowAi = nowMs - (lastAiBriefAt.get(pair) || 0) >= AI_BRIEF_COOLDOWN_MS;
      if (allowAi) {
        lastAiBriefAt.set(pair, nowMs);
      }
      await generateBriefForOwner(oid, dKey, { useAi: allowAi }).catch((err) => {
        console.error(`pubsub brief refresh failed for owner=${oid} date=${dKey}:`, err?.message || err);
      });
    }

    return res.status(200).json({ processed });
  } catch (err) {
    console.error('nest/pubsub error:', err);
    return res.status(500).json({ error: 'Pub/Sub processing failed.' });
  }
});

async function runAutomatedSnowCheckForOwner(ownerId) {
  const settingsSnap = await db.collection('lakehouseSettings').doc(ownerId).get();
  const settings = settingsSnap.exists ? settingsSnap.data() : {};
  const tz = settings.timezone || 'America/New_York';
  const nowDate = new Date();
  const nowIso = nowDate.toISOString();
  const dateKey = getTodayDateKey(tz);
  const hourKey = getLocalHourKey(tz, nowDate);

  const [camSnap, snowSnap] = await Promise.all([
    db.collection('cameras').where('ownerId', '==', ownerId).limit(50).get(),
    db.collection('snowMeasurements').where('ownerId', '==', ownerId).limit(48).get(),
  ]);

  const cameras = camSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const snowRows = snowSnap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => String(b.measuredAt || '').localeCompare(String(a.measuredAt || '')));

  const snowCam =
    cameras.find((c) => c.isSnowReference && c.sdmDeviceId) ||
    cameras.find((c) => Boolean(c.sdmDeviceId)) ||
    cameras.find((c) => c.isSnowReference) ||
    cameras[0] ||
    null;

  const previousRow = snowRows.find((r) => Boolean(r.thumbnailUrl)) || snowRows[0] || null;
  const baselineThumb = snowRows.find((r) => Boolean(r.baselineThumbnailUrl))?.baselineThumbnailUrl || '';

  const weather = await fetchLakehouseWeather(
    settings.latitude ?? 44.31,
    settings.longitude ?? -74.13
  ).catch((weatherErr) => {
    console.warn(`Auto snow weather lookup failed for owner=${ownerId}:`, weatherErr?.message || weatherErr);
    return {
      temperatureF: previousRow?.temperatureF ?? 32,
      snowfall1hInches: 0,
      snowfall24hInches: previousRow?.weatherApiSnowInches ?? 0,
      snowDepthInches: previousRow?.weatherDepthInches ?? 0,
      conditionLabel: 'Weather station temporarily rate-limited',
    };
  });

  let nestStatus = 'weather_only';
  let captureProtocol = '';
  let capturedThumb = '';
  let captureSource = 'hourly_weather_fallback';
  const snappedCameraIds = [];

  const linkedCameras = cameras.filter((c) => Boolean(c.sdmDeviceId));
  const orderedLinked = [];
  if (snowCam?.sdmDeviceId) orderedLinked.push(snowCam);
  for (const cam of linkedCameras) {
    if (cam.id !== snowCam?.id) orderedLinked.push(cam);
  }
  const camerasToSnap = orderedLinked.slice(0, 8);

  const cred = await resolveNestCredentialForOwner(ownerId);
  if (cred && camerasToSnap.length > 0) {
    let accessToken = '';
    try {
      accessToken = await getNestAccessToken(cred.refreshToken);
    } catch (err) {
      nestStatus = 'nest_capture_failed';
      console.error(`Auto snow token refresh failed for owner=${ownerId}:`, err?.message || 'error');
    }

    if (accessToken) {
      const captureBudgetStart = Date.now();
      const MAX_CAPTURE_BUDGET_MS = 115000;
      let sharedBrowser = null;

      try {
        try {
          sharedBrowser = await launchCaptureBrowser();
        } catch (launchErr) {
          console.error(`Auto hourly browser launch failed for owner=${ownerId}:`, launchErr?.message || 'error');
        }

        for (let idx = 0; idx < camerasToSnap.length; idx += 1) {
          const cam = camerasToSnap[idx];
          const isSnowCam = cam.id === snowCam?.id;
          if (!isSnowCam && Date.now() - captureBudgetStart > MAX_CAPTURE_BUDGET_MS) {
            console.log(`Auto hourly snap budget reached for owner=${ownerId}; snapped ${snappedCameraIds.length}/${camerasToSnap.length}`);
            break;
          }
          if (idx > 0) {
            await new Promise((r) => setTimeout(r, 1500));
          }
          try {
            const captured = await captureNestFrameServerSide({
              deviceName: cam.sdmDeviceId,
              accessToken,
              timeoutMs: isSnowCam ? 26000 : 20000,
              browser: sharedBrowser || undefined,
            });
            const safeThumb = sanitizeThumbnailDataUrl(captured?.dataUrl);
            if (safeThumb) {
              const snapIso = new Date().toISOString();
              await db.collection('cameraSnapshots').add({
                ownerId,
                cameraId: cam.id,
                cameraName: (cam.name || 'Lakehouse Camera').slice(0, 80),
                dateKey,
                capturedAt: snapIso,
                thumbnailDataUrl: safeThumb,
                source: 'hourly_auto',
                createdAt: snapIso,
              });
              snappedCameraIds.push(cam.id);
              if (isSnowCam) {
                capturedThumb = safeThumb;
                captureProtocol = captured.protocol || '';
                nestStatus = 'nest_captured';
                captureSource = 'hourly_camera_ai';
              }
            }
          } catch (err) {
            if (isSnowCam) {
              nestStatus = 'nest_capture_failed';
            }
            console.error(`Auto hourly capture failed for owner=${ownerId} cam=${cam.id}:`, err?.message || 'error');
          }
        }
      } finally {
        if (sharedBrowser) {
          await sharedBrowser.close().catch(() => null);
        }
      }

      console.log(`Auto hourly capture summary for owner=${ownerId}: snapped ${snappedCameraIds.length}/${camerasToSnap.length} cameras (${Math.round((Date.now() - captureBudgetStart) / 1000)}s)`);

      if (snappedCameraIds.length > 0) {
        await pruneCameraSnapshotsForOwner(ownerId, 4);
      }
    }
  } else if (cred) {
    nestStatus = 'nest_connected_no_snow_camera';
  }

  const analysis = await analyzeSnowfall({
    baselineImageBase64: baselineThumb || undefined,
    previousImageBase64: previousRow?.thumbnailUrl || undefined,
    currentImageBase64: capturedThumb || undefined,
    previousTotalDepthInches: previousRow?.totalDepthInches,
    previousMeasuredAt: previousRow?.measuredAt,
    isHourlyCheck: true,
    scaleReferenceNote: snowCam?.scaleReferenceNote || settings.snowReferenceNote || '',
    weather,
  });

  const record = {
    ownerId,
    dateKey,
    hourKey,
    measuredAt: nowIso,
    cameraId: snowCam?.id || 'scheduled-check',
    cameraName: (snowCam?.name || 'Scheduled Check').slice(0, 80),
    hourlySnowInches: analysis.hourlySnowInches,
    newSnowInches: analysis.newSnowInches,
    totalDepthInches: analysis.totalDepthInches,
    weatherHourlySnowInches: analysis.weatherHourlySnowInches,
    weatherApiSnowInches: analysis.weatherApiSnowInches,
    weatherDepthInches: Number(weather?.snowDepthInches ?? 0),
    temperatureF: analysis.temperatureF,
    confidence: analysis.confidence,
    reasoning: analysis.reasoning,
    captureSource,
    thumbnailUrl: capturedThumb,
    baselineThumbnailUrl: baselineThumb,
    createdAt: nowIso,
  };

  const ref = await db.collection('snowMeasurements').add(record);

  // Keep today's existing daily brief card in sync with the latest hourly snow check
  const briefRef = db.collection('dailyBriefs').doc(`${ownerId}_${dateKey}`);
  const briefSnap = await briefRef.get().catch(() => null);
  if (briefSnap && briefSnap.exists) {
    const patch = {
      snowNewInches: record.newSnowInches,
      snowTotalInches: record.totalDepthInches,
      snowWeatherCrossCheckInches: record.weatherApiSnowInches,
      snowNote: String(record.reasoning || '').slice(0, 580),
    };
    if (capturedThumb) {
      patch.latestSnowThumbnail = capturedThumb;
    }
    await briefRef.update(patch).catch(() => null);
  }

  return {
    id: ref.id,
    nestStatus,
    captureProtocol,
    mode: analysis.mode,
    snappedCamerasCount: snappedCameraIds.length,
    ...record,
  };
}

// On-demand trigger so the signed-in user can run the exact automated hourly snow check
app.post('/api/snow/auto-check', requireAuth, analyzeRateLimit, async (req, res) => {
  try {
    const result = await runAutomatedSnowCheckForOwner(req.user.uid);
    return res.json(result);
  } catch (err) {
    console.error('snow/auto-check error:', err);
    return sendSafeError(res, err, 'Automatic snow check failed.');
  }
});

// Cloud Scheduler: automated hourly snow check (OIDC JWT or CRON_SECRET)
app.post('/api/cron/snow-check', requireCronAuth, async (req, res) => {
  try {
    const requestedOwner = req.body?.ownerId;
    if (requestedOwner !== undefined && requestedOwner !== null && requestedOwner !== '') {
      if (!isValidSingleSegmentId(requestedOwner, 128)) {
        return res.status(400).json({ error: 'A valid ownerId is required.' });
      }
      const result = await runAutomatedSnowCheckForOwner(requestedOwner);
      return res.json({ processed: 1, results: [result] });
    }

    const settingsDocs = await db.collection('lakehouseSettings').limit(50).get();
    const ownerIds = settingsDocs.docs.map((d) => d.id).filter((id) => isValidSingleSegmentId(id, 128));
    if (ownerIds.length === 0 && isValidSingleSegmentId(process.env.NEST_OWNER_UID, 128)) {
      ownerIds.push(process.env.NEST_OWNER_UID);
    }

    const results = [];
    for (const ownerId of ownerIds) {
      try {
        const row = await runAutomatedSnowCheckForOwner(ownerId);
        results.push({
          ownerId,
          id: row.id,
          nestStatus: row.nestStatus,
          captureSource: row.captureSource,
          hourlySnowInches: row.hourlySnowInches,
          totalDepthInches: row.totalDepthInches,
          mode: row.mode,
        });
      } catch (ownerErr) {
        console.error(`cron/snow-check error for owner=${ownerId}:`, ownerErr?.message || ownerErr);
        results.push({ ownerId, error: 'check_failed' });
      }
    }

    return res.json({ processed: results.length, results });
  } catch (err) {
    console.error('cron/snow-check error:', err);
    return res.status(500).json({ error: 'Scheduled snow check failed.' });
  }
});

// Cloud Scheduler: automated daily brief generation & delivery
app.post('/api/cron/daily-brief', requireCronAuth, async (req, res) => {
  try {
    const ownerId = req.body?.ownerId ?? process.env.NEST_OWNER_UID;
    if (!isValidSingleSegmentId(ownerId, 128)) {
      return res.status(400).json({ error: 'A valid ownerId is required.' });
    }
    const generated = await generateBriefForOwner(ownerId, req.body?.dateKey);
    const { settings, ...brief } = generated;
    const delivery = {};

    if (settings?.ntfyEnabled && settings?.ntfyTopic) {
      try {
        delivery.ntfy = await sendNtfyNotification({
          server: settings.ntfyServer || 'https://ntfy.sh',
          topic: settings.ntfyTopic,
          title: `${settings.lakehouseName || 'Lakehouse'} Brief (${brief.dateKey})`,
          message: `${brief.headline}\nSnow: ~${Number(brief.snowNewInches).toFixed(1)}" fresh (${Number(brief.snowTotalInches).toFixed(1)}" total)\nCounts: ${brief.countPeople} people, ${brief.countVehicles} vehicles, ${brief.countAnimals} animals`,
          tags: ['snowflake', 'house'],
        });
        brief.ntfySent = true;
      } catch (e) {
        console.error('cron ntfy delivery error:', e);
        delivery.ntfy = { sent: false, error: 'Push delivery failed.' };
      }
    }

    if (settings?.emailEnabled && settings?.recipientEmail) {
      try {
        const userRecord = await adminAuth.getUser(ownerId);
        const verifiedEmail = userRecord.emailVerified && userRecord.email
          ? userRecord.email.trim().toLowerCase()
          : '';
        const targetEmail = String(settings.recipientEmail).trim().toLowerCase();
        if (!verifiedEmail || targetEmail !== verifiedEmail) {
          delivery.email = {
            sent: false,
            error: 'Recipient email must match the owner verified sign-in email.',
          };
        } else {
          delivery.email = await sendBriefEmail({
            to: verifiedEmail,
            subject: sanitizeSubject(`${settings.lakehouseName || 'Lakehouse'} Brief (${brief.dateKey}): ${brief.headline}`),
            html: renderBriefHtml(brief, settings.lakehouseName || 'Lakehouse'),
            text: renderBriefText(brief, settings.lakehouseName || 'Lakehouse'),
          });
          if (delivery.email.sent) {
            brief.emailSent = true;
            const famSnap = await db.collection('familyAccess').where('ownerId', '==', ownerId).limit(10).get();
            let familySent = 0;
            for (const docSnap of famSnap.docs) {
              const fam = docSnap.data();
              const famEmail = normalizeEmail(fam?.memberEmail || '');
              if (!fam?.receiveBriefEmail || !famEmail || famEmail === verifiedEmail) continue;
              try {
                const famRes = await sendBriefEmail({
                  to: famEmail,
                  subject: sanitizeSubject(`${settings.lakehouseName || 'Lakehouse'} Brief (${brief.dateKey}): ${brief.headline}`),
                  html: renderBriefHtml(brief, settings.lakehouseName || 'Lakehouse'),
                  text: renderBriefText(brief, settings.lakehouseName || 'Lakehouse'),
                });
                if (famRes.sent) familySent += 1;
              } catch (famErr) {
                console.error('cron family brief email error:', famErr?.message || famErr);
              }
            }
            delivery.email.familySent = familySent;
          }
        }
      } catch (e) {
        console.error('cron email delivery error:', e);
        delivery.email = { sent: false, error: 'Email delivery failed.' };
      }
    }

    if (brief.ntfySent || brief.emailSent) {
      await db.collection('dailyBriefs').doc(brief.id).update({
        ntfySent: brief.ntfySent,
        emailSent: brief.emailSent,
        sentAt: new Date().toISOString(),
      });
    }

    return res.json({ brief, delivery });
  } catch (err) {
    console.error('cron/daily-brief error:', err);
    return res.status(500).json({ error: 'Scheduled brief failed.' });
  }
});

// Serve built Vite SPA with PWA-safe cache headers
const distDir = path.join(__dirname, 'dist');
app.get('/sw.js', (_req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Service-Worker-Allowed', '/');
  res.sendFile(path.join(distDir, 'sw.js'));
});
app.get('/site.webmanifest', (_req, res) => {
  res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(path.join(distDir, 'site.webmanifest'));
});
app.use('/assets', express.static(path.join(distDir, 'assets'), { immutable: true, maxAge: '1y' }));
app.use(
  express.static(distDir, {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      }
    },
  })
);
app.get('/{*splat}', (_req, res) => {
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.sendFile(path.join(distDir, 'index.html'));
});

const port = Number(process.env.PORT || 8080);
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.listen(port, host, () => {
  console.log(`HomePulse server listening at http://localhost:${port}`);
});
