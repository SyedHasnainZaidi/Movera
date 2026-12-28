import { create } from 'zustand';
import type { VoiceMode } from '../features/session/voice/voiceCoach';

const STORAGE_KEY = 'movera.voice';
const MODES: VoiceMode[] = ['all', 'corrections', 'off'];

/**
 * How much the voice says, remembered on this device.
 *
 * On by default: a patient who has walked two metres away from the screen is
 * exactly the person who cannot come back to find the setting.
 */
interface VoiceState {
  mode: VoiceMode;
  /** What to return to when a muted voice is switched back on. */
  lastAudible: Exclude<VoiceMode, 'off'>;
  setMode: (mode: VoiceMode) => void;
  toggleMute: () => void;
}

function storedMode(): VoiceMode {
  try {
    const value = localStorage.getItem(STORAGE_KEY) as VoiceMode | null;
    return value && MODES.includes(value) ? value : 'all';
  } catch {
    return 'all'; // private browsing: works, just is not remembered
  }
}

const initial = storedMode();

export const useVoiceStore = create<VoiceState>((set, get) => ({
  mode: initial,
  lastAudible: initial === 'off' ? 'all' : initial,

  setMode: (mode) => {
    try {
      localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      /* see storedMode */
    }
    set(mode === 'off' ? { mode } : { mode, lastAudible: mode });
  },

  toggleMute: () => {
    const { mode, lastAudible, setMode } = get();
    setMode(mode === 'off' ? lastAudible : 'off');
  },
}));
