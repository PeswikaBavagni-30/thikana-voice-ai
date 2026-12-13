const SILENCE_TIMEOUT_MS = 5000;

/**
 * Returns the browser SpeechRecognition constructor if available.
 */
export function getSpeechRecognitionCtor() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

export function isSpeechRecognitionSupported() {
  return Boolean(getSpeechRecognitionCtor());
}

export function isSpeechSynthesisSupported() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

/**
 * Picks the best matching SpeechSynthesisVoice for the requested BCP-47 lang
 * (e.g., te-IN -> te -> en-IN -> default).
 */
export function pickVoiceForLang(lang) {
  if (!isSpeechSynthesisSupported()) return null;
  const voices = window.speechSynthesis.getVoices() || [];
  if (voices.length === 0) return null;

  const target = (lang || 'hi-IN').toLowerCase();
  const base = target.split('-')[0];

  return (
    voices.find((v) => v.lang?.toLowerCase() === target) ||
    voices.find((v) => v.lang?.toLowerCase().startsWith(base)) ||
    voices.find((v) => v.lang?.toLowerCase() === 'en-in') ||
    voices.find((v) => v.lang?.toLowerCase().startsWith('en')) ||
    voices[0]
  );
}

/**
 * Creates a lightweight voice controller wrapping SpeechSynthesis and SpeechRecognition.
 */
/**
 * Converts a recorded clip (webm/ogg/mp4) to 16 kHz mono 16-bit WAV, the format Bhashini ASR
 * expects (Whisper accepts it too). Returns the original blob if the browser cannot decode it.
 */
export async function toWav16k(blob) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx || typeof OfflineAudioContext === 'undefined') return blob;
    const decodeCtx = new AudioCtx();
    const decoded = await decodeCtx.decodeAudioData(await blob.arrayBuffer());
    decodeCtx.close?.();
    const rate = 16000;
    const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start();
    const pcm = (await offline.startRendering()).getChannelData(0);

    const buf = new ArrayBuffer(44 + pcm.length * 2);
    const v = new DataView(buf);
    const str = (o, t) => { for (let i = 0; i < t.length; i += 1) v.setUint8(o + i, t.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE');
    str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, pcm.length * 2, true);
    for (let i = 0; i < pcm.length; i += 1) {
      const x = Math.max(-1, Math.min(1, pcm[i]));
      v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
    }
    return new Blob([buf], { type: 'audio/wav' });
  } catch (_e) {
    return blob;
  }
}

