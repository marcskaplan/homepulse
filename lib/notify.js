import dns from 'node:dns/promises';
import https from 'node:https';
import net from 'node:net';
import nodemailer from 'nodemailer';

const BLOCKED_IPV4_RANGES = new net.BlockList();
// IPv4 private, loopback, link-local, CGNAT, multicast, docs, benchmarking, and reserved ranges
BLOCKED_IPV4_RANGES.addSubnet('0.0.0.0', 8, 'ipv4');
BLOCKED_IPV4_RANGES.addSubnet('10.0.0.0', 8, 'ipv4');
BLOCKED_IPV4_RANGES.addSubnet('100.64.0.0', 10, 'ipv4');
BLOCKED_IPV4_RANGES.addSubnet('127.0.0.0', 8, 'ipv4');
BLOCKED_IPV4_RANGES.addSubnet('169.254.0.0', 16, 'ipv4');
BLOCKED_IPV4_RANGES.addSubnet('172.16.0.0', 12, 'ipv4');
BLOCKED_IPV4_RANGES.addSubnet('192.0.0.0', 24, 'ipv4');
BLOCKED_IPV4_RANGES.addSubnet('192.0.2.0', 24, 'ipv4');
BLOCKED_IPV4_RANGES.addSubnet('192.168.0.0', 16, 'ipv4');
BLOCKED_IPV4_RANGES.addSubnet('198.18.0.0', 15, 'ipv4');
BLOCKED_IPV4_RANGES.addSubnet('198.51.100.0', 24, 'ipv4');
BLOCKED_IPV4_RANGES.addSubnet('203.0.113.0', 24, 'ipv4');
BLOCKED_IPV4_RANGES.addSubnet('224.0.0.0', 4, 'ipv4');
BLOCKED_IPV4_RANGES.addSubnet('240.0.0.0', 4, 'ipv4');

const BLOCKED_IPV6_RANGES = new net.BlockList();
// Separate BlockList prevents ::ffff:0:0/96 from matching native public IPv4 addresses in Node's BlockList
// IPv6 unspecified, loopback, IPv4-compatible, IPv4-mapped (all forms), transition, ULA, link-local, site-local, multicast, discard, docs
BLOCKED_IPV6_RANGES.addSubnet('::', 96, 'ipv6');
BLOCKED_IPV6_RANGES.addSubnet('::ffff:0:0', 96, 'ipv6');
BLOCKED_IPV6_RANGES.addSubnet('64:ff9b::', 96, 'ipv6');
BLOCKED_IPV6_RANGES.addSubnet('64:ff9b:1::', 48, 'ipv6');
BLOCKED_IPV6_RANGES.addSubnet('100::', 64, 'ipv6');
BLOCKED_IPV6_RANGES.addSubnet('2001::', 32, 'ipv6');
BLOCKED_IPV6_RANGES.addSubnet('2001:db8::', 32, 'ipv6');
BLOCKED_IPV6_RANGES.addSubnet('2002::', 16, 'ipv6');
BLOCKED_IPV6_RANGES.addSubnet('fc00::', 7, 'ipv6');
BLOCKED_IPV6_RANGES.addSubnet('fe80::', 10, 'ipv6');
BLOCKED_IPV6_RANGES.addSubnet('fec0::', 10, 'ipv6');
BLOCKED_IPV6_RANGES.addSubnet('ff00::', 8, 'ipv6');

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = 400;
  }
}

function stripBracketsAndZone(raw) {
  let s = String(raw || '').trim().toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) {
    s = s.slice(1, -1);
  }
  const pct = s.indexOf('%');
  if (pct >= 0) {
    s = s.slice(0, pct);
  }
  return s;
}

export function isBlockedIp(ipRaw) {
  const ip = stripBracketsAndZone(ipRaw);
  const family = net.isIP(ip);
  if (family === 4) {
    return BLOCKED_IPV4_RANGES.check(ip, 'ipv4');
  }
  if (family === 6) {
    return BLOCKED_IPV6_RANGES.check(ip, 'ipv6');
  }
  return true; // Fail closed on invalid IP
}

