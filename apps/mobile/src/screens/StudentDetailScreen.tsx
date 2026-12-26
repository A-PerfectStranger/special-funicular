import { useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  formatTimestampInTimezone,
  formatWeekday,
  type Authorization,
  type Caregiver,
  type FamilyRecords,
  type Student,
} from '../familyForm';
import { AppButton, Badge, Card, EmptyState, ScreenShell, StatusBanner } from '../components/ui';
import { colors, radii, spacing } from '../theme';

export function StudentDetailScreen({
  student,
  records,
  pickupEnabled,
  busy,
  message,
  messageTone,
  onBack,
  onRefresh,
  onReauthenticate,
  onAddCaregiver,
  onEditCaregiver,
  onAuthorizeCaregiver,
  onOpenQr,
  onRevokeAuthorization,
  footer,
}: {
  student: Student;
  records: FamilyRecords;
  pickupEnabled: boolean;
  busy: boolean;
  message: string;
  messageTone: 'neutral' | 'primary' | 'success' | 'warning' | 'danger';
  onBack: () => void;
  onRefresh: () => void;
  onReauthenticate: () => void;
  onAddCaregiver: () => void;
  onEditCaregiver: (caregiver: Caregiver) => void;
  onAuthorizeCaregiver: (caregiver: Caregiver) => void;
  onOpenQr: (authorization: Authorization) => void;
  onRevokeAuthorization: (authorization: Authorization) => void;
  footer: ReactNode;
}) {
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);

  return (
    <ScreenShell
      title={student.name}
      subtitle={`Zona horaria: ${student.timezone}`}
      onBack={onBack}
      headerRight={
        <Badge
          label={student.principal ? 'Principal' : 'Consulta'}
          tone={student.principal ? 'primary' : 'neutral'}
        />
      }
      footer={footer}
    >
      {message ? (
        <StatusBanner
          message={message}
          tone={messageTone}
          actionLabel={messageTone === 'danger' ? 'Reautenticar con MFA' : undefined}
          onAction={messageTone === 'danger' ? onReauthenticate : undefined}
        />
      ) : null}

      <StatusBanner
        tone={student.principal ? 'primary' : 'neutral'}
        message={
          student.principal
            ? 'Eres el vínculo principal: puedes gestionar cuidadores, autorizaciones y códigos QR con MFA reciente.'
            : 'Vínculo secundario: acceso de solo consulta. Solo el vínculo principal puede autorizar retiros.'
        }
      />

      <Card
        title="Ventanas escolares"
        subtitle="Horarios definidos por la escuela (solo lectura)"
        right={
          <AppButton title="Actualizar" variant="ghost" compact disabled={busy} onPress={onRefresh} />
        }
      >
        {student.windows.length === 0 ? (
          <Text style={styles.muted}>Sin ventanas escolares configuradas.</Text>
        ) : (
          <View style={styles.windowList}>
            {student.windows.map((w, index) => (
              <View key={`${w.weekday}-${w.from}-${w.until}-${index}`} style={styles.windowRow}>
                <Badge label={formatWeekday(w.weekday)} tone="neutral" />
                <View style={styles.windowInfo}>
                  <Text style={styles.windowHours}>{`${w.from} – ${w.until}`}</Text>
                  <Text style={styles.windowDates}>{`${w.start_date} a ${w.end_date}`}</Text>
                </View>
              </View>
            ))}
          </View>
        )}
      </Card>

      <Card
        title={`Cuidadores (${records.caregivers.length})`}
        subtitle="Personas autorizables para retirar presencialmente con cédula física"
        right={
          student.principal ? (
            <AppButton
              title="+ Nuevo"
              compact
              disabled={busy}
              onPress={onAddCaregiver}
            />
          ) : undefined
        }
      >
        {records.caregivers.length === 0 ? (
          <EmptyState
            title="Sin cuidadores registrados"
            description={
              student.principal
                ? 'Registra un cuidador con nombre, documento y fotografía para poder autorizar retiros.'
                : 'Aún no hay cuidadores registrados para este estudiante.'
            }
          />
        ) : (
          <View style={styles.itemList}>
            {records.caregivers.map(caregiver => (
              <View key={caregiver.id} style={styles.itemCard}>
                <View style={styles.itemHeader}>
                  <View style={styles.itemTitleCol}>
                    <Text style={styles.itemTitle}>{caregiver.name}</Text>
                    <Text style={styles.itemMeta}>
                      {`Documento: ${caregiver.document} · v${caregiver.version}`}
                    </Text>
                  </View>
                </View>
                {student.principal ? (
                  <View style={styles.rowActions}>
                    <View style={styles.actionFlex}>
                      <AppButton
                        title="Autorizar"
                        compact
                        disabled={busy || !student.can_authorize}
                        onPress={() => onAuthorizeCaregiver(caregiver)}
                      />
                    </View>
                    <View style={styles.actionFlex}>
                      <AppButton
                        title="Editar"
                        variant="secondary"
                        compact
                        disabled={busy}
                        onPress={() => onEditCaregiver(caregiver)}
                      />
                    </View>
                  </View>
                ) : null}
              </View>
            ))}
          </View>
        )}
      </Card>

      <Card
        title={`Autorizaciones (${records.authorizations.length})`}
        subtitle="Cada autorización define las fechas permitidas dentro del horario escolar"
      >
        {records.authorizations.length === 0 ? (
          <EmptyState
            title="Sin autorizaciones"
            description="Selecciona un cuidador para crear una autorización por fecha o recurrencia."
          />
        ) : (
          <View style={styles.itemList}>
            {records.authorizations.map(auth => {
              const caregiverName =
                records.caregivers.find(c => c.id === auth.caregiver_id)?.name ?? 'Cuidador';
              const confirming = confirmRevokeId === auth.id;
              return (
                <View key={auth.id} style={styles.itemCard}>
                  <View style={styles.itemHeader}>
                    <View style={styles.itemTitleCol}>
                      <Text style={styles.itemTitle}>{caregiverName}</Text>
                      <Text style={styles.itemMeta}>
                        {`${auth.schedule.length} fecha(s) programada(s)`}
                      </Text>
                    </View>
                    <Badge
                      label={auth.revoked ? 'Revocada' : 'Registrada'}
                      tone={auth.revoked ? 'danger' : 'success'}
                    />
                  </View>

                  <View style={styles.scheduleList}>
                    {auth.schedule.slice(0, 5).map((slot, idx) => (
                      <Text key={`${slot.from}-${idx}`} style={styles.scheduleText}>
                        {`${formatTimestampInTimezone(slot.from, student.timezone)} — ${formatTimestampInTimezone(slot.until, student.timezone)}`}
                      </Text>
                    ))}
                    {auth.schedule.length > 5 ? (
                      <Text style={styles.muted}>
                        {`+${auth.schedule.length - 5} fecha(s) adicional(es)`}
                      </Text>
                    ) : null}
                  </View>

                  {student.principal && !auth.revoked ? (
                    <View style={styles.authActions}>
                      {pickupEnabled ? (
                        <AppButton
                          title="Emitir / Ver código QR"
                          compact
                          disabled={busy}
                          onPress={() => onOpenQr(auth)}
                        />
                      ) : null}
                      {confirming ? (
                        <View style={styles.confirmBox}>
                          <Text style={styles.confirmText}>
                            ¿Confirmas revocar esta autorización? Los códigos QR asociados dejarán de ser válidos.
                          </Text>
                          <View style={styles.rowActions}>
                            <View style={styles.actionFlex}>
                              <AppButton
                                title="Sí, revocar"
                                variant="danger"
                                compact
                                disabled={busy}
                                onPress={() => {
                                  setConfirmRevokeId(null);
                                  onRevokeAuthorization(auth);
                                }}
                              />
                            </View>
                            <View style={styles.actionFlex}>
                              <AppButton
                                title="Cancelar"
                                variant="secondary"
                                compact
                                disabled={busy}
                                onPress={() => setConfirmRevokeId(null)}
                              />
                            </View>
                          </View>
                        </View>
                      ) : (
                        <AppButton
                          title="Revocar autorización"
                          variant="secondary"
                          compact
                          disabled={busy}
                          onPress={() => setConfirmRevokeId(auth.id)}
                        />
                      )}
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        )}
      </Card>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  muted: {
    fontSize: 13,
    color: colors.textMuted,
  },
  windowList: {
    gap: spacing.sm,
  },
  windowRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: colors.surfaceMuted,
  },
  windowInfo: {
    flex: 1,
    gap: 2,
  },
  windowHours: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.text,
  },
  windowDates: {
    fontSize: 12,
    color: colors.textMuted,
  },
  itemList: {
    gap: spacing.md,
  },
  itemCard: {
    backgroundColor: colors.surfaceMuted,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.sm,
  },
  itemHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  itemTitleCol: {
    flex: 1,
    gap: 2,
  },
  itemTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.text,
  },
  itemMeta: {
    fontSize: 12,
    color: colors.textSecondary,
  },
  rowActions: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  actionFlex: {
    flex: 1,
  },
  scheduleList: {
    gap: 4,
  },
  scheduleText: {
    fontSize: 12,
    color: colors.textSecondary,
  },
  authActions: {
    gap: spacing.sm,
    paddingTop: 4,
  },
  confirmBox: {
    backgroundColor: colors.dangerBg,
    borderColor: colors.dangerBorder,
    borderWidth: 1,
    borderRadius: radii.sm,
    padding: spacing.sm,
    gap: spacing.sm,
  },
  confirmText: {
    fontSize: 12,
    color: colors.danger,
    lineHeight: 17,
  },
});
