import { useEffect, useRef, useState } from 'react';
import { Appearance, Image, Platform, View, useColorScheme, useWindowDimensions, type HostInstance } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { useNetworkState } from 'expo-network';
import { CircleHelp, RefreshCw, Settings } from 'lucide-react-native';
import { Bars, SearchBar, StepBar, type BarNote } from './src/ActionBar';
import { IconButton, Segmented, styles, Text, ThemeContext, useFlat, useTheme } from './src/components';
import { ConsentScreen } from './src/ConsentScreen';
import { hasConsent, saveConsent } from './src/consentStore';
import { DeleteDialog } from './src/DeleteDialog';
import { guideSeen, HowTo, markGuideSeen } from './src/HowTo';
import { currentPlace } from './src/location';
import { MeetingPlanner } from './src/MeetingPlanner';
import { PeopleStep } from './src/PeopleStep';
import { PlaceStep } from './src/PlaceStep';
import { announce, readFrom, useBack } from './src/platform';
import { PrioritiesStep } from './src/PrioritiesStep';
import { resultCount, ResultsStep } from './src/ResultsStep';
import { ballotAction } from './src/RoomHost';
import { readySeats } from './src/roomStore';
import { pointTo, type Reveal, type Target } from './src/reveal';
import { Page, Screen } from './src/Screen';
import { WRONG_PLACES } from './src/search';
import { secureConsentStorage } from './src/secureConsentStorage';
import { SettingsSheet } from './src/SettingsSheet';
import { PrivacyCover } from './src/Sheet';
import { firstProblem, visit, type Problem, type Step } from './src/steps';
import { dark, light, saveAppearance, savedAppearance } from './src/theme';
import { useMeeting } from './src/useMeeting';
import { useRoom } from './src/useRoom';

const FIND = 'Mekân bul', PLAN = 'Buluşma planı';

export default function App() {
  const scheme = useColorScheme();
  const [appearance, setAppearance] = useState<string>('Sistem');
  const isDark = appearance === 'Koyu' || (appearance === 'Sistem' && scheme === 'dark');
  const [accepted, setAccepted] = useState<boolean | null>(null);
  // The look is known before the first screen, so a dark choice does not start with a light flash.
  useEffect(() => { void Promise.all([hasConsent(secureConsentStorage), savedAppearance(secureConsentStorage)]).then(([consent, look]) => { setAppearance(look); setAccepted(consent); }); }, []);
  // Dialogs and the keyboard belong to the system: they follow the app's choice instead of the phone's.
  useEffect(() => { if (Platform.OS !== 'web') Appearance.setColorScheme(appearance === 'Koyu' ? 'dark' : appearance === 'Açık' ? 'light' : 'unspecified'); }, [appearance]);
  const chooseAppearance = (look: string) => { setAppearance(look); void saveAppearance(secureConsentStorage, look); };
  return <SafeAreaProvider><ThemeContext.Provider value={isDark ? dark : light}>
    <StatusBar style={isDark ? 'light' : 'dark'} />{accepted === null ? null : accepted ? <MobileApp appearance={appearance} setAppearance={chooseAppearance} /> : <ConsentScreen onAccept={() => { void saveConsent(secureConsentStorage); setAccepted(true); }} />}
  </ThemeContext.Provider></SafeAreaProvider>;
}