function isPrivateOrBlockedHost(hostname) {
  const bareHost = stripBracketsAndZone(hostname);
  if (!bareHost) return true;
  if (
    bareHost === 'localhost' ||
    bareHost === '0.0.0.0' ||
    bareHost.endsWith('.localhost') ||
    bareHost.endsWith('.local') ||
    bareHost.endsWith('.internal') ||
    bareHost.endsWith('.arpa')
  ) {
    return true;
  }
  // Reject raw IPv4/IPv6 literals outright (aligns with firestore.rules domain-only rule)
  if (net.isIP(bareHost) !== 0) {
    return true;
  }
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(bareHost)) {
    return true;
  }
  if (/\.\d+$/.test(bareHost)) {
    return true;
  }
  return false;
}

export function validateNtfyServerUrl(rawServer) {
  const candidate = String(rawServer || 'https://ntfy.sh').trim().replace(/\/+$/, '');
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new ValidationError('ntfy server must be a valid HTTPS URL (for example https://ntfy.sh).');
  }
  if (parsed.protocol !== 'https:') {
    throw new ValidationError('ntfy server must use https://.');
  }
  if (parsed.username || parsed.password) {
    throw new ValidationError('ntfy server URL must not contain credentials.');
  }
  if (parsed.pathname && parsed.pathname !== '/') {
    throw new ValidationError('ntfy server must be a base HTTPS origin URL without a path.');
  }
  if (parsed.search || parsed.hash) {
    throw new ValidationError('ntfy server must not include query parameters or fragments.');
  }
  if (parsed.port) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new ValidationError('ntfy server port is invalid.');
    }
  }
  if (isPrivateOrBlockedHost(parsed.hostname)) {
    throw new ValidationError('ntfy server host is not allowed.');
  }
  return parsed.origin;
}

async function assertSafeNtfyDestination(rawServer) {
  const origin = validateNtfyServerUrl(rawServer);
  const parsed = new URL(origin);
  const hostname = stripBracketsAndZone(parsed.hostname);
  const port = parsed.port ? Number(parsed.port) : 443;
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  if (!Array.isArray(records) || records.length === 0) {
    throw new ValidationError('ntfy server hostname could not be resolved.');
  }
  for (const rec of records) {
    if (isBlockedIp(rec.address)) {
      throw new ValidationError('ntfy server resolves to a blocked or private network address.');
    }
  }
  const chosen = records.find((r) => r.family === 4) || records[0];
  return {
    origin,
    hostname,
    port,
    pinnedAddress: chosen.address,
    pinnedFamily: chosen.family,
  };
}

export function validateNtfyTopic(rawTopic) {
  const topic = String(rawTopic || '').trim();
  if (!/^[A-Za-z0-9_-]{3,80}$/.test(topic)) {
    throw new ValidationError('ntfy topic must be 3-80 characters using letters, numbers, hyphens, or underscores.');
  }
  return topic;
}

function pinnedHttpsRequest({ hostname, port, path, method, headers, body, pinnedAddress, pinnedFamily, timeoutMs = 12000 }) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname,
        port,
        path,
        method,
        headers,
        servername: hostname,
        rejectUnauthorized: true,
        autoSelectFamily: false,
        family: pinnedFamily,
        timeout: timeoutMs,
        lookup: (_h, opts, cb) =>
          opts && opts.all
            ? cb(null, [{ address: pinnedAddress, family: pinnedFamily }])
            : cb(null, pinnedAddress, pinnedFamily),
      },
      (res) => {
        // Drain response body without buffering or exposing remote text
        res.resume();
        res.on('end', () => {
          resolve({ statusCode: res.statusCode || 0 });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('ntfy request timed out.'));
    });
    req.on('error', (err) => {
      reject(err);
    });

    if (body) {
      req.write(body);
    }
    req.end();
  });
}

