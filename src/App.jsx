import React, { useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  SlidersHorizontal,
  FileText,
  Eye,
  Loader2,
  LogIn,
  LogOut,
  ExternalLink,
  CheckCircle2,
  AlertCircle,
  X,
  MapPin,
  CloudSun,
  History,
  Sun,
  Moon,
  Download,
  WifiOff,
  Share,
  PlusSquare,
  RefreshCw,
} from 'lucide-react';
import {
  auth,
  completePendingRedirectSignIn,
  db,
  getAuthHeader,
  getStandaloneLocalhostUrl,
  handleFirestoreError,
  OperationType,
  signInWithGoogle,
  signOutUser,
} from './firebase.js';
import {
  applyServiceWorkerUpdate,
  isIosSafari,
  isStandalonePwa,
  registerServiceWorker,
} from './lib/pwa.js';
import {
  DEFAULT_SETTINGS,
  SAMPLE_BRIEF,
  SAMPLE_CAMERAS,
  SAMPLE_SNOW_HISTORY,
} from './sampleData.js';
import { captureNestCameraSnapshot } from './lib/nestWebRtc.js';
import BriefView from './components/BriefView.jsx';
import SetupView from './components/SetupView.jsx';
import LiveCameraModal from './components/LiveCameraModal.jsx';
import WeatherRoutesView from './components/WeatherRoutesView.jsx';
import ForecastView from './components/ForecastView.jsx';
import HistoryView from './components/HistoryView.jsx';
import LoginView from './components/LoginView.jsx';

const TABS = [
  { id: 'brief', label: 'Brief', icon: FileText },
  { id: 'forecast', label: 'Forecast', icon: CloudSun },
  { id: 'history', label: 'History', icon: History },
  { id: 'map', label: 'Map & Routes', icon: MapPin },
  { id: 'setup', label: 'Setup', icon: SlidersHorizontal },
];

const GUEST_TABS = [
  { id: 'signin', label: 'Sign In', icon: LogIn },
  { id: 'example', label: 'Example', icon: Eye },
];

const EXAMPLE_SUB_TABS = [
  { id: 'brief', label: 'Brief', icon: FileText },
  { id: 'forecast', label: 'Forecast', icon: CloudSun },
  { id: 'history', label: 'History', icon: History },
  { id: 'map', label: 'Map & Routes', icon: MapPin },
];

