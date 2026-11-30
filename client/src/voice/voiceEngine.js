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
  }) {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      onError?.('unsupported');
      return null;
    }

    stopListening();

    let fellBackToEn = false;
    let receivedFinal = false;

    function launch(useLang) {
      const recognition = new Ctor();
      activeRecognition = recognition;
      recognition.lang = useLang;
      recognition.interimResults = true;
      recognition.continuous = false;
      recognition.maxAlternatives = 5;

      const armSilenceTimer = () => {
        clearSilenceTimer();
        silenceTimerId = window.setTimeout(() => {
          onSilence?.();
        }, SILENCE_TIMEOUT_MS);
      };

      armSilenceTimer();

      recognition.onspeechstart = () => {
        armSilenceTimer();
      };

      recognition.onresult = (event) => {
        armSilenceTimer();
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          const alt = result[0];
          if (!alt) continue;
          if (result.isFinal) {
            receivedFinal = true;
            clearSilenceTimer();
            const alternatives = [];
            for (let k = 0; k < result.length; k += 1) {
              if (result[k]?.transcript) alternatives.push(result[k].transcript.trim());
            }
            onFinal?.({
              transcript: alt.transcript.trim(),
              confidence: typeof alt.confidence === 'number' ? alt.confidence : 1,
              alternatives,
            });
          } else {
            interim += alt.transcript;
          }
        }
        if (interim.trim()) {
          onInterim?.(interim.trim());
        }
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
          onSilence?.();
          return;
        }
        onError?.(event.error || 'recognition-error');
      };

      recognition.onend = () => {
        clearSilenceTimer();
        if (activeRecognition === recognition) {
          activeRecognition = null;
        }
        onEnd?.({ receivedFinal });
      };

      recognition.start();
    }

    launch(lang || 'en-IN');
    return { stop: stopListening };
  }

  /**
   * Server STT path (Sarvam / Whisper): records one utterance with MediaRecorder,
   * auto-stops after ~1.4s of silence (or 12s max), uploads to /api/transcribe,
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
          if ((heardSpeech && silentFor > 1400) || now - started > 12000 || (!heardSpeech && now - started > 7000)) {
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
          const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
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
  };
}