function sanitizeHeaderValue(value, maxLen = 120) {
  return String(value ?? '')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/[^\x20-\x7e]/g, '')
    .trim()
    .slice(0, maxLen);
}

function sanitizeClickUrl(rawClickUrl) {
  if (!rawClickUrl) return null;
  try {
    const cleaned = String(rawClickUrl)
      .replace(/[\x00-\x1f\x7f]/g, '')
      .trim();
    const parsedClick = new URL(cleaned);
    if (parsedClick.protocol !== 'https:' || parsedClick.username || parsedClick.password) {
      return null;
    }
    if (isPrivateOrBlockedHost(parsedClick.hostname)) {
      return null;
    }
    const serialized = parsedClick.toString().slice(0, 500);
    if (/[^\x20-\x7e]/.test(serialized)) {
      return null;
    }
    return serialized;
  } catch {
    return null;
  }
}

const NTFY_PRIORITY_MAP = {
  min: 1,
  low: 2,
  default: 3,
  high: 4,
  urgent: 5,
};

export async function sendNtfyNotification({
  server = 'https://ntfy.sh',
  topic,
  title,
  message,
  priority = 'default',
  tags = ['snowflake', 'house'],
  clickUrl,
  imageBuffer,
  filename = 'snow-snapshot.jpg',
}) {
  const dest = await assertSafeNtfyDestination(server);
  const safeTopic = validateNtfyTopic(topic);
  const safePriority = ['min', 'low', 'default', 'high', 'urgent'].includes(priority) ? priority : 'default';
  const safeTagsList = (Array.isArray(tags) ? tags : ['house'])
    .map((t) => String(t).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32))
    .filter(Boolean)
    .slice(0, 8);
  if (safeTagsList.length === 0) safeTagsList.push('house');
  const safeClick = sanitizeClickUrl(clickUrl);
  const hostHeader = dest.port === 443 ? dest.hostname : `${dest.hostname}:${dest.port}`;

  let reqPath;
  let method;
  let headers;
  let bodyBuf;

  if (imageBuffer && Buffer.isBuffer(imageBuffer) && imageBuffer.length > 0) {
    // Binary upload uses PUT /<topic> with strict ASCII-safe HTTP headers
    reqPath = `/${encodeURIComponent(safeTopic)}`;
    method = 'PUT';
    headers = {
      Host: hostHeader,
      Title: sanitizeHeaderValue(title || 'Lakehouse Daily Brief', 120) || 'Lakehouse Daily Brief',
      Priority: safePriority,
      Tags: safeTagsList.join(',').slice(0, 120),
      Filename: String(filename).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'snapshot.jpg',
      Message: sanitizeHeaderValue(message || '', 900),
      'Content-Length': String(imageBuffer.length),
    };
    if (safeClick) headers.Click = safeClick;
    bodyBuf = imageBuffer;
  } else {
    // Text alerts use ntfy's native UTF-8 JSON publish endpoint so non-ASCII titles/emojis never crash HTTP headers
    const payload = {
      topic: safeTopic,
      title: String(title || 'Lakehouse Daily Brief').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 120),
      message: String(message || '').slice(0, 3500),
      priority: NTFY_PRIORITY_MAP[safePriority],
      tags: safeTagsList,
    };
    if (safeClick) payload.click = safeClick;
    bodyBuf = Buffer.from(JSON.stringify(payload), 'utf8');
    reqPath = '/';
    method = 'POST';
    headers = {
      Host: hostHeader,
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(bodyBuf.length),
    };
  }

  const { statusCode } = await pinnedHttpsRequest({
    hostname: dest.hostname,
    port: dest.port,
    path: reqPath,
    method,
    headers,
    body: bodyBuf,
    pinnedAddress: dest.pinnedAddress,
    pinnedFamily: dest.pinnedFamily,
  });

  if (statusCode >= 300 && statusCode < 400) {
    throw new Error('ntfy redirects are not allowed.');
  }
  if (statusCode < 200 || statusCode >= 300) {
    throw new Error(`ntfy returned HTTP ${statusCode}.`);
  }

  return { sent: true, provider: 'ntfy', endpoint: dest.origin, topic: safeTopic };
}