function MobileApp({ appearance, setAppearance }: { appearance: string; setAppearance: (look: string) => void }) {
  const t = useTheme();
  const m = useMeeting();
  const network = useNetworkState();
  const roomMode = m.entry === 'room';
  const room = useRoom(m, roomMode && Boolean(m.config));
  const latest = useRef({ room, parsed: m.parsed });  // what they say after a search that failed
  latest.current = { room, parsed: m.parsed };
  const [engine, setEngine] = useState(FIND), [ideas, setIdeas] = useState(false);  // which part, and which page of the plan
  const [history, setHistory] = useState<Step[]>(['place']), step = history[history.length - 1]!;
  const [arrivals, setArrivals] = useState(0);
  const [settings, setSettings] = useState(false), [asking, setAsking] = useState(false), [guide, setGuide] = useState(false);
  const [locating, setLocating] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const headings = useRef<Partial<Record<Step, HostInstance | null>>>({}), read = useRef(false);
  const fields = useRef<Record<string, Target | null>>({}), reveal = useRef<Reveal>(null);
  const { height, fontScale } = useWindowDimensions();
  const low = height / Math.max(1, fontScale) < 700;  // a small phone, one on its side, or large letters
  const offline = network.isConnected === false || network.isInternetReachable === false;
  const disabled = Boolean(m.busy) || locating;

  useEffect(() => { void guideSeen(secureConsentStorage).then(seen => setGuide(!seen)); }, []);
  const closeGuide = () => { setGuide(false); void markGuideSeen(secureConsentStorage); };
  useEffect(() => { if (!offline) void m.reconnect(); }, [offline]);
  useEffect(() => { if (m.error) announce(m.error); }, [m.error]);
  useEffect(() => { if (m.notice) announce(m.notice); }, [m.notice]);
  useEffect(() => { if (room.notice) announce(room.notice); }, [room.notice]);
  const changes = room.changes.join(' ');
  useEffect(() => { if (changes) announce(changes); }, [changes]);
  // After a search the heading of the results is read instead.
  useEffect(() => { if (m.results && !m.busy) announce(resultCount(m.results.recommendations.length)); }, [m.results]);

  /** `aloud`: the screen reader goes to the heading of the step. A tapped tab says by itself that it is chosen. */
  function open(next: Step, aloud = true) {
    read.current = aloud;
    setHistory(steps => visit(steps, next)); setArrivals(count => count + 1);
  }
  useEffect(() => { if (read.current) readFrom(headings.current[step]); }, [arrivals]);
  /** The user goes on: what was said about the page before is done with. */
  const go = (next: Step, aloud = true) => { m.setNotice(''); m.setError(''); open(next, aloud); };
  useBack(engine === PLAN || history.length > 1, () => {
    if (engine === PLAN) { if (ideas) setIdeas(false); else setEngine(FIND); return; }
    read.current = true;
    setHistory(steps => steps.slice(0, -1)); setArrivals(count => count + 1);
  });

  /** Opens the step that has the field and goes to it; the message stands beside the field. */
  const fail = (found: Problem) => { m.setError(''); open(found.step, false); setProblem(found); };
  useEffect(() => { if (problem) pointTo(fields.current[problem.field], problem.message, reveal.current); }, [problem]);
  useEffect(() => { setProblem(null); }, [m.input, m.suggestion]);
  const firstMissing = () => firstProblem(m.input, m.config?.max_participants || 8, roomMode, Date.now());

  /** "Devam" waits for its own fields: a missing city would otherwise be told only after everybody has been typed in. */
  function next() {
    const missing = firstMissing();
    if (missing?.step === 'place') fail(missing); else go('people');
  }
  async function search(again: boolean) {
    const missing: Problem | null = m.suggestion ? { step: 'priorities', field: 'wish', message: 'Önce bu öneriyi uygulayın veya vazgeçin.' } : m.hasScenario && !again ? null : firstMissing();
    if (missing) { fail(missing); return; }
    if (await m.search(roomMode ? () => room.prepareSearch(again) : undefined, again)) { open('results'); return; }
    const { room: { room: seats }, parsed } = latest.current, wrong = parsed.findIndex(p => p.error);
    if (wrong >= 0) fail({ step: 'people', field: `place-${wrong}`, message: parsed[wrong]!.error! });
    else if (roomMode && (!seats || readySeats(seats).length < 2)) open('people');
  }
  async function edit(to: Step = 'place') {
    if (step === 'results') open(to);
    await m.edit();
  }
  /** Old messages stay behind: beside the delete button they would read as if deleting had failed. */
  const openSettings = () => { m.setError(''); m.setNotice(''); setSettings(true); };
  async function deleteData(everything: boolean) {
    const closed = !everything || !room.room || await room.close();
    if (!closed) room.hush();  // the next line tries again and says what is wrong
    if (await m.remove(everything) && !closed) room.ended();
  }
  async function useLocation() {
    setLocating(true); m.setError('');
    try {
      const value = await currentPlace();
      m.changePerson(0, { value, place: 'Bulunduğum konum', address: '' });
    } catch (cause) { m.setError(cause instanceof Error ? cause.message : 'Konum alınamadı.'); }
    finally { setLocating(false); }
  }

  const connection: BarNote[] = offline ? [{ text: 'İnternet bağlantısı yok. Yeni aramalar gönderilmiyor.', error: true }] : [];
  const wrongPlaces = step === 'people' && m.parsed.some(p => p.error);
  const notes: BarNote[] = settings ? [] : [...connection,
    ...(wrongPlaces ? [{ text: WRONG_PLACES, error: true }] : []),
    ...(m.error ? [{ text: m.error, error: true, onClose: () => m.setError('') }] : []),
    ...(m.notice ? [{ text: m.notice, onClose: () => m.setNotice('') }] : []),
    ...(roomMode && room.notice ? [{ text: room.notice, onClose: room.dismiss }] : [])];
  const ready = room.room ? readySeats(room.room).length : 0;
  const shared = { m, disabled, problem, field: (name: string) => (target: Target | null) => { fields.current[name] = target; } };
  const heading = (of: Step) => (text: HostInstance | null) => { headings.current[of] = text; };
  const header = <Header engine={engine} onEngine={setEngine} status={m.ranking ? 'Öneriler güncelleniyor' : ''} broken={offline || (!m.config && !m.busy)} blocked={disabled || offline}
    onGuide={() => setGuide(true)} onRefresh={() => void m.refresh()} onSettings={openSettings} />;
  return <SafeAreaView style={{ flex: 1, backgroundColor: t.background }} edges={['top']}>
    <View style={{ flex: 1 }}>
      {low ? null : header}
      {/* Every step stays mounted, so that nothing typed is lost on the others. The first one has a clock that runs on, so it is no `Page`. */}
      <Screen active={engine === FIND} top={`${arrivals}`} reveal={reveal} header={low ? header : null}>
        <View style={{ display: step === 'place' ? 'flex' : 'none' }}><PlaceStep {...shared} heading={heading('place')} onEdit={() => void edit()} /></View>
        <Page shown={step === 'people'}><PeopleStep {...shared} heading={heading('people')} room={room} offline={offline} locating={locating} onLocate={() => void useLocation()} onEdit={() => void edit()} /></Page>
        <Page shown={step === 'priorities'}><PrioritiesStep {...shared} heading={heading('priorities')} offline={offline} /></Page>
        <Page shown={step === 'results'}><ResultsStep m={m} room={room} disabled={disabled} heading={heading('results')} onTime={() => go('place')} onEdit={to => void edit(to)} onDelete={() => setAsking(true)} /></Page>
      </Screen>
      <MeetingPlanner m={m} active={engine === PLAN} header={low ? header : null} notes={connection} ideas={ideas} setIdeas={setIdeas} onTransferred={() => { setEngine(FIND); open('place'); }} />
      {engine === FIND && <Bars>
        <SearchBar m={m} step={step} notes={notes} offline={offline} disabled={disabled} changed={room.changes.length > 0} ready={!roomMode || ready >= 2} ballot={roomMode ? ballotAction(m, room) : null} onNext={next} onStep={go} onSearch={again => void search(again)} />
        <StepBar step={step} onChange={next => go(next, false)} state={{ input: m.input, preferences: m.preferences, max: m.config?.max_participants || 8, room: roomMode ? ready : null, results: m.results ? m.results.recommendations.length : null, outdated: m.outdated }} />
      </Bars>}
    </View>
    <HowTo visible={guide} onClose={closeGuide} />
    <SettingsSheet visible={settings} onClose={() => setSettings(false)} m={m} room={room} offline={offline} disabled={disabled} appearance={appearance} setAppearance={setAppearance} onDelete={() => void deleteData(true)} />
    <DeleteDialog visible={asking} room={room} onClose={() => setAsking(false)} onDelete={() => { setAsking(false); void deleteData(false); }} />
    <PrivacyCover />
  </SafeAreaView>;
}

