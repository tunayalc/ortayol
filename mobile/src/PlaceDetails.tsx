import { useEffect, useState } from 'react';
import { Image, Pressable, View } from 'react-native';
import { CalendarClock, Info, Navigation, Scale, Share2 } from 'lucide-react-native';
import { Button, Fold, Heading, Hint, IconButton, Label, Notice, Text, styles, useLargeText, useTheme } from './components';
import { friendlyReason, kilometres, kilos, longestTrip, openingLine, priceLabel, ratingText, travelLabel, tripDetail } from './domain';
import { openDirections, openUrl, sharePlace } from './links';
import { Sheet } from './Sheet';
import { dark } from './theme';
import type { Recommendation } from './types';

/** Google's own mark, with the free space around it that its rules ask for. */
export function GoogleMark() {
  const white = useTheme() === dark;
  return <View style={{ paddingTop: 10, paddingHorizontal: 10, paddingBottom: 5, alignSelf: 'flex-start' }}>
    <Image accessibilityLabel="Google Maps" source={white ? require('../assets/GoogleMaps_Logo_White_4x.png') : require('../assets/GoogleMaps_Logo_DarkGray_4x.png')} style={{ height: 18, width: 101 }} resizeMode="contain" />
  </View>;
}

/** The two things to do with a place, on its card and under its details. */
export function PlaceActions({ place, main, onError }: { place: Recommendation; main?: boolean; onError: (message: string) => void }) {
  return <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
    <View style={main ? { flex: 1 } : null}><Button label={`Yol tarifi: ${place.candidate.name}`} text="Yol tarifi" icon={Navigation} tone={main ? 'primary' : 'plain'} onPress={() => void openDirections(place, onError)} /></View>
    <IconButton label={`${place.candidate.name} hedefini paylaş`} icon={Share2} onPress={() => void sharePlace(place, onError)} />
  </View>;
}

/** Everything about one place, over the results: when, who travels how long, and only then why. */
export function PlaceDetails({ place, onClose }: { place: Recommendation | null; onClose: () => void }) {
  const [error, setError] = useState('');
  useEffect(() => { setError(''); }, [place?.candidate.id]);
  return <Sheet visible={place !== null} title={place?.candidate.name || ''} note={place ? <Hint>{`${place.rank}. öneri · %${Math.round(place.score * 100)} uyum`}</Hint> : null} onClose={onClose}
    footer={place ? <>{error ? <Notice error>{error}</Notice> : null}<PlaceActions main place={place} onError={setError} /></> : null}>
    {place ? <Details r={place} onError={setError} /> : null}
  </Sheet>;
}

function Details({ r, onError }: { r: Recommendation; onError: (message: string) => void }) {
  const t = useTheme(), large = useLargeText(), { candidate, carbon, fairness } = r;
  return <>
    {r.meeting_time ? <View style={{ flexDirection: 'row', gap: 10 }}><CalendarClock size={20} color={t.accent} />
      <View style={{ flex: 1, gap: 2 }}><Hint>Önerilen buluşma saati</Hint><Text style={{ color: t.text, fontSize: 18, lineHeight: 24, fontWeight: '700' }}>{r.meeting_time}</Text>
        {r.time_reason ? <Hint>{r.time_reason}</Hint> : null}</View></View> : null}
    <View style={{ gap: 8 }}>
      <Heading small>Kim ne kadar yol gider?</Heading>
      {r.per_user.map(p => { const trip = tripDetail(p); return <View key={p.user_id} style={large ? { gap: 2 } : styles.between}>
        <View style={large ? null : { flex: 1 }}><Label>{p.label}{p.travel_mode ? ` (${travelLabel(p.travel_mode) || p.travel_mode})` : ''}</Label>{trip ? <Hint>{trip}</Hint> : null}</View>
        <Text style={{ color: t.text, fontSize: 15, fontWeight: '600' }}>{`${p.raw_duration_minutes.toFixed(0)} dk, ${kilometres(p.distance_km)}`}</Text></View>; })}
      <Hint>{`Ortalama yol ${r.t_avg_minutes.toFixed(0)} dk, en uzun yol ${longestTrip(r).toFixed(0)} dk`}</Hint>
    </View>
    <View style={{ gap: 4, paddingTop: 10, borderTopWidth: 1, borderTopColor: t.divider }}>
      <Label>{candidate.address}</Label>
      <Label>{`${candidate.rating > 0 ? `${ratingText(candidate.rating)} puan` : 'Puan bilinmiyor'}, ${candidate.review_count} değerlendirme`}</Label>
      <Label>{priceLabel(candidate.price_level)}</Label>
      {r.opening_hours ? <Label>{openingLine(r.opening_hours)}</Label> : null}
      {r.accessible_verified ? <Label>Erişilebilir giriş</Label> : null}
      <GoogleMark />
      {candidate.attributions?.map((a, i) => <Pressable key={i} accessibilityRole="link" onPress={() => a.providerUri && void openUrl(a.providerUri, onError)} style={{ minHeight: 44, justifyContent: 'center' }}><Hint>{a.provider}</Hint></Pressable>)}
    </View>
    <View style={{ borderTopWidth: 1, borderTopColor: t.divider }}>
      <Times r={r} />
      {fairness || carbon ? <Fold title="Adalet ve çevre" icon={Scale} summary={[fairness && `${fairness.label}, fark ${fairness.spread_minutes.toFixed(0)} dk`, carbon && `${kilos(carbon.group_co2_kg)} CO₂`].filter(Boolean).join(' · ')}>
        {fairness ? <Label>{`En kısa ve en uzun yol arasındaki fark ${fairness.spread_minutes.toFixed(0)} dk: ${fairness.label}.`}</Label> : null}
        {carbon ? <Label>{`Grubun tahmini CO₂ salımı ${kilos(carbon.group_co2_kg)}.${carbon.saved_vs_car_kg > 0 ? ` Herkes araçla gelseydi ${kilos(carbon.car_baseline_kg)} olurdu; ${kilos(carbon.saved_vs_car_kg)} daha az.` : ''}${r.per_user.every(p => p.co2_kg !== undefined) ? ` Kişi kişi: ${r.per_user.map(p => `${p.label} ${kilos(p.co2_kg!)}`).join(', ')}.` : ''}`}</Label> : null}
      </Fold> : null}
      <Fold title="Neden bu mekân?" icon={Info} summary={friendlyReason(r)}><Scores r={r} /></Fold>
    </View>
  </>;
}