export function isEmailConfigured() {
  const hasResend = Boolean(process.env.RESEND_API_KEY && process.env.RESEND_API_KEY.trim());
  const hasSmtp = Boolean(
    process.env.SMTP_HOST?.trim() &&
      process.env.SMTP_USER?.trim() &&
      process.env.SMTP_PASS?.replace(/\s+/g, '')
  );
  return hasResend || hasSmtp;
}

export async function sendBriefEmail({ to, subject, html, text }) {
  const recipient = String(to || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    throw new ValidationError('Recipient email address is invalid.');
  }
  const safeSubject = String(subject ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 180);

  const from = process.env.EMAIL_FROM || 'HomePulse <onboarding@resend.dev>';

  if (process.env.RESEND_API_KEY && process.env.RESEND_API_KEY.trim()) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY.trim()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from, to: [recipient], subject: safeSubject, html, text }),
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) {
      console.error(`Resend API error status=${res.status}`);
      throw new Error(`Email provider rejected request (HTTP ${res.status}).`);
    }
    return { sent: true, provider: 'resend', message: `Email sent to ${recipient}.` };
  }

  const smtpHost = process.env.SMTP_HOST?.trim();
  const smtpUser = process.env.SMTP_USER?.trim();
  const smtpPass = process.env.SMTP_PASS ? String(process.env.SMTP_PASS).replace(/\s+/g, '') : '';
  if (smtpHost && smtpUser && smtpPass) {
    const port = Number(process.env.SMTP_PORT || 587);
    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port,
      secure: port === 465,
      family: 4,
      auth: {
        user: smtpUser,
        pass: smtpPass,
      },
    });
    await transporter.sendMail({ from, to: recipient, subject: safeSubject, html, text });
    return { sent: true, provider: 'smtp', message: `Email sent to ${recipient}.` };
  }

  return {
    sent: false,
    provider: 'unconfigured',
    message:
      'Email provider is not yet configured on the server. Add RESEND_API_KEY or SMTP_HOST/SMTP_USER/SMTP_PASS env vars to enable outbound emails.',
  };
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderBriefText(brief, lakehouseName = 'Lakehouse') {
  const lines = [
    `${lakehouseName} Daily Brief — ${brief.dateKey}`,
    brief.headline,
    '',
    `Snowfall: ~${Number(brief.snowNewInches || 0).toFixed(1)}" fresh | ${Number(brief.snowTotalInches || 0).toFixed(1)}" total (Station: ${Number(brief.snowWeatherCrossCheckInches || 0).toFixed(1)}")`,
    `Activity: ${brief.countPeople || 0} people · ${brief.countVehicles || 0} vehicles · ${brief.countAnimals || 0} animals`,
    '',
    brief.overviewNarrative || '',
  ];
  if (Array.isArray(brief.deduplicatedVisits) && brief.deduplicatedVisits.length > 0) {
    lines.push('', 'Cross-Camera Visits:');
    for (const v of brief.deduplicatedVisits) {
      const cams = Array.isArray(v.cameras) ? v.cameras.join(' -> ') : '';
      lines.push(`- [${v.timeRange}] ${cams ? `(${cams}) ` : ''}${v.summary}`);
    }
  }
  return lines.join('\n');
}

