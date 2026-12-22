import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { AppState, View, type TextInputInstance } from 'react-native';
import { ArrowRight, Check, PencilLine, SlidersHorizontal, Sparkles, Trash2 } from 'lucide-react-native';
import { ActionBar, Bars, type BarNote } from './ActionBar';
import { Button, Card, Chip, Consent, Field, Fold, Heading, Hint, Label, Notice, Section, Segmented, Stepper, styles, useTheme } from './components';
import { announce } from './platform';
import { briefProblems, briefWithForm, choiceLine, emptyBrief, interests, onlyMentioned, options, planLines, type MeetingPlan, type PlanBrief, type PlanInterpretation, type PlanResult } from './planner';
import { Opened, pointTo, type Reveal } from './reveal';
import { Screen } from './Screen';
import { Dialog } from './Sheet';
import type { Meeting } from './useMeeting';

type Props = { m: Meeting; active: boolean; header: ReactNode; notes: BarNote[]; ideas: boolean; setIdeas: (open: boolean) => void; onTransferred: () => void };
/** Two pages, the form and the `ideas`: what the main button brings is on screen at once. Both stay mounted under the other part of the app,
 * but are not drawn again there. A running search does not lock the plan: only handing it over has to wait. */
export const MeetingPlanner = memo(function MeetingPlanner({ m, active, header, notes, ideas, setIdeas, onTransferred }: Props) {
    const [text, setText] = useState('');
  const [brief, setBrief] = useState<PlanBrief>({ ...emptyBrief });
  const [proposal, setProposal] = useState<PlanInterpretation | null>(null);
  const [result, setResult] = useState<PlanResult | null>(null);
  const [selected, setSelected] = useState('');
  const [pending, setPending] = useState<MeetingPlan | null>(null), [moving, setMoving] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [checked, setChecked] = useState(false);  // "Plan öner" was pressed: what is missing is marked until it is filled in
  const wrong = checked ? briefProblems(brief) : {};
  const city = useRef<TextInputInstance>(null), size = useRef<TextInputInstance>(null), reveal = useRef<Reveal>(null);
  const lock = useRef('');
  const requestSequence = useRef(0);
  const version = useRef(0);
  const expires = useRef(Date.now() + 7200000);
  const disabled = busy === 'recommend', most = m.config?.max_participants || 8;
  function clear() {
    requestSequence.current++; lock.current = ''; setBusy('');
    version.current++; setText(''); setBrief({ ...emptyBrief }); setProposal(null); setResult(null);
    setSelected(''); setPending(null); setError(''); setIdeas(false); setChecked(false);
  }
  useEffect(() => { expires.current = Date.now() + 7200000; }, [text, brief]);
  useEffect(() => {
    const check = () => { if (Date.now() >= expires.current) { clear(); expires.current = Date.now() + 7200000; } };
    const timer = setInterval(check, 15000);
    const sub = AppState.addEventListener('change', check);
    return () => { clearInterval(timer); sub.remove(); };
  }, []);
  function update(patch: Partial<PlanBrief>) {
    version.current++;
    setBrief(current => ({ ...current, ...patch })); setProposal(null); setResult(null); setSelected(''); setError('');
  }
  async function run(kind: string) {
    if (lock.current && !(kind === 'recommend' && lock.current === 'interpret')) return;
    version.current++;
    const request = ++requestSequence.current;
    lock.current = kind; setBusy(kind); setError('');
    if (kind === 'interpret') setProposal(null);
    const current = version.current;
    try {
      await m.api.connect();
      const config = await m.api.runtime();
      if (kind === 'interpret') {
        // Only a server that reads these wishes accepts them in the request.
        const sent = config.capabilities?.wishes_v1 ? briefWithForm(brief, m) : brief;
        const value = await m.api.interpretPlan(text, sent, { offered_plan_ids: result?.plans.map(plan => plan.id) || [], selected_plan_id: selected || null });
        if (version.current === current) setProposal({ ...value, brief: onlyMentioned(value.brief, brief, sent) });
      } else {
        const value = await m.api.recommendPlans(brief);
        if (version.current !== current) return;
        // Without a plan there is nothing to look at: what the server asks for is answered in the form.
        if (!value.plans.length) { setError(value.questions.join('\n') || 'Plan fikri bulunamadı. Bilgileri değiştirip yeniden deneyin.'); return; }
        setResult(value); setSelected(''); setIdeas(true); announce(`${value.plans.length} plan fikri`);
      }
    } catch (cause) { if (version.current === current) setError(cause instanceof Error ? cause.message : 'Plan hazırlanamadı.'); }
    finally { if (request === requestSequence.current) { lock.current = ''; setBusy(''); } }
  }
  function suggest() {
    const missing = briefProblems(brief);
    setChecked(true); setError('');
    if (missing.city) pointTo(city.current, missing.city, reveal.current);
    else if (missing.group_size) pointTo(size.current, missing.group_size, reveal.current);
    else void run('recommend');
  }
  /** The draft fills the form, or points at one of the plans that were offered. */
  function takeDraft(draft: PlanInterpretation) {
    setBrief(draft.brief); setProposal(null);
    if (draft.selected_plan_id) { setSelected(draft.selected_plan_id); setIdeas(true); } else setResult(null);
  }
  async function transfer(plan: MeetingPlan) {
    setMoving(true);
    const done = await m.transferPlan(plan.handoff);
    setMoving(false);
    if (done) { setPending(null); onTransferred(); }
  }
  const stay = () => { if (!moving) setPending(null); };
  const carried = planLines(brief);
  const barNotes = error ? [...notes, { text: error, error: true, onClose: () => setError('') }] : notes;

  return <>
    <Screen active={active} top={ideas ? 'ideas' : 'form'} reveal={reveal} header={header}>
      <View style={{ display: ideas ? 'none' : 'flex' }}><Section>
        <Heading>Birlikte ne yapalım?</Heading>
        <Field label="Buluşmayı anlat" multiline maxLength={1200} editable={!disabled} value={text} onChangeText={value => { version.current++; setText(value); setProposal(null); }}
          placeholder="Ankara'da üç arkadaş, iki saatlik sakin ve ekonomik bir buluşma istiyoruz." style={{ minHeight: 88, textAlignVertical: 'top' }} />
        <Hint>Metin sunucudaki Llama ile işlenir; tam adres veya iletişim bilgisi yazmayın.</Hint>
        <Button label="Anlattıklarımdan taslak çıkar" icon={Sparkles} tone="secondary" loading={busy === 'interpret'} disabled={disabled || text.trim().length < 5 || !m.health?.ai_ready} onPress={() => void run('interpret')} />
        {!m.health?.ai_ready && <Hint>Llama hazır değil. Buluşma bilgilerini kendiniz doldurabilirsiniz.</Hint>}
        {proposal && <Draft draft={proposal} />}
        {carried.map(line => <Notice key={line}>{line}</Notice>)}
        {carried.length > 0 && <Button label="Plan koşullarını kaldır" tone="secondary" disabled={disabled} onPress={() => update({ conditions: undefined, mobility: undefined, accessible: undefined, time_window: undefined })} />}
        <View style={styles.row}>
          <View style={{ flexGrow: 1, flexBasis: 130 }}><Field label="Plan şehri" inputRef={city} error={wrong.city} value={brief.city} maxLength={80} editable={!disabled} onChangeText={city => update({ city })} /></View>
          <View style={{ flexGrow: 1, flexBasis: 170 }}><Field label="İlçe veya semt (isteğe bağlı)" value={brief.area} maxLength={100} editable={!disabled} onChangeText={area => update({ area })} /></View>
        </View>
        <View style={styles.row}>
          <View style={{ flexGrow: 1, flexBasis: 130 }}>{brief.group_size === null ? <Field label="Kaç kişisiniz?" inputRef={size} error={wrong.group_size} keyboardType="number-pad" maxLength={2} value="" editable={!disabled} onChangeText={value => { if (/^\d+$/.test(value)) update({ group_size: Math.min(most, Math.max(2, Number(value))) }); }} />
            : <Stepper stacked label="Kişi sayısı" value={brief.group_size} min={2} max={most} disabled={disabled} onChange={group_size => update({ group_size })} />}</View>
          <View style={{ flexGrow: 1, flexBasis: 170 }}><Stepper stacked label="Süre (dakika)" value={brief.duration_minutes} min={30} max={360} step={15} disabled={disabled} onChange={duration_minutes => update({ duration_minutes })} /></View>
        </View>
        <Label>İlgi alanları</Label>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{interests.map(([id, label]) => <Chip key={id} label={label} checked={brief.interests.includes(id)} disabled={disabled}
          onChange={checked => update({ interests: checked ? [...brief.interests, id] : brief.interests.filter(i => i !== id) })} />)}</View>
        <Fold title="Bütçe, ortam ve tempo" summary={choiceLine(brief)} icon={SlidersHorizontal}>
          <Label>Bütçe tercihi</Label><Segmented label="Bütçe tercihi" items={options.budget.map(([, label]) => label)} value={options.budget.find(([id]) => id === brief.budget)![1]} disabled={disabled} onChange={label => update({ budget: options.budget.find(([, name]) => name === label)![0] })} />
          <Label>Ortam</Label><Segmented label="Ortam" items={options.environment.map(([, label]) => label)} value={options.environment.find(([id]) => id === brief.environment)![1]} disabled={disabled} onChange={label => update({ environment: options.environment.find(([, name]) => name === label)![0] })} />
          <Label>Tempo</Label><Segmented label="Tempo" items={options.pace.map(([, label]) => label)} value={options.pace.find(([id]) => id === brief.pace)![1]} disabled={disabled} onChange={label => update({ pace: options.pace.find(([, name]) => name === label)![0] })} />
          <Consent label="Yağmur ihtimaline karşı kapalı alanda B planı ekle" checked={!!brief.indoor_backup} disabled={disabled} onChange={indoor_backup => update({ indoor_backup })} />
        </Fold>
        <Hint>Planınız yalnızca bu oturumda tutulur ve iki saat işlem yapılmadığında temizlenir.</Hint>
      </Section></View>

      <View style={{ display: ideas ? 'flex' : 'none' }}><Section>
        <Heading>Plan fikirleri</Heading>
        {result?.questions.map(q => <Notice key={q}>{q}</Notice>)}
        {result?.plans.map(plan => <Idea key={plan.id} plan={plan} open={selected === plan.id} disabled={disabled} backup={brief.indoor_backup ? result.backups?.[plan.id] || null : undefined}
          onToggle={open => setSelected(open ? plan.id : '')} onPick={picked => { m.setError(''); setPending(picked); }} />)}
        {result?.warnings.map(w => <Hint key={w}>{w}</Hint>)}
        <Button label="Planı temizle" icon={Trash2} tone="secondary" disabled={disabled} onPress={clear} />
      </Section></View>
    </Screen>
    {active ? <Bars><ActionBar notes={barNotes}><View style={{ flexDirection: 'row', gap: 8 }}>
      {ideas ? <View style={{ flex: 1 }}><Button label="Bilgileri değiştir" icon={PencilLine} tone="secondary" onPress={() => setIdeas(false)} /></View> : proposal ? <>
        {/* Decided first: plans made beside an open draft would leave it out without a word. */}
        <Button label="Vazgeç" tone="secondary" onPress={() => setProposal(null)} disabled={disabled} />
        <View style={{ flex: 1 }}><Button label="Taslağı kullan" icon={Check} disabled={disabled || Boolean(proposal.questions?.length)} onPress={() => takeDraft(proposal)} /></View></> : <>
        {result ? <Button label="Fikirleri gör" tone="secondary" onPress={() => setIdeas(true)} /> : null}
        <View style={{ flex: 1 }}><Button label="Plan öner" icon={Sparkles} loading={busy === 'recommend'} disabled={disabled} onPress={suggest} /></View></>}
    </View></ActionBar></Bars> : null}
    <Dialog visible={pending !== null} title="Mekân aramasına aktar" onClose={stay} footer={<>
      {m.error ? <Notice error>{m.error}</Notice> : m.busy ? <Hint>{`${m.busy}…`}</Hint> : null}
      <Button label="Bilgileri aktar" icon={ArrowRight} disabled={Boolean(m.busy)} onPress={() => { if (pending) void transfer(pending); }} />
      <Button label="Planda kal" tone="secondary" disabled={moving} onPress={stay} />
    </>}>
      {pending ? <>
        <Label>{pending.title}, {pending.handoff.city}, {pending.handoff.group_size} kişi</Label>
        <Label>Şehir, kişi sayısı, mekân türü ve planın kriter ağırlıkları aktarılacak. Mevcut arama, kişi konumları ve filtreler temizlenecek; planınız burada kalacak. Ulaşım, saat aralığı, yol öncelikleri ve basamaksız erişim seçiminiz, plan ayrıca belirtmediyse değişmez.</Label>
        <Label>Puan %{pending.handoff.criterion_weights.rating}, Fiyat %{pending.handoff.criterion_weights.cost}, Yakınlık %{pending.handoff.criterion_weights.proximity}</Label>
        {planLines(pending.handoff).map(line => <Notice key={line}>{line}</Notice>)}
        <Label>Kişi konumlarını Ortayol’da gireceksiniz. Henüz Google araması yapılmayacak.</Label>
      </> : null}
    </Dialog>
  </>;
}, (before, after) => !before.active && !after.active);

