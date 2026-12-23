import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VOICE_LANG,
  formatAnswerForSpeech,
  getSpeechRecognitionCtor,
  isSpeechSynthesisAvailable,
  mapRecognitionError,
} from '../../client/src/utils/voiceSpeech.js';

describe('Task 26 — Voice Ask the Match helpers', () => {
  it('defaults recognition language to en-IN and detects SpeechRecognition / webkitSpeechRecognition safely', () => {
    expect(DEFAULT_VOICE_LANG).toBe('en-IN');

    class MockStd {}
    class MockWebkit {}

    expect(getSpeechRecognitionCtor(null)).toBeNull();
    expect(getSpeechRecognitionCtor({})).toBeNull();
    expect(getSpeechRecognitionCtor({ SpeechRecognition: MockStd })).toBe(MockStd);
    expect(getSpeechRecognitionCtor({ webkitSpeechRecognition: MockWebkit })).toBe(MockWebkit);
    expect(
      getSpeechRecognitionCtor({ SpeechRecognition: MockStd, webkitSpeechRecognition: MockWebkit })
    ).toBe(MockStd);
  });

  it('detects speechSynthesis availability safely', () => {
    class MockUtterance {}
    expect(isSpeechSynthesisAvailable(null)).toBe(false);
    expect(isSpeechSynthesisAvailable({})).toBe(false);
    expect(isSpeechSynthesisAvailable({ speechSynthesis: {} })).toBe(false);
    expect(
      isSpeechSynthesisAvailable({ speechSynthesis: {}, SpeechSynthesisUtterance: MockUtterance })
    ).toBe(true);
  });

  it('maps speech recognition error codes to safe, actionable user messages', () => {
    expect(mapRecognitionError('not-allowed')).toMatch(/denied/i);
    expect(mapRecognitionError('service-not-allowed')).toMatch(/denied/i);
    expect(mapRecognitionError('audio-capture')).toMatch(/no microphone/i);
    expect(mapRecognitionError('no-speech')).toMatch(/no speech/i);
    expect(mapRecognitionError('network')).toMatch(/network/i);
    expect(mapRecognitionError('aborted')).toBe('');
    expect(mapRecognitionError('unknown-code')).toMatch(/type your question/i);
  });

  it('formats cricket scores, overs, rates, and extras naturally for speech synthesis', () => {
    expect(formatAnswerForSpeech('')).toBe('');
    expect(
      formatAnswerForSpeech('Mumbai Mavericks are 84/2 in 3.4 overs (CRR 22.91, RRR 10.50).')
    ).toBe(
      'Mumbai Mavericks are 84 for 2 in 3 point 4 overs (current run rate 22.91, required run rate 10.50).'
    );
    expect(formatAnswerForSpeech('Extras: 4 (WD 3, NB 1). Top batter SR 180.0.')).toBe(
      'Extras: 4 (3 wides, 1 no-ball). Top batter strike rate 180.0.'
    );
    expect(formatAnswerForSpeech('Delhi Strikers are 142/10 after 5.0 ov.')).toBe(
      'Delhi Strikers are 142 for 10 after 5 point 0 overs.'
    );
  });
});
