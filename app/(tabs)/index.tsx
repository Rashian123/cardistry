import { CameraView, useCameraPermissions } from 'expo-camera';
import { useState, useRef } from 'react';
import { Button, StyleSheet, Text, View, TouchableOpacity } from 'react-native';
import * as Haptics from 'expo-haptics';
import { recognizeCard } from '@/lib/ocr';
import { addToCollection } from '@/lib/db';

export default function ScanScreen() {
  const [permission, requestPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(true);
  const [lastCard, setLastCard] = useState<string | null>(null);
  const cooldownRef = useRef<Set<string>>(new Set());

  if (!permission) return <View />;
  if (!permission.granted) {
    return (
      <View style={styles.container}>
        <Text style={styles.message}>Precisamos de acesso à câmera</Text>
        <Button onPress={requestPermission} title="Permitir" />
      </View>
    );
  }

  const handleBarCodeScanned = async ({ data }: { data: string }) => {
    // ponytail: mock - implementar OCR real com ML Kit
    if (!scanning || cooldownRef.current.has(data)) return;

    cooldownRef.current.add(data);
    setTimeout(() => cooldownRef.current.delete(data), 2000);

    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);

    try {
      const card = await recognizeCard(data);
      if (card) {
        await addToCollection(card);
        setLastCard(card.name);
      }
    } catch (err) {
      console.error('Scan error:', err);
    }
  };

  return (
    <View style={styles.container}>
      <CameraView
        style={styles.camera}
        facing="back"
        onBarcodeScanned={scanning ? handleBarCodeScanned : undefined}
      >
        <View style={styles.overlay}>
          <View style={styles.frame} />
          {lastCard && (
            <View style={styles.feedback}>
              <Text style={styles.feedbackText}>✓ {lastCard}</Text>
            </View>
          )}
        </View>
      </CameraView>

      <View style={styles.controls}>
        <TouchableOpacity
          style={styles.button}
          onPress={() => setScanning(!scanning)}
        >
          <Text style={styles.buttonText}>
            {scanning ? 'Pausar' : 'Continuar'}
          </Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: 'center' },
  message: { textAlign: 'center', paddingBottom: 10 },
  camera: { flex: 1 },
  overlay: { flex: 1, backgroundColor: 'transparent' },
  frame: {
    marginTop: 100,
    marginHorizontal: 40,
    height: 280,
    borderWidth: 2,
    borderColor: '#fff',
    borderRadius: 12,
  },
  feedback: {
    position: 'absolute',
    bottom: 100,
    alignSelf: 'center',
    backgroundColor: '#E63946',
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 20,
  },
  feedbackText: { color: '#fff', fontWeight: 'bold' },
  controls: {
    position: 'absolute',
    bottom: 40,
    width: '100%',
    alignItems: 'center',
  },
  button: {
    backgroundColor: '#E63946',
    paddingHorizontal: 30,
    paddingVertical: 15,
    borderRadius: 25,
  },
  buttonText: { color: '#fff', fontWeight: 'bold', fontSize: 16 },
});
