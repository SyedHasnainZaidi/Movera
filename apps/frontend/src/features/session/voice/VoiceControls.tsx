import { Button } from '../../../components/ui';
import { useVoiceStore } from '../../../stores/voiceStore';
import { isVoiceSupported } from './browserSpeaker';
import type { VoiceMode } from './voiceCoach';

const OPTIONS: { mode: VoiceMode; label: string }[] = [
  { mode: 'all', label: 'Corrections and counting' },
  { mode: 'corrections', label: 'Corrections only' },
  { mode: 'off', label: 'Off' },
];

/** Shown before the camera opens, while the patient is still at the screen. */
export function VoiceSettings({ onTest }: { onTest: () => void }) {
  const mode = useVoiceStore((s) => s.mode);
  const setMode = useVoiceStore((s) => s.setMode);

  if (!isVoiceSupported()) {
    return (
      <p className="text-sm text-stage-300">
        This browser cannot speak, so corrections will only appear on screen.
      </p>
    );
  }

  return (
    <>
      <p className="text-sm leading-relaxed text-stage-200">
        Movera tells you out loud when something needs correcting, so you do
        not have to watch the screen. Turn your volume up.
      </p>
      <div
        className="mt-3 flex flex-wrap gap-2"
        role="group"
        aria-label="Voice guidance"
      >
        {OPTIONS.map((option) => (
          <button
            key={option.mode}
            type="button"
            aria-pressed={mode === option.mode}
            onClick={() => setMode(option.mode)}
            className={`rounded-panel border px-4 py-2.5 text-sm font-medium transition-colors ${
              mode === option.mode
                ? 'border-brand-400 bg-brand-400/15 text-white'
                : 'border-white/15 bg-white/[0.03] text-stage-200 hover:border-white/30'
            }`}
          >
            {option.label}
          </button>
        ))}
        {mode !== 'off' && (
          <Button variant="console" onClick={onTest}>
            Test voice
          </Button>
        )}
      </div>
    </>
  );
}

/** One press to silence it mid-exercise, one press to bring it back. */
export function VoiceToggle() {
  const mode = useVoiceStore((s) => s.mode);
  const toggleMute = useVoiceStore((s) => s.toggleMute);
  if (!isVoiceSupported()) return null;
  return (
    <Button
      variant="console"
      onClick={toggleMute}
      aria-pressed={mode !== 'off'}
      aria-label="Voice guidance"
    >
      {mode === 'off' ? 'Voice off' : 'Voice on'}
    </Button>
  );
}
