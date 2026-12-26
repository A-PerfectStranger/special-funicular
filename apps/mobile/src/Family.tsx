import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import * as Crypto from 'expo-crypto';
import * as ImagePicker from 'expo-image-picker';
import { File, Paths } from 'expo-file-system';
import { isTemporaryPhoto } from './pickerCache';
import type { IdentityClient } from './identity';
import { IssueQR } from './IssueQR';
import { formatFamilyMutationError, type Caregiver, type FamilyRecords, type Student } from './familyForm';
import type { ParentRoute } from './navigation';
import type { Tone } from './theme';
import { ParentStudentsScreen } from './screens/ParentStudentsScreen';
import { StudentDetailScreen } from './screens/StudentDetailScreen';
import { CaregiverFormScreen } from './screens/CaregiverFormScreen';
import { AuthorizationFormScreen } from './screens/AuthorizationFormScreen';

export function Family({
  identity,
  photoActivity,
  pickupEnabled = false,
  route,
  onPushRoute,
  onPopRoute,
  onReauthenticate,
  footer,
}: {
  pickupEnabled?: boolean;
  identity: IdentityClient;
  photoActivity: (select: () => Promise<void>) => Promise<void>;
  route: ParentRoute;
  onPushRoute: (next: ParentRoute) => void;
  onPopRoute: () => void;
  onReauthenticate: () => void;
  footer: ReactNode;
}) {
  const [students, setStudents] = useState<Student[]>([]);
  const [recordsByStudent, setRecordsByStudent] = useState<Record<string, FamilyRecords>>({});
  const [name, setName] = useState('');
  const [document, setDocument] = useState('');
  const [photo, setPhoto] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [messageTone, setMessageTone] = useState<Tone>('neutral');
  const mounted = useRef(true);
  const pending = useRef<{ signature: string; key: string } | null>(null);

  const loadStudents = useCallback(async () => {
    setBusy(true);
    setMessage('');
    try {
      const result = await identity.familyRequest<{ students: Student[] }>('/v1/students');
      if (!mounted.current) return;
      setStudents(result.students);
      setMessage(result.students.length ? '' : 'Sin estudiantes activos.');
      setMessageTone('neutral');
    } catch {
      if (mounted.current) {
        setMessage('Consulta familiar no disponible. Verifica conexión e ingreso.');
        setMessageTone('danger');
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [identity]);

  useEffect(() => {
    mounted.current = true;
    identity
      .familyRequest<{ students: Student[] }>('/v1/students')
      .then(result => {
        if (!mounted.current) return;
        setStudents(result.students);
        setMessage(result.students.length ? '' : 'Sin estudiantes activos.');
        setMessageTone('neutral');
      })
      .catch(() => {
        if (mounted.current) {
          setMessage('Consulta familiar no disponible. Verifica conexión e ingreso.');
          setMessageTone('danger');
        }
      });
    return () => {
      mounted.current = false;
    };
  }, [identity]);

  const loadStudentFamily = useCallback(
    async (studentId: string, silent = false) => {
      setBusy(true);
      if (!silent) setMessage('');
      try {
        const result = await identity.familyRequest<FamilyRecords>(`/v1/students/${studentId}/family`);
        if (!mounted.current) return true;
        setRecordsByStudent(prev => ({ ...prev, [studentId]: result }));
        if (!silent) {
          setMessage('Datos consultados en línea.');
          setMessageTone('success');
        }
        return true;
      } catch {
        if (mounted.current) {
          setMessage('No se pudo consultar la familia. Vuelve a ingresar con MFA.');
          setMessageTone('danger');
        }
        return false;
      } finally {
        if (mounted.current) setBusy(false);
      }
    },
    [identity],
  );

  async function openStudent(student: Student) {
    setName('');
    setDocument('');
    setPhoto('');
    onPushRoute({ name: 'student-detail', studentId: student.id });
    await loadStudentFamily(student.id);
  }

  async function choosePhoto() {
    await photoActivity(async () => {
      let uri: string | undefined;
      try {
        const result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          base64: true,
          quality: 0.35,
          allowsEditing: true,
          aspect: [1, 1],
        });
        if (result.canceled) return;
        const asset = result.assets[0];
        uri = asset.uri;
        const mime = asset.mimeType?.toLowerCase();
        if (mime && mime !== 'image/jpeg' && mime !== 'image/jpg' && mime !== 'image/png') {
          throw new Error('Unsupported format');
        }
        if (asset.width && asset.height && asset.width * asset.height > 16000000) {
          throw new Error('Image dimensions too large');
        }
        const encoded = asset.base64?.replace(/\s+/g, '');
        if (!encoded || Math.floor((encoded.length * 3) / 4) > 300000) {
          throw new Error('Image too large');
        }
        if (mounted.current) {
          setPhoto(encoded);
          setMessage('Fotografía seleccionada en memoria.');
          setMessageTone('success');
        }
      } catch {
        if (mounted.current) {
          setMessage(
            'Selecciona una foto JPEG o PNG más pequeña (máximo 300 KB y 16 MP; evita WebP/HEIC).',
          );
          setMessageTone('warning');
        }
      } finally {
        if (uri && isTemporaryPhoto(uri, Paths.cache.uri)) {
          try {
            new File(uri).delete();
          } catch {
            if (mounted.current) {
              setPhoto('');
              setMessage('No se pudo eliminar la copia temporal. Selección descartada.');
              setMessageTone('danger');
            }
          }
        }
      }
    });
  }

  async function mutate(studentId: string, path: string, payload: object, popOnSuccess = false) {
    setBusy(true);
    setMessage('Enviando comando al servidor…');
    setMessageTone('neutral');
    // Preserve key/body after an ambiguous response; retry never creates a second logical command.
    const signature = JSON.stringify([path, payload]);
    if (pending.current?.signature !== signature) {
      pending.current = { signature, key: Crypto.randomUUID() };
    }
    try {
      await identity.familyRequest(path, payload, pending.current.key);
      if (!mounted.current) return;
      pending.current = null;
      setPhoto('');
      setName('');
      setDocument('');
      await loadStudentFamily(studentId, true);
      if (!mounted.current) return;
      setMessage('Cambio confirmado en servidor.');
      setMessageTone('success');
      if (popOnSuccess) onPopRoute();
    } catch (error) {
      if (mounted.current) {
        setMessage(formatFamilyMutationError(error));
        setMessageTone('danger');
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  if (route.name === 'students') {
    return (
      <ParentStudentsScreen
        students={students}
        busy={busy}
        message={message}
        messageTone={messageTone}
        onRefresh={() => void loadStudents()}
        onSelectStudent={student => void openStudent(student)}
        footer={footer}
      />
    );
  }

  const activeStudent = students.find(s => s.id === route.studentId);
  const activeRecords = recordsByStudent[route.studentId] ?? { caregivers: [], authorizations: [] };

  if (!activeStudent) {
    return (
      <ParentStudentsScreen
        students={students}
        busy={busy}
        message={message || 'Selecciona un estudiante para continuar.'}
        messageTone={messageTone}
        onRefresh={() => void loadStudents()}
        onSelectStudent={student => void openStudent(student)}
        footer={footer}
      />
    );
  }

  if (route.name === 'caregiver-form') {
    const editingCaregiver: Caregiver | null =
      route.mode === 'edit'
        ? activeRecords.caregivers.find(c => c.id === route.caregiverId) ?? null
        : null;
    const isEdit = route.mode === 'edit' && editingCaregiver !== null;
    return (
      <CaregiverFormScreen
        student={activeStudent}
        editing={isEdit}
        caregiver={editingCaregiver}
        name={name}
        document={document}
        photo={photo}
        busy={busy}
        message={message}
        messageTone={messageTone}
        onChangeName={setName}
        onChangeDocument={setDocument}
        onChoosePhoto={() => void choosePhoto()}
        onSubmit={() =>
          void mutate(
            activeStudent.id,
            isEdit ? `/v1/caregivers/${editingCaregiver.id}/update` : '/v1/caregivers',
            {
              student_id: activeStudent.id,
              name: name.trim(),
              document: document.trim(),
              photo,
              ...(isEdit ? { version: editingCaregiver.version } : {}),
            },
            true,
          )
        }
        onBack={() => {
          setPhoto('');
          setMessage('');
          onPopRoute();
        }}
        onReauthenticate={onReauthenticate}
        footer={footer}
      />
    );
  }

  if (route.name === 'authorization-form') {
    const caregiver = activeRecords.caregivers.find(c => c.id === route.caregiverId);
    if (caregiver) {
      return (
        <AuthorizationFormScreen
          student={activeStudent}
          caregiver={caregiver}
          busy={busy}
          message={message}
          messageTone={messageTone}
          onSubmit={recurrence =>
            void mutate(
              activeStudent.id,
              '/v1/authorizations',
              {
                student_id: activeStudent.id,
                caregiver_id: caregiver.id,
                recurrence,
              },
              true,
            )
          }
          onBack={() => {
            setMessage('');
            onPopRoute();
          }}
          onReauthenticate={onReauthenticate}
          footer={footer}
        />
      );
    }
  }

  if (route.name === 'qr') {
    const authorization = activeRecords.authorizations.find(a => a.id === route.authorizationId);
    if (authorization) {
      const caregiverName =
        activeRecords.caregivers.find(c => c.id === authorization.caregiver_id)?.name ?? 'Cuidador';
      return (
        <IssueQR
          identity={identity}
          authorization={authorization.id}
          schedule={authorization.schedule}
          timezone={activeStudent.timezone}
          studentName={activeStudent.name}
          caregiverName={caregiverName}
          onBack={onPopRoute}
          onReauthenticate={onReauthenticate}
          footer={footer}
        />
      );
    }
  }

  return (
    <StudentDetailScreen
      student={activeStudent}
      records={activeRecords}
      pickupEnabled={pickupEnabled}
      busy={busy}
      message={message}
      messageTone={messageTone}
      onBack={onPopRoute}
      onRefresh={() => void loadStudentFamily(activeStudent.id)}
      onReauthenticate={onReauthenticate}
      onAddCaregiver={() => {
        setName('');
        setDocument('');
        setPhoto('');
        setMessage('');
        onPushRoute({ name: 'caregiver-form', studentId: activeStudent.id, mode: 'create' });
      }}
      onEditCaregiver={caregiver => {
        setName(caregiver.name);
        setDocument(caregiver.document);
        setPhoto('');
        setMessage('');
        onPushRoute({
          name: 'caregiver-form',
          studentId: activeStudent.id,
          mode: 'edit',
          caregiverId: caregiver.id,
        });
      }}
      onAuthorizeCaregiver={caregiver => {
        setMessage('');
        onPushRoute({
          name: 'authorization-form',
          studentId: activeStudent.id,
          caregiverId: caregiver.id,
        });
      }}
      onOpenQr={authorization => {
        setMessage('');
        onPushRoute({
          name: 'qr',
          studentId: activeStudent.id,
          authorizationId: authorization.id,
        });
      }}
      onRevokeAuthorization={authorization =>
        void mutate(activeStudent.id, `/v1/authorizations/${authorization.id}/revoke`, {
          student_id: activeStudent.id,
        })
      }
      footer={footer}
    />
  );
}