export function createVoiceEngine() {
  let activeRecognition = null;
  let silenceTimerId = null;

  function clearSilenceTimer() {
    if (silenceTimerId !== null) {
      window.clearTimeout(silenceTimerId);
      silenceTimerId = null;
    }
  }

  function stopListening() {
    clearSilenceTimer();
    if (activeRecognition) {
      try {
        activeRecognition.abort();
      } catch (_err) {
        // Ignore already-stopped errors
      }
      activeRecognition = null;
    }
  }

  /** Ends listening but keeps what was said (stopListening discards it). */
  function finishListening() {
    clearSilenceTimer();
    if (activeRecognition) {
      try {
        activeRecognition.stop();
      } catch (_err) {
        // already stopped
      }
    }
    if (activeRecorder?.state === 'recording') activeRecorder.stop();
  }

  function stopSpeaking() {
    if (isSpeechSynthesisSupported()) {
      window.speechSynthesis.cancel();
    }
  }

  function speak(text, { lang = 'hi-IN', muted = false, onEnd } = {}) {
    if (muted || !text || !isSpeechSynthesisSupported()) {
      onEnd?.();
      return;
    }

    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    const voice = pickVoiceForLang(lang);
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang;
    } else {
      utterance.lang = lang || 'en-IN';
    }
    utterance.rate = 0.98;

    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      onEnd?.();
    };

    utterance.onend = finish;
    utterance.onerror = finish;
    window.speechSynthesis.speak(utterance);
  }

  function startListening({
    lang = 'te-IN',
    onInterim,
    onFinal,
    onSilence,
    onError,
    onEnd,
    // Callers pause mid-sentence ("near Wipro Gate… before the toll plaza"): keep listening
    // and only finish after this much quiet. Short answers (yes/no) pass a smaller value.
    pauseMs = 2500,
  }) {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      onError?.('unsupported');
      return null;
    }
    stopListening();

    let fellBackToEn = false;
    let receivedFinal = false;
    let delivered = false;
    const parts = []; // final pieces, joined into one sentence
    let altFirst = [];
    let pending = ''; // heard but not finalised yet: kept if the pause ends first
    let lastConfidence = 1;
    let pauseTimerId = null;

    const clearPause = () => {
      if (pauseTimerId !== null) window.clearTimeout(pauseTimerId);
      pauseTimerId = null;
    };

    // Hands the whole sentence over once. Returns true if there was something to deliver.
    const deliver = () => {
      clearPause();
      if (delivered || !parts.length) return false;
      delivered = true;
      receivedFinal = true;
      if (pending) { parts.push(pending); altFirst = []; }
      const transcript = parts.join(' ').replace(/\s+/g, ' ').trim();
      const prefix = parts.slice(0, -1).join(' ');
      const alternatives = altFirst.length > 1
        ? altFirst.map((a) => `${prefix} ${a}`.replace(/\s+/g, ' ').trim())
        : [transcript];
      onFinal?.({ transcript, confidence: lastConfidence, alternatives });
      return true;
    };

    function launch(useLang) {
      const recognition = new Ctor();
      activeRecognition = recognition;
      recognition.lang = useLang;
      recognition.interimResults = true;
      recognition.continuous = true;
      recognition.maxAlternatives = 5;

      const finishNow = () => {
        if (deliver() && activeRecognition === recognition) {
          try { recognition.stop(); } catch (_e) { /* already stopped */ }
        }
      };
      const armPause = () => {
        clearPause();
        pauseTimerId = window.setTimeout(finishNow, pauseMs);
      };
      const armSilenceTimer = () => {
        clearSilenceTimer();
        silenceTimerId = window.setTimeout(() => {
          if (!parts.length) onSilence?.();
        }, SILENCE_TIMEOUT_MS);
      };

      armSilenceTimer();

      recognition.onspeechstart = () => {
        armSilenceTimer();
        // May be only noise, with no result to restart the countdown: restart it here, never just cancel it.
        if (parts.length) armPause();
      };

      recognition.onresult = (event) => {
        clearSilenceTimer();
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          const alt = result[0];
          if (!alt) continue;
          if (result.isFinal) {
            const text = alt.transcript.trim();
            if (text) parts.push(text);
            if (typeof alt.confidence === 'number' && alt.confidence > 0) lastConfidence = alt.confidence;
            altFirst = [];
            for (let k = 0; k < result.length; k += 1) {
              if (result[k]?.transcript) altFirst.push(result[k].transcript.trim());
            }
          } else {
            interim += alt.transcript;
          }
        }
        pending = interim.trim();
        const shown = `${parts.join(' ')} ${interim}`.replace(/\s+/g, ' ').trim();
        if (shown) onInterim?.(shown);
        armPause();
      };

      recognition.onerror = (event) => {
        clearSilenceTimer();
        if (event.error === 'language-not-supported' && !fellBackToEn && useLang !== 'en-IN') {
          fellBackToEn = true;
          launch('en-IN');
          return;
        }
        if (event.error === 'aborted') {
          return;
        }
        if (event.error === 'no-speech') {
          if (!parts.length) onSilence?.();
          return;
        }
        onError?.(event.error || 'recognition-error');
      };

      recognition.onend = () => {
        clearSilenceTimer();
        // The browser can end a session on its own (network, ~60 s limit): keep what was heard.
        if (!parts.length && pending && activeRecognition === recognition) { parts.push(pending); pending = ''; }
        deliver();
        clearPause();
        if (activeRecognition === recognition) {
          activeRecognition = null;
        }
        onEnd?.({ receivedFinal });
      };

      try {
        recognition.start();
      } catch (_e) {
        if (activeRecognition === recognition) activeRecognition = null;
        onError?.('start-failed');
      }
    }

    launch(lang || 'en-IN');
    return { stop: stopListening };
  }

  /**
   * Server STT path (Whisper / Bhashini, picked by language on the server): records one utterance with MediaRecorder,
   * auto-stops after ~2.5s of silence (or 30s max), uploads to /api/transcribe,
   * and reports through the same onFinal/onError callbacks as Web Speech.
   */
  let activeRecorder = null;
  let activeServerHandle = null;
  function startServerListening({ lang = 'te-IN', onInterim, onFinal, onError, onEnd }) {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onError?.('unsupported');
      return null;
    }
    stopListening();
    let cancelled = false;

    (async () => {
      let stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch (_e) {
        onError?.('not-allowed');
        return;
      }
      const recorder = new MediaRecorder(stream);
      activeRecorder = recorder;
      const chunks = [];
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const ctx = AudioCtx ? new AudioCtx() : null;
      let raf = null;
      if (ctx) {
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        ctx.createMediaStreamSource(stream).connect(analyser);
        const buf = new Uint8Array(analyser.fftSize);
        const started = performance.now();
        let heardSpeech = false;
        let lastLoud = performance.now();
        const tick = () => {
          analyser.getByteTimeDomainData(buf);
          let peak = 0;
          for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
          const now = performance.now();
          if (peak > 12) {
            heardSpeech = true;
            lastLoud = now;
          }
          const silentFor = now - lastLoud;
          if ((heardSpeech && silentFor > 2500) || now - started > 30000 || (!heardSpeech && now - started > 7000)) {
            if (recorder.state === 'recording') recorder.stop();
            return;
          }
          raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
      } else {
        setTimeout(() => recorder.state === 'recording' && recorder.stop(), 8000);
      }

      recorder.onstop = async () => {
        if (raf) cancelAnimationFrame(raf);
        stream.getTracks().forEach((t) => t.stop());
        ctx?.close?.();
        if (activeRecorder === recorder) activeRecorder = null;
        if (cancelled) {
          onEnd?.({ receivedFinal: false });
          return;
        }
        onInterim?.('Transcribing…');
        try {
          const raw = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
          const blob = await toWav16k(raw); // Bhashini needs 16 kHz WAV; Whisper accepts it too
          const res = await fetch(`/api/transcribe?lang=${encodeURIComponent(lang)}`, {
            method: 'POST',
            headers: { 'Content-Type': blob.type.split(';')[0] || 'audio/webm' },
            body: blob,
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.transcript) {
            onError?.(data.error || 'no-speech');
          } else {
            onFinal?.({ transcript: data.transcript, confidence: 1 });
          }
        } catch (_e) {
          onError?.('network');
        }
        onEnd?.({ receivedFinal: true });
      };

      recorder.start();
    })();

    activeServerHandle = {
      stop: () => {
        cancelled = true;
        if (activeRecorder?.state === 'recording') activeRecorder.stop();
      },
    };
    return activeServerHandle;
  }

  function stopAll() {
    stopListening();
    activeServerHandle?.stop();
    activeServerHandle = null;
  }

  return {
    speak,
    stopSpeaking,
    startListening,
    startServerListening,
    stopListening: stopAll,
    finishListening,
  };
}
