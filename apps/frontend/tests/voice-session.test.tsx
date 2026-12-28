import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssignmentDetail } from '../src/types/api';

/** The session page, wired to a stand-in for the browser's voice. */

type SocketOptions = Parameters<
  typeof import('../src/features/session/usePoseSocket').usePoseSocket
>[0];
let socketOptions: SocketOptions;
let socketStatus = 'ready';

vi.mock('../src/features/session/usePoseSocket', () => ({
  usePoseSocket: (options: SocketOptions) => {
    socketOptions = options;
    return {
      status: socketStatus,
      error: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
      sendFrame: vi.fn(),
      isBusy: () => false,
      reset: vi.fn(),
    };
  },
}));
vi.mock('../src/features/session/useFrameSampler', () => ({
  useFrameSampler: () => ({
    start: vi.fn(),
    stop: vi.fn(),
    config: { fps: 7, width: 480 },
  }),
}));
vi.mock('../src/features/camera/useCamera', () => ({
  useCamera: () => ({
    status: 'ready',
    videoRef: { current: null },
    attachVideo: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
    devices: [],
    activeDeviceId: null,
    switchDevice: vi.fn(),
    errorMessage: null,
  }),
}));
vi.mock('react-router-dom', async () => {
  const actual =
    await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useParams: () => ({ assignmentId: 'a1' }),
    useNavigate: () => vi.fn(),
  };
});

import { api } from '../src/api/client';
import { LiveSessionPage } from '../src/pages/patient/LiveSessionPage';
import { useVoiceStore } from '../src/stores/voiceStore';

const DETAIL: AssignmentDetail = {
  id: 'a1',
  exercise: { slug: 'squat', name: 'Bodyweight Squat' },
  targetSets: 1,
  repsPerSet: 5,
  targetTotalReps: 5,
  goalType: 'REPS',
  holdSeconds: null,
  difficulty: 'EASY',
  instructions: null,
  scheduledDays: [],
  startDate: '2026-12-01',
  endDate: null,
  status: 'ACTIVE',
  exerciseDetail: {
    slug: 'squat',
    name: 'Bodyweight Squat',
    description: '',
    instructions: 'Squat.',
    recommendedView: 'SIDE',
    framingInstructions: 'Stand side-on.',
    targetBodyArea: 'Knee',
    goalType: 'REPS',
    sideMode: 'NONE',
  },
  therapistName: 'T',
  completedSessions: 0,
};

const spoken: string[] = [];
const cancel = vi.fn();

class FakeUtterance {
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  voice = null;
  lang = '';
  constructor(public text: string) {}
}

function installVoice() {
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    value: {
      getVoices: () => [],
      resume: vi.fn(),
      cancel,
      speak: (u: FakeUtterance) => {
        spoken.push(u.text);
        u.onend?.();
      },
    },
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
  spoken.length = 0;
  socketStatus = 'ready';
  localStorage.clear();
  useVoiceStore.setState({ mode: 'all', lastAudible: 'all' });
  vi.spyOn(api, 'get').mockResolvedValue({ data: DETAIL } as never);
  vi.spyOn(api, 'post').mockImplementation((async (url: string) => ({
    data: url.endsWith('/pose-ticket')
      ? { ticket: 't', expiresIn: 120 }
      : { id: 's1', status: 'CREATED', resumed: false, exercise: DETAIL.exerciseDetail },
  })) as never);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, 'speechSynthesis');
});

const page = () => (
  <MemoryRouter>
    <LiveSessionPage />
  </MemoryRouter>
);

async function goLive() {
  const user = userEvent.setup();
  const view = render(page());
  await user.click(await screen.findByRole('button', { name: 'Enable camera' }));
  await user.click(await screen.findByRole('button', { name: 'Start session' }));
  await waitFor(() => expect(api.post).toHaveBeenCalledTimes(2));
  act(() =>
    socketOptions.onSessionReady({
      sessionId: 's1',
      exercise: 'squat',
      targetSets: 1,
      repsPerSet: 5,
      targetTotalReps: 5,
      resumedFromRep: 0,
      ruleConfigVersion: 1,
      framingInstructions: '',
      recommendedView: 'SIDE',
      goalType: 'REPS',
      targetHoldSeconds: 0,
      resumedFromHeldSeconds: 0,
      side: null,
    }),
  );
  return { user, view };
}

const rep = (n: number) =>
  act(() =>
    socketOptions.onRepCompleted({
      sessionId: 's1',
      repNumber: n,
      setNumber: 1,
      correct: true,
      score: 90,
      trackingConfidence: 0.9,
      totalReps: n,
      targetTotalReps: 5,
      angleSummary: {},
      persisted: true,
    }),
  );

describe('Voice during a session', () => {
  it('speaks on the tap that starts the session, then counts', async () => {
    installVoice();
    await goLive();
    rep(1);
    rep(2);
    expect(spoken).toEqual(['Get into position', 'One', 'Two']);
  });

  it('can be silenced and brought back with one press each', async () => {
    installVoice();
    const { user } = await goLive();
    await user.click(screen.getByRole('button', { name: 'Voice guidance' }));
    rep(1);
    expect(spoken).toEqual(['Get into position']);
    expect(localStorage.getItem('movera.voice')).toBe('off');

    await user.click(screen.getByRole('button', { name: 'Voice guidance' }));
    rep(2);
    expect(spoken.at(-1)).toBe('Two');
  });

  it('says the exercise is complete, and leaving does not cut it off', async () => {
    installVoice();
    const { view } = await goLive();
    act(() =>
      socketOptions.onClosed?.({
        sessionId: 's1',
        reason: 'GOAL_REACHED',
        goalType: 'REPS',
        totalReps: 5,
        targetTotalReps: 5,
        heldSeconds: 0,
        targetHoldSeconds: 0,
      }),
    );
    expect(spoken.at(-1)).toBe('Well done. Exercise complete');
    cancel.mockClear();
    view.unmount();
    expect(cancel).not.toHaveBeenCalled();
  });

  it('warns out loud when the connection drops', async () => {
    installVoice();
    const { view } = await goLive();
    socketStatus = 'closed';
    view.rerender(page());
    expect(spoken.at(-1)).toBe('Connection lost. Please check the screen');
  });

  it('remembers "corrections only" and has a test button', async () => {
    installVoice();
    const user = userEvent.setup();
    render(page());
    await user.click(
      await screen.findByRole('button', { name: 'Corrections only' }),
    );
    expect(localStorage.getItem('movera.voice')).toBe('corrections');
    await user.click(screen.getByRole('button', { name: 'Test voice' }));
    expect(spoken).toEqual(['Keep your back straight']);
  });

  it('runs normally in a browser that cannot speak', async () => {
    await goLive();
    rep(1);
    expect(spoken).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Voice guidance' })).toBeNull();
    expect(screen.getByText('Last repetition #1')).toBeTruthy();
  });
});
