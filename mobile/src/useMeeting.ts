import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react';
import { AppState } from 'react-native';
import { ApiError, createApi } from './api';
import { initialPreferences, inputKey, makeParticipants, validateSuggestion } from './domain';
import { SearchSession, type Progress } from './search';
import { planSearchInput, type PlanHandoff } from './planner';
import { upcomingWindow } from './timeWindow';
import type { FeedbackReason, Health, ParsedLocation, Participant, Preferences, RecommendationResponse, RuntimeConfig, SearchInput, Suggestion, UserConditions } from './types';

const labels: Record<Progress, string> = { parse: 'Konumlar doğrulanıyor', scenario: 'Buluşma hazırlanıyor', candidates: 'Mekânlar aranıyor', routes: 'Yol süreleri hesaplanıyor', recommend: 'Öneriler sıralanıyor' };
// The domain, not the server's IP, so the server can move without an app update.
const base = process.env.EXPO_PUBLIC_API_BASE_URL || 'https://ortayol.web.tr/api';

const EXPIRED = 'Oturum süresi doldu; kişi konumları ve sonuçlar bu cihazdan temizlendi. Bilgileri yeniden girip arayabilirsiniz.';
const emptyInput = (participants: Participant[]): SearchInput => ({ city: 'Ankara', category: 'cafe', categories: ['cafe'], travelMode: 'driving', participants });
/** As a condition it would only thin out the places already found; the search itself has to look for them. */
const needsStepFree = (conditions?: UserConditions) => Boolean(conditions?.required_features.includes('accessible'));
/** Everything a re-ranking of the same places depends on. */
const signatureOf = (preferences: Preferences, input: SearchInput) => JSON.stringify([preferences, input.participants.map(p => p.delta_weight), input.timeWindow || null]);

