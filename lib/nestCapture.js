import fs from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import puppeteer from 'puppeteer-core';
import {
  generateRtspStream,
  generateWebRtcStream,
  getNestDevice,
  stopRtspStream,
  stopWebRtcStream,
} from './nestSdm.js';

const execFileAsync = promisify(execFile);

const ALLOWED_RTSP_HOST_SUFFIXES = ['.nest.com', '.googleapis.com', '.googleusercontent.com'];

function resolveBrowserExecutablePath() {
  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    return process.env.PUPPETEER_EXECUTABLE_PATH;
  }
  return fs.existsSync('/usr/bin/google-chrome-stable')
    ? '/usr/bin/google-chrome-stable'
    : '/usr/bin/chromium';
}

/**
 * Launches a shared headless Chrome instance configured for software H.264 WebRTC decoding in containers.
 */
export async function launchCaptureBrowser() {
  return puppeteer.launch({
    executablePath: resolveBrowserExecutablePath(),
    headless: true,
    protocolTimeout: 40000,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--disable-accelerated-video-decode',
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-ui-for-media-stream',
      '--force-webrtc-ip-handling-policy=default_public_and_private_interfaces',
      '--disable-features=WebRtcHideLocalIpsWithMdns',
    ],
  });
}

function assertAllowedRtspUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    throw new Error('Invalid RTSP stream URL.');
  }
  if (parsed.protocol !== 'rtsps:' && parsed.protocol !== 'rtsp:') {
    throw new Error('Unsupported RTSP protocol.');
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_RTSP_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    throw new Error('RTSP stream host is not allowed.');
  }
  return parsed.toString();
}

function preferIpv4TcpCandidates(answerSdp) {
  const raw = String(answerSdp || '');
  const hadTrailingNewline = /\r?\n$/.test(raw);
  const lines = raw.split(/\r?\n/);
  const counts = { udp4: 0, tcp4: 0, ssltcp4: 0, udp6: 0, tcp6: 0, ssltcp6: 0 };
  const ipv4TcpLines = [];

  for (const line of lines) {
    if (!/^a=candidate:/i.test(line)) continue;
    const tokens = line.replace(/^a=candidate:\s*/i, '').trim().split(/\s+/);
    const protoIdx = /^(udp|tcp|ssltcp)$/i.test(tokens[2] || '')
      ? 2
      : /^(udp|tcp|ssltcp)$/i.test(tokens[1] || '')
        ? 1
        : -1;
    if (protoIdx < 0) continue;
    const proto = tokens[protoIdx].toLowerCase();
    const ipToken = String(tokens[protoIdx + 2] || '');
    const isIpv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(ipToken);
    const isIpv6 = ipToken.includes(':');
    if (isIpv4) {
      counts[`${proto}4`] = (counts[`${proto}4`] || 0) + 1;
      if (proto === 'tcp' || proto === 'ssltcp') {
        ipv4TcpLines.push(line);
      }
    } else if (isIpv6) {
      counts[`${proto}6`] = (counts[`${proto}6`] || 0) + 1;
    }
  }

  const remSummary = `u4=${counts.udp4}/t4=${counts.tcp4}/s4=${counts.ssltcp4}/u6=${counts.udp6}/t6=${counts.tcp6}/s6=${counts.ssltcp6}`;
  if (ipv4TcpLines.length === 0) {
    return { answerSdp: raw, remSummary, filtered: false };
  }

  const keepSet = new Set(ipv4TcpLines);
  const filteredLines = lines.filter((line) => !/^a=candidate:/i.test(line) || keepSet.has(line));
  let out = filteredLines.join('\r\n');
  if (hadTrailingNewline && !out.endsWith('\r\n')) {
    out += '\r\n';
  }
  return { answerSdp: out, remSummary, filtered: true };
}

