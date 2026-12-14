// The hub's setup state for React (0.26.23: moved out of WelcomePage, which now loads on first use - App needs these at once).
import { useSyncExternalStore } from 'react';
import { api } from './api';
import { getOnboarding, onboardingLoaded, setOnboarding, subscribeOnboarding } from './onboarding';
import type { Onboarding } from './onboarding';

/** The hub's setup state (null: not loaded yet, or a hub without onboarding). */
export function useOnboarding(): { ob: Onboarding | null; loaded: boolean } {
  const ob = useSyncExternalStore(subscribeOnboarding, getOnboarding);
  const loaded = useSyncExternalStore(subscribeOnboarding, onboardingLoaded);
  return { ob, loaded };
}

/** GET /api/onboarding into the shared state; a 404 (older hub) or any error = no onboarding. */
export function loadOnboarding(): Promise<void> {
  return api<Onboarding>('/api/onboarding').then(o => setOnboarding(o && typeof o === 'object' && o.steps ? o : null), () => setOnboarding(null));
}
