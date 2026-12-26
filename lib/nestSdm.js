/**
 * Google Nest Smart Device Management (SDM) API helpers.
 * Supports Partner Connections OAuth, automatic camera discovery, CameraClipPreview events,
 * and WebRTC live-stream grabs for legacy/migrated cameras and scheduled daytime snow-check snapshots.
 */

export function isNestConfigured() {
  return Boolean(
    process.env.NEST_CLIENT_ID &&
    process.env.NEST_CLIENT_SECRET &&
    process.env.NEST_REFRESH_TOKEN &&
    process.env.NEST_PROJECT_ID
  );
}

export function isNestOAuthReady() {
  return Boolean(process.env.NEST_CLIENT_ID && process.env.NEST_CLIENT_SECRET);
}

export function buildPartnerConnectionsUrl({ projectId, clientId, redirectUri, state }) {
  const url = new URL(`https://nestservices.google.com/partnerconnections/${encodeURIComponent(projectId)}/auth`);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'https://www.googleapis.com/auth/sdm.service');
  if (state) {
    url.searchParams.set('state', state);
  }
  return url.toString();
}

async function readOAuthErrorCode(res) {
  try {
    const body = await res.json();
    const code = typeof body?.error === 'string' ? body.error.slice(0, 64) : '';
    return code ? ` (${code})` : '';
  } catch {
    return '';
  }
}

export async function exchangeNestAuthCode({ code, clientId, clientSecret, redirectUri }) {
  const params = new URLSearchParams({
    client_id: String(clientId || '').trim(),
    client_secret: String(clientSecret || '').trim(),
    code: String(code || '').trim(),
    grant_type: 'authorization_code',
    redirect_uri: String(redirectUri || '').trim(),
  });
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    const errCode = await readOAuthErrorCode(res);
    throw new Error(`Google OAuth token exchange failed with HTTP ${res.status}${errCode}`);
  }
  const data = await res.json();
  if (!data.access_token) {
    throw new Error('OAuth response did not include an access_token.');
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || '',
  };
}

export async function getNestAccessToken(refreshTokenOverride) {
  const clientId = String(process.env.NEST_CLIENT_ID || '').trim();
  const clientSecret = String(process.env.NEST_CLIENT_SECRET || '').trim();
  const refreshToken = String(refreshTokenOverride || process.env.NEST_REFRESH_TOKEN || '').trim();
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('Nest SDM credentials are not configured.');
  }
  const params = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    const errCode = await readOAuthErrorCode(res);
    throw new Error(`Google OAuth refresh failed with HTTP ${res.status}${errCode}`);
  }
  const data = await res.json();
  if (!data.access_token) {
    throw new Error('OAuth response did not include an access_token.');
  }
  return data.access_token;
}

export async function listNestDevices(projectId, accessToken) {
  const safeProjectId = String(projectId || '').trim();
  if (!safeProjectId || !/^[A-Za-z0-9._-]+$/.test(safeProjectId)) {
    throw new Error('Invalid Nest Device Access Project ID.');
  }
  const res = await fetch(
    `https://smartdevicemanagement.googleapis.com/v1/enterprises/${encodeURIComponent(safeProjectId)}/devices`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(12000),
    }
  );
  if (!res.ok) {
    throw new Error(`SDM devices.list failed with HTTP ${res.status}`);
  }
  const data = await res.json();
  const devices = Array.isArray(data.devices) ? data.devices : [];
  const cameras = [];
  for (const dev of devices) {
    const devType = String(dev.type || '');
    if (
      !devType.includes('CAMERA') &&
      !devType.includes('DOORBELL') &&
      !devType.includes('DISPLAY')
    ) {
      continue;
    }
    const traits = dev.traits || {};
    const customName = String(traits['sdm.devices.traits.Info']?.customName || '').trim();
    const roomName = String(dev.parentRelations?.[0]?.displayName || '').trim();
    const fallbackType = devType.includes('DOORBELL')
      ? 'Doorbell'
      : devType.includes('DISPLAY')
        ? 'Display Camera'
        : 'Nest Camera';
    const hasClipPreview = Boolean(traits['sdm.devices.traits.CameraClipPreview']);
    const hasLiveStream = Boolean(traits['sdm.devices.traits.CameraLiveStream']);
    const captureMode = hasClipPreview ? 'clip_preview' : hasLiveStream ? 'webrtc' : 'auto';
    const displayName = customName || (roomName ? `${roomName} ${fallbackType}` : fallbackType);

    cameras.push({
      sdmDeviceId: String(dev.name || '').slice(0, 200),
      name: displayName.slice(0, 80),
      location: (roomName || 'Lakehouse').slice(0, 80),
      captureMode,
    });
  }
  return cameras;
}