export function renderBriefHtml(brief, lakehouseName = 'Lakehouse') {
  const animals = Array.isArray(brief.animalBreakdown) && brief.animalBreakdown.length > 0
    ? brief.animalBreakdown.map((a) => `${escapeHtml(a.count)} ${escapeHtml(a.species)}`).join(', ')
    : 'None';

  const visitsHtml = Array.isArray(brief.deduplicatedVisits) && brief.deduplicatedVisits.length > 0
    ? brief.deduplicatedVisits
        .map((v) => {
          const cams = Array.isArray(v.cameras) ? v.cameras.map(escapeHtml).join(' &rarr; ') : '';
          return `<tr>
            <td style="padding:10px 12px;border-bottom:1px solid #e4ebe9;font-size:13px;color:#4a615c;white-space:nowrap;">${escapeHtml(v.timeRange)}</td>
            <td style="padding:10px 12px;border-bottom:1px solid #e4ebe9;font-size:13px;color:#152925;"><strong>${cams}</strong><br/>${escapeHtml(v.summary)}</td>
          </tr>`;
        })
        .join('')
    : `<tr><td style="padding:12px;color:#5a706b;font-size:13px;">No visits logged.</td></tr>`;

  return `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f4f7f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#152925;">
    <div style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #dde6e3;border-radius:16px;overflow:hidden;">
      <div style="background:#1b3a34;color:#ffffff;padding:24px 28px;">
        <div style="font-size:12px;letter-spacing:0.08em;text-transform:uppercase;opacity:0.8;">HomePulse &middot; ${escapeHtml(lakehouseName)} &middot; ${escapeHtml(brief.dateKey)}</div>
        <h1 style="margin:8px 0 0;font-size:22px;font-weight:600;">${escapeHtml(brief.headline)}</h1>
      </div>
      <div style="padding:24px 28px;">
        <div style="display:flex;gap:12px;background:#f4f7f6;border-radius:12px;padding:16px;margin-bottom:20px;">
          <div style="flex:1;">
            <div style="font-size:11px;text-transform:uppercase;color:#5a706b;">Fresh Snow (24h)</div>
            <div style="font-size:26px;font-weight:700;color:#1b3a34;">${Number(brief.snowNewInches || 0).toFixed(1)}&quot;</div>
          </div>
          <div style="flex:1;">
            <div style="font-size:11px;text-transform:uppercase;color:#5a706b;">Total Depth</div>
            <div style="font-size:26px;font-weight:700;color:#1b3a34;">${Number(brief.snowTotalInches || 0).toFixed(1)}&quot;</div>
          </div>
          <div style="flex:1;">
            <div style="font-size:11px;text-transform:uppercase;color:#5a706b;">Station Check</div>
            <div style="font-size:26px;font-weight:700;color:#c97a38;">${Number(brief.snowWeatherCrossCheckInches || 0).toFixed(1)}&quot;</div>
          </div>
        </div>
        <p style="margin:0 0 12px;font-size:14px;line-height:1.6;">${escapeHtml(brief.overviewNarrative)}</p>
        <p style="margin:0 0 20px;font-size:13px;color:#4a615c;">
          <strong>Deduplicated Counts:</strong>
          ${escapeHtml(brief.countPeople || 0)} people &middot;
          ${escapeHtml(brief.countVehicles || 0)} vehicles &middot;
          ${escapeHtml(brief.countAnimals || 0)} animals (${animals})
        </p>
        <h2 style="font-size:14px;text-transform:uppercase;letter-spacing:0.05em;color:#4a615c;margin:0 0 8px;">Unified Visit Timeline</h2>
        <table style="width:100%;border-collapse:collapse;background:#fbfcfc;border:1px solid #e4ebe9;border-radius:10px;overflow:hidden;">
          ${visitsHtml}
        </table>
        <div style="margin-top:20px;padding-top:12px;border-top:1px solid #e4ebe9;font-size:11px;color:#6c817c;">
          Sent by HomePulse &middot; <a href="https://homepulse.cloud.run" style="color:#1b3a34;text-decoration:none;">homepulse.cloud.run</a>
        </div>
      </div>
    </div>
  </body>
</html>`;
}