export default function App() {
  const [activeTab, setActiveTab] = useState(() => {
    try {
      const tabParam = new URLSearchParams(window.location.search).get('tab');
      if (['brief', 'forecast', 'history', 'map', 'setup'].includes(tabParam)) {
        return tabParam;
      }
    } catch {
      // ignore invalid URL search
    }
    return 'brief';
  });
  const [guestTab, setGuestTab] = useState('signin');
  const [exampleSubTab, setExampleSubTab] = useState('brief');
  const [theme, setTheme] = useState(() => {
    if (typeof document !== 'undefined' && document.documentElement.classList.contains('dark')) {
      return 'dark';
    }
    return 'light';
  });
  const toggleTheme = () => {
    setTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      document.documentElement.classList.toggle('dark', next === 'dark');
      const themeMeta = document.getElementById('hp-theme-color');
      if (themeMeta) {
        themeMeta.setAttribute('content', next === 'dark' ? '#090d14' : '#f2f4f8');
      }
      try {
        localStorage.setItem('homepulse-theme', next);
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  };
  const [user, setUser] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState('');
  const [showOpenInBrowser, setShowOpenInBrowser] = useState(false);

  const [installPromptEvent, setInstallPromptEvent] = useState(null);
  const [isStandalone, setIsStandalone] = useState(() => isStandalonePwa());
  const [showIosInstallModal, setShowIosInstallModal] = useState(false);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  const [swUpdateReg, setSwUpdateReg] = useState(null);
  const canShowIosInstall = useMemo(() => !isStandalone && isIosSafari(), [isStandalone]);

  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [cameras, setCameras] = useState([]);
  const [savedLocations, setSavedLocations] = useState([]);
  const [briefs, setBriefs] = useState([]);
  const [selectedBriefDate, setSelectedBriefDate] = useState('');
  const [snowHistory, setSnowHistory] = useState([]);
  const [cameraSnapshots, setCameraSnapshots] = useState([]);
  const [snapshotsLoaded, setSnapshotsLoaded] = useState(false);
  const [familyMembers, setFamilyMembers] = useState([]);
  const [accessContext, setAccessContext] = useState({ role: 'owner', activeOwnerId: '' });
  const [liveCamera, setLiveCamera] = useState(null);
  const [liveWeather, setLiveWeather] = useState(null);
  const [health, setHealth] = useState(null);
  const [nestStatus, setNestStatus] = useState({ connected: false, oauthReady: false });
  const [busyAction, setBusyAction] = useState('');
  const [toast, setToast] = useState(null);

  const autoSnapRunningRef = useRef(false);
  const autoSnapAttemptedRef = useRef(new Map());
  const latestStateRef = useRef({ cameras: [], cameraSnapshots: [], busyAction: '', liveCamera: null });
  latestStateRef.current = { cameras, cameraSnapshots, busyAction, liveCamera };

  const isEmbedded = useMemo(() => {
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  }, []);

  const standaloneUrl = useMemo(() => getStandaloneLocalhostUrl().toString(), []);

  const notify = (type, message) => {
    setToast({ type, message });
    setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 5000);
  };

  useEffect(() => {
    if (window.location.hostname === '127.0.0.1') {
      const target = getStandaloneLocalhostUrl();
      window.location.replace(target.toString());
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const nestResult = params.get('nest');
    if (nestResult === 'connected') {
      notify('success', 'Google Home connected and cameras imported!');
      window.history.replaceState({}, '', window.location.pathname);
    } else if (nestResult === 'error') {
      notify('error', 'Could not complete Google Home camera link. Please try again.');
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  useEffect(() => {
    completePendingRedirectSignIn();
    const unregisterSw = registerServiceWorker({ onUpdateReady: setSwUpdateReg });

    const onBeforeInstall = (e) => {
      e.preventDefault();
      setInstallPromptEvent(e);
    };
    const onAppInstalled = () => {
      setInstallPromptEvent(null);
      setIsStandalone(true);
      setShowIosInstallModal(false);
      notify('success', 'HomePulse installed!');
    };
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);

    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onAppInstalled);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      unregisterSw();
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onAppInstalled);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const handleInstallClick = async () => {
    if (installPromptEvent) {
      try {
        installPromptEvent.prompt();
        const choice = await installPromptEvent.userChoice;
        if (choice?.outcome === 'accepted') {
          setInstallPromptEvent(null);
        }
      } catch {
        setInstallPromptEvent(null);
      }
      return;
    }
    if (canShowIosInstall) {
      setShowIosInstallModal(true);
    }
  };

  useEffect(() => {
    fetch('/api/health')
      .then((r) => r.json())
      .then(setHealth)
      .catch(() => null);
  }, []);

  useEffect(() => {
    fetch(`/api/weather?lat=${encodeURIComponent(settings.latitude)}&lon=${encodeURIComponent(settings.longitude)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data) setLiveWeather(data);
      })
      .catch(() => null);
  }, [settings.latitude, settings.longitude]);

  useEffect(() => {
    const unsubs = [];
    const clearSubs = () => {
      while (unsubs.length > 0) {
        try {
          unsubs.pop()?.();
        } catch {
          // ignore
        }
      }
    };

    const unsubAuth = onAuthStateChanged(auth, (nextUser) => {
      clearSubs();
      setUser(nextUser);
      setAuthReady(true);

      if (!nextUser) {
        setSettings(DEFAULT_SETTINGS);
        setCameras([]);
        setSavedLocations([]);
        setBriefs([]);
        setSelectedBriefDate('');
        setSnowHistory([]);
        setCameraSnapshots([]);
        setSnapshotsLoaded(false);
        setFamilyMembers([]);
        setAccessContext({ role: 'owner', activeOwnerId: '' });
        setLiveCamera(null);
        setNestStatus({ connected: false, oauthReady: false });
        return;
      }

      let cancelled = false;
      unsubs.push(() => {
        cancelled = true;
      });

      const uid = nextUser.uid;

      const subscribeSharedCollections = (targetOwnerId) => {
        unsubs.push(
          onSnapshot(
            query(collection(db, 'cameras'), where('ownerId', '==', targetOwnerId)),
            (snap) => {
              setCameras(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
            },
            (err) => handleFirestoreError(err, OperationType.LIST, 'cameras')
          )
        );

        unsubs.push(
          onSnapshot(
            query(collection(db, 'savedLocations'), where('ownerId', '==', targetOwnerId), limit(25)),
            (snap) => {
              const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
              rows.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
              setSavedLocations(rows);
            },
            (err) => handleFirestoreError(err, OperationType.LIST, 'savedLocations')
          )
        );

        unsubs.push(
          onSnapshot(
            query(collection(db, 'dailyBriefs'), where('ownerId', '==', targetOwnerId)),
            (snap) => {
              const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
              rows.sort((a, b) => String(b.dateKey || '').localeCompare(String(a.dateKey || '')));
              setBriefs(rows);
            },
            (err) => handleFirestoreError(err, OperationType.LIST, 'dailyBriefs')
          )
        );

        unsubs.push(
          onSnapshot(
            query(collection(db, 'snowMeasurements'), where('ownerId', '==', targetOwnerId), limit(168)),
            (snap) => {
              const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
              rows.sort((a, b) => String(b.measuredAt || '').localeCompare(String(a.measuredAt || '')));
              setSnowHistory(rows);
            },
            (err) => handleFirestoreError(err, OperationType.LIST, 'snowMeasurements')
          )
        );

        unsubs.push(
          onSnapshot(
            query(collection(db, 'cameraSnapshots'), where('ownerId', '==', targetOwnerId), limit(80)),
            (snap) => {
              const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
              rows.sort((a, b) => String(b.capturedAt || '').localeCompare(String(a.capturedAt || '')));
              setCameraSnapshots(rows);
              setSnapshotsLoaded(true);
            },
            (err) => handleFirestoreError(err, OperationType.LIST, 'cameraSnapshots')
          )
        );
      };

      nextUser
        .getIdToken()
        .then(async (token) => {
          let ctx = {
            role: 'owner',
            activeOwnerId: uid,
            lakehouseName: DEFAULT_SETTINGS.lakehouseName,
            latitude: DEFAULT_SETTINGS.latitude,
            longitude: DEFAULT_SETTINGS.longitude,
            timezone: DEFAULT_SETTINGS.timezone,
          };
          try {
            const ctxRes = await fetch('/api/lakehouse/context', {
              headers: { Authorization: `Bearer ${token}` },
            });
            if (ctxRes.ok) {
              const parsed = await ctxRes.json();
              if (parsed?.activeOwnerId) ctx = parsed;
            }
          } catch {
            // default to owner context on transient error
          }

          if (cancelled) return;
          setAccessContext(ctx);

          if (ctx.role === 'family') {
            setActiveTab('brief');
            setFamilyMembers([]);
            setNestStatus({ connected: false, oauthReady: false });
            setSettings({
              ...DEFAULT_SETTINGS,
              lakehouseName: ctx.lakehouseName || DEFAULT_SETTINGS.lakehouseName,
              latitude: ctx.latitude ?? DEFAULT_SETTINGS.latitude,
              longitude: ctx.longitude ?? DEFAULT_SETTINGS.longitude,
              timezone: ctx.timezone || DEFAULT_SETTINGS.timezone,
            });
            subscribeSharedCollections(ctx.activeOwnerId);
            return;
          }

          fetch('/api/nest/status', {
            headers: { Authorization: `Bearer ${token}` },
          })
            .then((r) => (r.ok ? r.json() : null))
            .then((data) => {
              if (!cancelled && data) {
                setNestStatus({ connected: Boolean(data.connected), oauthReady: Boolean(data.oauthReady) });
              }
            })
            .catch(() => null);

          unsubs.push(
            onSnapshot(
              doc(db, 'lakehouseSettings', uid),
              (snap) => {
                if (snap.exists()) {
                  setSettings({ ...DEFAULT_SETTINGS, ...snap.data() });
                } else {
                  setSettings({ ...DEFAULT_SETTINGS, recipientEmail: nextUser.email || '' });
                }
              },
              (err) => handleFirestoreError(err, OperationType.GET, `lakehouseSettings/${uid}`)
            )
          );

          unsubs.push(
            onSnapshot(
              query(collection(db, 'familyAccess'), where('ownerId', '==', uid), limit(20)),
              (snap) => {
                const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
                rows.sort((a, b) => String(a.addedAt || '').localeCompare(String(b.addedAt || '')));
                setFamilyMembers(rows);
              },
              (err) => handleFirestoreError(err, OperationType.LIST, 'familyAccess')
            )
          );

          subscribeSharedCollections(uid);
        })
        .catch(() => null);
    });

    return () => {
      clearSubs();
      unsubAuth();
    };
  }, []);

  const handleSignIn = async () => {
    setAuthError('');
    setShowOpenInBrowser(false);
    try {
      const signedIn = await signInWithGoogle();
      if (signedIn) notify('success', `Signed in as ${signedIn.email || signedIn.displayName}`);
      return signedIn;
    } catch (err) {
      const code = err?.code || '';
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/unauthorized-domain'
      ) {
        setShowOpenInBrowser(true);
        setAuthError('Sign-in popup was blocked or closed. Open this page in a browser tab to sign in.');
      } else {
        setAuthError(err?.message || 'Sign-in failed. Please try again.');
      }
      return null;
    }
  };

  const ensureSignedIn = async () => {
    if (auth.currentUser) return auth.currentUser;
    return await handleSignIn();
  };

  const handleSaveSettings = async (nextSettings) => {
    const activeUser = await ensureSignedIn();
    if (!activeUser) return;
    setBusyAction('settings');
    try {
      const rawHour = nextSettings.briefHourLocal;
      const nHour = rawHour === '' || rawHour == null ? 20 : Number(rawHour);
      const payload = {
        ownerId: activeUser.uid,
        lakehouseName: (String(nextSettings.lakehouseName || '').trim() || 'Birchwood Lakehouse').slice(0, 80),
        latitude: Number.isFinite(Number(nextSettings.latitude)) ? Number(nextSettings.latitude) : 44.3125,
        longitude: Number.isFinite(Number(nextSettings.longitude)) ? Number(nextSettings.longitude) : -74.1292,
        timezone: (String(nextSettings.timezone || '').trim() || 'America/New_York').slice(0, 64),
        briefHourLocal: Math.min(23, Math.max(0, Math.round(Number.isFinite(nHour) ? nHour : 20))),
        recipientEmail: String(nextSettings.recipientEmail || '').trim().slice(0, 160),
        emailEnabled: Boolean(nextSettings.emailEnabled),
        ntfyServer: (String(nextSettings.ntfyServer || '').trim() || 'https://ntfy.sh').slice(0, 160),
        ntfyTopic: String(nextSettings.ntfyTopic || '').trim().slice(0, 80),
        ntfyEnabled: Boolean(nextSettings.ntfyEnabled),
        nestProjectId: String(nextSettings.nestProjectId || '').trim().slice(0, 128),
        snowReferenceNote: String(nextSettings.snowReferenceNote || '').trim().slice(0, 300),
        updatedAt: new Date().toISOString(),
      };
      await setDoc(doc(db, 'lakehouseSettings', activeUser.uid), payload);
      notify('success', 'Settings saved.');
    } catch (err) {
      notify('error', 'Could not save settings.');
      handleFirestoreError(err, OperationType.WRITE, `lakehouseSettings/${activeUser.uid}`);
    } finally {
      setBusyAction('');
    }
  };

  const handleUpdateHomeLocation = async ({ latitude, longitude, removeSavedLocationId } = {}) => {
    const lat = Number(latitude);
    const lng = Number(longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    await handleSaveSettings({
      ...settings,
      recipientEmail: user?.email || settings.recipientEmail || '',
      latitude: lat,
      longitude: lng,
    });
    if (removeSavedLocationId) {
      try {
        await deleteDoc(doc(db, 'savedLocations', removeSavedLocationId));
      } catch {
        // non-fatal; home coordinates are already saved
      }
    }
  };

  const handleAddCamera = async (cam) => {
    const activeUser = await ensureSignedIn();
    if (!activeUser) return;
    const trimmedName = String(cam.name || '').trim().slice(0, 80);
    if (!trimmedName) return;
    setBusyAction('camera');
    try {
      await addDoc(collection(db, 'cameras'), {
        ownerId: activeUser.uid,
        name: trimmedName,
        location: (String(cam.location || '').trim() || 'Lakehouse').slice(0, 80),
        sdmDeviceId: String(cam.sdmDeviceId || '').trim().slice(0, 200),
        captureMode: ['auto', 'clip_preview', 'webrtc'].includes(cam.captureMode) ? cam.captureMode : 'auto',
        isSnowReference: Boolean(cam.isSnowReference),
        scaleReferenceNote: String(cam.scaleReferenceNote || '').trim().slice(0, 240),
        createdAt: new Date().toISOString(),
      });
      notify('success', `Added "${trimmedName}".`);
    } catch (err) {
      notify('error', 'Could not add camera.');
      handleFirestoreError(err, OperationType.CREATE, 'cameras');
    } finally {
      setBusyAction('');
    }
  };

  const handleDeleteCamera = async (camId) => {
    const activeUser = await ensureSignedIn();
    if (!activeUser) return;
    try {
      await deleteDoc(doc(db, 'cameras', camId));
    } catch (err) {
      notify('error', 'Could not remove camera.');
      handleFirestoreError(err, OperationType.DELETE, `cameras/${camId}`);
    }
  };

  const handleSelectSnowCamera = async (selectedId) => {
    const activeUser = await ensureSignedIn();
    if (!activeUser || !selectedId || String(selectedId).startsWith('sample-')) return;
    try {
      await Promise.all(
        cameras.map((cam) => {
          const shouldBeRef = cam.id === selectedId;
          if (Boolean(cam.isSnowReference) === shouldBeRef) return Promise.resolve();
          return updateDoc(doc(db, 'cameras', cam.id), {
            ownerId: activeUser.uid,
            name: String(cam.name || 'Camera').trim().slice(0, 80),
            location: String(cam.location || 'Lakehouse').trim().slice(0, 80),
            sdmDeviceId: String(cam.sdmDeviceId || '').trim().slice(0, 200),
            captureMode: ['auto', 'clip_preview', 'webrtc'].includes(cam.captureMode) ? cam.captureMode : 'auto',
            isSnowReference: shouldBeRef,
            scaleReferenceNote: String(cam.scaleReferenceNote || '').trim().slice(0, 240),
            createdAt: cam.createdAt,
          });
        })
      );
      notify('success', 'Updated snowfall reference camera.');
    } catch (err) {
      notify('error', 'Could not update snowfall camera.');
      handleFirestoreError(err, OperationType.UPDATE, `cameras/${selectedId}`);
    }
  };

  const handleConnectOrSyncNest = async () => {
    const activeUser = await ensureSignedIn();
    if (!activeUser) return;
    setBusyAction('nest-sync');
    try {
      const headers = await getAuthHeader();
      if (nestStatus?.connected) {
        const res = await fetch('/api/nest/sync-cameras', { method: 'POST', headers });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Camera sync failed.');
        notify('success', `Imported ${data.syncedCount} camera${data.syncedCount === 1 ? '' : 's'} from Google Home.`);
        return;
      }
      const res = await fetch('/api/nest/oauth/start', { headers, credentials: 'same-origin' });
      const data = await res.json();
      if (!data.configured) {
        notify('error', data.message || 'Google Home link is not set up yet — pick your cameras from the dropdown below.');
        return;
      }
      window.location.href = data.authUrl;
    } catch (err) {
      notify('error', err.message || 'Could not import cameras.');
    } finally {
      setBusyAction('');
    }
  };

  const handleRefreshBrief = async () => {
    const activeUser = await ensureSignedIn();
    if (!activeUser) return;
    setBusyAction('generate');
    try {
      const headers = { 'Content-Type': 'application/json', ...(await getAuthHeader()) };
      const res = await fetch('/api/briefs/generate', {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not refresh brief.');
      notify('success', 'Daily brief updated.');
    } catch (err) {
      notify('error', err.message || 'Could not refresh brief.');
    } finally {
      setBusyAction('');
    }
  };

  const handleAnalyzeSnowPhoto = async (payload) => {
    const activeUser = await ensureSignedIn();
    if (!activeUser) return;
    setBusyAction('snow');
    try {
      const headers = { 'Content-Type': 'application/json', ...(await getAuthHeader()) };
      const res = await fetch('/api/snow/analyze', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Snowfall estimate failed.');
      await handleRefreshBrief();
      notify('success', `Estimated ~${Number(data.newSnowInches).toFixed(1)}" fresh snow.`);
    } catch (err) {
      notify('error', err.message || 'Snowfall estimate failed.');
    } finally {
      setBusyAction('');
    }
  };

  const snapAndSaveCamera = async (cam) => {
    const authHeaders = await getAuthHeader();
    const thumbnailDataUrl = await captureNestCameraSnapshot(cam.id, authHeaders);
    const res = await fetch('/api/cameras/snapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({
        cameraId: cam.id,
        cameraName: cam.name,
        thumbnailDataUrl,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not save snapshot.');
    return thumbnailDataUrl;
  };

  const handleSnapCamera = async (cam) => {
    const activeUser = await ensureSignedIn();
    if (!activeUser || !cam?.sdmDeviceId) return;
    setBusyAction(`snap-${cam.id}`);
    try {
      await snapAndSaveCamera(cam);
      notify('success', `Saved snapshot from ${cam.name}.`);
    } catch (err) {
      notify('error', err.message || `Could not capture frame from ${cam.name}.`);
    } finally {
      setBusyAction('');
    }
  };

  const handleSnapAllCameras = async () => {
    const activeUser = await ensureSignedIn();
    if (!activeUser) return;
    const targets = cameras.filter((c) => c.sdmDeviceId && !String(c.id).startsWith('sample-'));
    if (targets.length === 0) return;
    setBusyAction('snap-all');
    let ok = 0;
    try {
      for (const cam of targets) {
        try {
          await snapAndSaveCamera(cam);
          ok += 1;
        } catch {
          // continue capturing remaining cameras
        }
      }
      if (ok > 0) {
        notify('success', `Captured ${ok} of ${targets.length} camera snapshot${targets.length === 1 ? '' : 's'}.`);
      } else {
        notify('error', 'Could not capture live snapshots from your cameras.');
      }
    } finally {
      setBusyAction('');
    }
  };

  useEffect(() => {
    const isFamily = Boolean(user && accessContext.role === 'family');
    if (!user || isFamily || !snapshotsLoaded || cameras.length === 0) return undefined;

    const STALE_MS = 55 * 60 * 1000;
    let cancelled = false;

    const runStaleSnapshotRefresh = async () => {
      if (cancelled || autoSnapRunningRef.current || document.visibilityState === 'hidden') return;
      const { cameras: cams, cameraSnapshots: snaps, busyAction: busy, liveCamera: live } = latestStateRef.current;
      if (busy || live) return;

      const latestByCam = new Map();
      for (const snap of snaps) {
        if (!snap?.cameraId) continue;
        const ts = Date.parse(snap.capturedAt || '') || 0;
        if (ts > (latestByCam.get(snap.cameraId) || 0)) {
          latestByCam.set(snap.cameraId, ts);
        }
      }

      const now = Date.now();
      const staleCameras = cams.filter((cam) => {
        if (!cam?.sdmDeviceId || String(cam.id).startsWith('sample-')) return false;
        const lastSnapMs = latestByCam.get(cam.id) || 0;
        if (lastSnapMs > 0 && now - lastSnapMs < STALE_MS) return false;
        const lastAttemptMs = autoSnapAttemptedRef.current.get(cam.id) || 0;
        if (lastAttemptMs > 0 && now - lastAttemptMs < STALE_MS) return false;
        return true;
      });

      if (staleCameras.length === 0) return;

      autoSnapRunningRef.current = true;
      try {
        for (let idx = 0; idx < staleCameras.length; idx += 1) {
          if (cancelled || document.visibilityState === 'hidden') break;
          const cam = staleCameras[idx];
          autoSnapAttemptedRef.current.set(cam.id, Date.now());
          try {
            await snapAndSaveCamera(cam);
          } catch {
            // silent background refresh; user can always tap Snap manually
          }
          if (idx < staleCameras.length - 1) {
            await new Promise((r) => setTimeout(r, 1500));
          }
        }
      } finally {
        autoSnapRunningRef.current = false;
      }
    };

    const settleTimer = setTimeout(() => {
      runStaleSnapshotRefresh().catch(() => null);
    }, 3000);
    const intervalId = setInterval(() => {
      runStaleSnapshotRefresh().catch(() => null);
    }, 60 * 60 * 1000);

    return () => {
      cancelled = true;
      clearTimeout(settleTimer);
      clearInterval(intervalId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, accessContext.role, snapshotsLoaded, cameras.length]);

  const handleSnapLiveSnow = async (cam) => {
    const activeUser = await ensureSignedIn();
    if (!activeUser || !cam?.sdmDeviceId) return;
    setBusyAction('snap-snow');
    try {
      const thumb = await snapAndSaveCamera(cam);
      const authHeaders = await getAuthHeader();
      const res = await fetch('/api/snow/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          currentImageBase64: thumb,
          currentThumbnail: thumb,
          cameraId: cam.id,
          cameraName: cam.name,
          scaleReferenceNote: settings.snowReferenceNote || '',
          latitude: settings.latitude,
          longitude: settings.longitude,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Snowfall estimate failed.');
      await handleRefreshBrief();
      notify('success', `Captured ${cam.name} — ~${Number(data.newSnowInches).toFixed(1)}" fresh snow.`);
    } catch (err) {
      notify('error', err.message || 'Could not capture live snow photo.');
    } finally {
      setBusyAction('');
    }
  };

  const handleRunAutoSnowCheck = async () => {
    const activeUser = await ensureSignedIn();
    if (!activeUser) return;
    setBusyAction('auto-snow');
    try {
      const authHeaders = await getAuthHeader();
      const res = await fetch('/api/snow/auto-check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Automatic snow check failed.');
      const usedCamera = data.captureSource === 'hourly_camera_ai';
      notify(
        'success',
        `Hourly check saved (${usedCamera ? 'live camera' : 'station fallback'}): ${Number(data.hourlySnowInches ?? 0).toFixed(1)}"/hr, ${Number(data.totalDepthInches ?? 0).toFixed(1)}" total.`
      );
    } catch (err) {
      notify('error', err.message || 'Automatic snow check failed.');
    } finally {
      setBusyAction('');
    }
  };

  const handleSendChannel = async (channel, options = {}) => {
    const activeUser = await ensureSignedIn();
    if (!activeUser) return null;
    const headers = { 'Content-Type': 'application/json', ...(await getAuthHeader()) };
    const activeBrief = briefs[0];
    const res = await fetch('/api/notify/send', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        channel,
        isTest: Boolean(options.isTest),
        briefId: !options.isTest && activeBrief ? activeBrief.id : undefined,
        overrideTopic: options.overrideTopic,
        overrideServer: options.overrideServer,
        overrideEmail: options.overrideEmail,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Delivery failed.');
    return data;
  };

  const handleSendNow = async () => {
    const activeUser = await ensureSignedIn();
    if (!activeUser) return;
    const targets = [];
    if (settings.ntfyEnabled && settings.ntfyTopic) targets.push('ntfy');
    if (settings.emailEnabled && health?.emailConfigured) targets.push('email');
    if (targets.length === 0) {
      setActiveTab('setup');
      notify('error', 'Turn on Android Push or Email in Setup first.');
      return;
    }
    setBusyAction('send');
    try {
      let currentBrief = briefs[0];
      if (!currentBrief) {
        const headers = { 'Content-Type': 'application/json', ...(await getAuthHeader()) };
        const gen = await fetch('/api/briefs/generate', { method: 'POST', headers, body: JSON.stringify({}) });
        const genData = await gen.json();
        if (!gen.ok) throw new Error(genData.error || 'Could not generate brief.');
        currentBrief = genData.brief;
      }
      const sentNames = [];
      for (const ch of targets) {
        const headers = { 'Content-Type': 'application/json', ...(await getAuthHeader()) };
        const res = await fetch('/api/notify/send', {
          method: 'POST',
          headers,
          body: JSON.stringify({ channel: ch, briefId: currentBrief.id }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Delivery failed.');
        if (data.sent !== false) sentNames.push(ch === 'ntfy' ? 'Android push' : 'email');
      }
      notify('success', sentNames.length > 0 ? `Sent via ${sentNames.join(' & ')}.` : 'No active delivery channel configured yet.');
    } catch (err) {
      notify('error', err.message || 'Could not send brief.');
    } finally {
      setBusyAction('');
    }
  };

  const handleTestChannel = async (channel, opts = {}) => {
    setBusyAction(`test-${channel}`);
    try {
      const data = await handleSendChannel(channel, { isTest: true, ...opts });
      if (data?.sent === false) {
        notify('error', data.message || 'Delivery not configured yet.');
      } else {
        notify('success', channel === 'ntfy' ? 'Test push sent!' : 'Test email sent!');
      }
    } catch (err) {
      notify('error', err.message || 'Test failed.');
    } finally {
      setBusyAction('');
    }
  };

  const handleSaveLiveFrame = async (cam, thumbnailDataUrl) => {
    const activeUser = await ensureSignedIn();
    if (!activeUser || !cam) return;
    try {
      const authHeaders = await getAuthHeader();
      const res = await fetch('/api/cameras/snapshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          cameraId: cam.id,
          cameraName: cam.name,
          thumbnailDataUrl,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save snapshot.');
      notify('success', `Saved snapshot from ${cam.name}.`);
    } catch (err) {
      notify('error', err.message || 'Could not save snapshot.');
    }
  };

  const handleAddFamilyMember = async ({ email, label, receiveBriefEmail }) => {
    const activeUser = await ensureSignedIn();
    if (!activeUser) return false;
    setBusyAction('family-add');
    try {
      const headers = { 'Content-Type': 'application/json', ...(await getAuthHeader()) };
      const res = await fetch('/api/family/members', {
        method: 'POST',
        headers,
        body: JSON.stringify({ email, label, receiveBriefEmail }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not add family member.');
      if (data?.inviteEmail?.sent) {
        notify('success', `Invited ${email} and sent a welcome email!`);
      } else {
        notify('success', `Added ${email} (invite email could not be sent — share the link manually).`);
      }
      return true;
    } catch (err) {
      notify('error', err.message || 'Could not add family member.');
      return false;
    } finally {
      setBusyAction('');
    }
  };

  const handleResendFamilyInvite = async (member) => {
    const activeUser = await ensureSignedIn();
    if (!activeUser || !member?.memberEmail) return;
    setBusyAction(`family-invite-${member.memberEmail}`);
    try {
      const headers = { 'Content-Type': 'application/json', ...(await getAuthHeader()) };
      const res = await fetch('/api/family/members', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          email: member.memberEmail,
          label: member.label || '',
          receiveBriefEmail: Boolean(member.receiveBriefEmail),
          resendInvite: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not resend invite.');
      if (data?.inviteEmail?.sent) {
        notify('success', `Sent invite email to ${member.memberEmail}.`);
      } else {
        notify('error', data?.inviteEmail?.error || 'Could not send invite email.');
      }
    } catch (err) {
      notify('error', err.message || 'Could not resend invite.');
    } finally {
      setBusyAction('');
    }
  };

  const handleToggleFamilyEmail = async (member, receiveBriefEmail) => {
    const activeUser = await ensureSignedIn();
    if (!activeUser || !member?.memberEmail) return;
    setBusyAction('family-toggle');
    try {
      const headers = { 'Content-Type': 'application/json', ...(await getAuthHeader()) };
      const res = await fetch('/api/family/members', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          email: member.memberEmail,
          label: member.label || '',
          receiveBriefEmail,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not update preference.');
      notify('success', `${member.memberEmail} email brief preference updated.`);
    } catch (err) {
      notify('error', err.message || 'Could not update preference.');
    } finally {
      setBusyAction('');
    }
  };

  const handleRemoveFamilyMember = async (email) => {
    const activeUser = await ensureSignedIn();
    if (!activeUser || !email) return;
    setBusyAction('family-remove');
    try {
      const headers = { 'Content-Type': 'application/json', ...(await getAuthHeader()) };
      const res = await fetch('/api/family/members/remove', {
        method: 'POST',
        headers,
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not remove family member.');
      notify('success', `Removed ${email}.`);
    } catch (err) {
      notify('error', err.message || 'Could not remove family member.');
    } finally {
      setBusyAction('');
    }
  };

  const handleAddSavedLocation = async (loc) => {
    const activeUser = await ensureSignedIn();
    if (!activeUser || accessContext.role === 'family') return false;
    try {
      const shouldBeDefault = Boolean(loc.isDefault || savedLocations.length === 0);
      const batch = writeBatch(db);
      if (shouldBeDefault) {
        for (const existing of savedLocations) {
          if (existing.isDefault) {
            batch.update(doc(db, 'savedLocations', existing.id), { isDefault: false });
          }
        }
      }
      const newRef = doc(collection(db, 'savedLocations'));
      batch.set(newRef, {
        ownerId: activeUser.uid,
        name: String(loc.name || 'Saved Spot').trim().slice(0, 60),
        address: String(loc.address || '').trim().slice(0, 240),
        placeId: String(loc.placeId || '').trim().slice(0, 256),
        latitude: Number(loc.latitude),
        longitude: Number(loc.longitude),
        isDefault: shouldBeDefault,
        createdAt: new Date().toISOString(),
      });
      await batch.commit();
      notify(
        'success',
        shouldBeDefault ? `Saved "${loc.name}" as your default start location.` : `Saved "${loc.name}".`
      );
      return true;
    } catch (err) {
      notify('error', err?.message || 'Could not save location.');
      return false;
    }
  };

  const handleSetDefaultStartLocation = async (locId) => {
    const activeUser = await ensureSignedIn();
    if (!activeUser || !locId || accessContext.role === 'family') return;
    try {
      const batch = writeBatch(db);
      for (const existing of savedLocations) {
        if (existing.id === locId) {
          batch.update(doc(db, 'savedLocations', existing.id), { isDefault: true });
        } else if (existing.isDefault) {
          batch.update(doc(db, 'savedLocations', existing.id), { isDefault: false });
        }
      }
      await batch.commit();
      notify('success', 'Default start location updated.');
    } catch (err) {
      notify('error', err?.message || 'Could not update default start location.');
    }
  };

  const handleDeleteSavedLocation = async (locId) => {
    const activeUser = await ensureSignedIn();
    if (!activeUser || !locId || accessContext.role === 'family') return;
    try {
      await deleteDoc(doc(db, 'savedLocations', locId));
      notify('success', 'Removed saved location.');
    } catch (err) {
      notify('error', err?.message || 'Could not remove location.');
    }
  };

  const isFamilyViewer = Boolean(user && accessContext.role === 'family');
  const visibleTabs = isFamilyViewer ? TABS.filter((t) => t.id !== 'setup') : TABS;
  const displayCameras = user ? cameras : SAMPLE_CAMERAS;
  const displayBrief = user
    ? briefs.find((b) => b.dateKey === selectedBriefDate) || briefs[0] || SAMPLE_BRIEF
    : SAMPLE_BRIEF;
  const isSample = !user || briefs.length === 0;
  const snowCam = displayCameras.find((c) => c.isSnowReference) || displayCameras[0];

  return (
    <div className="min-h-screen text-[var(--text-primary)] flex flex-col">
      {/* Frosted Instrument Header */}
      <header
        className="backdrop-blur-xl border-b border-[var(--border-subtle)] sticky top-0 z-20 hp-safe-top"
        style={{ background: 'var(--bg-header)' }}
      >
        <div className="max-w-5xl mx-auto px-3 sm:px-6 h-15 flex items-center justify-between gap-2 sm:gap-3">
          <div className="flex items-center gap-2 sm:gap-5 min-w-0">
            <div className="flex items-center gap-2.5 shrink-0">
              <img
                src="/favicon.svg"
                alt="HomePulse"
                className="w-8 h-8 rounded-xl shadow-sm shrink-0"
              />
              <div className="hidden sm:flex flex-col leading-tight">
                <span className="text-[15px] font-bold tracking-tight text-[var(--text-primary)]">
                  HomePulse
                </span>
                {user && settings.lakehouseName ? (
                  <span className="text-[10px] text-[var(--text-muted)] truncate max-w-[150px]">
                    {settings.lakehouseName}
                  </span>
                ) : (
                  <span className="text-[10px] text-[var(--text-muted)] truncate max-w-[170px]">
                    Smart Cabin &amp; Weather Monitor
                  </span>
                )}
              </div>
            </div>

            <nav className="flex items-center gap-0.5 sm:gap-1 overflow-x-auto">
              {user
                ? visibleTabs.map((tab) => {
                    const Icon = tab.icon;
                    const active = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        title={tab.label}
                        aria-label={tab.label}
                        onClick={() => setActiveTab(tab.id)}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-2 sm:px-3 py-1.5 text-xs sm:text-[13px] font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                          active
                            ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-semibold'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span className={tab.id === 'map' || tab.id === 'forecast' || tab.id === 'history' ? 'hidden md:inline' : ''}>
                          {tab.label}
                        </span>
                      </button>
                    );
                  })
                : authReady
                  ? GUEST_TABS.map((tab) => {
                      const Icon = tab.icon;
                      const active = guestTab === tab.id;
                      return (
                        <button
                          key={tab.id}
                          title={tab.label}
                          aria-label={tab.label}
                          onClick={() => setGuestTab(tab.id)}
                          className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 sm:px-3 py-1.5 text-xs sm:text-[13px] font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                            active
                              ? 'bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] font-semibold'
                              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface-hover)]'
                          }`}
                        >
                          <Icon className="w-4 h-4 shrink-0" />
                          <span>{tab.label}</span>
                        </button>
                      );
                    })
                  : null}
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!isStandalone && (installPromptEvent || canShowIosInstall) && (
              <button
                type="button"
                onClick={handleInstallClick}
                aria-label="Install HomePulse"
                title="Install HomePulse as an app"
                className="inline-flex items-center gap-1.5 rounded-lg hp-btn-ghost px-2 sm:px-2.5 py-1.5 text-xs font-medium cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-[var(--accent-primary)]" />
                <span className="hidden sm:inline">Install</span>
              </button>
            )}

            <button
              type="button"
              onClick={toggleTheme}
              aria-label="Switch color theme"
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="inline-flex items-center justify-center w-8 h-8 rounded-lg hp-btn-ghost cursor-pointer"
            >
              {theme === 'dark' ? (
                <Sun className="w-4 h-4 text-[var(--accent-warm)]" />
              ) : (
                <Moon className="w-4 h-4 text-[var(--text-secondary)]" />
              )}
            </button>

            {user ? (
              <button
                onClick={() => signOutUser()}
                className="inline-flex items-center gap-1.5 rounded-lg hp-btn-ghost px-2.5 py-1.5 text-xs font-medium cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Sign out</span>
              </button>
            ) : (
              <div className="flex items-center gap-2">
                {isEmbedded && (
                  <a
                    href={standaloneUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="hidden sm:inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-primary)] hover:underline"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    <span>Open in Browser to Sign In</span>
                  </a>
                )}
                <button
                  onClick={handleSignIn}
                  disabled={!authReady}
                  className="inline-flex items-center gap-1.5 rounded-lg hp-btn-primary disabled:opacity-60 px-3 py-1.5 text-xs font-semibold cursor-pointer"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Sign in</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-5xl w-full mx-auto px-3 sm:px-6 py-4 sm:py-6 flex-1 hp-safe-bottom">
        {!isOnline && (
          <div
            className="mb-4 rounded-xl border px-3.5 py-2.5 text-xs sm:text-sm flex items-center gap-2.5"
            style={{
              background: 'var(--alert-bg)',
              borderColor: 'var(--alert-border)',
              color: 'var(--alert-text)',
            }}
          >
            <WifiOff className="w-4 h-4 shrink-0" style={{ color: 'var(--alert-title)' }} />
            <span>You&apos;re offline — showing cached briefs &amp; weather. Live camera feeds will reconnect when back online.</span>
          </div>
        )}

        {swUpdateReg && (
          <div
            className="mb-4 rounded-xl border px-3.5 py-2.5 text-xs sm:text-sm flex flex-wrap items-center justify-between gap-2"
            style={{
              background: 'var(--accent-primary-soft)',
              borderColor: 'var(--accent-primary)',
              color: 'var(--text-primary)',
            }}
          >
            <span className="font-medium">A new version of HomePulse is ready.</span>
            <button
              type="button"
              onClick={() => applyServiceWorkerUpdate(swUpdateReg)}
              className="inline-flex items-center gap-1.5 rounded-lg hp-btn-primary px-3 py-1 text-xs font-semibold cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Reload</span>
            </button>
          </div>
        )}

        {(authError || showOpenInBrowser) && (
          <div
            className="mb-4 rounded-xl border px-4 py-3 text-sm flex flex-wrap items-center justify-between gap-2"
            style={{
              background: 'var(--error-bg)',
              borderColor: 'var(--error-border)',
              color: 'var(--error-text)',
            }}
          >
            <span>{authError || 'If sign-in does not open here, launch this page in a browser tab.'}</span>
            <a
              href={standaloneUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-lg hp-btn-primary px-3 py-1.5 text-xs font-semibold"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Open in Browser to Sign In</span>
            </a>
          </div>
        )}

        {!authReady ? (
          <div className="hp-card rounded-2xl p-12 flex flex-col items-center justify-center gap-3 text-sm text-[var(--text-muted)] max-w-md mx-auto mt-10">
            <Loader2 className="w-6 h-6 animate-spin text-[var(--accent-primary)]" />
            <span>Checking your HomePulse session…</span>
          </div>
        ) : !user ? (
          guestTab === 'example' ? (
            <div className="space-y-4 sm:space-y-5">
              {/* Example Preview Banner & Sub-Tab Switcher */}
              <div className="hp-card rounded-2xl p-3.5 sm:p-5 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-primary-soft)] text-[var(--accent-primary)] px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider">
                      <Eye className="w-3 h-3" />
                      Example Preview
                    </span>
                    <span className="text-sm font-semibold text-[var(--text-primary)]">
                      {DEFAULT_SETTINGS.lakehouseName} (Sample Data)
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-muted)]">
                    This read-only demo uses fictional sample data. Sign in to connect your own cameras, addresses, and alerts.
                  </p>
                </div>

                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 w-full sm:w-auto max-w-full">
                  <div className="inline-flex flex-nowrap overflow-x-auto hp-scroll-hidden max-w-full rounded-xl hp-well p-0.5 gap-0.5">
                    {EXAMPLE_SUB_TABS.map((t) => {
                      const Icon = t.icon;
                      const active = exampleSubTab === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setExampleSubTab(t.id)}
                          className={`inline-flex items-center gap-1 rounded-lg px-2 sm:px-2.5 py-1 text-[11px] sm:text-xs font-medium transition cursor-pointer whitespace-nowrap shrink-0 ${
                            active
                              ? 'bg-[var(--accent-primary)] text-white dark:text-[#082032] font-semibold'
                              : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5 shrink-0" />
                          <span>{t.label}</span>
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={handleSignIn}
                    className="hidden sm:inline-flex items-center gap-1.5 rounded-lg hp-btn-primary px-3 py-1.5 text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    <span>Sign in</span>
                  </button>
                </div>
              </div>

              {exampleSubTab === 'forecast' ? (
                <ForecastView
                  lakehouseName={DEFAULT_SETTINGS.lakehouseName}
                  latitude={DEFAULT_SETTINGS.latitude}
                  longitude={DEFAULT_SETTINGS.longitude}
                  onOpenMap={() => setExampleSubTab('map')}
                />
              ) : exampleSubTab === 'history' ? (
                <HistoryView
                  lakehouseName={DEFAULT_SETTINGS.lakehouseName}
                  latitude={DEFAULT_SETTINGS.latitude}
                  longitude={DEFAULT_SETTINGS.longitude}
                />
              ) : exampleSubTab === 'map' ? (
                <WeatherRoutesView
                  lakehouseName={DEFAULT_SETTINGS.lakehouseName}
                  latitude={DEFAULT_SETTINGS.latitude}
                  longitude={DEFAULT_SETTINGS.longitude}
                  savedLocations={[]}
                  user={null}
                  isFamilyViewer={false}
                  theme={theme}
                  getAuthHeaders={getAuthHeader}
                />
              ) : (
                <BriefView
                  brief={SAMPLE_BRIEF}
                  lakehouseName={DEFAULT_SETTINGS.lakehouseName}
                  isSample={true}
                  isFamilyViewer={false}
                  pubsubReady={false}
                  liveWeather={null}
                  cameras={SAMPLE_CAMERAS}
                  snowHistory={SAMPLE_SNOW_HISTORY}
                  cameraSnapshots={[]}
                  snowCamera={SAMPLE_CAMERAS.find((c) => c.isSnowReference) || SAMPLE_CAMERAS[0]}
                  snowReferenceNote={DEFAULT_SETTINGS.snowReferenceNote}
                  settings={DEFAULT_SETTINGS}
                  onRefreshBrief={() => setGuestTab('signin')}
                  onSendNow={() => setGuestTab('signin')}
                  onAnalyzeSnowPhoto={() => setGuestTab('signin')}
                  onRunAutoSnowCheck={() => setGuestTab('signin')}
                  onSnapLiveSnow={() => setGuestTab('signin')}
                  onSnapCamera={() => setGuestTab('signin')}
                  onSnapAllCameras={() => setGuestTab('signin')}
                  onWatchLive={() => setGuestTab('signin')}
                  busyAction=""
                />
              )}
            </div>
          ) : (
            <LoginView
              onSignIn={handleSignIn}
              onOpenExample={() => {
                setExampleSubTab('brief');
                setGuestTab('example');
              }}
              authReady={authReady}
              isEmbedded={isEmbedded}
              standaloneUrl={standaloneUrl}
            />
          )
        ) : activeTab === 'forecast' ? (
          <ForecastView
            lakehouseName={settings.lakehouseName || 'Lakehouse'}
            latitude={settings.latitude ?? 44.3125}
            longitude={settings.longitude ?? -74.1292}
            onOpenMap={() => setActiveTab('map')}
          />
        ) : activeTab === 'history' ? (
          <HistoryView
            lakehouseName={settings.lakehouseName || 'Lakehouse'}
            latitude={settings.latitude ?? 44.3125}
            longitude={settings.longitude ?? -74.1292}
          />
        ) : activeTab === 'map' ? (
          <WeatherRoutesView
            lakehouseName={settings.lakehouseName || 'Lakehouse'}
            latitude={settings.latitude ?? 44.3125}
            longitude={settings.longitude ?? -74.1292}
            savedLocations={savedLocations}
            user={user}
            isFamilyViewer={isFamilyViewer}
            theme={theme}
            getAuthHeaders={getAuthHeader}
            onAddSavedLocation={handleAddSavedLocation}
            onDeleteSavedLocation={handleDeleteSavedLocation}
            onUpdateHomeLocation={handleUpdateHomeLocation}
            onSetDefaultStartLocation={handleSetDefaultStartLocation}
          />
        ) : activeTab === 'brief' || isFamilyViewer ? (
          <BriefView
            brief={displayBrief}
            briefs={user ? briefs.slice(0, 7) : []}
            onSelectBriefDate={setSelectedBriefDate}
            geminiCreditsDepleted={health?.geminiApiKeyStatus === 'credits_depleted' && !health?.geminiVisionActive}
            lakehouseName={settings.lakehouseName || 'Lakehouse'}
            isSample={isSample}
            isFamilyViewer={isFamilyViewer}
            pubsubReady={Boolean(health?.pubsubTokenConfigured)}
            liveWeather={liveWeather}
            cameras={displayCameras}
            snowHistory={user ? snowHistory : SAMPLE_SNOW_HISTORY}
            cameraSnapshots={cameraSnapshots}
            snowCamera={snowCam}
            snowReferenceNote={settings.snowReferenceNote}
            settings={settings}
            onRefreshBrief={handleRefreshBrief}
            onSendNow={handleSendNow}
            onAnalyzeSnowPhoto={handleAnalyzeSnowPhoto}
            onRunAutoSnowCheck={handleRunAutoSnowCheck}
            onSnapLiveSnow={handleSnapLiveSnow}
            onSnapCamera={handleSnapCamera}
            onSnapAllCameras={handleSnapAllCameras}
            onWatchLive={setLiveCamera}
            getAuthHeaders={getAuthHeader}
            busyAction={busyAction}
          />
        ) : (
          <SetupView
            settings={settings}
            user={user}
            userEmail={user?.email || ''}
            getAuthHeaders={getAuthHeader}
            cameras={displayCameras}
            health={health}
            nestStatus={nestStatus}
            familyMembers={familyMembers}
            onSaveSettings={handleSaveSettings}
            onAddCamera={handleAddCamera}
            onDeleteCamera={handleDeleteCamera}
            onSelectSnowCamera={handleSelectSnowCamera}
            onConnectOrSyncNest={handleConnectOrSyncNest}
            onSendTestPush={(server, topic) =>
              handleTestChannel('ntfy', { overrideServer: server, overrideTopic: topic })
            }
            onSendTestEmail={(email) =>
              handleTestChannel('email', { overrideEmail: email })
            }
            onAddFamilyMember={handleAddFamilyMember}
            onToggleFamilyEmail={handleToggleFamilyEmail}
            onRemoveFamilyMember={handleRemoveFamilyMember}
            onResendFamilyInvite={handleResendFamilyInvite}
            busyAction={busyAction}
          />
        )}
      </main>

      {/* Live Camera Feed Modal */}
      {liveCamera && (
        <LiveCameraModal
          camera={liveCamera}
          getAuthHeaders={getAuthHeader}
          isFamilyViewer={isFamilyViewer}
          onSaveSnapshot={handleSaveLiveFrame}
          onClose={() => setLiveCamera(null)}
        />
      )}

      {/* iOS Add to Home Screen Modal */}
      {showIosInstallModal && (
        <div
          className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowIosInstallModal(false)}
        >
          <div
            className="hp-card rounded-2xl max-w-sm w-full p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <img src="/icon-192.png" alt="HomePulse" className="w-10 h-10 rounded-xl shadow-sm shrink-0" />
                <div>
                  <h3 className="text-sm font-bold text-[var(--text-primary)]">Install HomePulse</h3>
                  <p className="text-xs text-[var(--text-muted)]">Add to your iPhone or iPad Home Screen</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowIosInstallModal(false)}
                className="rounded-lg p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2.5 text-xs text-[var(--text-secondary)]">
              <div className="flex items-center gap-3 rounded-xl hp-well p-3">
                <Share className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
                <span>
                  1. Tap the <strong>Share</strong> button in Safari&apos;s toolbar.
                </span>
              </div>
              <div className="flex items-center gap-3 rounded-xl hp-well p-3">
                <PlusSquare className="w-4 h-4 text-[var(--accent-primary)] shrink-0" />
                <span>
                  2. Scroll down and tap <strong>Add to Home Screen</strong>.
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowIosInstallModal(false)}
              className="w-full rounded-xl hp-btn-primary py-2 text-xs font-semibold cursor-pointer"
            >
              Got it
            </button>
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 max-w-sm">
          <div
            className="rounded-xl px-4 py-3 shadow-xl border text-sm flex items-start gap-2.5 backdrop-blur-md"
            style={
              toast.type === 'success'
                ? {
                    background: '#0f172a',
                    borderColor: 'rgba(56, 189, 248, 0.3)',
                    color: '#f1f5f9',
                  }
                : {
                    background: 'var(--error-bg)',
                    borderColor: 'var(--error-border)',
                    color: 'var(--error-text)',
                  }
            }
          >
            {toast.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-[#2dd4bf] shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--accent-danger)' }} />
            )}
            <span className="flex-1">{toast.message}</span>
            <button onClick={() => setToast(null)} className="opacity-70 hover:opacity-100 cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
