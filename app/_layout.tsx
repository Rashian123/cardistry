import { useEffect } from 'react';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ThemeProvider, useTheme } from '@/lib/theme';
import { maybeRunDailyCollectionRefresh } from '@/lib/collection-refresh';

function ThemedStack() {
  const { theme } = useTheme();
  const isDark = theme === 'dark';
  return (
    <>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: isDark ? '#0F172A' : '#fff' },
          headerTintColor: '#E63946',
          headerTitleStyle: { fontWeight: '700', color: isDark ? '#F1F5F9' : '#212529' },
          contentStyle: { backgroundColor: isDark ? '#0F172A' : '#fff' },
        }}
      >
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="home" options={{ headerShown: false }} />
        <Stack.Screen name="scan" options={{ headerShown: false }} />
        <Stack.Screen name="menu" options={{ title: 'Menu' }} />
        <Stack.Screen name="manual" options={{ title: 'Adicionar carta' }} />
        <Stack.Screen name="collection" options={{ title: 'Coleção' }} />
        <Stack.Screen name="collections" options={{ title: 'Coleções' }} />
        <Stack.Screen name="search" options={{ title: 'Buscar' }} />
        <Stack.Screen name="token" options={{ title: 'Token MYP Cards' }} />
        <Stack.Screen name="debug-video" options={{ title: 'Vídeo de teste' }} />
        <Stack.Screen name="debug-gabarito" options={{ title: 'Teste do gabarito' }} />
        <Stack.Screen name="card/[id]" options={{ title: 'Detalhes da Carta' }} />
      </Stack>
    </>
  );
}

export default function RootLayout() {
  useEffect(() => {
    void maybeRunDailyCollectionRefresh();
  }, []);

  return (
    <ThemeProvider>
      <ThemedStack />
    </ThemeProvider>
  );
}