async function captureViaWebRtc({ deviceName, accessToken, timeoutMs, browser: sharedBrowser }) {
  const forceTcp = Boolean(process.env.K_SERVICE || process.env.NEST_FORCE_TCP === '1');
  let browser = sharedBrowser || null;
  const ownsBrowser = !sharedBrowser;
  let page = null;
  let mediaSessionId = '';

  try {
    if (!browser) {
      browser = await launchCaptureBrowser();
    }

    page = await browser.newPage();
    page.setDefaultTimeout(timeoutMs);

    const localPort = Number(process.env.PORT || 8080);
    const captureOriginUrl = `http://127.0.0.1:${localPort}/__capture`;
    try {
      await page.setRequestInterception(true);
      page.once('request', (req) => {
        if (req.url() === captureOriginUrl) {
          req.respond({
            status: 200,
            contentType: 'text/html; charset=utf-8',
            body: '<!doctype html><html><body></body></html>',
          }).catch(() => null);
        } else {
          req.continue().catch(() => null);
        }
      });
      await page.goto(captureOriginUrl, { waitUntil: 'domcontentloaded', timeout: 5000 });
      await page.setRequestInterception(false);
    } catch {
      await page.setRequestInterception(false).catch(() => null);
      await page.goto('about:blank');
    }

    // Keep Nest accessToken strictly inside Node.js; Chromium only handles SDP/video.
    await page.exposeFunction('__exchangeNestOffer', async (offerSdp) => {
      let streamRes;
      try {
        streamRes = await generateWebRtcStream(deviceName, String(offerSdp || ''), accessToken);
      } catch (err) {
        if (/HTTP 429/.test(String(err?.message || ''))) {
          await new Promise((r) => setTimeout(r, 3000));
          streamRes = await generateWebRtcStream(deviceName, String(offerSdp || ''), accessToken);
        } else {
          throw err;
        }
      }
      const results = streamRes?.results || {};
      if (!results.answerSdp) {
        throw new Error('Nest camera did not return a WebRTC answer SDP.');
      }
      mediaSessionId = String(results.mediaSessionId || '');
      const rawAnswer = String(results.answerSdp);
      const inspected = preferIpv4TcpCandidates(rawAnswer);
      return { answerSdp: rawAnswer, remSummary: inspected.remSummary };
    });

    let evalTimer = null;
    const evalPromise = page.evaluate(async (maxWaitMs) => {
      const waitForIce = (pc, waitMs = 3000) => {
        if (pc.iceGatheringState === 'complete') return Promise.resolve();
        return new Promise((resolve) => {
          const timer = setTimeout(() => {
            pc.removeEventListener('icegatheringstatechange', onChange);
            resolve();
          }, waitMs);
          const onChange = () => {
            if (pc.iceGatheringState === 'complete') {
              clearTimeout(timer);
              pc.removeEventListener('icegatheringstatechange', onChange);
              resolve();
            }
          };
          pc.addEventListener('icegatheringstatechange', onChange);
        });
      };

      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

      const pc = new RTCPeerConnection({
        iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
      });

      const candCounts = { host: 0, srflx: 0, relay: 0, other: 0, tcp: 0 };
      pc.onicecandidate = (event) => {
        const candStr = event?.candidate?.candidate || '';
        if (!candStr) return;
        const typeMatch = candStr.match(/\btyp\s+(host|srflx|relay)\b/i);
        const typeKey = typeMatch ? typeMatch[1].toLowerCase() : 'other';
        candCounts[typeKey] = (candCounts[typeKey] || 0) + 1;
        if (/\btcp\b/i.test(candStr)) {
          candCounts.tcp += 1;
        }
      };

      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.autoplay = true;
      document.body.appendChild(video);

      try {
        // Nest SDM requires audio recvonly, video recvonly, and dataSendChannel in this exact order.
        pc.addTransceiver('audio', { direction: 'recvonly' });
        pc.addTransceiver('video', { direction: 'recvonly' });
        pc.createDataChannel('dataSendChannel');

        const videoStreamPromise = new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error('Timed out waiting for Nest WebRTC video track.')),
            Math.max(8000, maxWaitMs - 5000)
          );
          pc.ontrack = (event) => {
            if (event.track?.kind === 'video') {
              clearTimeout(timer);
              const stream = event.streams?.[0] || new MediaStream([event.track]);
              resolve(stream);
            }
          };
        });

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await waitForIce(pc, 3000);

        const offerSdp = pc.localDescription?.sdp || offer.sdp;
        const { answerSdp, remSummary = 'unknown' } = await window.__exchangeNestOffer(offerSdp);
        await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });

        const stream = await videoStreamPromise;
        video.srcObject = stream;
        video.play().catch(() => null);

        const deadline = Date.now() + Math.max(8000, maxWaitMs - 6000);
        while (Date.now() < deadline && (video.videoWidth <= 0 || video.videoHeight <= 0)) {
          await sleep(150);
        }
        if (video.videoWidth <= 0 || video.videoHeight <= 0) {
          let videoBytesReceived = 0;
          let videoPacketsReceived = 0;
          let videoFramesDecoded = 0;
          let videoCodecMime = 'none';
          let pairCount = 0;
          let maxReqSent = 0;
          let maxRespRecv = 0;
          let succeededPairs = 0;
          try {
            const stats = await pc.getStats();
            const codecs = new Map();
            stats.forEach((report) => {
              if (report.type === 'codec' && report.id) {
                codecs.set(report.id, report.mimeType || 'unknown');
              }
            });
            stats.forEach((report) => {
              if (report.type === 'candidate-pair') {
                pairCount += 1;
                maxReqSent = Math.max(maxReqSent, Number(report.requestsSent || 0));
                maxRespRecv = Math.max(maxRespRecv, Number(report.responsesReceived || 0));
                if (report.state === 'succeeded') succeededPairs += 1;
              }
              if (report.type === 'inbound-rtp' && (report.kind === 'video' || report.mediaType === 'video')) {
                videoBytesReceived = Number(report.bytesReceived || 0);
                videoPacketsReceived = Number(report.packetsReceived || 0);
                videoFramesDecoded = Number(report.framesDecoded || 0);
                if (report.codecId && codecs.has(report.codecId)) {
                  videoCodecMime = codecs.get(report.codecId);
                }
              }
            });
          } catch {
            // ignore stats errors
          }
          let receiverH264Supported = 'unknown';
          try {
            const caps = RTCRtpReceiver.getCapabilities?.('video');
            receiverH264Supported = Boolean(
              caps?.codecs?.some((c) => /h264/i.test(String(c?.mimeType || '')))
            );
          } catch {
            // ignore capability errors
          }
          const counts = `h${candCounts.host}/s${candCounts.srflx}/r${candCounts.relay}`;
          const pairs = `${pairCount}(ok${succeededPairs},tx${maxReqSent},rx${maxRespRecv})`;
          const diag = [
            `ice=${pc.iceConnectionState}`,
            `conn=${pc.connectionState}`,
            `gather=${pc.iceGatheringState}`,
            `cands=${counts}`,
            `tcp=${candCounts.tcp}`,
            `rem=${remSummary}`,
            `pairs=${pairs}`,
            `bytes=${videoBytesReceived}`,
            `pkts=${videoPacketsReceived}`,
            `frames=${videoFramesDecoded}`,
            `codec=${videoCodecMime}`,
            `avail=${receiverH264Supported}`,
          ].join(' ');
          throw new Error(`Nest camera stream produced no video dimensions (${diag}).`);
        }

        const sampleCanvas = document.createElement('canvas');
        sampleCanvas.width = 16;
        sampleCanvas.height = 9;
        const sampleCtx = sampleCanvas.getContext('2d');

        const maxWidth = 640;
        const ratio = video.videoWidth > maxWidth ? maxWidth / video.videoWidth : 1;
        const outCanvas = document.createElement('canvas');
        outCanvas.width = Math.max(1, Math.round(video.videoWidth * ratio));
        outCanvas.height = Math.max(1, Math.round(video.videoHeight * ratio));
        const outCtx = outCanvas.getContext('2d');

        let bestDataUrl = '';
        for (let attempt = 0; attempt < 3; attempt += 1) {
          await sleep(350);
          outCtx.drawImage(video, 0, 0, outCanvas.width, outCanvas.height);
          bestDataUrl = outCanvas.toDataURL('image/jpeg', 0.76);

          sampleCtx.drawImage(video, 0, 0, 16, 9);
          const pixels = sampleCtx.getImageData(0, 0, 16, 9).data;
          let sum = 0;
          const count = pixels.length / 4;
          for (let i = 0; i < pixels.length; i += 4) {
            sum += (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3;
          }
          const avgBrightness = count > 0 ? sum / count : 0;
          // Avoid an initial all-black decoder frame; accept dark frames on final attempt (nighttime).
          if (avgBrightness > 3) {
            break;
          }
        }
        return bestDataUrl;
      } finally {
        try {
          video.pause();
          video.srcObject = null;
          video.remove();
        } catch {
          // ignore cleanup errors
        }
        try {
          pc.close();
        } catch {
          // ignore cleanup errors
        }
      }
    }, timeoutMs);

    const dataUrl = await Promise.race([
      evalPromise,
      new Promise((_, reject) => {
        evalTimer = setTimeout(
          () => reject(new Error('WebRTC capture timed out.')),
          timeoutMs + 3000
        );
      }),
    ]).finally(() => {
      if (evalTimer) clearTimeout(evalTimer);
    });

    if (!dataUrl || !dataUrl.startsWith('data:image/jpeg;base64,')) {
      throw new Error('Failed to encode captured camera frame.');
    }
    return { dataUrl, protocol: 'webrtc' };
  } finally {
    if (page) {
      await page.close().catch(() => null);
    }
    if (ownsBrowser && browser) {
      await browser.close().catch(() => null);
    }
    if (mediaSessionId) {
      await stopWebRtcStream(deviceName, mediaSessionId, accessToken).catch(() => null);
    }
  }
}

