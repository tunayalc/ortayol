import { useEffect, useRef, useState, type ReactNode } from 'react';
import { View, type HostInstance } from 'react-native';
import { Flag, Leaf, Scale, SlidersHorizontal, Sparkles } from 'lucide-react-native';
import { Button, Card, Field, Fold, Heading, Hint, IconButton, Label, Notice, Section, Segmented, Stepper, Text, Toggle, WeightSlider, Wrong, styles, useTheme } from './components';
import { conditionLines, neverMatches } from './conditions';
import { initialMobility, mobilityLevel, mobilityLevels, profileOf, profiles, rebalanceWeights, setMobilityLevel, settingsLine, suggestionChanges } from './domain';
import { readFrom } from './platform';
import type { StepProps } from './PlaceStep';
import { Opened } from './reveal';
import { Dialog } from './Sheet';
import type { CriterionWeights, FeedbackReason, Mobility } from './types';
import type { Meeting } from './useMeeting';

const weightLabels: Record<keyof CriterionWeights, string> = { rating: 'Mekân puanı', cost: 'Fiyat uygunluğu', proximity: 'Kişilere yakınlık' };
const reports: Array<[FeedbackReason, string]> = [['incorrect_preferences', 'Tercihimi yanlış anladı'], ['unsafe_response', 'Uygunsuz yanıt'], ['other', 'Başka bir sorun']];

export function PrioritiesStep({ m, disabled, offline, heading, problem, field }: StepProps & { offline: boolean }) {
  const p = m.preferences, conditions = conditionLines(p.conditions);
  return <Section>
    <Heading ref={heading}>Neye önem veriyorsunuz?</Heading>
    <Segmented label="Öncelik" items={profiles.map(profile => profile.label)} hints={profiles.map(profile => profile.hint)} disabled={disabled} value={profileOf(p.weights) || ''}
      onChange={label => m.setPreferences({ ...p, weights: { ...profiles.find(profile => profile.label === label)!.weights } })} />
    <MobilityCard value={p.mobility || initialMobility} disabled={disabled} onChange={mobility => m.setPreferences({ ...p, mobility })} />
    {conditions.map(line => <Notice key={line}>{line}</Notice>)}
    {/* Conditions nobody can meet are told and removed in the bar at the bottom. */}
    {conditions.length > 0 && !neverMatches(p.conditions) && <Button label="Kesin koşulları kaldır" tone="secondary" disabled={disabled} onPress={() => m.setPreferences({ ...p, conditions: undefined })} />}
    <View>
      <Wish m={m} disabled={disabled} offline={offline}>
        {problem?.field === 'wish' ? <Wrong ref={field('wish')}>{problem.message}</Wrong> : null}
      </Wish>
      <Fold title="Ayrıntılı ayarlar" summary={settingsLine(p)} icon={SlidersHorizontal}>
        {(Object.keys(weightLabels) as Array<keyof CriterionWeights>).map(key => <WeightSlider key={key} label={weightLabels[key]} value={p.weights[key]} disabled={disabled}
          onChange={value => m.setPreferences({ ...p, weights: rebalanceWeights(p.weights, key, value) })} />)}
        <Stepper label="Öneri sayısı" min={1} max={m.config?.max_k || 3} value={p.k} disabled={disabled} onChange={k => m.setPreferences({ ...p, k })} />
        <Toggle label="En düşük mekân puanı" value={p.minRating !== null} disabled={disabled} onChange={on => m.setPreferences({ ...p, minRating: on ? 4 : null })} />
        {p.minRating !== null && <Stepper label="Minimum puan" min={0} max={5} step={0.5} value={p.minRating} disabled={disabled} onChange={minRating => m.setPreferences({ ...p, minRating })} />}
        <Toggle label="Kişi başına süre sınırı" value={p.maxMinutes !== null} disabled={disabled} onChange={on => m.setPreferences({ ...p, maxMinutes: on ? 30 : null })} />
        {p.maxMinutes !== null && <Stepper label="En fazla dakika" min={5} max={240} step={5} value={p.maxMinutes} disabled={disabled} onChange={maxMinutes => m.setPreferences({ ...p, maxMinutes })} />}
        <Hint>Fiyat seviyesi gerçek bir TL tutarı değildir. Yol süreleri her kişinin seçtiği ulaşım biçimine göredir; kişi ağırlıkları yakınlığı, adil yol süresini ve önerilen saati etkiler.</Hint>
      </Fold>
    </View>
  </Section>;
}

