import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, BackHandler, StyleSheet, View } from 'react-native';
import Constants from 'expo-constants';
import { Family } from './src/Family';
import { Guard } from './src/Guard';
import { History } from './src/History';
import { readCapabilities } from './src/capabilities';
import type { IdentityClient, MobileRole } from './src/identity';
import { createIdentityClient } from './src/identityRuntime';
import { SessionVisibility } from './src/sessionVisibility';
import { clearQrShares } from './src/qrShareRuntime';
import { registerNotifications, unregisterNotifications } from './src/notificationRuntime';
import { notificationRegistrationMessage } from './src/notificationRegistration';
import {
  currentParentRoute,
  handleBackNavigation,
  initialNavigation,
  popParentRoute,
  pushParentRoute,
  resetAuthenticatedNavigation,
  selectGuardTab,
  selectParentTab,
  setAuthScreen,
  setGuardScreen,
  type GuardTab,
  type NavigationState,
  type ParentTab,
} from './src/navigation';
import {
  BottomTabBar,
  PrivacyMaskOverlay,
  type TabItem,
} from './src/components/ui';
import { WelcomeScreen } from './src/screens/WelcomeScreen';
import { ActivateScreen } from './src/screens/ActivateScreen';
import { AccountScreen } from './src/screens/AccountScreen';
import type { Tone } from './src/theme';

const GUARD_TABS: readonly TabItem<GuardTab>[] = [
  { id: 'gate', label: 'Puerta', icon: '▣' },
  { id: 'account', label: 'Cuenta', icon: '◉' },
];

