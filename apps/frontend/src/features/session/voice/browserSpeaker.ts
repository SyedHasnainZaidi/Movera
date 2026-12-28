import type { Speaker } from './voiceCoach';

/**
 * The browser's own voice.
 *
 * Free, instant and offline on most devices, at the price of sounding
 * different on each one. Recorded clips can replace this by implementing
 * Speaker; nothing else would change.
 */

export function isVoiceSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance === 'function'
  );
}

/**
 * English, and on the device itself wherever possible.
 *
 * Browsers also offer nicer-sounding ONLINE voices. Measured in Edge, those
 * took 0.3 to 2.9 seconds to start each line, by which time the patient has
 * moved on and the next count has been lost. A correction has to be prompt
 * before it is beautiful - and a local voice works without a connection.
 *
 * Read on every line rather than once: Chrome fills the list in some time
 * after the page loads, so the first call often returns nothing.
 */
export function pickVoice(
  voices: SpeechSynthesisVoice[],
): SpeechSynthesisVoice | null {
  const english = voices.filter((v) => /^en\b/i.test(v.lang.replace('_', '-')));
  const local = english.filter((v) => v.localService);
  const pool = local.length > 0 ? local : english;
  return (
    pool.find((v) => /zira|samantha/i.test(v.name)) ??
    pool.find((v) => v.default) ??
    pool.find((v) => /^en-(US|GB)/i.test(v.lang.replace('_', '-'))) ??
    pool[0] ??
    null
  );
}

export function createBrowserSpeaker(): Speaker {
  // Held here because Chrome can garbage-collect an utterance mid-sentence,
  // which silences it and means its `end` event never arrives.
  let current: SpeechSynthesisUtterance | null = null;
  let watchdog: ReturnType<typeof setTimeout> | undefined;

  return {
    speak(text, onEnd) {
      clearTimeout(watchdog);
      if (!isVoiceSupported()) {
        onEnd();
        return;
      }
      const utterance = new SpeechSynthesisUtterance(text);
      const voice = pickVoice(window.speechSynthesis.getVoices());
      if (voice) utterance.voice = voice;
      utterance.lang = voice?.lang ?? 'en-US';

      let ended = false;
      const finish = () => {
        if (ended) return;
        ended = true;
        if (current === utterance) clearTimeout(watchdog);
        onEnd();
      };
      utterance.onend = finish;
      utterance.onerror = finish;
      current = utterance;
      // Some browsers drop `end` altogether. Without this, one lost event
      // would leave the coach believing it was still talking, for good.
      watchdog = setTimeout(finish, 2500 + text.length * 120);

      window.speechSynthesis.resume();
      window.speechSynthesis.speak(utterance);
    },
    cancel() {
      clearTimeout(watchdog);
      current = null;
      if (isVoiceSupported()) window.speechSynthesis.cancel();
    },
  };
}