export function renderFamilyInviteEmail({
  lakehouseName = 'Lakehouse',
  inviterEmail = '',
  memberLabel = '',
  receiveBriefEmail = false,
  appUrl = 'https://homepulse.cloud.run',
}) {
  const safeName = String(lakehouseName || 'Lakehouse').trim().slice(0, 80);
  const safeInviter = String(inviterEmail || '').trim().slice(0, 160);
  const safeLabel = String(memberLabel || '').trim().slice(0, 60);
  const safeUrl = sanitizeClickUrl(appUrl) || 'https://homepulse.cloud.run';

  const greeting = safeLabel ? `Hi ${safeLabel},` : 'Hi there,';
  const inviterLine = safeInviter
    ? `${safeInviter} invited you to view ${safeName} on HomePulse.`
    : `You have been invited to view ${safeName} on HomePulse.`;
  const briefLine = receiveBriefEmail
    ? 'Daily brief emails are turned on for your address — you will receive summary updates whenever a brief is sent.'
    : 'Daily brief emails are currently turned off for your address, though you can check the app anytime.';

  const subject = `You're invited to HomePulse — ${safeName}`.slice(0, 180);

  const text = [
    greeting,
    '',
    inviterLine,
    '',
    'With read-only access, you can check:',
    '- Live Nest camera feeds and snapshots',
    '- Hourly snowfall charts, depth estimates, and daily briefs',
    '- 7-day weather forecasts, NWS alerts, and animated radar',
    '- Live route traffic and highway webcams to the lakehouse',
    '',
    briefLine,
    '',
    `Open HomePulse and sign in with this Google email: ${safeUrl}`,
    '',
    '— HomePulse',
  ].join('\n');

  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f2f4f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
    <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;box-shadow:0 8px 24px -10px rgba(15,23,42,0.12);">
      <div style="background:linear-gradient(135deg,#0f172a 0%,#16243a 58%,#0e3a52 100%);color:#f8fafc;padding:28px 30px;">
        <div style="font-size:11px;font-weight:600;letter-spacing:0.12em;text-transform:uppercase;color:#7dd3fc;">HomePulse Invitation</div>
        <h1 style="margin:8px 0 0;font-size:22px;font-weight:600;letter-spacing:-0.02em;color:#ffffff;">${escapeHtml(safeName)}</h1>
      </div>
      <div style="padding:26px 30px;">
        <p style="margin:0 0 12px;font-size:15px;line-height:1.5;color:#0f172a;">${escapeHtml(greeting)}</p>
        <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#334155;">${escapeHtml(inviterLine)}</p>
        <div style="background:#f7f9fc;border:1px solid #e2e8f0;border-radius:12px;padding:16px 18px;margin-bottom:20px;">
          <div style="font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.08em;color:#64748b;margin-bottom:8px;">What you can view (read-only)</div>
          <ul style="margin:0;padding-left:18px;font-size:13px;line-height:1.75;color:#334155;">
            <li>Live camera feeds and recent snapshots</li>
            <li>Snowfall gauges, hourly charts, and daily briefs</li>
            <li>7-day forecast, NWS alerts, and animated radar</li>
            <li>Live route traffic and highway webcams along the drive</li>
          </ul>
        </div>
        <p style="margin:0 0 22px;font-size:13px;line-height:1.55;color:#475569;">${escapeHtml(briefLine)}</p>
        <div style="margin:0 0 22px;">
          <a href="${escapeHtml(safeUrl)}" style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:12px 22px;border-radius:10px;">Open HomePulse</a>
        </div>
        <p style="margin:0;font-size:12px;line-height:1.5;color:#64748b;">Sign in with this exact Google email address to automatically open ${escapeHtml(safeName)}.</p>
        <div style="margin-top:22px;padding-top:14px;border-top:1px solid #e2e8f0;font-size:11px;color:#64748b;">
          Sent by HomePulse &middot; <a href="${escapeHtml(safeUrl)}" style="color:#0284c7;text-decoration:none;">${escapeHtml(safeUrl.replace(/^https?:\/\//, ''))}</a>
        </div>
      </div>
    </div>
  </body>
</html>`;

  return { subject, text, html };
}

