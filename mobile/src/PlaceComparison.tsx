import { useState } from 'react';
import { View } from 'react-native';
import { Columns2 } from 'lucide-react-native';
import type { Recommendation } from './types';
import { Chip, Fold, Label } from './components';
import { kilos, longestTrip } from './domain';

function minutes(n?: number) { return n !== undefined && Number.isFinite(n) ? Number(n.toFixed(1)).toLocaleString('tr-TR') + ' dk' : 'Bilinmiyor'; }
export function PlaceComparison({ items }: { items: Recommendation[] }) {
  const [ids, setIds] = useState(['', '']);
  if (items.length < 2) return null;
  const a = items.find(r => r.candidate.id === ids[0]) || items[0]!;
  const others = items.filter(r => r !== a);
  const b = others.find(r => r.candidate.id === ids[1]) || others[0]!;
  const users = new Map([...a.per_user, ...b.per_user].map(p => [p.user_id, p.label]));
  type Row = [label: string, a: number | undefined, b: number | undefined, show?: (n: number) => string, less?: string, more?: string];
  const rows: Row[] = [['Ortalama yol', a.t_avg_minutes, b.t_avg_minutes], ['En uzun yol', longestTrip(a), longestTrip(b)]];
  users.forEach((label, id) => rows.push([label, a.per_user.find(p => p.user_id === id)?.raw_duration_minutes, b.per_user.find(p => p.user_id === id)?.raw_duration_minutes]));
  if (a.fairness && b.fairness) rows.push(['Kişiler arasındaki yol farkı', a.fairness.spread_minutes, b.fairness.spread_minutes, minutes, ' daha az', ' daha çok']);
  if (a.carbon && b.carbon) rows.push(['Grubun tahmini CO₂ salımı', a.carbon.group_co2_kg, b.carbon.group_co2_kg, kilos, ' daha az', ' daha çok']);
  return <Fold title="İki mekânı karşılaştır" icon={Columns2}>
    {[a,b].map((r,i) => <View key={i} style={{ gap: 6 }}><Label>{i ? 'B' : 'A'} mekânı: {r.candidate.name}</Label>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{(i ? others : items).map(x => <Chip key={x.candidate.id} label={x.candidate.name} checked={x === r} onChange={() => setIds(i ? [a.candidate.id, x.candidate.id] : [x.candidate.id, b.candidate.id])} />)}</View></View>)}
    {(a.meeting_time || b.meeting_time) && <View><Label>Önerilen buluşma saati</Label><Label secondary>{`A: ${a.meeting_time || 'Yok'}\nB: ${b.meeting_time || 'Yok'}`}</Label></View>}
    {rows.map(([label, x, y, show = minutes, less = ' daha kısa', more = ' daha uzun'], i) => {
      const d = show === minutes ? (Math.round((y ?? NaN) * 10) - Math.round((x ?? NaN) * 10)) / 10 : (Math.round((y ?? NaN) * 100) - Math.round((x ?? NaN) * 100)) / 100;
      const text = (n?: number) => n === undefined || !Number.isFinite(n) ? 'Bilinmiyor' : show(n);
      return <View key={i}><Label>{label}</Label><Label secondary>A: {text(x)} / B: {text(y)}</Label><Label>{!Number.isFinite(d) ? 'Karşılaştırılamıyor' : d === 0 || text(x) === text(y) ? 'Aynı' : `B: ${show(Math.abs(d))}${d < 0 ? less : more}`}</Label></View>;
    })}
  </Fold>;
}