/** One slim line and the switch between the two parts of the app; on a phone on its side both share a line. */
function Header({ engine, onEngine, status, broken, blocked, onGuide, onRefresh, onSettings }: { engine: string; onEngine: (engine: string) => void; status: string; broken: boolean; blocked: boolean; onGuide: () => void; onRefresh: () => void; onSettings: () => void }) {
  const t = useTheme(), flat = useFlat();
  const parts = <Segmented label="Bölüm" items={[FIND, PLAN]} value={engine} onChange={onEngine} />;
  return <View style={{ borderBottomWidth: 1, borderBottomColor: t.divider, paddingBottom: flat ? 0 : 8 }}><View style={styles.column}>
    <View style={{ minHeight: flat ? 48 : 56, paddingLeft: 20, paddingRight: 8, flexDirection: 'row', gap: 10, alignItems: 'center' }}>
      <Image source={require('./assets/splash-icon.png')} style={{ width: 30, height: 30, borderRadius: 8 }} />
      <Text maxFontSizeMultiplier={1.4} style={{ color: t.text, fontSize: 21, fontWeight: '600' }}>Ortayol</Text>
      {/* Beside the name and never on a line of its own: the page must not move while the results are ranked again. */}
      <Text accessibilityLiveRegion="polite" numberOfLines={2} adjustsFontSizeToFit style={{ flex: 1, color: t.secondary, fontSize: 13, lineHeight: 16 }}>{status}</Text>
      {flat ? <View style={{ width: 300 }}>{parts}</View> : null}
      <View style={{ flexDirection: 'row' }}>
        {broken ? <IconButton label="Bağlantıyı yenile" icon={RefreshCw} onPress={onRefresh} disabled={blocked} /> : null}
        <IconButton label="Nasıl kullanılır?" icon={CircleHelp} onPress={onGuide} />
        <IconButton label="Gizlilik ve ayarlar" icon={Settings} onPress={onSettings} />
      </View>
    </View>
    {flat ? null : <View style={{ paddingHorizontal: 20 }}>{parts}</View>}
  </View></View>;
}
