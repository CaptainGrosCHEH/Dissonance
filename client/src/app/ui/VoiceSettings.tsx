// Voice and video settings: push-to-talk, microphone, noise suppression, noise gate,
// sound of the shared screen, camera (device, quality, mirror, preview).
import { useEffect, useRef, useState } from 'react';
import { store } from '../store';
import { Icon, Modal } from './common';
import { t } from '../i18n';
import { openCamera } from '../../xmpp/media';

const keyName = (code: string) => code.replace(/^Key/, '').replace(/^Digit/, '').replace('Space', t("Espace")).replace('Backquote', '²').replace(/^Control/, 'Ctrl ').replace(/^Shift/, t("Maj") + ' ').replace(/^Alt/, 'Alt ');
export const pttKeyLabel = () => keyName(store.voicePrefs.pttKey);

/** Microphone level, to set the noise gate. */
function MicMeter({ deviceId, gate }: { deviceId: string; gate: number }) {
  const [level, setLevel] = useState(0);
  const raf = useRef(0);
  useEffect(() => {
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let live = true;
    void navigator.mediaDevices?.getUserMedia({ audio: deviceId ? { deviceId: { exact: deviceId } } : true }).then((s) => {
      if (!live) return s.getTracks().forEach((t) => t.stop());
      stream = s;
      ctx = new AudioContext();
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      ctx.createMediaStreamSource(s).connect(an);
      const buf = new Float32Array(an.fftSize);
      const tick = () => {
        an.getFloatTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += v * v;
        setLevel(Math.sqrt(sum / buf.length));
        raf.current = requestAnimationFrame(tick);
      };
      tick();
    }).catch(() => {});
    return () => {
      live = false;
      cancelAnimationFrame(raf.current);
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close();
    };
  }, [deviceId]);
  const pct = (v: number) => Math.min(100, Math.round(Math.sqrt(v / 0.2) * 100));
  return (
    <div className="mic-meter" aria-label={t("Niveau du micro")}>
      <span className={'mic-level' + (gate && level < gate ? ' gated' : '')} style={{ width: pct(level) + '%' }} />
      {gate ? <span className="mic-gate" style={{ left: pct(gate) + '%' }} title={t("Seuil de la porte de bruit")} /> : null}
    </div>
  );
}

/** Live picture of the chosen camera, only while asked (the camera light stays off otherwise). */
function CameraPreview({ onDevices }: { onDevices: () => void }) {
  const p = store.voicePrefs;
  const [on, setOn] = useState(false);
  const [err, setErr] = useState('');
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    if (!on) return;
    let track: MediaStreamTrack | null = null;
    let gone = false;
    setErr('');
    void openCamera(p.cameraId).then((tr) => {
      if (gone) return tr.stop();
      track = tr;
      if (ref.current) {
        ref.current.srcObject = new MediaStream([tr]);
        void ref.current.play().catch(() => {});
      }
      onDevices(); // names of the cameras are readable once one was allowed
    }).catch((e: any) => setErr(e?.name === 'NotAllowedError' ? t("Accès à la caméra refusé : autorisez-le dans le navigateur.") : t("Caméra indisponible : ") + (e?.message ?? e)));
    return () => {
      gone = true;
      track?.stop();
    };
  }, [on, p.cameraId, p.cameraQuality]);
  return (
    <div className="camera-preview">
      {on ? <video ref={ref} className={'camera-preview-video' + (p.mirror ? ' mirror' : '')} autoPlay playsInline muted /> : <div className="camera-preview-video off"><Icon name="video" size={32} /></div>}
      {err ? <p className="error small">{err}</p> : null}
      <button type="button" className="small-btn" onClick={() => setOn(!on)}>{on ? t("Arrêter l’aperçu") : t("Tester la caméra")}</button>
    </div>
  );
}

