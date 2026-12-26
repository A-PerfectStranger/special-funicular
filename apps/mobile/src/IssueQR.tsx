import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import * as Crypto from 'expo-crypto';
import * as Sharing from 'expo-sharing';
import { File, Paths } from 'expo-file-system';
import QRCode from 'react-native-qrcode-svg';
import type { IdentityClient } from './identity';
import { finishQrShare } from './qrShareRuntime';
import {
  computeIssueCandidate,
  formatQrIssueError,
  formatTimestampInTimezone,
  type AuthorizationSlot,
} from './familyForm';
import { AppButton, Badge, Card, ScreenShell, StatusBanner } from './components/ui';
import { colors, radii, spacing, type Tone } from './theme';

type Issued = { qr: string | null; episode_id: string; valid_from: string; expires_at: string };

export function IssueQR({
  identity,
  authorization,
  schedule,
  timezone,
  studentName,
  caregiverName,
  onBack,
  onReauthenticate,
  footer,
}: {
  identity: IdentityClient;
  authorization: string;
  schedule: AuthorizationSlot[];
  timezone: string;
  studentName: string;
  caregiverName: string;
  onBack: () => void;
  onReauthenticate: () => void;
  footer: ReactNode;
}) {
  const slotInfos = useMemo(
    () => schedule.map(slot => ({ slot, candidate: computeIssueCandidate(slot) })),
    [schedule],
  );
  const firstReadyIndex = slotInfos.findIndex(item => item.candidate.status === 'ready');
  const [selectedIndex, setSelectedIndex] = useState(firstReadyIndex >= 0 ? firstReadyIndex : 0);
  const [rescheduleIndex, setRescheduleIndex] = useState(
    firstReadyIndex >= 0 ? firstReadyIndex : 0,
  );
  const [value, setValue] = useState<Issued | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(
    'Emite con MFA reciente (<= 5 min), desde ahora y hasta 24 horas antes del inicio.',
  );
  const [messageTone, setMessageTone] = useState<Tone>('neutral');
  const [showReschedule, setShowReschedule] = useState(false);
  const qr = useRef<{ toDataURL: (callback: (data: string) => void) => void } | null>(null);
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  async function issueForSlot(slot: AuthorizationSlot, reschedule = false) {
    const candidate = computeIssueCandidate(slot, Date.now());
    if (candidate.status === 'expired') {
      setMessage('Ese horario ya venció o queda muy poco tiempo. Selecciona un horario futuro.');
      setMessageTone('warning');
      return;
    }
    if (candidate.status === 'too_early') {
      setMessage('Ese horario inicia en más de 24 horas. Solo puedes emitir el QR desde 24 h antes.');
      setMessageTone('warning');
      return;
    }
    await issue(candidate.validFromIso, reschedule);
  }

  async function issue(fromIso: string, reschedule = false) {
    if (!fromIso) return;
    setBusy(true);
    setValue(null);
    setMessage(reschedule ? 'Reprogramando episodio en servidor…' : 'Emitiendo QR en servidor…');
    setMessageTone('neutral');
    try {
      const result = await identity.pickupRequest<Issued>(
        `/v1/authorizations/${authorization}/${reschedule ? 'reschedule' : 'issue-qr'}`,
        { valid_from: fromIso, ...(reschedule && value ? { episode_id: value.episode_id } : {}) },
        Crypto.randomUUID(),
      );
      if (!live.current) return;
      setValue(result);
      setShowReschedule(false);
      if (result.qr) {
        setMessage('QR emitido. La entrega exige validación presencial y permiso en línea.');
        setMessageTone('success');
      } else {
        setMessage('Respuesta recuperada sin QR. Emite una renovación para compartirlo.');
        setMessageTone('warning');
      }
    } catch (error) {
      if (live.current) {
        setMessage(formatQrIssueError(error));
        setMessageTone('danger');
      }
    } finally {
      if (live.current) setBusy(false);
    }
  }

  async function share() {
    setBusy(true);
    const file = new File(Paths.cache, `pickup-share-${Crypto.randomUUID()}.png`);
    let handedOff = false;
    try {
      if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing unavailable');
      const data = await new Promise<string>((resolve, reject) => {
        if (!qr.current) {
          reject(new Error('QR unavailable'));
          return;
        }
        qr.current.toDataURL(resolve);
      });
      file.write(data, { encoding: 'base64' });
      await Sharing.shareAsync(file.uri, {
        mimeType: 'image/png',
        dialogTitle: 'Compartir QR con el cuidador',
      });
      handedOff = true;
    } catch {
      if (live.current) {
        setMessage('No fue posible compartir el QR.');
        setMessageTone('danger');
      }
    } finally {
      try {
        finishQrShare(file, handedOff);
      } catch {
        if (live.current) {
          setValue(null);
          setMessage(
            'No se pudo borrar el archivo temporal. QR oculto; renueva antes de compartir de nuevo.',
          );
          setMessageTone('danger');
        }
      }
      if (live.current) setBusy(false);
    }
  }

  const selectedSlot = slotInfos[selectedIndex]?.slot;
  const rescheduleSlot = slotInfos[rescheduleIndex]?.slot;

  return (
    <ScreenShell
      title="Código QR de retiro"
      subtitle={`${studentName} · ${caregiverName}`}
      onBack={onBack}
      headerRight={<Badge label={timezone} tone="primary" />}
      footer={footer}
    >
      <StatusBanner
        message={message}
        tone={messageTone}
        actionLabel={messageTone === 'danger' ? 'Reautenticar con MFA' : undefined}
        onAction={messageTone === 'danger' ? onReauthenticate : undefined}
      />

      {value?.qr ? (
        <Card
          title="QR listo para compartir"
          subtitle="El QR es opaco y no contiene datos personales del menor."
          right={<Badge label="Vigente" tone="success" />}
        >
          <View style={styles.qrFrame}>
            <QRCode
              value={value.qr}
              size={200}
              quietZone={24}
              getRef={(ref: { toDataURL: (callback: (data: string) => void) => void }) => {
                qr.current = ref;
              }}
            />
          </View>
          <View style={styles.metaBox}>
            <Text style={styles.metaLine}>
              {`Inicio válido: ${formatTimestampInTimezone(value.valid_from, timezone)}`}
            </Text>
            <Text style={styles.metaLine}>
              {`Vence: ${formatTimestampInTimezone(value.expires_at, timezone)}`}
            </Text>
            <Text style={styles.metaHint}>
              Renovar sustituye atómicamente el código anterior conservando el mismo vencimiento.
            </Text>
          </View>

          <View style={styles.actions}>
            <AppButton
              title="Compartir imagen QR"
              loading={busy}
              disabled={busy}
              onPress={share}
            />
            <AppButton
              title="Renovar QR (invalidar anterior)"
              variant="secondary"
              disabled={busy}
              onPress={() => void issue(value.valid_from, false)}
            />
            <AppButton
              title={showReschedule ? 'Ocultar reprogramación' : 'Reprogramar a otro horario'}
              variant="secondary"
              disabled={busy}
              onPress={() => setShowReschedule(prev => !prev)}
            />
            <AppButton
              title="Ocultar QR"
              variant="ghost"
              disabled={busy}
              onPress={() => setValue(null)}
            />
          </View>

          {showReschedule ? (
            <View style={styles.rescheduleBox}>
              <Text style={styles.sectionTitle}>Selecciona el nuevo horario</Text>
              <View style={styles.slotList}>
                {slotInfos.map(({ slot, candidate }, index) => {
                  const chosen = rescheduleIndex === index;
                  return (
                    <Pressable
                      key={`resched-${slot.from}-${index}`}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: chosen }}
                      onPress={() => setRescheduleIndex(index)}
                      style={[styles.slotItem, chosen && styles.slotItemSelected]}
                    >
                      <Text style={[styles.slotText, chosen && styles.slotTextSelected]}>
                        {`${formatTimestampInTimezone(slot.from, timezone)} — ${formatTimestampInTimezone(slot.until, timezone)}`}
                      </Text>
                      <Badge
                        label={
                          candidate.status === 'ready'
                            ? candidate.startsSoon
                              ? 'Disponible ahora'
                              : 'Listo (<= 24 h)'
                            : candidate.status === 'too_early'
                              ? 'Disponible desde 24 h antes'
                              : 'Vencido'
                        }
                        tone={
                          candidate.status === 'ready'
                            ? 'success'
                            : candidate.status === 'too_early'
                              ? 'warning'
                              : 'danger'
                        }
                      />
                    </Pressable>
                  );
                })}
              </View>
              <AppButton
                title="Confirmar reprogramación"
                disabled={busy || !rescheduleSlot}
                onPress={() => {
                  if (rescheduleSlot) void issueForSlot(rescheduleSlot, true);
                }}
              />
            </View>
          ) : null}
        </Card>
      ) : (
        <Card
          title="Selecciona el horario a emitir"
          subtitle="Si el horario ya comenzó, el QR se emitirá automáticamente para iniciar en 15 segundos."
        >
          <View style={styles.slotList}>
            {slotInfos.map(({ slot, candidate }, index) => {
              const chosen = selectedIndex === index;
              return (
                <Pressable
                  key={`slot-${slot.from}-${index}`}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: chosen }}
                  onPress={() => setSelectedIndex(index)}
                  style={[styles.slotItem, chosen && styles.slotItemSelected]}
                >
                  <Text style={[styles.slotText, chosen && styles.slotTextSelected]}>
                    {`${formatTimestampInTimezone(slot.from, timezone)} — ${formatTimestampInTimezone(slot.until, timezone)}`}
                  </Text>
                  <Badge
                    label={
                      candidate.status === 'ready'
                        ? candidate.startsSoon
                          ? 'Disponible ahora (en curso)'
                          : 'Listo para emitir'
                        : candidate.status === 'too_early'
                          ? 'Faltan > 24 h'
                          : 'Vencido'
                    }
                    tone={
                      candidate.status === 'ready'
                        ? 'success'
                        : candidate.status === 'too_early'
                          ? 'warning'
                          : 'danger'
                    }
                  />
                </Pressable>
              );
            })}
          </View>
          <AppButton
            title="Emitir / renovar QR"
            loading={busy}
            disabled={busy || !selectedSlot}
            onPress={() => {
              if (selectedSlot) void issueForSlot(selectedSlot, false);
            }}
          />
        </Card>
      )}
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  qrFrame: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.white,
    padding: spacing.md,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  metaBox: {
    backgroundColor: colors.surfaceMuted,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: 4,
  },
  metaLine: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.text,
  },
  metaHint: {
    fontSize: 12,
    color: colors.textSecondary,
    marginTop: 4,
    lineHeight: 17,
  },
  actions: {
    gap: spacing.sm,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.text,
  },
  rescheduleBox: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: spacing.md,
    gap: spacing.sm,
  },
  slotList: {
    gap: spacing.sm,
  },
  slotItem: {
    padding: spacing.md,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
    gap: spacing.xs,
  },
  slotItemSelected: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySoft,
  },
  slotText: {
    fontSize: 13,
    color: colors.text,
  },
  slotTextSelected: {
    fontWeight: '700',
    color: colors.primary,
  },
});