async function captureViaRtsp({ deviceName, accessToken }) {
  let streamExtensionToken = '';
  try {
    const streamRes = await generateRtspStream(deviceName, accessToken);
    const results = streamRes?.results || {};
    const rtspUrlRaw = results?.streamUrls?.rtspUrl || '';
    streamExtensionToken = String(results?.streamExtensionToken || '');
    const safeRtspUrl = assertAllowedRtspUrl(rtspUrlRaw);

    const { stdout } = await execFileAsync(
      'ffmpeg',
      [
        '-rtsp_transport', 'tcp',
        '-i', safeRtspUrl,
        '-frames:v', '1',
        '-vf', 'scale=640:-2',
        '-f', 'image2',
        '-vcodec', 'mjpeg',
        '-q:v', '5',
        'pipe:1',
      ],
      {
        encoding: 'buffer',
        maxBuffer: 2 * 1024 * 1024,
        timeout: 20000,
      }
    );

    if (!Buffer.isBuffer(stdout) || stdout.length < 128) {
      throw new Error('FFmpeg returned an empty RTSP frame.');
    }
    return {
      dataUrl: `data:image/jpeg;base64,${stdout.toString('base64')}`,
      protocol: 'rtsp',
    };
  } finally {
    if (streamExtensionToken) {
      await stopRtspStream(deviceName, streamExtensionToken, accessToken).catch(() => null);
    }
  }
}

