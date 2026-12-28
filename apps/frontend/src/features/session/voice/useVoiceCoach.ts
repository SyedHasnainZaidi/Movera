import { useEffect, useState } from 'react';
import { useVoiceStore } from '../../../stores/voiceStore';
import { createBrowserSpeaker } from './browserSpeaker';
import { VoiceCoach } from './voiceCoach';

/**
 * One coach for the life of the session page.
 *
 * The returned object never changes identity, so the page's frame callbacks
 * can use it without being re-created several times a second.
 */
export function useVoiceCoach(): VoiceCoach {
  const [coach] = useState(() => new VoiceCoach(createBrowserSpeaker()));
  const mode = useVoiceStore((s) => s.mode);

  useEffect(() => coach.setMode(mode), [coach, mode]);
  useEffect(() => () => coach.dispose(), [coach]);

  return coach;
}
