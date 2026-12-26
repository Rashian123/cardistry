import { useEffect } from 'react';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { maybeRunDailyCollectionRefresh } from '@/lib/collection-refresh';

export default function RootLayout() {
  // Once-daily incremental price refresh for cards already in the collection. Uses the
  // low-priority queue slot, so scan/price interactions never wait behind it.
  useEffect(() => {
    void maybeRunDailyCollectionRefresh();
  }, []);

  return (
    <>
      <StatusBar style="dark" />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: '#fff' },
          headerTintColor: '#E63946',
          headerTitleStyle: { fontWeight: '700', color: '#212529' },
          contentStyle: { backgroundColor: '#fff' },
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="menu" options={{ title: 'Menu' }} />
        <Stack.Screen name="manual" options={{ title: 'Adicionar carta' }} />
        <Stack.Screen name="collection" options={{ title: 'Coleção' }} />
        <Stack.Screen name="search" options={{ title: 'Buscar' }} />
        <Stack.Screen name="token" options={{ title: 'Token MYP Cards' }} />
        <Stack.Screen name="debug-video" options={{ title: 'Vídeo de teste' }} />
        <Stack.Screen name="debug-gabarito" options={{ title: 'Teste do gabarito' }} />
        <Stack.Screen name="card/[id]" options={{ title: 'Detalhes da Carta' }} />
      </Stack>
    </>
  );
}