/**
 * Captures a single 640px JPEG snapshot from a Nest camera server-side.
 * Prefers WebRTC (via headless Chrome) and falls back to RTSP (via FFmpeg) for legacy cameras.
 */
export async function captureNestFrameServerSide({ deviceName, accessToken, timeoutMs = 25000, browser }) {
  const deviceInfo = await getNestDevice(deviceName, accessToken);
  if (deviceInfo.hasWebRtc) {
    return await captureViaWebRtc({ deviceName, accessToken, timeoutMs, browser });
  }
  if (deviceInfo.hasRtsp) {
    return await captureViaRtsp({ deviceName, accessToken });
  }
  throw new Error('Camera does not expose a supported live stream protocol.');
}

/**
 * Extracts a single 640px-wide JPEG data URL from an MP4 buffer via ffmpeg stdin/stdout pipes.
 */
export function extractFrameFromMp4Buffer(mp4Buffer, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    if (!Buffer.isBuffer(mp4Buffer) || mp4Buffer.length < 64) {
      reject(new Error('MP4 buffer is empty or invalid.'));
      return;
    }

    const maxBytes = 2 * 1024 * 1024;
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const proc = spawn('ffmpeg', [
      '-hide_banner',
      '-loglevel', 'error',
      '-i', 'pipe:0',
      '-vf', 'scale=640:-2',
      '-frames:v', '1',
      '-f', 'image2',
      '-vcodec', 'mjpeg',
      '-q:v', '5',
      'pipe:1',
    ]);

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      proc.kill('SIGKILL');
      reject(new Error('FFmpeg frame extraction timed out.'));
    }, timeoutMs);

    const finish = (err, dataUrl) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(dataUrl);
    };

    proc.stdout.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        proc.kill('SIGKILL');
        finish(new Error('Extracted JPEG exceeded 2MB cap.'));
        return;
      }
      chunks.push(chunk);
    });

    proc.on('error', (err) => finish(err));
    proc.on('close', (code) => {
      if (code !== 0) {
        finish(new Error(`FFmpeg exited with code ${code}.`));
        return;
      }
      const out = Buffer.concat(chunks);
      if (out.length < 128) {
        finish(new Error('FFmpeg returned an empty JPEG frame.'));
        return;
      }
      finish(null, `data:image/jpeg;base64,${out.toString('base64')}`);
    });

    proc.stdin.on('error', () => {
      // Ignore EPIPE when ffmpeg stops reading after grabbing the first frame.
    });
    proc.stdin.end(mp4Buffer);
  });
}