export function useMeeting() {
  const [api] = useState(() => createApi(base, fetch, Date.now, __DEV__));
  const [session] = useState(() => new SearchSession(api));
  const [input, setInput] = useState<SearchInput>(() => emptyInput(makeParticipants(3)));
  const [preferences, setPreferences] = useState<Preferences>(initialPreferences);
  const [config, setConfig] = useState<RuntimeConfig | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [parsed, setParsed] = useState<ParsedLocation[]>([]);
  const [results, setResults] = useState<RecommendationResponse | null>(null);
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState('');
  const [stage, setStage] = useState<Progress | null>(null);  // how far a running search is
  const lockedBefore = useRef(false);  // whether the fields were locked when it began
  const [ranking, setRanking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [resultSignature, setResultSignature] = useState('');
  const [entry, setEntry] = useState<'typed' | 'room'>('typed');
  const accessFromRoom = useRef(false);  // step-free access is on only because somebody in the room needs it
  const typed = useRef<Participant[] | null>(null);  // people typed in, kept while the room's members are in the form
  const lock = useRef(false), linking = useRef(false), linkError = useRef('');
  const rankTurn = useRef(0);  // a ranking that was overtaken by a new search or a deletion is dropped
  const lastRecalculation = useRef('');
  const live = useRef({ config, entry });
  live.current = { config, entry };
  const signature = signatureOf(preferences, input);
  const rerank = Boolean(config?.capabilities?.time_window_rerank_v1);

  const clearResults = useCallback(() => {
    session.forget(); rankTurn.current++; lastRecalculation.current = '';
    setResults(null); setParsed([]); setResultSignature('');
  }, [session]);
  const clearMemory = useCallback(() => {
    clearResults(); typed.current = null; setSuggestion(null); setText('');
    setInput(emptyInput(live.current.entry === 'room' ? [] : makeParticipants(3)));
    setPreferences(initialPreferences);
  }, [clearResults]);

  const link = useCallback(async () => {
    await api.connect(); setConfig(await api.runtime());
    try { setHealth(await api.health()); }
    catch (cause) {
      setHealth(null);
      if (cause instanceof ApiError && cause.status === 401) throw cause;
    }
  }, [api]);
  /** Connects again without touching the messages on screen; the bar at the bottom offers the same by hand. */
  const reconnect = useCallback(async () => {
    if (live.current.config || lock.current || linking.current) return;
    linking.current = true;
    try { await link(); setError(current => current === linkError.current ? '' : current); }
    catch { /* The next tick, the app becoming active or the network returning tries again. */ }
    finally { linking.current = false; }
  }, [link]);
  const expire = useCallback(() => {
    clearMemory(); api.forget(); setConfig(null); live.current.config = null; setNotice(''); setError(EXPIRED);
  }, [api, clearMemory]);
  const expired = useCallback(() => Boolean(live.current.config) && (!api.expiresAt() || Date.now() >= api.expiresAt()), [api]);

  const task = useCallback(async (label: string, operation: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(label); setError(''); setNotice('');
    let ended = false;
    try { await operation(); }
    catch (cause) {
      ended = cause instanceof ApiError && cause.status === 401 && Boolean(live.current.config);
      if (ended) expire();
      else setError(cause instanceof Error ? cause.message : 'İşlem tamamlanamadı.');
    } finally { lock.current = false; setBusy(''); setStage(null); }
    if (ended) await reconnect();
  }, [expire, reconnect]);

  const refresh = useCallback(async () => {
    if (lock.current) return;
    if (expired()) { expire(); await reconnect(); return; }
    await task('Bağlantı kontrol ediliyor', () => link().catch(cause => { linkError.current = cause instanceof Error ? cause.message : ''; throw cause; }));
  }, [expire, expired, link, reconnect, task]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const check = () => {
      if (lock.current) return;
      if (expired()) expire();
      else if (AppState.currentState !== 'background') void api.renew();
      if (AppState.currentState !== 'background') void reconnect();
    };
    const interval = setInterval(check, 15_000);
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') check(); });
    return () => { clearInterval(interval); subscription.remove(); };
  }, [api, expire, expired, reconnect]);

  // A suggestion was made for these settings and people; where somebody starts plays no part in it.
  useEffect(() => {
    setSuggestion(null);
  }, [preferences, JSON.stringify(input.participants.map(p => [p.label, p.delta_weight])), input.accessible, input.timeWindow, text]);

  // Another preference, weight or hour ranks the same places again. It runs beside the page: nothing is locked or moved,
  // and a change made meanwhile is picked up when it ends.
  useEffect(() => {
    if (!session.routesReady || !session.scenario || busy || ranking || !results || signature === resultSignature || signature === lastRecalculation.current) return;
    if (session.key !== inputKey(input)) return;
    const timer = setTimeout(() => {
      const turn = ++rankTurn.current;
      lastRecalculation.current = signature; setRanking(true); setError('');
      session.rank(input, preferences).then(updated => {
        if (turn === rankTurn.current) { setResults(updated); setResultSignature(signature); }
      }).catch(cause => {
        if (turn !== rankTurn.current) return;
        if (cause instanceof ApiError && cause.status === 401) { expire(); void reconnect(); }
        else { if (!session.scenario) clearResults(); setError(cause instanceof Error ? cause.message : 'Öneriler güncellenemedi.'); }
      }).finally(() => setRanking(false));
    }, 300);
    return () => clearTimeout(timer);
  }, [busy, clearResults, expire, input, preferences, ranking, reconnect, resultSignature, results, session, signature]);

  /** `prepare` brings what is newer than the form, such as the room's current members; `again` replaces the search on screen.
   * Resolves to whether there are results to show. */
  const search = async (prepare?: () => Promise<Partial<SearchInput> | null>, again = false) => {
    let found = false;
    await task('Buluşma hazırlanıyor', async () => { lockedBefore.current = Boolean(session.scenario); setStage('parse'); setParsed([]); await runSearch(prepare, again); found = true; });
    return found;
  };
  async function runSearch(prepare: (() => Promise<Partial<SearchInput> | null>) | undefined, again: boolean) {
    await api.connect();
    const fresh = await api.runtime(); setConfig(fresh);
    const current: SearchInput = { ...input, ...(await prepare?.()) };
    if (again) { session.assertPossible(current, fresh); await dropScenario(); }
    if (current.timeWindow && !session.scenario) {
      const timeWindow = upcomingWindow(current.timeWindow, Date.now());
      if (timeWindow !== current.timeWindow) { current.timeWindow = timeWindow; setInput(form => ({ ...form, timeWindow })); }
    }
    rankTurn.current++;
    try {
      const found = await session.run(current, preferences, fresh, step => { setStage(step); setBusy(labels[step]); });
      setResults(found); setResultSignature(signatureOf(preferences, current));
    } finally {
      if (!session.scenario && results) clearResults();
      if (session.lastParsed.some(p => p.error)) setParsed(session.lastParsed);
      try { setConfig(await api.runtime()); } catch { /* Preserve the original operation error. */ }
    }
  }

  /** What the user changes in the form: a message about the form as it was is done with. */
  const change = (next: SetStateAction<SearchInput>) => { setError(''); setInput(next); };
  /** Changes one person. A place marked as wrong loses its mark when it is replaced; the marks of the others stay. */
  const changePerson = (index: number, patch: Partial<Participant>) => {
    change(current => ({ ...current, participants: current.participants.map((p, i) => i === index ? { ...p, ...patch } : p) }));
    if ('value' in patch) setParsed(current => current.map((p, i) => i === index ? { ...p, error: null } : p));
  };

  async function dropScenario() {
    try { await session.clear(); }
    catch (cause) { if (!(cause instanceof ApiError && cause.status === 404)) throw cause; }
    clearResults();
  }
  /** Opens the locked fields for a new search; people, places and preferences stay. */
  const edit = () => task('Önceki arama kapatılıyor', async () => {
    await dropScenario();
    setNotice('Girdikleriniz duruyor. Değişikliği yapıp yeniden arayın.');
  });

  const interpret = () => task('Cümleniz yorumlanıyor', async () => {
    if (text.trim().length < 5 || text.length > 500) throw new Error('Tercihinizi 5 ile 500 karakter arasında yazın.');
    const people = input.participants.length >= 2 ? input.participants : makeParticipants(2);  // a room nobody has joined yet
    const response = await api.interpret(text, people, preferences, input);
    setSuggestion(validateSuggestion(response, people));
  });

  const applySuggestion = async () => {
    if (!suggestion || suggestion.questions?.length || lock.current) return;
    const accessible = suggestion.accessible ?? (needsStepFree(suggestion.conditions) || Boolean(input.accessible));
    const timeWindow = suggestion.time_window === undefined ? input.timeWindow || null : suggestion.time_window;
    const next: SearchInput = { ...input, accessible, timeWindow, participants: input.participants.map((p, i) => ({ ...p, delta_weight: suggestion.participant_proximity_weights[`user-${i + 1}`] ?? p.delta_weight })) };
    const apply = () => {
      setPreferences({ ...preferences, conditions: suggestion.conditions, mobility: suggestion.mobility || preferences.mobility, weights: suggestion.criterion_weights, minRating: suggestion.min_rating, maxMinutes: suggestion.max_duration_minutes });
      setInput(next); setSuggestion(null); setText('');
    };
    // Step-free access and turning the window on or off change which places are looked for, not only their order.
    if (needsStepFree(suggestion.conditions) || accessible !== Boolean(input.accessible)) accessFromRoom.current = false;
    if (!session.scenario || (inputKey(next) === inputKey(input) && (rerank || !session.windowChanged(next)))) {
      apply(); setNotice('İncelediğiniz tercihler uygulandı.');
      return;
    }
    await task('Önceki arama kapatılıyor', async () => {
      await dropScenario(); apply();
      setNotice('Tercihler uygulandı. Bu değişiklik mekânları da etkiler; sonuç için yeniden arayın.');
    });
  };

  /** Typed people and the room's members never mix: each list is put away while the other is in use. */
  const choosePeople = (next: 'typed' | 'room') => {
    if (next === entry) return;
    const back = typed.current || makeParticipants(3);
    typed.current = next === 'room' ? input.participants : null;
    setEntry(next); setParsed([]);
    setInput(current => ({ ...current, participants: next === 'room' ? [] : back }));
  };

  /** An open room outlives one search: members keep their places for the next meeting. `everything` closes the room as well. */
  const remove = async (everything = false) => {
    let done = false;
    await task('Buluşma siliniyor', async () => {
      if (config?.capabilities?.group_invites_v1) {
        const group = await api.group().catch(cause => { if (everything) throw cause; return null; });
        if (group && (everything || !group.room)) await api.closeGroup();
      }
      await dropScenario();
      clearMemory(); setNotice('Buluşma verileri temizlendi.'); done = true;
    });
    return done;
  };

  const report = (reason: FeedbackReason) => task('Bildirim gönderiliyor', async () => {
    if (!suggestion) return;
    await api.report(reason, suggestion.criterion_weights);
    setSuggestion(null); setNotice('Bildiriminiz alındı. Tercih metni ve kişi konumları bildirime eklenmedi.');
  });

  const transferPlan = async (handoff: PlanHandoff) => {
    let applied = false;
    await task('Plan bilgileri aktarılıyor', async () => {
      const next = planSearchInput(handoff, config?.max_participants || 8, { input, preferences });
      if (needsStepFree(next.preferences.conditions)) next.input.accessible = true;
      if (needsStepFree(next.preferences.conditions) || typeof handoff.accessible === 'boolean') accessFromRoom.current = false;
      await dropScenario();
      clearMemory();
      if (entry === 'room') { typed.current = next.input.participants; next.input = { ...next.input, participants: [] }; }
      setInput(next.input);
      setPreferences({ ...next.preferences, k: Math.min(next.preferences.k, config?.max_k || 3) });
      setNotice(`Plan aktarıldı. ${entry === 'room' ? 'Kişiler ve konumları odadan alınır' : 'Kişi konumlarını girin'}; henüz Google araması yapılmadı.`);
      applied = true;
    });
    return applied;
  };

  const otherSearch = Boolean(session.scenario) && session.key !== inputKey(input);
  const resultsStale = signature !== resultSignature || otherSearch;
  return { api, accessFromRoom, transferPlan, input, setInput, change, changePerson, preferences, setPreferences, config, health, parsed, setParsed, results, suggestion, setSuggestion,
    text, setText, busy, stage, ranking, error, setError, notice, setNotice, entry, choosePeople,
    refresh, reconnect, search, edit, interpret, applySuggestion, remove, report,
    /** The window can be changed under the results: the same places are compared at the other hours. */
    canRerankTime: rerank && Boolean(results) && Boolean(input.timeWindow),
    /** The results on screen do not follow the form and will not by themselves: the last ranking failed or the people changed. */
    outdated: Boolean(results) && resultsStale && !ranking && !busy && (otherSearch || signature === lastRecalculation.current),
    hasScenario: Boolean(session.scenario),
    /** The people in the form are not the ones that were searched for; only a new search helps. */
    otherSearch,
    /** The fields belong to a finished search. While one runs they keep the look they had: closing them would seem to take the entries away. */
    locked: stage ? lockedBefore.current : Boolean(session.scenario), resultsStale, routesReady: session.routesReady };
}
export type Meeting = ReturnType<typeof useMeeting>;