export function VoiceSettings() {
  const p = store.voicePrefs;
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [capturing, setCapturing] = useState(false);
  const listDevices = () => void navigator.mediaDevices?.enumerateDevices().then(setDevices).catch(() => {});
  useEffect(() => {
    listDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', listDevices);
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', listDevices);
  }, []);
  const mics = devices.filter((x) => x.kind === 'audioinput');
  const cams = devices.filter((x) => x.kind === 'videoinput');
  useEffect(() => {
    if (!capturing) return;
    const on = (e: KeyboardEvent) => {
      e.preventDefault();
      if (e.code !== 'Escape') store.saveVoicePrefs({ pttKey: e.code });
      setCapturing(false);
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [capturing]);
  const close = () => (store.modal = null, store.bump());
  const gates: [number, string][] = [[0, t("désactivée")], [0.005, t("légère")], [0.015, 'moyenne'], [0.04, 'forte']];
  return (
    <Modal title={t("Voix et vidéo")} onClose={close}>
      <div className="voice-settings">
        <label>{t("Micro")}<select name="mic" value={p.deviceId} onChange={(e: any) => store.saveVoicePrefs({ deviceId: e.target.value })}>
            <option value="">{t("par défaut")}</option>
            {mics.map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || t("Micro {0}", { 0: i + 1 })}</option>)}
          </select>
        </label>
        <fieldset className="radio-list">
          <legend>{t("Mode de transmission")}</legend>
          <label className="radio"><input type="radio" name="mode" checked={p.mode === 'voice'} onChange={() => store.saveVoicePrefs({ mode: 'voice' })} />{" "}{t("Détection de la voix (micro ouvert)")}</label>
          <label className="radio"><input type="radio" name="mode" checked={p.mode === 'ptt'} onChange={() => store.saveVoicePrefs({ mode: 'ptt' })} />{" "}{t("Appuyer pour parler")}</label>
        </fieldset>
        {p.mode === 'ptt' ? (
          <div className="settings-row">
            <span>{t("Touche :")}{" "}<kbd>{capturing ? '…' : keyName(p.pttKey)}</kbd></span>
            <button type="button" className="small-btn" onClick={() => setCapturing(true)}>{capturing ? t("Appuie sur une touche") : t("Changer")}</button>
          </div>
        ) : null}
        {p.mode === 'ptt' ? <p className="muted small">{(window as any).dissonanceDesktop?.globalPtt ? t("Application de bureau : la touche fonctionne aussi quand Dissonance n’est pas au premier plan (jeu, autre application).") : t("Dans le navigateur, la touche ne fonctionne que dans l’onglet de Dissonance ; l’application de bureau (Windows, Linux) la capte partout.")}</p> : null}
        <fieldset className="radio-list">
          <legend>{t("Traitement du micro")}</legend>
          <label className="check"><input type="checkbox" checked={p.noiseSuppression} onChange={(e: any) => store.saveVoicePrefs({ noiseSuppression: e.target.checked })} />{" "}{t("Suppression du bruit")}</label>
          <label className="check"><input type="checkbox" checked={p.echoCancellation} onChange={(e: any) => store.saveVoicePrefs({ echoCancellation: e.target.checked })} />{" "}{t("Annulation de l’écho")}</label>
          <label className="check"><input type="checkbox" checked={p.autoGainControl} onChange={(e: any) => store.saveVoicePrefs({ autoGainControl: e.target.checked })} />{" "}{t("Volume automatique")}</label>
        </fieldset>
        <label>{t("Porte de bruit (n’envoie rien sous ce niveau)")}<select name="gate" value={p.gate} onChange={(e: any) => store.saveVoicePrefs({ gate: +e.target.value })}>
            {gates.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <MicMeter deviceId={p.deviceId} gate={p.gate} />
        <label className="check"><input type="checkbox" checked={p.screenAudio} onChange={(e: any) => store.saveVoicePrefs({ screenAudio: e.target.checked })} />{" "}{t("Partager aussi le son de l’écran (onglet ou écran entier selon le navigateur)")}</label>
        <fieldset className="radio-list camera-settings">
          <legend>{t("Caméra")}</legend>
          <label>{t("Appareil")}<select name="camera" value={p.cameraId} onChange={(e: any) => store.saveVoicePrefs({ cameraId: e.target.value })}>
              <option value="">{t("par défaut")}</option>
              {cams.map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || t("Caméra {0}", { 0: i + 1 })}</option>)}
            </select>
          </label>
          <label>{t("Qualité")}<select name="camera-quality" value={p.cameraQuality} onChange={(e: any) => store.saveVoicePrefs({ cameraQuality: e.target.value })}>
              <option value="low">{t("Économe (360p, connexion lente)")}</option>
              <option value="medium">{t("Normale (480p)")}</option>
              <option value="high">{t("Haute (720p)")}</option>
              <option value="full">{t("Très haute (1080p, appels à deux)")}</option>
            </select>
          </label>
          <label className="check"><input type="checkbox" name="mirror" checked={p.mirror} onChange={(e: any) => store.saveVoicePrefs({ mirror: e.target.checked })} />{" "}{t("Me voir comme dans un miroir (les autres me voient à l’endroit)")}</label>
          <CameraPreview onDevices={listDevices} />
        </fieldset>
        <p className="muted small">{t("Les réglages du micro s’appliquent à la prochaine connexion à un salon vocal ; une autre caméra est utilisée tout de suite, même en plein appel. Le volume de chaque personne se règle d’un clic droit sur elle.")}</p>
        <div className="modal-foot"><button className="primary" onClick={close}>{t("Fermer")}</button></div>
      </div>
    </Modal>
  );
}
