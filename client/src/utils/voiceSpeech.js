export const DEFAULT_VOICE_LANG = 'en-IN';

export const getSpeechRecognitionCtor = (win = typeof window !== 'undefined' ? window : null) => {
  if (!win) return null;
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
};

export const isSpeechSynthesisAvailable = (win = typeof window !== 'undefined' ? window : null) =>
  Boolean(win && 'speechSynthesis' in win && typeof win.SpeechSynthesisUtterance === 'function');

export const mapRecognitionError = (errorCode) => {
  switch (errorCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied. You can still type your question.';
    case 'audio-capture':
      return 'No microphone was detected on this device. Please type your question.';
    case 'no-speech':
      return 'No speech was detected. Tap the microphone and try again.';
    case 'network':
      return 'Speech recognition had a network error. Please try again or type your question.';
    case 'aborted':
      return '';
    default:
      return 'Could not recognize speech. Please try again or type your question.';
  }
};

/**
 * Formats an authoritative cricket answer string for more natural text-to-speech
 * without modifying the displayed text.
 */
export const formatAnswerForSpeech = (rawText) => {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return '';
  }

  return rawText
    // Cricket scores like 142/3 or 84/10 -> "142 for 3"
    .replace(/\b(\d{1,3})\/(10|[0-9])\b/g, '$1 for $2')
    // Decimal overs like 3.4 overs / 3.4 ov -> "3 point 4 overs"
    .replace(/\b(\d{1,2})\.([0-5])\s*(?:overs?|ov\.?)\b/gi, '$1 point $2 overs')
    .replace(/\bov\.?\b/gi, 'overs')
    // Common abbreviations
    .replace(/\bCRR\b/g, 'current run rate')
    .replace(/\bRRR\b/g, 'required run rate')
    .replace(/\bSR\b(?=\s*\d)/g, 'strike rate')
    .replace(/\bWD\s+(\d+)\b/g, (_, n) => `${n} ${n === '1' ? 'wide' : 'wides'}`)
    .replace(/\bNB\s+(\d+)\b/g, (_, n) => `${n} ${n === '1' ? 'no-ball' : 'no-balls'}`)
    .replace(/\s+/g, ' ')
    .trim();
};