/** What was understood from the text; nothing is taken over before it is confirmed in the bar at the bottom. */
function Draft({ draft }: { draft: PlanInterpretation }) {
  const t = useTheme(), { brief } = draft;
  return <Opened style={{ borderLeftWidth: 3, borderLeftColor: t.accent, paddingLeft: 14, gap: 12 }}>
    <Heading small>Taslağı incele</Heading>
    <Label>{brief.city || 'Şehir belirtilmedi'}{brief.area ? `, ${brief.area}` : ''}, {brief.group_size ?? '?'} kişi, {brief.duration_minutes} dk</Label>
    <Label>{choiceLine(brief)}</Label>
    <Label>{brief.interests.map(id => interests.find(([key]) => key === id)?.[1]).join(', ') || 'İlgi alanı belirtilmedi'}</Label>
    {draft.warnings.filter(w => !w.startsWith('Erişilebilirlik:')).map(w => <Hint key={w}>{w}</Hint>)}
    {planLines(brief).map(line => <Notice key={line}>{line}</Notice>)}
    {draft.questions?.map(question => <Notice key={question}>{question}</Notice>)}
    {brief.indoor_backup && <Notice>Kapalı alan için B planı isteniyor.</Notice>}
  </Opened>;
}

/** `backup`: the same plan indoors; null when none keeps the conditions, undefined when none was asked for. */
function Idea({ plan, open, backup, disabled, onToggle, onPick }: { plan: MeetingPlan; open: boolean; backup?: MeetingPlan | null; disabled: boolean; onToggle: (open: boolean) => void; onPick: (plan: MeetingPlan) => void }) {
  return <Card gap={8}>
    <Hint>{`${plan.duration_minutes} dk, ${plan.handoff.group_size} kişi, ${plan.handoff.city}`}</Hint><Heading small>{plan.title}</Heading><Label>{plan.summary}</Label><Hint>{plan.reason}</Hint>
    <Fold title="Planın adımları" summary={`${plan.steps.length} adım`} open={open} onToggle={onToggle}>{plan.steps.map(step => <Label key={step.title}>{step.title} - {step.minutes} dk</Label>)}{plan.checks.map(check => <Hint key={check}>{check}</Hint>)}</Fold>
    <Button label="Ortayol’da mekân bul" icon={ArrowRight} tone="secondary" disabled={disabled} onPress={() => onPick(plan)} />
    {backup ? <View style={{ gap: 8 }}><Heading small>B planı: {backup.title}</Heading>
      <Label>{backup.summary}</Label><Hint>{`${plan.duration_minutes} dk, ${plan.handoff.group_size} kişi. Bütçe koşulları korunur; fiyat ve müsaitlik doğrulanmamıştır.`}</Hint>
      <Button label="B planı için mekân bul" tone="secondary" disabled={disabled} onPress={() => onPick(backup)} /></View> : null}
    {backup === null ? <Label>Koşullarınızı koruyan kapalı alan alternatifi bulunamadı.</Label> : null}
  </Card>;
}
