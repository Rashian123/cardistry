import { useMemo, useState } from 'react';
import { MaterialIcons } from '@expo/vector-icons';
import { Share, Image, Linking, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { setCardFavorite, type Card } from '@/lib/db';
import { MYP_CARDS_URL } from '@/lib/prices';
import { useTheme } from '@/lib/theme';
import { formatBRL } from '@/lib/format';
import { APP_NAME, PREMIUM_FEATURE_NAME } from '@/lib/brand';
import ExportInventoryModal from '@/components/ExportInventoryModal';

type Props = {
  title: string;
  subtitle?: string;
  cards: Card[];
  showBack?: boolean;
  refreshInfo?: string | null;
  onReload: () => void;
  emptyHint?: string;
};

function cardValue(card: Card): number {
  return (card.price || 0) * (card.quantity || 1);
}

/**
 * Shared collection view (used by the collection detail screen and the
 * Favorites tab): market price header with AO VIVO badge, card list with
 * favorite toggle, empty state and share button.
 */
export default function CollectionPanel({
  title,
  subtitle,
  cards,
  showBack = false,
  refreshInfo = null,
  onReload,
  emptyHint,
}: Props) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const [exportVisible, setExportVisible] = useState(false);
  const [priceSort, setPriceSort] = useState<'none' | 'desc' | 'asc'>('none');

  const totalValue = cards.reduce((sum, c) => sum + cardValue(c), 0);
  const visibleCards = useMemo(() => {
    if (priceSort === 'none') return cards;
    const dir = priceSort === 'desc' ? -1 : 1;
    return [...cards].sort((a, b) => (cardValue(a) - cardValue(b)) * dir);
  }, [cards, priceSort]);

  const cyclePriceSort = () => {
    setPriceSort((prev) => (prev === 'none' ? 'desc' : prev === 'desc' ? 'asc' : 'none'));
  };
  const priceSortLabel = priceSort === 'desc' ? 'Preço ↓' : priceSort === 'asc' ? 'Preço ↑' : 'Preço';

  const toggleFavorite = async (card: Card) => {
    await setCardFavorite(card.id, !card.favorite);
    onReload();
  };

  const share = async () => {
    const top = [...cards]
      .sort((a, b) => cardValue(b) - cardValue(a))
      .slice(0, 5)
      .map((c) => `• ${c.name} ${c.number}: ${formatBRL(c.price)}${(c.quantity || 1) > 1 ? ` (${c.quantity}x)` : ''}`)
      .join('\n');
    const message =
      `${APP_NAME} — ${title}\n${cards.length} carta(s) · ${formatBRL(totalValue)}\n${top}` +
      `\n\nPreços por MYP Cards (${MYP_CARDS_URL})`;
    try {
      await Share.share({ title, message });
    } catch {
      // user dismissed the share sheet
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <View
        style={[
          styles.topBar,
          { backgroundColor: colors.surface, borderBottomColor: colors.border, paddingTop: insets.top + 6 },
        ]}
      >
        {showBack ? (
          <TouchableOpacity
            style={styles.iconButton}
            onPress={() => router.back()}
            accessibilityRole="button"
            accessibilityLabel="Voltar"
          >
            <MaterialIcons name="arrow-back" size={24} color={colors.text} />
          </TouchableOpacity>
        ) : (
          <View style={styles.backSpacer} />
        )}
        <View style={styles.topBarTitle}>
          <Text style={[styles.topBarText, { color: colors.text }]} numberOfLines={1}>
            {title}
          </Text>
          {subtitle ? (
            <Text style={[styles.topBarSubtitle, { color: colors.muted }]} numberOfLines={1}>
              {subtitle}
            </Text>
          ) : null}
        </View>
        <TouchableOpacity
          style={styles.iconButton}
          onPress={() => setExportVisible(true)}
          accessibilityRole="button"
          accessibilityLabel="Exportar inventário"
        >
          <MaterialIcons name="file-download" size={22} color={colors.text} />
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.iconButton}
          onPress={() => router.push('/search')}
          accessibilityRole="button"
          accessibilityLabel="Buscar carta"
        >
          <MaterialIcons name="search" size={22} color={colors.text} />
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.iconButton}
          onPress={() => router.push('/menu')}
          accessibilityRole="button"
          accessibilityLabel="Menu"
        >
          <MaterialIcons name="more-vert" size={22} color={colors.text} />
        </TouchableOpacity>
      </View>

      <ScrollView
        style={styles.container}
        contentContainerStyle={[styles.body, { paddingBottom: Math.max(insets.bottom, 12) + 88 }]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.liveRow}>
          <Text style={[styles.liveTitle, { color: colors.text }]}>Preços</Text>
          <View style={styles.liveBadge}>
            <View style={styles.liveDot} />
            <Text style={styles.liveBadgeText}>AO VIVO</Text>
          </View>
          <TouchableOpacity
            style={[
              styles.sortButton,
              priceSort !== 'none' && { backgroundColor: colors.primarySoft, borderColor: colors.primary },
              { borderColor: priceSort !== 'none' ? colors.primary : colors.border },
            ]}
            onPress={cyclePriceSort}
            accessibilityRole="button"
            accessibilityLabel="Organizar cartas por preço"
          >
            <MaterialIcons name="swap-vert" size={16} color={priceSort !== 'none' ? colors.primary : colors.text} />
            <Text style={[styles.sortButtonText, { color: priceSort !== 'none' ? colors.primary : colors.text }]}>
              {priceSortLabel}
            </Text>
          </TouchableOpacity>
        </View>

        <View style={[styles.marketCard, { backgroundColor: colors.surface }]}>
          <Text style={[styles.marketLabel, { color: colors.muted }]}>Preço de Mercado</Text>
          <View style={styles.marketValueRow}>
            <MaterialIcons name="show-chart" size={26} color={colors.text} />
            <Text style={[styles.marketValue, { color: colors.text }]}>{formatBRL(totalValue)}</Text>
          </View>
          <Text style={[styles.marketHint, { color: colors.muted }]}>
            {cards.length} carta(s) nesta coleção · preços do MYP Cards
          </Text>
          {refreshInfo ? <Text style={[styles.refreshInfo, { color: colors.primary }]}>{refreshInfo}</Text> : null}
        </View>

        {cards.length === 0 ? (
          <View style={styles.emptyWrap}>
            <View style={styles.stackIll}>
              <View style={[styles.stackCard, styles.stackBack, { borderColor: colors.border, backgroundColor: colors.surface }]} />
              <View style={[styles.stackCard, { borderColor: colors.border, backgroundColor: colors.surface }]}>
                <MaterialIcons name="center-focus-weak" size={56} color={colors.muted} />
              </View>
            </View>
            <Text style={[styles.emptyTitle, { color: colors.text }]}>A coleção está vazia</Text>
            <Text style={[styles.emptyHint, { color: colors.muted }]}>
              {emptyHint ?? `Adicione uma carta manualmente ou use o ${PREMIUM_FEATURE_NAME} para começar seu inventário.`}
            </Text>
            <TouchableOpacity
              style={[styles.emptyButton, { backgroundColor: colors.primary }]}
              onPress={() => router.push('/manual')}
            >
              <Text style={[styles.emptyButtonText, { color: '#FFFFFF' }]}>Adicionar carta</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.emptyPremiumButton,
                { backgroundColor: colors.premiumSoft, borderColor: colors.premiumBorder },
              ]}
              onPress={() => router.push('/scan')}
            >
              <MaterialIcons name="auto-awesome" size={15} color={colors.premium} />
              <Text style={[styles.emptyPremiumText, { color: colors.premium }]}>{PREMIUM_FEATURE_NAME}</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <View style={styles.list}>
            {visibleCards.map((card) => (
              <TouchableOpacity
                key={card.id}
                style={[styles.row, { borderBottomColor: colors.border }]}
                activeOpacity={0.75}
                onPress={() => router.push(`/card/${card.id}`)}
              >
                {card.image ? (
                  <Image source={{ uri: card.image }} style={styles.thumb} />
                ) : (
                  <View style={[styles.thumb, { backgroundColor: colors.surface }]}>
                    <MaterialIcons name="image" size={18} color={colors.muted} />
                  </View>
                )}
                <View style={styles.rowInfo}>
                  <Text style={[styles.rowName, { color: colors.text }]} numberOfLines={1}>
                    {card.name}
                  </Text>
                  <Text style={[styles.rowMeta, { color: colors.muted }]} numberOfLines={1}>
                    {card.set} • {card.number} • {card.quantity || 1}x
                  </Text>
                </View>
                <TouchableOpacity
                  style={styles.starButton}
                  onPress={() => void toggleFavorite(card)}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  accessibilityRole="button"
                  accessibilityLabel={card.favorite ? 'Remover dos favoritos' : 'Marcar como favorito'}
                >
                  <MaterialIcons
                    name={card.favorite ? 'star' : 'star-border'}
                    size={20}
                    color={card.favorite ? '#F5B301' : colors.muted}
                  />
                </TouchableOpacity>
                <Text style={[styles.rowPrice, { color: colors.primary }]}>{formatBRL(card.price)}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}

        <Text style={[styles.attribution, { color: colors.muted }]}>
          Preços por{' '}
          <Text style={[styles.link, { color: colors.primary }]} onPress={() => Linking.openURL(MYP_CARDS_URL)}>
            MYP Cards
          </Text>
        </Text>
      </ScrollView>

      <TouchableOpacity
        style={[styles.shareButton, { backgroundColor: colors.card, borderColor: colors.border, marginBottom: Math.max(insets.bottom, 12) + 10 }]}
        onPress={() => void share()}
        accessibilityRole="button"
        accessibilityLabel="Compartilhar coleção"
      >
        <MaterialIcons name="share" size={20} color={colors.text} />
        <Text style={[styles.shareText, { color: colors.text }]}>Compartilhar</Text>
      </TouchableOpacity>

      <ExportInventoryModal
        visible={exportVisible}
        collectionName={title}
        cards={cards}
        onClose={() => setExportVisible(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingBottom: 10,
    borderBottomWidth: 1,
  },
  iconButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  backSpacer: { width: 8 },
  topBarTitle: { flex: 1, paddingHorizontal: 4 },
  topBarText: { fontSize: 20, fontWeight: '800' },
  topBarSubtitle: { fontSize: 12, marginTop: 1 },
  body: { paddingHorizontal: 16, flexGrow: 1 },
  liveRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 16 },
  liveTitle: { fontSize: 22, fontWeight: '800' },
  liveBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#E63946',
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  liveDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#fff' },
  liveBadgeText: { color: '#fff', fontSize: 11, fontWeight: '800', letterSpacing: 0.6 },
  sortButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 10,
    paddingVertical: 5,
    marginLeft: 'auto',
  },
  sortButtonText: { fontSize: 12, fontWeight: '700' },
  marketCard: { borderRadius: 16, padding: 16, marginTop: 12 },
  marketLabel: { fontSize: 14 },
  marketValueRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 8 },
  marketValue: { fontSize: 30, fontWeight: '800' },
  marketHint: { fontSize: 12, marginTop: 8 },
  refreshInfo: { fontSize: 12, fontWeight: '700', marginTop: 6 },
  emptyWrap: { alignItems: 'center', marginTop: 36, gap: 8 },
  stackIll: { width: 170, height: 210, alignItems: 'center', justifyContent: 'center' },
  stackCard: {
    position: 'absolute',
    width: 130,
    height: 185,
    borderRadius: 12,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stackBack: { transform: [{ rotate: '-8deg' }, { translateX: -8 }, { translateY: -6 }] },
  emptyTitle: { fontSize: 20, fontWeight: '800', marginTop: 8 },
  emptyHint: { fontSize: 14, textAlign: 'center', lineHeight: 20 },
  emptyButton: {
    borderRadius: 24,
    paddingHorizontal: 22,
    paddingVertical: 12,
    marginTop: 8,
  },
  emptyButtonText: { fontSize: 15, fontWeight: '700' },
  emptyPremiumButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 24,
    paddingHorizontal: 20,
    paddingVertical: 11,
  },
  emptyPremiumText: { fontSize: 14, fontWeight: '800' },
  list: { marginTop: 16 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  thumb: { width: 44, height: 62, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  rowInfo: { flex: 1 },
  rowName: { fontSize: 15, fontWeight: '700' },
  rowMeta: { fontSize: 12, marginTop: 3 },
  starButton: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  rowPrice: { fontSize: 15, fontWeight: '800', minWidth: 74, textAlign: 'right' },
  attribution: { textAlign: 'center', fontSize: 11, marginTop: 24 },
  link: { textDecorationLine: 'underline' },
  shareButton: {
    position: 'absolute',
    left: 16,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 26,
    borderWidth: 1,
    paddingHorizontal: 18,
    paddingVertical: 12,
    shadowColor: '#000',
    shadowOpacity: 0.15,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    elevation: 6,
  },
  shareText: { fontSize: 15, fontWeight: '700' },
});