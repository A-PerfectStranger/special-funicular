import { StyleSheet, Text, View } from 'react-native';
import { AppButton, AppInput, Card, ScreenShell, StatusBanner } from '../components/ui';
import { colors, spacing } from '../theme';

export function ActivateScreen({
  invitation,
  pending,
  status,
  statusTone,
  onChangeInvitation,
  onActivate,
  onBack,
  onGoToSignIn,
}: {
  invitation: string;
  pending: boolean;
  status: string;
  statusTone: 'neutral' | 'primary' | 'success' | 'warning' | 'danger';
  onChangeInvitation: (value: string) => void;
  onActivate: () => void;
  onBack: () => void;
  onGoToSignIn: () => void;
}) {
  return (
    <ScreenShell
      title="Activar cuenta"
      subtitle="Vinculación por invitación y contacto verificado"
      onBack={onBack}
    >
      <StatusBanner message={status} tone={statusTone} />

      <Card
        title="Código de invitación"
        subtitle="La invitación es de un solo uso y caduca en 24 horas."
      >
        <AppInput
          label="Invitación de activación"
          placeholder="Pega el código exacto de 43 caracteres"
          value={invitation}
          onChangeText={onChangeInvitation}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={43}
          showCounter
          helper="Debes autenticarte con MFA usando el correo verificado registrado por la escuela."
        />
        <View style={styles.actions}>
          <AppButton
            title="Activar con invitación y MFA"
            loading={pending}
            disabled={pending || invitation.length !== 43}
            onPress={onActivate}
          />
          <AppButton
            title="Ya activé mi cuenta · Ingresar"
            variant="secondary"
            disabled={pending}
            onPress={onGoToSignIn}
          />
        </View>
      </Card>

      <Card title="Qué ocurre al activar">
        <Text style={styles.note}>
          La escuela precarga los vínculos familiares. Si la invitación está vencida, ya fue usada
          o el contacto no coincide, no se asignará ningún estudiante.
        </Text>
      </Card>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  actions: {
    gap: spacing.sm,
  },
  note: {
    fontSize: 13,
    lineHeight: 19,
    color: colors.textSecondary,
  },
});