/** Fair trips, carbon and crowds: three rows of one card. */
function MobilityCard({ value, onChange, disabled }: { value: Mobility; onChange: (value: Mobility) => void; disabled: boolean }) {
  const t = useTheme();
  const row = (key: 'fairness' | 'carbon', title: string, helper: string, Icon: typeof Leaf) =>
    <View key={key} style={{ gap: 6 }}>
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}><Icon size={18} color={t.accent} />
        <View style={{ flex: 1 }}><Text style={{ color: t.text, fontSize: 15, lineHeight: 20, fontWeight: '600' }}>{title}</Text><Hint>{helper}</Hint></View></View>
      <Segmented label={title} items={mobilityLevels.map(([, label]) => label)} disabled={disabled} value={mobilityLevel(value[key])}
        onChange={label => onChange(setMobilityLevel(value, key, mobilityLevels.find(([, item]) => item === label)![0]))} />
    </View>;
  return <Card gap={14}>
    {row('fairness', 'Herkese adil yol süresi', 'En uzun yolu kısaltır, süreleri dengeler.', Scale)}
    {row('carbon', 'Düşük karbon', 'Tahmini CO₂ salımı düşük yerleri öne çıkarır.', Leaf)}
    <Toggle label="Kalabalık saatlerden kaçın" helper="Saat aralığı seçince işe yarar. Genel saat örüntüsüdür, canlı veri değildir." value={value.avoid_crowds} disabled={disabled} onChange={avoid_crowds => onChange({ ...value, avoid_crowds })} />
  </Card>;
}

/** A sentence becomes a suggestion; nothing changes before it is confirmed. `children`: what is wrong with leaving it open. */
function Wish({ m, disabled, offline, children }: { m: Meeting; disabled: boolean; offline: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false), [reporting, setReporting] = useState(false);
  const wishes = m.config?.capabilities?.wishes_v1 === true, asleep = m.health?.ai_ready === false;
  return <Fold title="Kendi cümlenizle anlatın" summary="Önce öneriyi görür, sonra uygularsınız." icon={Sparkles} open={open || !!m.suggestion} onToggle={setOpen}>
    {asleep && (wishes ? <Hint>Şu anda gün ve saat, adil yol, düşük karbon ve basamaksız erişim istekleri anlaşılıyor; diğerleri için yukarıdaki seçenekleri kullanın.</Hint>
      : <Notice>Bu özellik şu anda kullanılamıyor; yukarıdaki seçeneklerle devam edebilirsiniz.</Notice>)}
    <Field label="Buluşma tercihiniz" multiline numberOfLines={3} maxLength={500} value={m.text} editable={!disabled} onChangeText={m.setText}
      placeholder={wishes ? 'Örn. Cumartesi öğleden sonra buluşalım, herkes eşit yol gitsin.' : 'Örn. Fiyat önemli, puanı en az 4 olsun.'} style={{ minHeight: 88, textAlignVertical: 'top' }} />
    <Hint>Konum, kimlik veya ödeme bilgisi yazmayın.</Hint>
    <Button label="Tercih önerisi oluştur" icon={Sparkles} tone="secondary" onPress={() => void m.interpret()} disabled={disabled || offline || !m.config || (asleep && !wishes)} />
    {children}
    {m.suggestion ? <SuggestionReview m={m} disabled={disabled} onReport={() => setReporting(true)} /> : null}
    <Hint>Built with Meta Llama 3</Hint>
    <Dialog visible={reporting} title="Öneriyi bildir" onClose={() => setReporting(false)}>
      <Label>Yalnızca sorun türü ve kriter ağırlıkları gönderilir; metniniz ve konumlarınız eklenmez.</Label>
      {reports.map(([reason, label]) => <Button key={reason} label={label} icon={Flag} tone="secondary" onPress={() => { setReporting(false); void m.report(reason); }} />)}
    </Dialog>
  </Fold>;
}

/** What would change. It is applied or dropped in the bar at the bottom, where the search would otherwise start without it. */
function SuggestionReview({ m, disabled, onReport }: { m: Meeting; disabled: boolean; onReport: () => void }) {
  const t = useTheme(), s = m.suggestion!, changes = suggestionChanges(s, m.preferences, m.input);
  // The server's own warning already says it for step-free access.
  const told = s.warnings.some(warning => warning.startsWith('Erişilebilirlik:'));
  const heading = useRef<HostInstance>(null);
  useEffect(() => { readFrom(heading.current); }, []);
  return <Opened style={{ borderLeftWidth: 3, borderLeftColor: t.accent, paddingLeft: 14, gap: 12 }}>
    <View style={styles.between}><View style={{ flex: 1 }}><Heading small ref={heading}>Öneriyi incele</Heading><Hint>Bu değerler henüz uygulanmadı.</Hint></View>
      <IconButton label="Yapay zekâ önerisini bildir" icon={Flag} onPress={onReport} disabled={disabled} /></View>
    {changes.length ? changes.map(line => <Label key={line}>{`• ${line}`}</Label>) : <Label>Ayarlarınızda bir değişiklik yok.</Label>}
    {s.warnings.map((warning, i) => <Notice key={i}>{warning}</Notice>)}
    {conditionLines(s.conditions).filter(line => !told || !line.startsWith('Basamaksız erişim:')).map(line => <Notice key={line}>{line}</Notice>)}
    {s.questions?.map(question => <Notice key={question}>{question}</Notice>)}
  </Opened>;
}