export default function App() {
  const [status, setStatus] = useState('Sin comprobar conexión. Retiros deshabilitados.');
  const [statusTone, setStatusTone] = useState<Tone>('neutral');
  const [familyEnabled, setFamilyEnabled] = useState(false);
  const [pickupEnabled, setPickupEnabled] = useState(false);
  const [operationsEnabled, setOperationsEnabled] = useState(false);
  const [pushRegistered, setPushRegistered] = useState(false);
  const pushToken = useRef<string | null>(null);
  const [invitation, setInvitation] = useState('');
  const [pending, setPending] = useState(false);
  const [role, setRole] = useState<MobileRole | null>(null);
  const [sessionVisible, setSessionVisible] = useState(false);
  const [hasActiveGuardOp, setHasActiveGuardOp] = useState(false);
  const [nav, setNav] = useState<NavigationState>(initialNavigation);

  const [identity] = useState<IdentityClient | null>(() => {
    try {
      return createIdentityClient();
    } catch {
      return null;
    }
  });

  const configured = Boolean(process.env.EXPO_PUBLIC_OIDC_REDIRECT_URI);
  const rawEnvironment = String(Constants.expoConfig?.extra?.environment ?? 'development');
  const environmentLabel =
    rawEnvironment === 'production'
      ? 'Producción'
      : rawEnvironment === 'staging'
        ? 'Ensayo'
        : 'Desarrollo';
  const pushConfigured = Constants.expoConfig?.extra?.pushConfigured === true;

  const fetchCapabilities = useCallback(async () => {
    const endpoint = process.env.EXPO_PUBLIC_API_URL;
    if (!endpoint) {
      return { family: false, pickup: false, operations: false, sawPickup: false };
    }
    const fetchJson = async (path: string) => {
      try {
        const res = await fetch(`${endpoint}${path}`, {
          cache: 'no-store',
          credentials: 'omit',
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
        });
        return res.ok ? await res.json() : null;
      } catch {
        return null;
      }
    };
    const [ops, fam, pick] = await Promise.all([
      fetchJson('/v1/operations/capabilities'),
      fetchJson('/v1/family/capabilities'),
      fetchJson('/v1/pickup/capabilities'),
    ]);
    return {
      operations: ops?.operations_enabled === true,
      family: fam?.family_enabled === true && fam?.pickup_enabled === false,
      pickup: pick?.pickup_enabled === true && pick?.synthetic_only === true,
      sawPickup: Boolean(pick),
    };
  }, []);

  const refreshCapabilities = useCallback(async () => {
    const caps = await fetchCapabilities();
    setOperationsEnabled(caps.operations);
    setFamilyEnabled(caps.family);
    setPickupEnabled(caps.pickup);
    if (caps.sawPickup) clearQrShares();
    return caps;
  }, [fetchCapabilities]);

  const [visibility] = useState(
    () =>
      new SessionVisibility(
        async () => {
          if (!identity) throw new Error('Identity unavailable');
          return identity.check();
        },
        (nextRole, visible, denied) => {
          if (nextRole !== undefined) {
            setRole(nextRole);
            if (nextRole === null) {
              setNav(prev => resetAuthenticatedNavigation(prev));
              setPushRegistered(false);
            }
          }
          setSessionVisible(visible);
          if (denied) {
            setStatus('Se requiere conexión e ingreso vigente. Retiros deshabilitados.');
            setStatusTone('warning');
          }
        },
      ),
  );

  useEffect(() => {
    if (!configured) return;
    let active = true;
    void fetchCapabilities().then(caps => {
      if (!active) return;
      setOperationsEnabled(caps.operations);
      setFamilyEnabled(caps.family);
      setPickupEnabled(caps.pickup);
      if (caps.sawPickup) clearQrShares();
    });
    visibility.start(AppState.currentState);
    const subscription = AppState.addEventListener('change', state => visibility.changed(state));
    return () => {
      active = false;
      subscription.remove();
      visibility.dispose();
    };
  }, [configured, fetchCapabilities, visibility]);

  const handlePushParentRoute = useCallback((route: Parameters<typeof pushParentRoute>[1]) => {
    setNav(prev => pushParentRoute(prev, route));
  }, []);

  const handlePopParentRoute = useCallback(() => {
    setNav(prev => popParentRoute(prev));
  }, []);

  const handleGuardNavigate = useCallback((next: Parameters<typeof setGuardScreen>[1]) => {
    setNav(prev => setGuardScreen(prev, next));
  }, []);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      const result = handleBackNavigation(nav, role, {
        hasActiveOperation: hasActiveGuardOp,
      });
      if (result.handled) setNav(result.next);
      return result.handled;
    });
    return () => subscription.remove();
  }, [nav, role, hasActiveGuardOp]);

  async function signIn(reauthenticate = false) {
    setPending(true);
    visibility.beginInteractive();
    try {
      if (!identity) throw new Error('Identity unavailable');
      const authenticatedRole = await identity.login(reauthenticate);
      const caps = await refreshCapabilities();
      visibility.finishInteractive(authenticatedRole);
      setStatus(
        caps.pickup
          ? 'Identidad validada. Ensayo de retiro solo con datos sintéticos.'
          : 'Identidad validada en línea. Retiros deshabilitados.',
      );
      setStatusTone('success');
    } catch {
      visibility.finishInteractive(null);
      setStatus('No fue posible validar la identidad. Vuelve a ingresar con MFA.');
      setStatusTone('danger');
    } finally {
      setPending(false);
    }
  }

  async function activate() {
    const token = invitation;
    setInvitation('');
    visibility.beginInteractive();
    setPending(true);
    try {
      if (!identity) throw new Error('Identity unavailable');
      await identity.activate(token);
      setStatus('Cuenta activada. Ingresa con MFA para consultar tu familia.');
      setStatusTone('success');
      setNav(prev => setAuthScreen(prev, 'welcome'));
    } catch {
      setStatus('No se pudo activar. Verifica invitación, contacto verificado y vigencia.');
      setStatusTone('danger');
    } finally {
      visibility.finishInteractive(null);
      setPending(false);
    }
  }

  async function signOut() {
    visibility.beginInteractive();
    setPending(true);
    try {
      if (identity && pushToken.current) {
        await unregisterNotifications(identity, pushToken.current).catch(() => undefined);
      }
      pushToken.current = null;
      setPushRegistered(false);
      const revoked = await identity?.logout();
      setStatus(
        revoked
          ? 'Sesión revocada y datos locales borrados.'
          : 'Datos locales borrados. Revocación en servidor sin confirmar.',
      );
      setStatusTone(revoked ? 'success' : 'warning');
    } catch {
      setStatus('Acceso local bloqueado. No fue posible confirmar el cierre de sesión.');
      setStatusTone('warning');
    } finally {
      visibility.finishInteractive(null);
      setNav(prev => setAuthScreen(resetAuthenticatedNavigation(prev), 'welcome'));
      setPending(false);
    }
  }

  async function enableNotifications() {
    if (!identity) return;
    setPending(true);
    try {
      pushToken.current = await registerNotifications(identity);
      setPushRegistered(true);
      setStatus(
        'Dispositivo registrado para avisos genéricos. Su recepción depende de la conexión y del proveedor.',
      );
      setStatusTone('success');
    } catch (error) {
      setPushRegistered(false);
      setStatus(notificationRegistrationMessage(error));
      setStatusTone('danger');
    } finally {
      setPending(false);
    }
  }

  async function checkConnection() {
    setPending(true);
    setStatus('Comprobando disponibilidad técnica. Retiros deshabilitados.');
    setStatusTone('neutral');
    try {
      const endpoint = process.env.EXPO_PUBLIC_API_URL;
      if (!endpoint) throw new Error('No endpoint');
      const response = await fetch(`${endpoint}/v1/capabilities`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok || !readCapabilities(await response.json())) {
        throw new Error('Unavailable');
      }
      const caps = await refreshCapabilities();
      setStatus(
        caps.pickup
          ? 'Conexión técnica disponible. Cada entrega sintética exige permiso en línea.'
          : 'Conexión técnica disponible. Retiros deshabilitados.',
      );
      setStatusTone('success');
    } catch {
      setStatus('Servicio no disponible. No se autoriza ningún retiro.');
      setStatusTone('danger');
    } finally {
      setPending(false);
    }
  }

  const parentTabs = useMemo<readonly TabItem<ParentTab>[]>(() => {
    const items: TabItem<ParentTab>[] = [];
    if (familyEnabled) items.push({ id: 'family', label: 'Familia', icon: '⌂' });
    if (operationsEnabled) items.push({ id: 'history', label: 'Historial', icon: '☰' });
    items.push({ id: 'account', label: 'Cuenta', icon: '◉' });
    return items;
  }, [familyEnabled, operationsEnabled]);

  const effectiveParentTab: ParentTab = parentTabs.some(t => t.id === nav.parentTab)
    ? nav.parentTab
    : parentTabs[0]?.id ?? 'account';

  const parentFooter = (
    <BottomTabBar
      items={parentTabs}
      active={effectiveParentTab}
      onSelect={tab => setNav(prev => selectParentTab(prev, tab))}
    />
  );

  const guardFooter = (
    <BottomTabBar
      items={GUARD_TABS}
      active={nav.guardTab}
      onSelect={tab => setNav(prev => selectGuardTab(prev, tab))}
    />
  );

  if (role === null) {
    if (nav.authScreen === 'activate' && configured && familyEnabled) {
      return (
        <ActivateScreen
          invitation={invitation}
          pending={pending}
          status={status}
          statusTone={statusTone}
          onChangeInvitation={setInvitation}
          onActivate={() => void activate()}
          onBack={() => setNav(prev => setAuthScreen(prev, 'welcome'))}
          onGoToSignIn={() => {
            setNav(prev => setAuthScreen(prev, 'welcome'));
            void signIn();
          }}
        />
      );
    }

    return (
      <WelcomeScreen
        environmentLabel={environmentLabel}
        configured={configured}
        familyEnabled={familyEnabled}
        pickupEnabled={pickupEnabled}
        pending={pending}
        status={status}
        statusTone={statusTone}
        onSignIn={() => void signIn()}
        onOpenActivate={() => setNav(prev => setAuthScreen(prev, 'activate'))}
        onCheckConnection={() => void checkConnection()}
      />
    );
  }

  return (
    <View style={styles.root}>
      {!sessionVisible ? (
        <PrivacyMaskOverlay message="Los datos permanecen ocultos hasta confirmar sesión y conexión vigentes." />
      ) : null}

      <View
        style={[styles.root, { display: sessionVisible ? 'flex' : 'none' }]}
        accessibilityElementsHidden={!sessionVisible}
        importantForAccessibility={sessionVisible ? 'auto' : 'no-hide-descendants'}
        pointerEvents={sessionVisible ? 'auto' : 'none'}
      >
        {role === 'PADRE' && identity ? (
          <>
            {familyEnabled ? (
              <View
                style={[
                  styles.root,
                  { display: effectiveParentTab === 'family' ? 'flex' : 'none' },
                ]}
              >
                <Family
                  identity={identity}
                  pickupEnabled={pickupEnabled}
                  photoActivity={select => visibility.photoActivity(select)}
                  route={currentParentRoute(nav)}
                  onPushRoute={handlePushParentRoute}
                  onPopRoute={handlePopParentRoute}
                  onReauthenticate={() => void signIn(true)}
                  footer={parentFooter}
                />
              </View>
            ) : null}

            {operationsEnabled && effectiveParentTab === 'history' ? (
              <History identity={identity} footer={parentFooter} />
            ) : null}

            {effectiveParentTab === 'account' ? (
              <AccountScreen
                role={role}
                environmentLabel={environmentLabel}
                familyEnabled={familyEnabled}
                pickupEnabled={pickupEnabled}
                operationsEnabled={operationsEnabled}
                pushConfigured={pushConfigured}
                pushRegistered={pushRegistered}
                pending={pending}
                status={status}
                statusTone={statusTone}
                onEnableNotifications={() => void enableNotifications()}
                onReauthenticate={() => void signIn(true)}
                onCheckConnection={() => void checkConnection()}
                onSignOut={() => void signOut()}
                footer={parentFooter}
              />
            ) : null}
          </>
        ) : null}

        {role === 'GUARDIA' && identity ? (
          <>
            {pickupEnabled ? (
              <View
                style={[styles.root, { display: nav.guardTab === 'gate' ? 'flex' : 'none' }]}
              >
                <Guard
                  identity={identity}
                  screen={nav.guardScreen}
                  onNavigate={handleGuardNavigate}
                  onActiveOperationChange={setHasActiveGuardOp}
                  onReauthenticate={() => void signIn(true)}
                  footer={guardFooter}
                />
              </View>
            ) : nav.guardTab === 'gate' ? (
              <AccountScreen
                role={role}
                environmentLabel={environmentLabel}
                familyEnabled={familyEnabled}
                pickupEnabled={pickupEnabled}
                operationsEnabled={operationsEnabled}
                pushConfigured={false}
                pushRegistered={false}
                pending={pending}
                status="El flujo de puerta está deshabilitado en este entorno."
                statusTone="warning"
                onEnableNotifications={() => undefined}
                onReauthenticate={() => void signIn(true)}
                onCheckConnection={() => void checkConnection()}
                onSignOut={() => void signOut()}
                footer={guardFooter}
              />
            ) : null}

            {nav.guardTab === 'account' ? (
              <AccountScreen
                role={role}
                environmentLabel={environmentLabel}
                familyEnabled={familyEnabled}
                pickupEnabled={pickupEnabled}
                operationsEnabled={operationsEnabled}
                pushConfigured={false}
                pushRegistered={false}
                pending={pending}
                status={status}
                statusTone={statusTone}
                onEnableNotifications={() => undefined}
                onReauthenticate={() => void signIn(true)}
                onCheckConnection={() => void checkConnection()}
                onSignOut={() => void signOut()}
                footer={guardFooter}
              />
            ) : null}
          </>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
