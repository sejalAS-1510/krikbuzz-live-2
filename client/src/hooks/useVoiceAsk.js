import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_VOICE_LANG,
  formatAnswerForSpeech,
  getSpeechRecognitionCtor,
  isSpeechSynthesisAvailable,
  mapRecognitionError,
} from '../utils/voiceSpeech.js';

const MAX_TRANSCRIPT_LENGTH = 300;

/**
 * Browser-native Web Speech API hook for Voice Ask the Match.
 * - Activates recognition only on explicit user interaction.
 * - Stores no audio and sends zero raw audio to the backend.
 * - Emits finalized transcript text at most once per recording session.
 * - Cleans up recognition and speech synthesis on unmount, offline, or tab hide.
 */
export const useVoiceAsk = ({
  lang = DEFAULT_VOICE_LANG,
  unavailable = false,
  onFinalTranscript = null,
} = {}) => {
  const recognitionSupported = Boolean(getSpeechRecognitionCtor());
  const synthesisSupported = isSpeechSynthesisAvailable();

  const [listening, setListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [finalTranscript, setFinalTranscript] = useState('');
  const [voiceError, setVoiceError] = useState('');
  const [speaking, setSpeaking] = useState(false);

  const recognitionRef = useRef(null);
  const utteranceRef = useRef(null);
  const cancelledRef = useRef(false);
  const submittedSessionRef = useRef(false);
  const finalBufferRef = useRef('');
  const onFinalRef = useRef(onFinalTranscript);
  onFinalRef.current = onFinalTranscript;

  const stopSpeaking = useCallback(() => {
    if (!isSpeechSynthesisAvailable()) {
      setSpeaking(false);
      return;
    }
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore synthesis cancel errors in restricted browser environments
    }
    utteranceRef.current = null;
    setSpeaking(false);
  }, []);

  const cleanupRecognition = useCallback((rec) => {
    if (!rec) return;
    rec.onstart = null;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    if (recognitionRef.current === rec) {
      recognitionRef.current = null;
    }
  }, []);

  const cancelListening = useCallback(() => {
    cancelledRef.current = true;
    const rec = recognitionRef.current;
    if (rec) {
      try {
        rec.abort();
      } catch {
        // Ignore abort errors on stopped sessions
      }
      cleanupRecognition(rec);
    }
    setListening(false);
    setInterimTranscript('');
  }, [cleanupRecognition]);

  const stopListening = useCallback(() => {
    const rec = recognitionRef.current;
    if (!rec) {
      setListening(false);
      return;
    }
    try {
      rec.stop();
    } catch {
      cleanupRecognition(rec);
      setListening(false);
    }
  }, [cleanupRecognition]);

  const dispatchFinalOnce = useCallback((rawText) => {
    if (cancelledRef.current || submittedSessionRef.current) {
      return;
    }
    const trimmed = String(rawText || '').trim();
    if (!trimmed) {
      return;
    }
    if (trimmed.length > MAX_TRANSCRIPT_LENGTH) {
      submittedSessionRef.current = true;
      setVoiceError(`Spoken question must be ${MAX_TRANSCRIPT_LENGTH} characters or fewer.`);
      return;
    }
    submittedSessionRef.current = true;
    setFinalTranscript(trimmed);
    setInterimTranscript('');
    onFinalRef.current?.(trimmed);
  }, []);

  const startListening = useCallback(() => {
    if (unavailable) {
      setVoiceError('Voice input is paused while offline.');
      return false;
    }

    const RecognitionCtor = getSpeechRecognitionCtor();
    if (!RecognitionCtor) {
      setVoiceError('Voice input is not supported in this browser. Please type your question.');
      return false;
    }

    // Never overlap speech synthesis or concurrent recognition sessions
    stopSpeaking();
    cancelListening();

    cancelledRef.current = false;
    submittedSessionRef.current = false;
    finalBufferRef.current = '';
    setVoiceError('');
    setInterimTranscript('');
    setFinalTranscript('');

    let rec;
    try {
      rec = new RecognitionCtor();
    } catch {
      setVoiceError('Could not start voice recognition. Please type your question.');
      return false;
    }

    rec.lang = lang;
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    recognitionRef.current = rec;

    rec.onstart = () => {
      if (recognitionRef.current !== rec || cancelledRef.current) return;
      setListening(true);
    };

    rec.onresult = (event) => {
      if (recognitionRef.current !== rec || cancelledRef.current) return;

      let interim = '';
      let finals = '';
      for (let i = 0; i < event.results.length; i += 1) {
        const result = event.results[i];
        const text = result?.[0]?.transcript || '';
        if (result.isFinal) {
          finals += `${text} `;
        } else {
          interim += text;
        }
      }

      const trimmedInterim = interim.trim();
      const trimmedFinals = finals.trim();
      setInterimTranscript(trimmedInterim);

      if (trimmedFinals) {
        finalBufferRef.current = trimmedFinals;
        setFinalTranscript(trimmedFinals);
      }
    };

    rec.onerror = (event) => {
      if (recognitionRef.current !== rec) return;
      const msg = mapRecognitionError(event?.error);
      if (msg) {
        setVoiceError(msg);
      }
      if (event?.error === 'aborted') {
        cancelledRef.current = true;
      }
      setListening(false);
      setInterimTranscript('');
    };

    rec.onend = () => {
      if (recognitionRef.current !== rec) return;
      const finalText = finalBufferRef.current.trim();
      cleanupRecognition(rec);
      setListening(false);
      setInterimTranscript('');

      if (!cancelledRef.current && finalText) {
        dispatchFinalOnce(finalText);
      }
    };

    try {
      rec.start();
      setListening(true);
      return true;
    } catch {
      cleanupRecognition(rec);
      setListening(false);
      setVoiceError('Could not access microphone. Please try again or type your question.');
      return false;
    }
  }, [cancelListening, cleanupRecognition, dispatchFinalOnce, lang, stopSpeaking, unavailable]);

  const speak = useCallback(
    (text) => {
      if (!isSpeechSynthesisAvailable()) {
        return false;
      }
      const spokenText = formatAnswerForSpeech(text);
      if (!spokenText) {
        return false;
      }

      // Stop any previous speech before starting another answer
      stopSpeaking();

      try {
        const utterance = new window.SpeechSynthesisUtterance(spokenText);
        utterance.lang = lang;
        utterance.rate = 1;
        utterance.pitch = 1;

        utterance.onstart = () => {
          if (utteranceRef.current === utterance) {
            setSpeaking(true);
          }
        };
        utterance.onend = () => {
          if (utteranceRef.current === utterance) {
            utteranceRef.current = null;
            setSpeaking(false);
          }
        };
        utterance.onerror = () => {
          if (utteranceRef.current === utterance) {
            utteranceRef.current = null;
            setSpeaking(false);
          }
        };

        utteranceRef.current = utterance;
        setSpeaking(true);
        window.speechSynthesis.speak(utterance);
        return true;
      } catch {
        utteranceRef.current = null;
        setSpeaking(false);
        return false;
      }
    },
    [lang, stopSpeaking]
  );

  // Stop voice sessions whenever offline/unavailable
  useEffect(() => {
    if (unavailable) {
      cancelListening();
      stopSpeaking();
    }
  }, [cancelListening, stopSpeaking, unavailable]);

  // Stop recognition and speech when tab becomes hidden or component unmounts
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        cancelListening();
        stopSpeaking();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      cancelListening();
      stopSpeaking();
    };
  }, [cancelListening, stopSpeaking]);

  return {
    recognitionSupported,
    synthesisSupported,
    listening,
    speaking,
    interimTranscript,
    finalTranscript,
    voiceError,
    setVoiceError,
    startListening,
    stopListening,
    cancelListening,
    speak,
    stopSpeaking,
  };
};
