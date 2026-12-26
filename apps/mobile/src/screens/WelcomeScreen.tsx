import { StyleSheet, Text, View } from 'react-native';
import { AppButton, Badge, Card, ScreenShell, StatusBanner } from '../components/ui';
import { colors, spacing } from '../theme';

export function WelcomeScreen({
  environmentLabel,
  configured,
  familyEnabled,
  pickupEnabled,
  pending,
  status,
  statusTone,
  onSignIn,
  onOpenActivate,
  onCheckConnection,
}: {
  environmentLabel: string;
  configured: boolean;
  familyEnabled: boolean;
  pickupEnabled: boolean;
  pending: boolean;
  status: string;
  statusTone: 'neutral' | 'primary' | 'success' | 'warning' | 'danger';
  onSignIn: () => void;
  onOpenActivate: () => void;
  onCheckConnection: () => void;
}) {
  return (
    <ScreenShell
      title="Retiro seguro"
      subtitle="Control escolar presencial con verificación en línea"
      headerRight={<Badge label={environmentLabel} tone="primary" />}
    >
      <Card
        title="Acceso verificado"
        subtitle={
          pickupEnabled
            ? 'Ensayo sintético de puerta habilitado. No usar con estudiantes reales.'
            : 'Entorno con datos sintéticos. Los retiros permanecen deshabilitados hasta su habilitación.'
        }
      >
        <StatusBanner message={status} tone={statusTone} />
        <View style={styles.actions}>
          {configured ? (
            <AppButton
              title="Ingresar con MFA"
              loading={pending}
              disabled={pending}
              onPress={onSignIn}
            />
          ) : (
            <StatusBanner
              tone="warning"
              message="Esta compilación no tiene configurado un origen de autenticación OIDC."
            />
          )}
          {configured && familyEnabled ? (
            <AppButton
              title="Activar cuenta con invitación"
              variant="secondary"
              disabled={pending}
              onPress={onOpenActivate}
            />
          ) : null}
          <AppButton
            title="Comprobar conexión"
            variant="ghost"
            disabled={pending}
            onPress={onCheckConnection}
          />
        </View>
      </Card>

      <Card title="Reglas de seguridad">
        <View style={styles.bullets}>
          <Text style={styles.bullet}>• Todas las sesiones requieren MFA vigente en el proveedor.</Text>
          <Text style={styles.bullet}>• No existe validación offline ni permisos por caché local.</Text>
          <Text style={styles.bullet}>• Al salir o bloquear el dispositivo, los datos se ocultan y revalidan en línea.</Text>
        </View>
      </Card>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  actions: {
    gap: spacing.sm,
  },
  bullets: {
    gap: 6,
  },
  bullet: {
    fontSize: 13,
    lineHeight: 19,
    color: colors.textSecondary,
  },
});
