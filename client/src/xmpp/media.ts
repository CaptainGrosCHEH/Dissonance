// Camera and microphone chosen in "Voix et vidéo": the same constraints for 1:1 calls, voice
// channels through the server relay and peer-to-peer (mesh) voice channels.

export type CameraQuality = 'low' | 'medium' | 'high' | 'full';

const SIZES: Record<CameraQuality, [number, number]> = { low: [640, 360], medium: [854, 480], high: [1280, 720], full: [1920, 1080] };

let prefs = { cameraId: '', quality: 'medium' as CameraQuality, micId: '' };

export function setMediaPrefs(p: Partial<typeof prefs>) {
  prefs = { ...prefs, ...p };
}

export function cameraConstraints(deviceId = prefs.cameraId): MediaTrackConstraints {
  const [width, height] = SIZES[prefs.quality] ?? SIZES.medium;
  return { width: { ideal: width }, height: { ideal: height }, frameRate: { ideal: 30, max: 30 }, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) };
}

/** Width sent through the server relay for the camera (every picture goes through the server). */
export function cameraSendWidth(): number {
  return prefs.quality === 'high' || prefs.quality === 'full' ? 1280 : 640;
}

/** A device that was unplugged: the default one rather than no call at all. */
function missing(e: any) {
  return e?.name === 'OverconstrainedError' || e?.name === 'NotFoundError' || e?.name === 'NotReadableError';
}

/** The chosen camera (the default one if it is gone). */
export async function openCamera(deviceId = prefs.cameraId): Promise<MediaStreamTrack> {
  try {
    return (await navigator.mediaDevices.getUserMedia({ video: cameraConstraints(deviceId) })).getVideoTracks()[0];
  } catch (e) {
    if (!deviceId || !missing(e)) throw e;
    return (await navigator.mediaDevices.getUserMedia({ video: cameraConstraints('') })).getVideoTracks()[0];
  }
}

/**
 * Microphone (and camera when asked) for a call. `audio` carries the processing options; the
 * chosen devices are added, and dropped again if they are no longer plugged in.
 */
export async function openMedia(audio: MediaTrackConstraints | true, video: boolean): Promise<MediaStream> {
  const mic = (id: string): MediaTrackConstraints | true => {
    const base = audio === true ? {} : { ...audio };
    if (id && !(base as any).deviceId) (base as any).deviceId = { exact: id };
    return Object.keys(base).length ? base : true;
  };
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: mic(prefs.micId), video: video ? cameraConstraints() : false });
  } catch (e) {
    if (!missing(e) || (!prefs.micId && !prefs.cameraId && audio === true)) throw e;
    const plain = audio === true ? true : Object.fromEntries(Object.entries(audio).filter(([k]) => k !== 'deviceId'));
    return navigator.mediaDevices.getUserMedia({ audio: plain, video: video ? cameraConstraints('') : false });
  }
}