export function decodePubSubEvent(body) {
  const b64 = body?.message?.data;
  if (!b64 || typeof b64 !== 'string') return null;
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  } catch {
    return null;
  }

  const deviceName = parsed?.resourceUpdate?.name || '';
  const eventsMap = parsed?.resourceUpdate?.events || {};
  const timestamp = parsed?.timestamp || new Date().toISOString();
  const topSessionId = parsed?.eventThreadId || '';
  const messageId = String(body?.message?.messageId || '').slice(0, 128);

  const extracted = [];
  for (const [traitKey, payload] of Object.entries(eventsMap)) {
    const eventSessionId = String(payload?.eventSessionId || '').slice(0, 200);
    const eventThreadId = String(payload?.eventThreadId || topSessionId || '').slice(0, 200);
    const eventId = String(payload?.eventId || '').slice(0, 200);
    const zones = Array.isArray(payload?.zones)
      ? payload.zones.map((z) => String(z || '').trim()).filter(Boolean).slice(0, 6)
      : [];

    if (traitKey.includes('CameraClipPreview.ClipPreview')) {
      extracted.push({
        kind: 'clip_preview',
        deviceName,
        timestamp,
        previewUrl: payload?.previewUrl || null,
        eventId,
        eventSessionId,
        eventThreadId,
        zones,
        messageId,
      });
    } else if (traitKey.includes('CameraPerson.Person')) {
      extracted.push({
        kind: 'person',
        deviceName,
        timestamp,
        previewUrl: null,
        eventId,
        eventSessionId,
        eventThreadId,
        zones,
        messageId,
      });
    } else if (traitKey.includes('CameraMotion.Motion')) {
      extracted.push({
        kind: 'motion',
        deviceName,
        timestamp,
        previewUrl: null,
        eventId,
        eventSessionId,
        eventThreadId,
        zones,
        messageId,
      });
    } else if (traitKey.includes('CameraSound.Sound')) {
      extracted.push({
        kind: 'sound',
        deviceName,
        timestamp,
        previewUrl: null,
        eventId,
        eventSessionId,
        eventThreadId,
        zones,
        messageId,
      });
    } else if (traitKey.includes('DoorbellChime.Chime')) {
      extracted.push({
        kind: 'chime',
        deviceName,
        timestamp,
        previewUrl: null,
        eventId,
        eventSessionId,
        eventThreadId,
        zones,
        messageId,
      });
    }
  }
  return extracted;
}

const DEVICE_NAME_RE = /^enterprises\/[A-Za-z0-9._-]+\/devices\/[A-Za-z0-9._-]+$/;

function assertValidDeviceName(deviceName) {
  const safe = String(deviceName || '').trim();
  if (!DEVICE_NAME_RE.test(safe)) {
    throw new Error('Invalid Nest deviceName format.');
  }
  const parts = safe.split('/');
  if (parts.some((seg) => seg === '.' || seg === '..')) {
    throw new Error('Invalid Nest deviceName format.');
  }
  return safe;
}

function assertAllowedClipPreviewUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    throw new Error('Invalid previewUrl.');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('Invalid previewUrl.');
  }
  const host = parsed.hostname.toLowerCase();
  const allowed =
    host.endsWith('.googleapis.com') ||
    host.endsWith('.googleusercontent.com') ||
    host.endsWith('.nest.com');
  if (!allowed) {
    throw new Error('previewUrl host is not allowed.');
  }
  return parsed.toString();
}

