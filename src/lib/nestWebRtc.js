/**
 * Browser-side image resizing and live Google Nest WebRTC single-frame snapshot capture.
 * Uses the app's authenticated signaling endpoints so Nest credentials never touch the browser.
 */

export function resizeImageDataUrl(dataUrl, maxWidth = 640, quality = 0.76) {
  return new Promise((resolve, reject) => {
    if (!dataUrl || typeof dataUrl !== 'string') {
      reject(new Error('Invalid image data.'));
      return;
    }
    const img = new Image();
    img.onload = () => {
      const ratio = img.width > maxWidth ? maxWidth / img.width : 1;
      const width = Math.max(1, Math.round(img.width * ratio));
      const height = Math.max(1, Math.round(img.height * ratio));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => reject(new Error('Could not read image file.'));
    img.src = dataUrl;
  });
}

function waitForIceGathering(pc, timeoutMs = 2500) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pc.removeEventListener('icegatheringstatechange', onChange);
      resolve();
    }, timeoutMs);
    const onChange = () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(timer);
        pc.removeEventListener('icegatheringstatechange', onChange);
        resolve();
      }
    };
    pc.addEventListener('icegatheringstatechange', onChange);
  });
}

function grabVideoFrame(stream, maxWidth = 640, quality = 0.76, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    video.srcObject = stream;

    let done = false;
    const finish = (err, dataUrl) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      video.pause();
      video.srcObject = null;
      if (err) reject(err);
      else resolve(dataUrl);
    };

    const timer = setTimeout(() => {
      finish(new Error('Timed out waiting for a live video frame from the camera.'));
    }, timeoutMs);

    const tryCapture = () => {
      if (done || video.videoWidth <= 0 || video.videoHeight <= 0) return;
      try {
        const ratio = video.videoWidth > maxWidth ? maxWidth / video.videoWidth : 1;
        const width = Math.max(1, Math.round(video.videoWidth * ratio));
        const height = Math.max(1, Math.round(video.videoHeight * ratio));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(video, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        finish(null, dataUrl);
      } catch (e) {
        finish(e);
      }
    };

    video.addEventListener('loadeddata', () => {
      video.play().catch(() => null);
      setTimeout(tryCapture, 350);
    });
    video.addEventListener('playing', () => setTimeout(tryCapture, 250));
    video.play().catch(() => null);
  });
}

export async function captureNestCameraSnapshot(cameraId, authHeaders = {}) {
  const pc = new RTCPeerConnection({
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
  });
  let mediaSessionId = null;

  try {
    // Nest SDM requires audio recvonly, video recvonly, and a dataSendChannel in this order.
    pc.addTransceiver('audio', { direction: 'recvonly' });
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.createDataChannel('dataSendChannel');

    const streamPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Camera stream did not start in time.')), 15000);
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
    await waitForIceGathering(pc, 2500);

    const offerSdp = pc.localDescription?.sdp || offer.sdp;
    const res = await fetch('/api/nest/webrtc-offer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({ cameraId, offerSdp }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Could not start live camera stream.');
    }

    mediaSessionId = data.mediaSessionId || null;
    await pc.setRemoteDescription({ type: 'answer', sdp: data.answerSdp });

    const videoStream = await streamPromise;
    return await grabVideoFrame(videoStream, 640, 0.76, 12000);
  } finally {
    try {
      pc.close();
    } catch {
      // ignore
    }
    if (mediaSessionId) {
      fetch('/api/nest/webrtc-stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ cameraId, mediaSessionId }),
      }).catch(() => null);
    }
  }
}

export async function startNestLiveStream(cameraId, authHeaders = {}) {
  const pc = new RTCPeerConnection({
    iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
  });
  let mediaSessionId = null;
  let stopped = false;

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    try {
      pc.close();
    } catch {
      // ignore
    }
    if (mediaSessionId) {
      const sid = mediaSessionId;
      mediaSessionId = null;
      await fetch('/api/nest/webrtc-stop', {
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ cameraId, mediaSessionId: sid }),
      }).catch(() => null);
    }
  };

  try {
    // Nest SDM requires audio recvonly, video recvonly, and a dataSendChannel in this order.
    pc.addTransceiver('audio', { direction: 'recvonly' });
    pc.addTransceiver('video', { direction: 'recvonly' });
    pc.createDataChannel('dataSendChannel');

    const streamPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Camera stream did not start in time.')), 18000);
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
    await waitForIceGathering(pc, 2500);

    const offerSdp = pc.localDescription?.sdp || offer.sdp;
    const res = await fetch('/api/nest/webrtc-offer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({ cameraId, offerSdp }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Could not start live camera feed.');
    }

    mediaSessionId = data.mediaSessionId || null;
    await pc.setRemoteDescription({ type: 'answer', sdp: data.answerSdp });

    const stream = await streamPromise;

    const extend = async (freshAuthHeaders) => {
      if (stopped || !mediaSessionId) return false;
      try {
        const extRes = await fetch('/api/nest/webrtc-extend', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(freshAuthHeaders || authHeaders) },
          body: JSON.stringify({ cameraId, mediaSessionId }),
        });
        const extData = await extRes.json();
        if (extData?.mediaSessionId) {
          mediaSessionId = extData.mediaSessionId;
        }
        return Boolean(extData?.extended);
      } catch {
        return false;
      }
    };

    return { stream, mediaSessionId, extend, stop };
  } catch (err) {
    await stop();
    throw err;
  }
}
