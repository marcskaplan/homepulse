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

async function captureViaWebRtc({ deviceName, accessToken, timeoutMs }) {
  const executablePath = process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/bin/chromium';
  let browser = null;
  let mediaSessionId = '';

  try {
    browser = await puppeteer.launch({
      executablePath,
      headless: true,
      protocolTimeout: 35000,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--autoplay-policy=no-user-gesture-required',
      ],
    });

    const page = await browser.newPage();
    page.setDefaultTimeout(timeoutMs);
    await page.goto('about:blank');

    // Keep Nest accessToken strictly inside Node.js; Chromium only handles SDP/video.
    await page.exposeFunction('__exchangeNestOffer', async (offerSdp) => {
      const streamRes = await generateWebRtcStream(deviceName, String(offerSdp || ''), accessToken);
      const results = streamRes?.results || {};
      if (!results.answerSdp) {
        throw new Error('Nest camera did not return a WebRTC answer SDP.');
      }
      mediaSessionId = String(results.mediaSessionId || '');
      return { answerSdp: String(results.answerSdp) };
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
        const { answerSdp } = await window.__exchangeNestOffer(offerSdp);
        await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });

        const stream = await videoStreamPromise;
        video.srcObject = stream;
        video.play().catch(() => null);

        const deadline = Date.now() + Math.max(8000, maxWaitMs - 6000);
        while (Date.now() < deadline && (video.videoWidth <= 0 || video.videoHeight <= 0)) {
          await sleep(150);
        }
        if (video.videoWidth <= 0 || video.videoHeight <= 0) {
          throw new Error('Nest camera stream produced no video dimensions.');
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
    if (browser) {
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
 * Prefers WebRTC (via headless Chromium) and falls back to RTSP (via FFmpeg) for legacy cameras.
 */
export async function captureNestFrameServerSide({ deviceName, accessToken, timeoutMs = 25000 }) {
  const deviceInfo = await getNestDevice(deviceName, accessToken);
  if (deviceInfo.hasWebRtc) {
    return await captureViaWebRtc({ deviceName, accessToken, timeoutMs });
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