export async function downloadClipPreview(previewUrl, accessToken) {
  const safeUrl = assertAllowedClipPreviewUrl(previewUrl);
  const res = await fetch(safeUrl, {
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    throw new Error(`ClipPreview download failed with HTTP ${res.status}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

export async function getNestDevice(deviceName, accessToken) {
  const safeDeviceName = assertValidDeviceName(deviceName);
  const res = await fetch(
    `https://smartdevicemanagement.googleapis.com/v1/${safeDeviceName}`,
    {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(12000),
    }
  );
  if (!res.ok) {
    throw new Error(`SDM devices.get failed with HTTP ${res.status}`);
  }
  const data = await res.json();
  const traits = data?.traits || {};
  const liveTrait = traits['sdm.devices.traits.CameraLiveStream'];
  const supportedProtocols = Array.isArray(liveTrait?.supportedProtocols)
    ? liveTrait.supportedProtocols.map((p) => String(p).toUpperCase())
    : [];
  const hasWebRtc = supportedProtocols.includes('WEB_RTC');
  const hasRtsp = supportedProtocols.includes('RTSP');
  return {
    supportedProtocols,
    hasWebRtc,
    hasRtsp,
    hasLiveStream: Boolean(liveTrait),
  };
}

export async function generateWebRtcStream(deviceName, offerSdp, accessToken) {
  const safeDeviceName = assertValidDeviceName(deviceName);
  const res = await fetch(
    `https://smartdevicemanagement.googleapis.com/v1/${safeDeviceName}:executeCommand`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        command: 'sdm.devices.commands.CameraLiveStream.GenerateWebRtcStream',
        params: { offerSdp },
      }),
      signal: AbortSignal.timeout(15000),
    }
  );
  if (!res.ok) {
    throw new Error(`SDM GenerateWebRtcStream failed with HTTP ${res.status}`);
  }
  return res.json();
}

export async function stopWebRtcStream(deviceName, mediaSessionId, accessToken) {
  const safeDeviceName = assertValidDeviceName(deviceName);
  const res = await fetch(
    `https://smartdevicemanagement.googleapis.com/v1/${safeDeviceName}:executeCommand`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        command: 'sdm.devices.commands.CameraLiveStream.StopWebRtcStream',
        params: { mediaSessionId },
      }),
      signal: AbortSignal.timeout(10000),
    }
  );
  if (!res.ok) {
    throw new Error(`SDM StopWebRtcStream failed with HTTP ${res.status}`);
  }
  return res.json();
}

export async function generateRtspStream(deviceName, accessToken) {
  const safeDeviceName = assertValidDeviceName(deviceName);
  const res = await fetch(
    `https://smartdevicemanagement.googleapis.com/v1/${safeDeviceName}:executeCommand`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        command: 'sdm.devices.commands.CameraLiveStream.GenerateRtspStream',
        params: {},
      }),
      signal: AbortSignal.timeout(15000),
    }
  );
  if (!res.ok) {
    throw new Error(`SDM GenerateRtspStream failed with HTTP ${res.status}`);
  }
  return res.json();
}

export async function stopRtspStream(deviceName, streamExtensionToken, accessToken) {
  const safeDeviceName = assertValidDeviceName(deviceName);
  const res = await fetch(
    `https://smartdevicemanagement.googleapis.com/v1/${safeDeviceName}:executeCommand`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        command: 'sdm.devices.commands.CameraLiveStream.StopRtspStream',
        params: { streamExtensionToken },
      }),
      signal: AbortSignal.timeout(10000),
    }
  );
  if (!res.ok) {
    throw new Error(`SDM StopRtspStream failed with HTTP ${res.status}`);
  }
  return res.json();
}

export async function extendWebRtcStream(deviceName, mediaSessionId, accessToken) {
  const safeDeviceName = assertValidDeviceName(deviceName);
  const res = await fetch(
    `https://smartdevicemanagement.googleapis.com/v1/${safeDeviceName}:executeCommand`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        command: 'sdm.devices.commands.CameraLiveStream.ExtendWebRtcStream',
        params: { mediaSessionId },
      }),
      signal: AbortSignal.timeout(10000),
    }
  );
  if (!res.ok) {
    throw new Error(`SDM ExtendWebRtcStream failed with HTTP ${res.status}`);
  }
  return res.json();
}

export async function generateEventImage(deviceName, eventId, accessToken) {
  const safeDeviceName = assertValidDeviceName(deviceName);
  const res = await fetch(
    `https://smartdevicemanagement.googleapis.com/v1/${safeDeviceName}:executeCommand`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        command: 'sdm.devices.commands.CameraEventImage.GenerateImage',
        params: { eventId: String(eventId || '').trim() },
      }),
      signal: AbortSignal.timeout(12000),
    }
  );
  if (!res.ok) {
    throw new Error(`SDM GenerateImage failed with HTTP ${res.status}`);
  }
  return res.json();
}

export async function downloadEventImage(imageUrl, imageToken) {
  const safeUrl = assertAllowedClipPreviewUrl(imageUrl);
  const res = await fetch(safeUrl, {
    headers: imageToken ? { Authorization: `Basic ${imageToken}` } : {},
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    throw new Error(`EventImage download failed with HTTP ${res.status}`);
  }
  return Buffer.from(await res.arrayBuffer());
}
