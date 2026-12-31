import { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  FlatList,
  Modal,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { MaterialIcons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  createCollection,
  deleteCollection,
  getCollections,
  getCardsByCollection,
  getSetting,
  renameCollection,
  setSetting,
  type Card,
  type Collection,
} from '@/lib/db';
import { useTheme } from '@/lib/theme';
import ExportInventoryModal from '@/components/ExportInventoryModal';

export default function CollectionsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const [collections, setCollections] = useState<Collection[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [uncategorized, setUncategorized] = useState(0);
  const [modalVisible, setModalVisible] = useState(false);
  const [editing, setEditing] = useState<Collection | null>(null);
  const [name, setName] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  const [defaultId, setDefaultId] = useState<string | null>(null);
  const [exportTarget, setExportTarget] = useState<{ name: string; cards: Card[] } | null>(null);

  const reload = useCallback(async () => {
    const cols = await getCollections();
    setCollections(cols);
    const c: Record<string, number> = {};
    for (const col of cols) {
      const cards = await getCardsByCollection(col.id);
      c[col.id] = cards.length;
    }
    setCounts(c);
    const unc = await getCardsByCollection(null);
    setUncategorized(unc.length);
    const def = await getSetting('defaultCollectionId');
    setDefaultId(def || null);
  }, []);

  useFocusEffect(useCallback(() => { reload().catch(() => {}); }, [reload]));

  const openExport = async (collectionId: string | null, collectionName: string) => {
    const cards = await getCardsByCollection(collectionId);
    setExportTarget({ name: collectionName, cards });
  };

  const openCreate = () => {
    setEditing(null);
    setName('');
    setIsDefault(false);
    setModalVisible(true);
  };

  const openEdit = (col: Collection) => {
    setEditing(col);
    setName(col.name);
    setIsDefault(defaultId === col.id);
    setModalVisible(true);
  };

  const save = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    let id = editing?.id;
    if (editing) await renameCollection(editing.id, trimmed);
    else id = await createCollection(trimmed);
    if (id) {
      if (isDefault) await setSetting('defaultCollectionId', id);
      else if (defaultId === id) await setSetting('defaultCollectionId', '');
    }
    setModalVisible(false);
    setName('');
    setEditing(null);
    reload().catch(() => {});
  };

  const remove = (col: Collection) => {
    Alert.alert('Excluir coleção?', `"${col.name}" será removida. As cartas ficam sem coleção.`, [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: 'Excluir',
        style: 'destructive',
        onPress: async () => {
          await deleteCollection(col.id);
          reload().catch(() => {});
        },
      },
    ]);
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <View style={[styles.header, { backgroundColor: colors.surface, borderBottomColor: colors.border }]}>
        <Text style={[styles.title, { color: colors.text }]}>Coleções</Text>
        <TouchableOpacity style={[styles.addBtn, { backgroundColor: colors.primary }]} onPress={openCreate}>
          <Text style={styles.addBtnText}>+ Nova</Text>
        </TouchableOpacity>
      </View>

      <FlatList
        data={collections}
        keyExtractor={(item) => item.id}
        contentContainerStyle={[styles.list, { paddingBottom: 120 }]}
        ListHeaderComponent={
          <TouchableOpacity
            style={[styles.item, { backgroundColor: colors.surface, borderColor: colors.border }]}
            onPress={() => router.push({ pathname: '/collection', params: { collectionId: 'none' } })}
          >
            <View style={styles.itemInfo}>
              <Text style={[styles.itemTitle, { color: colors.text }]}>Sem coleção</Text>
              <Text style={[styles.itemDesc, { color: colors.muted }]}>{uncategorized} cartas</Text>
            </View>
            <TouchableOpacity
              style={styles.exportButton}
              onPress={() => void openExport(null, 'Sem coleção')}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityRole="button"
              accessibilityLabel="Exportar inventário de Sem coleção"
            >
              <MaterialIcons name="file-download" size={18} color={colors.primary} />
            </TouchableOpacity>
            <Text style={[styles.chevron, { color: colors.muted }]}>›</Text>
          </TouchableOpacity>
        }
        renderItem={({ item }) => (
          <TouchableOpacity
            style={[styles.item, { backgroundColor: colors.surface, borderColor: colors.border }]}
            onPress={() => router.push({ pathname: '/collection', params: { collectionId: item.id } })}
            onLongPress={() => openEdit(item)}
          >
            <View style={styles.itemInfo}>
              <Text style={[styles.itemTitle, { color: colors.text }]}>
                {item.name}{defaultId === item.id ? '  ★' : ''}
              </Text>
              <Text style={[styles.itemDesc, { color: colors.muted }]}>{counts[item.id] ?? 0} cartas</Text>
            </View>
            <TouchableOpacity
              style={styles.exportButton}
              onPress={() => void openExport(item.id, item.name)}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityRole="button"
              accessibilityLabel={`Exportar inventário de ${item.name}`}
            >
              <MaterialIcons name="file-download" size={18} color={colors.primary} />
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.exportButton}
              onPress={() => remove(item)}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityRole="button"
              accessibilityLabel={`Excluir coleção ${item.name}`}
            >
              <MaterialIcons name="delete" size={20} color={colors.destructive} />
            </TouchableOpacity>
            <Text style={[styles.chevron, { color: colors.muted }]}>›</Text>
          </TouchableOpacity>
        )}
        ListEmptyComponent={
          <Text style={[styles.empty, { color: colors.muted }]}>
            Nenhuma coleção ainda. Toque em “+ Nova” para criar.
          </Text>
        }
      />

      <Modal visible={modalVisible} transparent animationType="fade" onRequestClose={() => setModalVisible(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { backgroundColor: colors.card }]}>
            <Text style={[styles.modalTitle, { color: colors.text }]}>
              {editing ? 'Renomear coleção' : 'Nova coleção'}
            </Text>
            <TextInput
              style={[styles.input, { color: colors.text, borderColor: colors.border, backgroundColor: colors.surface }]}
              placeholder="Nome da coleção"
              placeholderTextColor={colors.muted}
              value={name}
              onChangeText={setName}
              autoFocus
            />
            <TouchableOpacity style={styles.defaultToggle} onPress={() => setIsDefault((v) => !v)}>
              <View style={[styles.checkbox, isDefault && { backgroundColor: colors.primary, borderColor: colors.primary }]} />
              <Text style={[styles.defaultToggleText, { color: colors.text }]}>Coleção padrão no scan</Text>
            </TouchableOpacity>
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.modalCancel} onPress={() => setModalVisible(false)}>
                <Text style={[styles.modalCancelText, { color: colors.muted }]}>Cancelar</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.modalSave, { backgroundColor: colors.primary }]} onPress={save}>
                <Text style={styles.modalSaveText}>Salvar</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <ExportInventoryModal
        visible={exportTarget !== null}
        collectionName={exportTarget?.name ?? ''}
        cards={exportTarget?.cards ?? []}
        onClose={() => setExportTarget(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 20,
    borderBottomWidth: 1,
  },
  title: { fontSize: 24, fontWeight: 'bold' },
  addBtn: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 10 },
  addBtnText: { color: '#fff', fontWeight: '700' },
  list: { padding: 16, gap: 12 },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
  },
  itemInfo: { flex: 1 },
  itemTitle: { fontSize: 17, fontWeight: '700' },
  itemDesc: { fontSize: 13, marginTop: 4 },
  chevron: { fontSize: 28, fontWeight: '300' },
  exportButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  empty: { textAlign: 'center', marginTop: 40, fontSize: 15, paddingHorizontal: 24 },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: { width: '100%', borderRadius: 16, padding: 20, gap: 12 },
  modalTitle: { fontSize: 18, fontWeight: '700' },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
  defaultToggle: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 },
  checkbox: { width: 18, height: 18, borderRadius: 4, borderWidth: 2, borderColor: '#adb5bd' },
  defaultToggleText: { fontSize: 14 },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 12, marginTop: 4 },
  modalCancel: { paddingHorizontal: 14, paddingVertical: 8 },
  modalCancelText: { fontWeight: '600' },
  modalSave: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 10 },
  modalSaveText: { color: '#fff', fontWeight: '700' },
});
