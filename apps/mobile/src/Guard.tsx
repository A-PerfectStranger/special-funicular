import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Image, StyleSheet, Switch, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import type { IdentityClient } from './identity';
import { isOperationId, OnlinePermission, type PickupOperation } from './pickupState';
import { translateIncidentReason, translateOperationState } from './familyForm';
import type { GuardRoute } from './navigation';
import { AppButton, AppInput, Badge, Card, ScreenShell, StatusBanner } from './components/ui';
import { colors, radii, spacing } from './theme';

type Resolved = {
  student_name: string;
  caregiver: { name: string; document: string };
  expires_at: string;
  server_now: string;
};

type QueuedReport = {
  key: string;
  payload: { delivered: boolean; witnessed_at: string; reason: string };
};

const RECOVERY = 'pickup_operation';

export function Guard({
  identity,
  screen,
  onNavigate,
  onActiveOperationChange,
  onReauthenticate,
  footer,
}: {
  identity: IdentityClient;
  screen: GuardRoute;
  onNavigate: (next: GuardRoute) => void;
  onActiveOperationChange: (active: boolean) => void;
  onReauthenticate: () => void;
  footer: ReactNode;
}) {
  const [cameraPermission, requestCamera] = useCameraPermissions();
  const [resolved, setResolved] = useState<Resolved | null>(null);
  const [photo, setPhoto] = useState('');
  const [checks, setChecks] = useState({ student: false, caregiver: false, document: false });
  const [oid, setOid] = useState('');
  const [state, setState] = useState<PickupOperation | null>(null);
  const [allowed, setAllowed] = useState(false);
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const [busy, setBusy] = useState(false);
  const [reportPending, setReportPending] = useState(false);
  const [queuedReport, setQueuedReport] = useState<QueuedReport | null>(null);
  const [message, setMessage] = useState('Sin permiso de entrega. Escanea y verifica presencialmente.');
  const [reason, setReason] = useState('');
  const [witnessed, setWitnessed] = useState('');
  const raw = useRef('');
  const working = useRef(false);
  const detailUntil = useRef(0);
  const lastActivity = useRef(0);
  const timedOut = useRef(false);
  const [idle, setIdle] = useState(false);
  const live = useRef(true);
  const permission = useRef(new OnlinePermission());
  const report = useRef<QueuedReport | null>(null);

  useEffect(() => {
    live.current = true;
    lastActivity.current = performance.now();
    const permit = permission.current;
    SecureStore.getItemAsync(RECOVERY)
      .then(id => {
        if (live.current && isOperationId(id)) {
          setOid(id);
          onActiveOperationChange(true);
          onNavigate('operation');
        }
      })
      .catch(() => {});
    return () => {
      live.current = false;
      permit.invalidate();
      raw.current = '';
      onActiveOperationChange(false);
    };
  }, [onActiveOperationChange, onNavigate]);

  useEffect(() => {
    onActiveOperationChange(Boolean(oid));
  }, [oid, onActiveOperationChange]);

  useEffect(() => {
    if (screen !== 'verify' && (resolved || raw.current)) {
      raw.current = '';
      setResolved(null);
      setPhoto('');
    }
  }, [screen, resolved]);

  useEffect(() => {
    if (!oid || idle) return;
    let active = true;
    let polling = false;
    const permit = permission.current;
    async function poll() {
      if (polling || !active || timedOut.current) return;
      if (performance.now() - lastActivity.current >= 300000) {
        timedOut.current = true;
        permit.invalidate();
        setAllowed(false);
        setRemainingSeconds(0);
        setIdle(true);
        setResolved(null);
        setPhoto('');
        raw.current = '';
        setMessage('Inactividad de cinco minutos. Reautentica con MFA para continuar.');
        onNavigate('home');
        return;
      }
      polling = true;
      const sent = performance.now();
      try {
        const result = await identity.pickupRequest<PickupOperation>(`/v1/guard/operations/${oid}`);
        if (!active) return;
        const now = performance.now();
        permission.current.observe(result, sent, now);
        setState(result);
        setAllowed(permission.current.allowed(now));
        setRemainingSeconds(permission.current.remainingSeconds(now));
      } catch {
        if (active) {
          permission.current.invalidate();
          setAllowed(false);
          setRemainingSeconds(0);
          setMessage('Sin certeza en línea. No entregar. Recupera la misma operación.');
        }
      } finally {
        polling = false;
      }
    }
    void poll();
    const poller = setInterval(poll, 500);
    const expiry = setInterval(() => {
      if (!active) return;
      const now = performance.now();
      setAllowed(permission.current.allowed(now));
      setRemainingSeconds(permission.current.remainingSeconds(now));
    }, 100);
    return () => {
      active = false;
      clearInterval(poller);
      clearInterval(expiry);
      permit.invalidate();
    };
  }, [identity, oid, idle, onNavigate]);

  useEffect(() => {
    if (!resolved || idle) return;
    let active = true;
    let checking = false;
    function hide() {
      raw.current = '';
      setResolved(null);
      setPhoto('');
      setMessage('Validación vencida o sin certeza en línea. No entregar.');
      onNavigate('home');
    }
    const expiry = setInterval(() => {
      if (performance.now() >= detailUntil.current && active) hide();
    }, 100);
    const refresh = setInterval(async () => {
      if (checking || !active) return;
      if (performance.now() - lastActivity.current >= 300000) {
        timedOut.current = true;
        setIdle(true);
        hide();
        return;
      }
      checking = true;
      try {
        const sent = performance.now();
        const value = await identity.pickupRequest<Resolved>('/v1/guard/resolve-qr', {
          token: raw.current,
        });
        if (active) {
          detailUntil.current =
            sent + Math.max(0, Date.parse(value.expires_at) - Date.parse(value.server_now));
        }
      } catch {
        if (active) hide();
      } finally {
        checking = false;
      }
    }, 5000);
    return () => {
      active = false;
      clearInterval(expiry);
      clearInterval(refresh);
    };
  }, [identity, resolved, idle, onNavigate]);

  function touchActivity() {
    if (!timedOut.current) lastActivity.current = performance.now();
  }

  async function openScanner() {
    permission.current.invalidate();
    setAllowed(false);
    setRemainingSeconds(0);
    if (cameraPermission?.granted || (await requestCamera()).granted) {
      setMessage('Apunta la cámara al código QR presentado por el cuidador.');
      onNavigate('scanner');
    } else {
      setMessage('Se requiere permiso de cámara. No existe validación offline.');
    }
  }

  async function scan(token: string) {
    if (working.current || !/^[A-Za-z0-9_-]{43}$/.test(token)) return;
    working.current = true;
    setBusy(true);
    setResolved(null);
    setPhoto('');
    raw.current = '';
    setChecks({ student: false, caregiver: false, document: false });
    try {
      const sent = performance.now();
      const result = await identity.pickupRequest<Resolved>('/v1/guard/resolve-qr', { token });
      const image = await identity.pickupPhoto(token);
      detailUntil.current =
        sent + Math.max(0, Date.parse(result.expires_at) - Date.parse(result.server_now));
      if (performance.now() >= detailUntil.current) throw new Error('Expired');
      if (live.current) {
        raw.current = token;
        setResolved(result);
        setPhoto(image);
        setMessage('Comprueba las tres coincidencias presencialmente. Una discrepancia rechaza.');
        onNavigate('verify');
      }
    } catch {
      if (live.current) {
        setMessage('QR rechazado o servicio no disponible. No entregar.');
        onNavigate('home');
      }
    } finally {
      working.current = false;
      if (live.current) setBusy(false);
    }
  }

  async function confirm() {
    if (!raw.current || working.current) return;
    working.current = true;
    setBusy(true);
    const token = raw.current;
    raw.current = '';
    setResolved(null);
    setPhoto('');
    const id = Crypto.randomUUID();
    try {
      await SecureStore.setItemAsync(RECOVERY, id); // Before the decision can be sent.
      if (!live.current) return;
      setOid(id);
      onNavigate('operation');
      await identity.pickupRequest('/v1/guard/confirm-pickup', { token, checks }, id);
      if (live.current) {
        setMessage('Decisión registrada. Solo la habilitación vigente permite entregar.');
      }
    } catch {
      if (live.current) {
        setMessage(
          'Resultado sin confirmar. Consulta esta misma operación; no entregues ni inicies otra.',
        );
      }
    } finally {
      working.current = false;
      if (live.current) setBusy(false);
    }
  }

  async function handover(delivered: boolean) {
    setBusy(true);
    setReportPending(true);
    permission.current.invalidate();
    setAllowed(false);
    setRemainingSeconds(0);
    if (!report.current) {
      const next: QueuedReport = {
        key: Crypto.randomUUID(),
        payload: {
          delivered,
          witnessed_at: witnessed.trim() || new Date().toISOString(),
          reason: reason.trim(),
        },
      };
      report.current = next;
      setQueuedReport(next);
    }
    try {
      await identity.pickupRequest(
        `/v1/guard/operations/${oid}/report-handover`,
        report.current.payload,
        report.current.key,
      );
      if (live.current) {
        report.current = null;
        setQueuedReport(null);
        setReportPending(false);
        setMessage(
          'Hecho físico reportado. La protección del reporte se consulta aparte; el hecho se conserva.',
        );
      }
    } catch {
      if (live.current) {
        setMessage(
          'Reporte sin confirmar. Reintenta exactamente el mismo hecho; no se concede otro permiso.',
        );
      }
    } finally {
      if (live.current) setBusy(false);
    }
  }

  async function closeOperation() {
    await SecureStore.deleteItemAsync(RECOVERY);
    permission.current.invalidate();
    report.current = null;
    setQueuedReport(null);
    setAllowed(false);
    setRemainingSeconds(0);
    setReportPending(false);
    setState(null);
    setOid('');
    setReason('');
    setWitnessed('');
    setMessage('Sin permiso de entrega. Escanea y verifica presencialmente.');
    onNavigate('home');
  }

  const canHandoverNow = allowed && !busy && !reportPending;

  if (screen === 'scanner' && !oid && !idle) {
    return (
      <ScreenShell
        title="Escanear código QR"
        subtitle="Verificación en línea obligatoria"
        onBack={() => onNavigate('home')}
        onTouchStart={touchActivity}
        footer={footer}
      >
        <StatusBanner
          tone="danger"
          liveRegion="assertive"
          title="NO ENTREGAR · Sin habilitación vigente"
          message={message}
        />
        <Card title="Cámara de puerta" subtitle="Enfoca el QR mostrado por el cuidador.">
          <View style={styles.cameraWrap}>
            <CameraView
              style={styles.camera}
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              onBarcodeScanned={value => void scan(value.data)}
            />
          </View>
          <AppButton
            title="Cancelar cámara"
            variant="secondary"
            disabled={busy}
            onPress={() => onNavigate('home')}
          />
        </Card>
      </ScreenShell>
    );
  }

  if (screen === 'verify' && resolved && !idle) {
    const allChecked = Object.values(checks).every(Boolean);
    return (
      <ScreenShell
        title="Verificación presencial"
        subtitle="Comprueba identidad y cédula física"
        onBack={() => {
          raw.current = '';
          setResolved(null);
          setPhoto('');
          setMessage('Verificación cancelada sin consumir QR. No entregar.');
          onNavigate('home');
        }}
        onTouchStart={touchActivity}
        footer={footer}
      >
        <StatusBanner
          tone="danger"
          liveRegion="assertive"
          title="NO ENTREGAR · Verificación en curso"
          message={message}
        />

        <Card title={resolved.student_name} subtitle="Estudiante autorizado en este QR">
          <View style={styles.caregiverRow}>
            <Text style={styles.caregiverName}>{resolved.caregiver.name}</Text>
            <Text style={styles.caregiverDoc}>{`Documento: ${resolved.caregiver.document}`}</Text>
          </View>
          {photo ? (
            <View style={styles.photoWrap}>
              <Image
                source={{ uri: photo }}
                style={styles.photo}
                accessibilityLabel="Fotografía autenticada del cuidador"
              />
            </View>
          ) : null}
        </Card>

        <Card
          title="Tres comprobaciones obligatorias"
          subtitle="Si alguna no coincide, rechaza por discrepancia."
        >
          {(
            [
              ['student', 'Estudiante coincide presencialmente'],
              ['caregiver', 'Cuidador coincide con la fotografía'],
              ['document', 'Cédula física coincide con el documento'],
            ] as const
          ).map(([key, label]) => (
            <View key={key} style={styles.checkRow}>
              <Text style={styles.checkLabel}>{label}</Text>
              <Switch
                accessibilityLabel={label}
                value={checks[key]}
                onValueChange={value => setChecks(prev => ({ ...prev, [key]: value }))}
              />
            </View>
          ))}
        </Card>

        <View style={styles.actions}>
          <AppButton
            title="Confirmar las tres comprobaciones"
            variant="success"
            loading={busy}
            disabled={busy || !allChecked}
            onPress={() => void confirm()}
          />
          <AppButton
            title="Rechazar por discrepancia"
            variant="danger"
            disabled={busy || allChecked}
            onPress={() => void confirm()}
          />
        </View>
      </ScreenShell>
    );
  }

  if (screen === 'operation' && oid) {
    const stateInfo = translateOperationState(state?.state);
    const incidentText = translateIncidentReason(state?.incident_reason);
    return (
      <ScreenShell
        title="Operación en puerta"
        subtitle="Estado consultado en línea cada 500 ms"
        headerRight={<Badge label={stateInfo.label} tone={stateInfo.tone} />}
        onTouchStart={touchActivity}
        footer={footer}
      >
        <View
          accessibilityLiveRegion="assertive"
          style={[
            styles.permissionBanner,
            canHandoverNow ? styles.permissionBannerAllowed : styles.permissionBannerDenied,
          ]}
        >
          <Text
            style={[
              styles.permissionTitle,
              canHandoverNow ? styles.permissionTextAllowed : styles.permissionTextDenied,
            ]}
          >
            {canHandoverNow
              ? 'HABILITACIÓN VIGENTE · Entregar solo a las personas verificadas'
              : 'NO ENTREGAR · Sin habilitación vigente'}
          </Text>
          {canHandoverNow ? (
            <Text style={styles.countdown}>{`Ventana restante: ${remainingSeconds} s`}</Text>
          ) : (
            <Text style={styles.permissionSubDenied}>{message}</Text>
          )}
        </View>

        <Card title="Detalle de la operación">
          <Text style={styles.opId}>{`ID: ${oid}`}</Text>
          <View style={styles.opRow}>
            <Text style={styles.opLabel}>Estado del servidor</Text>
            <Badge label={state?.state ?? 'SIN CERTEZA'} tone={stateInfo.tone} />
          </View>
          {incidentText ? <StatusBanner tone="danger" message={incidentText} /> : null}
        </Card>

        <Card
          title="Reporte físico"
          subtitle="El hecho físico se registra aparte de la decisión digital."
        >
          {state?.report_result ? (
            <View style={styles.reportDone}>
              <Badge
                label={
                  state.report_result === 'DELIVERED'
                    ? 'Entrega física reportada'
                    : 'No entrega reportada'
                }
                tone={state.report_result === 'DELIVERED' ? 'success' : 'warning'}
              />
              <Badge
                label={
                  state.report_protected
                    ? 'Protegido en archivo WORM'
                    : 'Archivo pendiente; escalar al equipo técnico'
                }
                tone={state.report_protected ? 'success' : 'warning'}
              />
            </View>
          ) : queuedReport ? (
            <View style={styles.actions}>
              <StatusBanner
                tone="warning"
                title="Reporte pendiente de confirmación"
                message={`Tipo: ${queuedReport.payload.delivered ? 'Entrega física realizada' : 'No entrega'} · Motivo: ${queuedReport.payload.reason}. Reintenta el mismo envío para conservar idempotencia.`}
              />
              <AppButton
                title="Reintentar envío exacto del reporte"
                loading={busy}
                disabled={busy || idle}
                onPress={() => void handover(queuedReport.payload.delivered)}
              />
            </View>
          ) : (
            <View style={styles.actions}>
              <AppInput
                label="Motivo / hecho observado"
                placeholder="Describe el hecho sin incluir números de documento"
                value={reason}
                onChangeText={setReason}
                maxLength={500}
                showCounter
              />
              <AppInput
                label="Hora del hecho tardío (opcional)"
                placeholder="Instante ISO con zona horaria, solo si aplica"
                value={witnessed}
                onChangeText={setWitnessed}
                autoCapitalize="none"
                autoCorrect={false}
                helper="Reportar un hecho tardío registra una incidencia y nunca autoriza otra entrega."
              />
              <AppButton
                title="Reportar entrega física ya realizada"
                variant="success"
                loading={busy}
                disabled={busy || idle || !reason.trim()}
                onPress={() => void handover(true)}
              />
              <AppButton
                title="Reportar no entrega"
                variant="secondary"
                disabled={busy || idle || !reason.trim()}
                onPress={() => void handover(false)}
              />
            </View>
          )}
        </Card>

        <AppButton
          title="Cerrar consulta sin conceder permiso"
          variant="ghost"
          disabled={busy}
          onPress={() => void closeOperation()}
        />
      </ScreenShell>
    );
  }

  return (
    <ScreenShell
      title="Puerta · Guardia"
      subtitle="Ensayo sintético de verificación presencial"
      headerRight={<Badge label="En línea" tone="primary" />}
      onTouchStart={touchActivity}
      footer={footer}
    >
      <View
        accessibilityLiveRegion="assertive"
        style={[styles.permissionBanner, styles.permissionBannerDenied]}
      >
        <Text style={[styles.permissionTitle, styles.permissionTextDenied]}>
          NO ENTREGAR · Sin habilitación vigente
        </Text>
        <Text style={styles.permissionSubDenied}>{message}</Text>
      </View>

      {idle ? (
        <Card
          title="Sesión pausada por inactividad"
          subtitle="Han transcurrido 5 minutos sin actividad en puerta."
        >
          <AppButton title="Reautenticar con MFA" onPress={onReauthenticate} />
        </Card>
      ) : oid ? (
        <Card
          title="Operación pendiente recuperada"
          subtitle="Se detectó una operación sin cerrar en este dispositivo."
        >
          <Text style={styles.opId}>{`ID: ${oid}`}</Text>
          <AppButton
            title="Retomar consulta de operación"
            onPress={() => onNavigate('operation')}
          />
        </Card>
      ) : (
        <Card
          title="Iniciar verificación"
          subtitle="El escaneo consulta al servidor en tiempo real y no consume el QR."
        >
          <AppButton
            title="Escanear código QR"
            loading={busy}
            disabled={busy}
            onPress={() => void openScanner()}
          />
        </Card>
      )}

      <Card title="Protocolo presencial">
        <Text style={styles.step}>1. Escanea el QR vigente de tu sede asignada.</Text>
        <Text style={styles.step}>2. Verifica estudiante, fotografía del cuidador y cédula física.</Text>
        <Text style={styles.step}>
          3. Entrega únicamente mientras aparezca la franja verde HABILITACIÓN VIGENTE (30 s).
        </Text>
        <Text style={styles.step}>4. Reporta si la entrega física ocurrió o no ocurrió.</Text>
      </Card>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  permissionBanner: {
    borderRadius: radii.lg,
    borderWidth: 2,
    padding: spacing.lg,
    gap: 6,
  },
  permissionBannerAllowed: {
    backgroundColor: colors.successBg,
    borderColor: colors.success,
  },
  permissionBannerDenied: {
    backgroundColor: colors.dangerBg,
    borderColor: colors.danger,
  },
  permissionTitle: {
    fontSize: 16,
    fontWeight: '800',
  },
  permissionTextAllowed: {
    color: colors.success,
  },
  permissionTextDenied: {
    color: colors.danger,
  },
  countdown: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.success,
  },
  permissionSubDenied: {
    fontSize: 13,
    lineHeight: 19,
    color: colors.danger,
  },
  cameraWrap: {
    borderRadius: radii.md,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: colors.primary,
  },
  camera: {
    height: 290,
  },
  caregiverRow: {
    gap: 4,
  },
  caregiverName: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.text,
  },
  caregiverDoc: {
    fontSize: 14,
    color: colors.textSecondary,
  },
  photoWrap: {
    alignItems: 'center',
    paddingVertical: spacing.sm,
  },
  photo: {
    width: 190,
    height: 190,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  checkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.surfaceMuted,
  },
  checkLabel: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
    color: colors.text,
  },
  actions: {
    gap: spacing.sm,
  },
  opId: {
    fontSize: 12,
    color: colors.textMuted,
    fontFamily: 'monospace',
  },
  opRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  opLabel: {
    fontSize: 13,
    color: colors.textSecondary,
  },
  reportDone: {
    gap: spacing.sm,
  },
  step: {
    fontSize: 13,
    lineHeight: 19,
    color: colors.textSecondary,
  },
});
