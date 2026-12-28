import { act, render, waitFor } from '@testing-library/react';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { api, setAccessToken } from '../src/api/client';
import { useAuthStore } from '../src/stores/authStore';
import type { AuthUser } from '../src/types/api';

/**
 * Restoring the session on page load.
 *
 * The backend rotates the refresh token on every call and treats a replayed
 * one as theft, revoking every session the user has. Two overlapping refreshes
 * send the same cookie twice, so the app must never make them. The fake server
 * below applies that same rule.
 */

const patient: AuthUser = {
  id: 'u1',
  email: 'p@example.com',
  role: 'PATIENT',
  firstName: 'Ahmed',
  lastName: 'Raza',
  timezone: 'Asia/Karachi',
  patientProfileId: 'p1',
};

let refreshCalls = 0;

async function fakeServer(config: InternalAxiosRequestConfig) {
  const respond = (status: number, data: unknown) => {
    const response = { status, statusText: '', data, headers: {}, config };
    if (status < 400) return response;
    throw new AxiosError('failed', undefined, config, null, response);
  };

  if (config.url?.includes('/auth/refresh')) {
    refreshCalls += 1;
    const replayed = refreshCalls > 1;
    await new Promise((resolve) => setTimeout(resolve, 10));
    return replayed
      ? respond(401, { code: 'REFRESH_TOKEN_REUSED' })
      : respond(200, { accessToken: 'fresh', user: patient });
  }
  return config.headers.Authorization === 'Bearer fresh'
    ? respond(200, [])
    : respond(401, { code: 'UNAUTHORIZED' });
}

describe('session restore', () => {
  const originals = [api.defaults.adapter, axios.defaults.adapter];

  beforeEach(() => {
    refreshCalls = 0;
    api.defaults.adapter = fakeServer;
    axios.defaults.adapter = fakeServer;
    setAccessToken(null);
    useAuthStore.setState({ user: null, initialising: true });
  });

  afterEach(() => {
    [api.defaults.adapter, axios.defaults.adapter] = originals;
  });

  it('refreshes once on boot, even when StrictMode runs the effect twice', async () => {
    // A public page, so no dashboard queries run alongside the restore.
    window.history.pushState({}, '', '/forgot-password');
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );

    await waitFor(() =>
      expect(useAuthStore.getState().initialising).toBe(false),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

    expect(refreshCalls).toBe(1);
    expect(useAuthStore.getState().user).toEqual(patient);
  });

  it('shares one refresh between restore and a request that got a 401', async () => {
    await Promise.all([
      useAuthStore.getState().restore(),
      api.get('/anything'),
    ]);

    expect(refreshCalls).toBe(1);
    expect(useAuthStore.getState().user).toEqual(patient);
  });
});
