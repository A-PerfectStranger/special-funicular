import type { ReactNode } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import type { Caregiver, Student } from '../familyForm';
import { AppButton, AppInput, Badge, Card, ScreenShell, StatusBanner } from '../components/ui';
import { colors, radii, spacing } from '../theme';

export function CaregiverFormScreen({
  student,
  editing,
  caregiver,
  name,
  document,
  photo,
  busy,
  message,
  messageTone,
  onChangeName,
  onChangeDocument,
  onChoosePhoto,
  onSubmit,
  onBack,
  onReauthenticate,
  footer,
}: {
  student: Student;
  editing: boolean;
  caregiver: Caregiver | null;
  name: string;
  document: string;
  photo: string;
  busy: boolean;
  message: string;
  messageTone: 'neutral' | 'primary' | 'success' | 'warning' | 'danger';
  onChangeName: (value: string) => void;
  onChangeDocument: (value: string) => void;
  onChoosePhoto: () => void;
  onSubmit: () => void;
  onBack: () => void;
  onReauthenticate: () => void;
  footer: ReactNode;
}) {
  const canSubmit = !busy && Boolean(name.trim()) && Boolean(document.trim()) && Boolean(photo);

  return (
    <ScreenShell
      title={editing ? 'Actualizar cuidador' : 'Nuevo cuidador'}
      subtitle={student.name}
      onBack={onBack}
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

      {editing ? (
        <StatusBanner
          tone="warning"
          title="Nueva versión del cuidador"
          message={`Al actualizar a ${caregiver?.name ?? 'este cuidador'}, sus autorizaciones y códigos QR anteriores quedarán revocados automáticamente.`}
        />
      ) : null}

      <Card title="Datos de identificación">
        <AppInput
          label="Nombre completo"
          placeholder="Ej. María Pérez"
          value={name}
          onChangeText={onChangeName}
          maxLength={160}
          showCounter
        />
        <AppInput
          label="Número de documento"
          placeholder="Solo número de documento (sin copia de cédula)"
          value={document}
          onChangeText={onChangeDocument}
          maxLength={40}
          autoCapitalize="characters"
          helper="El guardia comprobará este número contra la cédula física en la puerta."
        />
      </Card>

      <Card
        title="Fotografía del cuidador"
        subtitle="Solo visible para el guardia al resolver un QR vigente"
        right={<Badge label={photo ? 'Lista' : 'Requerida'} tone={photo ? 'success' : 'warning'} />}
      >
        {photo ? (
          <View style={styles.previewWrap}>
            <Image
              source={{ uri: `data:image/jpeg;base64,${photo}` }}
              style={styles.preview}
              accessibilityLabel="Vista previa de la foto del cuidador"
            />
            <Text style={styles.previewHint}>La imagen se reencodifica y valida en servidor.</Text>
          </View>
        ) : (
          <Text style={styles.previewHint}>
            Selecciona una foto JPEG o PNG clara del rostro del cuidador (la copia temporal del selector se elimina al volver).
          </Text>
        )}
        <AppButton
          title={photo ? 'Cambiar foto del cuidador' : 'Seleccionar foto del cuidador'}
          variant="secondary"
          disabled={busy}
          onPress={onChoosePhoto}
        />
      </Card>

      <View style={styles.footerActions}>
        <AppButton
          title={editing ? 'Guardar nueva versión' : 'Registrar cuidador'}
          loading={busy}
          disabled={!canSubmit}
          onPress={onSubmit}
        />
        <AppButton title="Cancelar" variant="ghost" disabled={busy} onPress={onBack} />
      </View>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  previewWrap: {
    alignItems: 'center',
    gap: spacing.sm,
  },
  preview: {
    width: 140,
    height: 140,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  previewHint: {
    fontSize: 12,
    lineHeight: 18,
    color: colors.textSecondary,
  },
  footerActions: {
    gap: spacing.sm,
  },
});