/** The other hours that were compared, and how full public transport usually is at the chosen one. */
function Times({ r }: { r: Recommendation }) {
  const t = useTheme(), options = r.time_options || [];
  if (options.length < 2 && !r.crowd_level) return null;
  return <Fold title="Denenen saatler" icon={CalendarClock} summary={[options.length > 1 && `${options.length} saat karşılaştırıldı`, r.crowd_level && `toplu taşıma: ${r.crowd_level}`].filter(Boolean).join(' · ')}>
    {options.length > 1 ? <View style={{ gap: 6 }}><Hint>Saat ve o saatteki en uzun yol</Hint>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>{options.map(option => { const chosen = Boolean(r.meeting_time?.endsWith(option.time)); return <View key={option.time} style={{ paddingVertical: 5, paddingHorizontal: 8, borderRadius: 8, borderWidth: 1, borderColor: chosen ? t.primary : t.divider }}>
        <Text style={{ color: option.longest_minutes === null ? t.secondary : t.text, fontSize: 13, fontWeight: chosen ? '700' : '400' }}>{`${option.time}: ${option.longest_minutes === null ? 'uygun değil' : `${option.longest_minutes.toFixed(0)} dk`}`}</Text></View>; })}</View></View> : null}
    {r.crowd_level ? <Label>{`O saatte toplu taşıma: ${r.crowd_level} (genel saat örüntüsü, canlı veri değil).`}</Label> : null}
  </Fold>;
}

function Scores({ r }: { r: Recommendation }) {
  const b = r.score_breakdown;
  return <>
    {(b.mobility_fairness_component || 0) > 0 && <ScoreLine label="Adil yol süresi" value={b.fairness_score || 0} />}
    {(b.mobility_carbon_component || 0) > 0 && <ScoreLine label="Düşük karbon" value={b.carbon_norm || 0} />}
    <ScoreLine label="Mekân puanı" value={b.rating_norm} />
    <ScoreLine label="Fiyat" value={b.cost_norm} />
    <ScoreLine label="Herkese yakınlık" value={b.proximity_norm} />
    <Hint>{`Kuş uçuşu uzaklık: ${b.proximity_contributions.map(p => `${p.label} ${kilometres(p.distance_km)}`).join(', ')}`}</Hint>
  </>;
}

function ScoreLine({ label, value }: { label: string; value: number }) {
  const t = useTheme();
  const v = Math.max(0, Math.min(1, value || 0));
  return <View style={{ gap: 6 }} accessible accessibilityLabel={`${label} yüzde ${Math.round(v * 100)}`}>
    <View style={styles.between}><Label secondary>{label}</Label><Text style={{ color: t.text, fontWeight: '600', fontSize: 14 }}>{`%${Math.round(v * 100)} ${v >= 0.75 ? 'güçlü' : v >= 0.5 ? 'iyi' : 'zayıf'}`}</Text></View>
    <View style={{ height: 8, borderRadius: 4, backgroundColor: t.divider, overflow: 'hidden' }}><View style={{ width: `${v * 100}%`, height: 8, backgroundColor: t.primary, borderRadius: 4 }} /></View>
  </View>;
}
