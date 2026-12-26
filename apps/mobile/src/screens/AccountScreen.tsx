import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { MobileRole } from '../identity';
import { AppButton, Badge, Card, ScreenShell, StatusBanner } from '../components/ui';
import { colors, spacing } from '../theme';

export function AccountScreen({
  role,
  environmentLabel,
  familyEnabled,
  pickupEnabled,
  operationsEnabled,
  pushConfigured,
  pushRegistered,
  pending,
  status,
  statusTone,
  onEnableNotifications,
  onReauthenticate,
  onCheckConnection,
  onSignOut,
  footer,
}: {
  role: MobileRole;
  environmentLabel: string;
  familyEnabled: boolean;
  pickupEnabled: boolean;
  operationsEnabled: boolean;
  pushConfigured: boolean;
  pushRegistered: boolean;
  pending: boolean;
  status: string;
  statusTone: 'neutral' | 'primary' | 'success' | 'warning' | 'danger';
  onEnableNotifications: () => void;
  onReauthenticate: () => void;
  onCheckConnection: () => void;
  onSignOut: () => void;
  footer: ReactNode;
}) {
  return (
    <ScreenShell
      title="Cuenta y seguridad"
      subtitle={role === 'PADRE' ? 'Sesión de padre / representante' : 'Sesión de guardia de sede'}
      headerRight={<Badge label={role} tone="primary" />}
      footer={footer}
    >
      <StatusBanner message={status} tone={statusTone} />

      <Card
        title="Estado de la sesión"
        subtitle={`Entorno: ${environmentLabel}`}
        right={<Badge label="En línea" tone="success" />}
      >
        <View style={styles.rows}>
          <View style={styles.row}>
            <Text style={styles.rowLabel}>Gestión familiar (E2)</Text>
            <Badge label={familyEnabled ? 'Activa' : 'Inactiva'} tone={familyEnabled ? 'success' : 'neutral'} />
          </View>
          <View style={styles.row}>
            <Text style={styles.rowLabel}>Puerta y QR (E3)</Text>
            <Badge
              label={pickupEnabled ? 'Ensayo sintético' : 'Deshabilitada'}
              tone={pickupEnabled ? 'warning' : 'neutral'}
            />
          </View>
          <View style={styles.row}>
            <Text style={styles.rowLabel}>Historial y avisos (E4)</Text>
            <Badge
              label={operationsEnabled ? 'Activos' : 'Inactivos'}
              tone={operationsEnabled ? 'success' : 'neutral'}
            />
          </View>
        </View>
        <Text style={styles.hint}>
          {role === 'GUARDIA'
            ? 'Por seguridad, la sesión de guardia exige actividad continua y caduca tras 5 minutos de inactividad.'
            : 'Las operaciones sensibles (cuidadores, autorizaciones y emisión de QR) requieren MFA reciente (<= 5 min).'}
        </Text>
      </Card>

      {role === 'PADRE' && familyEnabled && pushConfigured ? (
        <Card
          title="Avisos en este Android"
          subtitle="Solo se envían mensajes genéricos tras un reporte físico protegido."
          right={<Badge label={pushRegistered ? 'Registrado' : 'Sin registrar'} tone={pushRegistered ? 'success' : 'neutral'} />}
        >
          <Text style={styles.hint}>
            El aviso externo nunca incluye datos del menor ni confirma lectura. Si ocurre un error,
            comparte el código de soporte (N00–N06) con el equipo técnico.
          </Text>
          <AppButton
            title={pushRegistered ? 'Volver a registrar avisos en este Android' : 'Habilitar avisos en este Android'}
            variant="secondary"
            loading={pending}
            disabled={pending}
            onPress={onEnableNotifications}
          />
        </Card>
      ) : null}

      <Card title="Acciones de seguridad">
        <View style={styles.actions}>
          <AppButton
            title="Reautenticar con MFA"
            loading={pending}
            disabled={pending}
            onPress={onReauthenticate}
          />
          <AppButton
            title="Comprobar conexión y capacidades"
            variant="secondary"
            disabled={pending}
            onPress={onCheckConnection}
          />
          <AppButton
            title="Cerrar sesión"
            variant="danger"
            disabled={pending}
            onPress={onSignOut}
          />
        </View>
      </Card>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  rows: {
    gap: spacing.sm,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  rowLabel: {
    fontSize: 14,
    color: colors.text,
  },
  hint: {
    fontSize: 12,
    lineHeight: 18,
    color: colors.textSecondary,
  },
  actions: {
    gap: spacing.sm,
  },
});
