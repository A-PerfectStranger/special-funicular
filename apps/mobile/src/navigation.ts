import type { MobileRole } from './identity.ts';

export type AuthScreen = 'welcome' | 'activate';
export type ParentTab = 'family' | 'history' | 'account';
export type GuardTab = 'gate' | 'account';

export type ParentRoute =
  | { name: 'students' }
  | { name: 'student-detail'; studentId: string }
  | { name: 'caregiver-form'; studentId: string; mode: 'create' | 'edit'; caregiverId?: string }
  | { name: 'authorization-form'; studentId: string; caregiverId: string }
  | { name: 'qr'; studentId: string; authorizationId: string };

export type GuardRoute = 'home' | 'scanner' | 'verify' | 'operation';

export type NavigationState = {
  authScreen: AuthScreen;
  parentTab: ParentTab;
  parentStack: ParentRoute[];
  guardTab: GuardTab;
  guardScreen: GuardRoute;
};

export function initialNavigation(): NavigationState {
  return {
    authScreen: 'welcome',
    parentTab: 'family',
    parentStack: [{ name: 'students' }],
    guardTab: 'gate',
    guardScreen: 'home',
  };
}

export function resetAuthenticatedNavigation(state: NavigationState): NavigationState {
  return {
    authScreen: state.authScreen,
    parentTab: 'family',
    parentStack: [{ name: 'students' }],
    guardTab: 'gate',
    guardScreen: 'home',
  };
}

export function setAuthScreen(state: NavigationState, authScreen: AuthScreen): NavigationState {
  return { ...state, authScreen };
}

export function selectParentTab(state: NavigationState, tab: ParentTab): NavigationState {
  if (tab === 'family' && state.parentTab === 'family' && state.parentStack.length > 1) {
    return { ...state, parentStack: [{ name: 'students' }] };
  }
  return { ...state, parentTab: tab };
}

export function pushParentRoute(state: NavigationState, route: ParentRoute): NavigationState {
  return {
    ...state,
    parentTab: 'family',
    parentStack: [...state.parentStack, route],
  };
}

export function popParentRoute(state: NavigationState): NavigationState {
  if (state.parentStack.length <= 1) return state;
  return {
    ...state,
    parentStack: state.parentStack.slice(0, -1),
  };
}

export function currentParentRoute(state: NavigationState): ParentRoute {
  return state.parentStack[state.parentStack.length - 1] ?? { name: 'students' };
}

export function selectGuardTab(state: NavigationState, tab: GuardTab): NavigationState {
  return { ...state, guardTab: tab };
}

export function setGuardScreen(state: NavigationState, guardScreen: GuardRoute): NavigationState {
  return { ...state, guardTab: 'gate', guardScreen };
}

export function handleBackNavigation(
  state: NavigationState,
  role: MobileRole | null,
  options: { hasActiveOperation?: boolean } = {},
): { next: NavigationState; handled: boolean } {
  if (role === null) {
    if (state.authScreen === 'activate') {
      return { next: setAuthScreen(state, 'welcome'), handled: true };
    }
    return { next: state, handled: false };
  }

  if (role === 'PADRE') {
    if (state.parentTab === 'family' && state.parentStack.length > 1) {
      return { next: popParentRoute(state), handled: true };
    }
    if (state.parentTab !== 'family') {
      return { next: selectParentTab(state, 'family'), handled: true };
    }
    return { next: state, handled: false };
  }

  if (state.guardTab !== 'gate') {
    return { next: selectGuardTab(state, 'gate'), handled: true };
  }
  if (state.guardScreen === 'scanner' || state.guardScreen === 'verify') {
    return { next: setGuardScreen(state, 'home'), handled: true };
  }
  if (state.guardScreen === 'operation') {
    if (options.hasActiveOperation) {
      // Keep the guard on the live operation screen until they explicitly close it.
      return { next: state, handled: true };
    }
    return { next: setGuardScreen(state, 'home'), handled: true };
  }
  return { next: state, handled: false };
}
