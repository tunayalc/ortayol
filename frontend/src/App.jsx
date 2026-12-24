import { CircleHelp, DoorOpen, Moon, Pencil, Play, RefreshCcw, Sun, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api } from './api.js'
import MeetingPlanner from './MeetingPlanner'
import PlaceComparison from './PlaceComparison'
import { guideSeen, HowTo } from './HowTo'
import { ActionBar, busyLabels, Progress, Step, StepBar } from './steps'
import { WhereStep, placeSummary } from './WhereStep'
import { PeopleStep, placeField } from './PeopleStep'
import { criteriaProfiles, PrioritiesStep } from './PrioritiesStep'
import { NoSearchYet, NothingFound, Recommendations, ResultNotes, SelectedPlace } from './Results'
import { Research } from './Research'
import { emptyConditions, StatusNotice } from './ui'
import { checkedConditions, planSearchInput, rebalanceWeights } from './planner'
import { CONSENT_VERSION } from './consent'
import { emptyReasons, initialMobility, needsNewSearch, widerWindow, windowProblem, wishSettings } from './meeting'
import { Trail, useTrail, useWide } from './trail'

const initialScenario = {
  city: 'Ankara',
  categories: ['cafe'],
  group_size: 3,
  travel_mode: 'driving',
  radius_m: 2500,
  seed: 42,
  accessible: false,
  time_window: null,
}

const initialPriorityWeights = { report: 70, quality: 10, cost: 10, focus: 10 }
const initialCriterionWeights = criteriaProfiles[0].weights

function makeParticipantRows(count, current = []) {
  return Array.from({ length: count }, (_, index) => {
    const existing = current[index]
    return {
      label: existing?.label || `Katılımcı ${index + 1}`,
      value: existing?.value || '',
      delta_weight: existing?.delta_weight ?? 1,
      travel_mode: existing?.travel_mode || '',
      place: existing?.place || '',
    }
  })
}

function cleanNumberMap(values) {
  return Object.fromEntries(
    Object.entries(values)
      .filter(([, value]) => value !== '' && value !== null && value !== undefined)
      .map(([key, value]) => [key, Number(value)]),
  )
}

export default function App() {
  const trail = useTrail('where'), { step, sheet, go, close } = trail
  const planning = step === 'plan' || step === 'plans'
  const shown = useRef({ step, sheet, find: 'where', plan: 'plan' })  // also where each half of the page was left
  const wide = useWide()
  const [barSpot, setBarSpot] = useState(null), [voteSpot, setVoteSpot] = useState(null)
  const [transferringPlan, setTransferringPlan] = useState(false)
  const [planNotice, setPlanNotice] = useState('')
  const [theme, setTheme] = useState(() => {
    try {
      const saved = window.localStorage.getItem('ortayol-theme')
      if (saved === 'light' || saved === 'dark') return saved
    } catch {
      // Browser storage may be unavailable.
    }
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  })
  const [health, setHealth] = useState(null)
  const [runtimeConfig, setRuntimeConfig] = useState(null)
  const [checkingAi, setCheckingAi] = useState(false)
  const intentVersion = useRef(0)
  const pipelineInFlight = useRef(false)
  const [scenarioForm, setScenarioForm] = useState(initialScenario)
  const [scenario, setScenario] = useState(null)
  const [scenarioContext, setScenarioContext] = useState(null)
  const [mode, setMode] = useState(() => {
    try { return window.localStorage.getItem('ortayol-input-mode') === 'synthetic' ? 'sample' : 'manual' } catch { return 'manual' }
  })
  const inputMode = mode === 'sample' ? 'synthetic' : 'link', roomMode = mode === 'room'
  const currentMode = useRef(mode)
  currentMode.current = mode
  const formTouched = useRef(false)
  // Typed people and the room's members never share a list: a guest's place must not show up in a text field,
  // and what the user typed must survive a look at the room. Rows beyond the chosen count wait here too.
  const [typedPeople, setTypedPeople] = useState(() => makeParticipantRows(initialScenario.group_size))
  const [roomPeople, setRoomPeople] = useState([])
  // The open room as its panel last saw it, also after a look at another way in. Undefined while nothing is known, null without a room.
  const [room, setRoom] = useState()
  const voting = Boolean(room?.choices.length && !room.decision), vote = roomMode && room?.choices.length ? room : null
  const roomWeights = useRef({})
  const [groupNeedsAccess, setGroupNeedsAccess] = useState(false)
  const accessFromRoom = useRef(false)
  const access = useRef({ needed: false, on: false })  // RoomHost may call back from an older render
  access.current = { needed: groupNeedsAccess, on: scenarioForm.accessible }
  const participantLocations = roomMode ? roomPeople : typedPeople.slice(0, scenarioForm.group_size)
  const groupSize = roomMode ? roomPeople.length : scenarioForm.group_size
  const [parsedLocations, setParsedLocations] = useState([])
  const parsedLocationValues = useRef('')
  const [routeRecovery, setRouteRecovery] = useState(null)
  const [criteriaProfile, setCriteriaProfile] = useState('balanced')
  const [criterionWeights, setCriterionWeights] = useState(initialCriterionWeights)
  const [mobility, setMobility] = useState(initialMobility)
  const [intentText, setIntentText] = useState('')
  const [intentSuggestion, setIntentSuggestion] = useState(null)
  const [conditions, setConditions] = useState(emptyConditions)
  const [contextMode, setContextMode] = useState('continue')
  const [interpreting, setInterpreting] = useState(false)
  const recommendationVersion = useRef(0)
  const [manualCosts, setManualCosts] = useState({})
  const [candidateOptions, setCandidateOptions] = useState([])
  const [k, setK] = useState(3)
  const [maxDuration, setMaxDuration] = useState('')
  const [minRating, setMinRating] = useState('')
  const [response, setResponse] = useState(null)
  const [selectedId, setSelectedId] = useState(null)
  const [experiment, setExperiment] = useState(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [problem, setProblem] = useState(null)  // a field that keeps the search from starting: { step, field, text }
  const [counts, setCounts] = useState({ candidates: 0, routes: 0 })
  const [resultPreferenceKey, setResultPreferenceKey] = useState('')
  const [scenarioExpiresAt, setScenarioExpiresAt] = useState(0)
  const [searchNotice, setSearchNotice] = useState('')
  const [expiredNotice, setExpiredNotice] = useState('')
  const [lostSearch, setLostSearch] = useState('')  // the error that offers a new search
  const [announcement, setAnnouncement] = useState('')
  const [nextRun, setNextRun] = useState('')
  const [focusTarget, setFocusTarget] = useState('')

  const recommendations = response?.recommendations || []
  const selected = recommendations.find((item) => item.candidate.id === selectedId) || recommendations[0]
  const intentParticipants = participantLocations.map((participant, index) => ({
    id: `user-${index + 1}`,
    label: participant.label || `Katılımcı ${index + 1}`,
    delta_weight: Number(participant.delta_weight),
  }))
  // Preference edits can reuse routes; changed locations or search inputs cannot.
  // Other hours can be compared for the same venues; only switching the window on or off is a new search.
  const canCompareHours = Boolean(runtimeConfig?.capabilities?.time_window_rerank_v1)
  const searchContext = JSON.stringify({
    form: { ...scenarioForm, group_size: groupSize, time_window: canCompareHours ? Boolean(scenarioForm.time_window) : scenarioForm.time_window },
    inputMode,
    participants: inputMode === 'link' ? participantLocations.map(({ label, value, travel_mode }) => ({ label, value, travel_mode })) : null,
  })
  const currentSearchContext = useRef(searchContext)
  currentSearchContext.current = searchContext
  const canReuseRoutes = Boolean(scenario && response && scenarioContext === searchContext)
  const selectedCapacity = runtimeConfig?.google_search_capacity?.[inputMode === 'link' ? 'resolved_coordinates' : 'synthetic']?.[groupSize]
  const canStartSearch = Boolean(runtimeConfig && (
    (runtimeConfig.google_available && selectedCapacity?.available !== false) || (!runtimeConfig.production && health?.google_configured === false)
  ))
  const canResumeRoutes = Boolean(scenario && routeRecovery?.scenarioId === scenario.id && routeRecovery.context === searchContext)

  useEffect(() => { setCandidateOptions([]) }, [scenario?.id, searchContext])
  useEffect(() => { setError('') }, [searchContext])  // it was about what stood there before
  useEffect(() => { setSearchNotice('') }, [step])

  useEffect(() => {
    if (scenarioContext === null || scenarioContext === searchContext) return
    if (response) {
      const before = JSON.parse(scenarioContext).form, after = JSON.parse(searchContext).form
      const reason = Boolean(before.time_window) !== Boolean(after.time_window) ? `Saat aralığı ${after.time_window ? 'seçildi' : 'kaldırıldı'}`
        : before.accessible !== after.accessible ? 'Basamaksız erişim ayarı değişti' : 'Konum veya arama bilgileri değişti'
      setSearchNotice(`${reason}; önceki sonuçlar kaldırıldı.`)
    }
    clearResults()
  }, [scenarioContext, searchContext])

  useEffect(() => {
    refreshAiStatus()
    if (!guideSeen()) go({ sheet: 'guide' })
  }, [])

  // A reload must not hide a room that is still open: friends may be joining it right now.
  const roomsAvailable = Boolean(runtimeConfig?.capabilities?.rooms_v1)
  useEffect(() => {
    if (!roomsAvailable) return
    api.group().then(mine => {
      if (!mine?.room || (formTouched.current && currentMode.current !== 'room')) return
      setMode('room')
      // The form begins again with its first values. A search in the wrong city would cost the group its time, so the host names it again.
      setScenarioForm(current => current.city === initialScenario.city ? { ...current, city: '' } : current)
      if (shown.current.step === 'where' && !shown.current.sheet && document.activeElement === document.body) go({ step: mine.choices.length ? 'results' : 'people' })
    }).catch(() => {})
  }, [roomsAvailable])

  // Runs after the render that carries the new settings, so a search never mixes old and new values.
  useEffect(() => {
    if (!nextRun) return
    setNextRun('')
    if (nextRun === 'search') void runPipeline()
    else void refreshRecommendations(nextRun === 'rank-and-show')
  }, [nextRun])

  // A new step starts at its top and its heading takes the focus, which also announces it; a named field goes first.
  useEffect(() => {
    const before = shown.current, moved = before.step !== step, heading = `${step}-heading`
    // The opener of a sheet can be gone by the time it closes.
    const lost = before.sheet && !sheet && document.activeElement === document.body
    shown.current = { ...before, step, sheet, [planning ? 'plan' : 'find']: step }
    if (!moved && !lost && !focusTarget) return
    const target = document.getElementById(focusTarget || heading)
    if (moved || focusTarget === heading) window.scrollTo(0, 0)
    target?.focus({ preventScroll: true })
    if (!focusTarget) return
    // The bar is on the screen anyway. What is wrong with a field stands below it and must be seen as well; the field itself has the last word.
    const reason = document.getElementById(target?.getAttribute('aria-describedby'))
    if (focusTarget !== 'action-bar') for (const part of [reason, target?.closest('label') || target]) part?.scrollIntoView({ block: 'nearest' })
    setFocusTarget(current => current === focusTarget ? '' : current)  // the work that has just begun may have named another field
  }, [step, sheet, focusTarget])

  /** Opens a step of the search and puts the focus on a field in it. Nobody is pulled out of the planner for that. */
  function openStep(next, field = `${next}-heading`) {
    if (['plan', 'plans'].includes(shown.current.step)) { shown.current.find = next; return }
    go({ step: next }); setFocusTarget(field)
  }

  const wishForm = {
    criterion_weights: criterionWeights, min_rating: minRating === '' ? null : Number(minRating),
    max_duration_minutes: maxDuration === '' ? null : Number(maxDuration),
    conditions, mobility, accessible: scenarioForm.accessible, time_window: scenarioForm.time_window,
  }
  const intentContextKey = JSON.stringify({ participantLocations, wishForm, intentText, contextMode })
  const currentIntentKey = useRef(intentContextKey)
  currentIntentKey.current = intentContextKey
  const preferences = JSON.stringify({ weights: criterionWeights, people: intentParticipants.map(person => person.delta_weight),
    min: minRating, max: maxDuration, k, manualCosts, conditions, mobility, hours: scenarioForm.time_window })
  const activePreferenceKey = useRef('')
  activePreferenceKey.current = preferences
  useEffect(() => { setExperiment(null) }, [activePreferenceKey.current])
  useEffect(() => {
    if (!scenarioExpiresAt) return
    const timer = setTimeout(() => {
      intentVersion.current += 1; recommendationVersion.current += 1
      forgetSearch(); setSearchNotice(''); setError(''); setProblem(null)
      setTypedPeople(makeParticipantRows(initialScenario.group_size)); setRoomPeople([]); roomWeights.current = {}
      setGroupNeedsAccess(false); accessFromRoom.current = false
      setScenarioForm(initialScenario); setMobility(initialMobility); setK(3)
      setCriteriaProfile('balanced'); setCriterionWeights(initialCriterionWeights); setMinRating(''); setMaxDuration('')
      setIntentText(''); setIntentSuggestion(null); setContextMode('continue'); setConditions(emptyConditions()); setManualCosts({})
      setExpiredNotice('Oturum süresi doldu; konumlar, sonuçlar ve ayarlar temizlendi. Yeni bir buluşma oluşturabilirsiniz.')
      openStep('where', 'session-notice')
    }, Math.max(0, scenarioExpiresAt - Date.now()))
    return () => clearTimeout(timer)
  }, [scenarioExpiresAt])
  useEffect(() => {
    intentVersion.current += 1
    setIntentSuggestion(null)
  }, [intentContextKey])

  function clearResults() {
    setResponse(null); setSelectedId(null); setExperiment(null); setRouteRecovery(null)
    setCounts({ candidates: 0, routes: 0 }); setAnnouncement('')
  }

  /** Nothing on this page may point at a search the server no longer has. */
  function forgetSearch() {
    clearResults()
    setScenario(null); setScenarioContext(null); setScenarioExpiresAt(0)
    setParsedLocations([]); parsedLocationValues.current = ''
  }

  /** The server ended the search early, e.g. because a member's starting point expired. The form stays as it is. */
  function searchLost(err) {
    forgetSearch(); setSearchNotice(''); setError(err.message); setLostSearch(err.message)
  }

  async function refreshAiStatus() {
    setCheckingAi(true)
    try {
      await refreshRuntimeConfig()
      setHealth(await api.health())
    } catch {
      setHealth((current) => ({ ...current, ai_ready: false, ai_status: 'backend_unreachable' }))
    } finally {
      setCheckingAi(false)
    }
  }

  async function refreshRuntimeConfig() {
    const config = await api.runtimeConfig()
    setRuntimeConfig(config)
    return config
  }

  function checkSearchCapacity(config) {
    const safe = checkedConditions(conditions)
    if ((safe.budget_limit || safe.excluded_categories.length || safe.required_features.length) && !config.capabilities?.conditions_v1) throw new Error('Sunucu kesin koşulları henüz desteklemiyor; yeni arama başlatılmadı.')
    if (!config.production && health?.google_configured === false) return
    const capacity = config.google_search_capacity?.[inputMode === 'link' ? 'resolved_coordinates' : 'synthetic']?.[groupSize]
    if (!config.google_available || capacity?.available === false) {
      throw new Error(capacity?.reason || config.google_unavailable_reason || 'Bu arama için yeterli Google kapasitesi yok.')
    }
  }

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    try {
      window.localStorage.setItem('ortayol-theme', theme)
    } catch {
      // Theme still works for the current session.
    }
  }, [theme])

  /** Only the field that was changed loses its remark. */
  const forgetProblem = field => setProblem(current => current?.field === field ? null : current)

  function updateForm(key, value) {
    setPlanNotice(''); forgetProblem(key)
    setScenarioForm((current) => ({ ...current, [key]: value }))
  }

  function setGroupSize(count) {
    formTouched.current = true
    setTypedPeople((current) => makeParticipantRows(Math.max(count, current.length), current))
    updateForm('group_size', count)
  }

  function setAccessible(value) {
    accessFromRoom.current = false
    updateForm('accessible', value)
    // The same need can also stand among the strict conditions after a wish; both follow this switch.
    if (!value) setConditions((current) => ({ ...current, required_features: current.required_features.filter(id => id !== 'accessible') }))
  }

  function updateParticipant(index, values) {
    formTouched.current = true
    const change = (current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, ...values } : item)
    if (roomMode) {
      if (values.delta_weight) rememberRoomWeight(roomPeople[index], values.delta_weight)
      setRoomPeople(change)
    } else setTypedPeople(change)
    if (values.value !== undefined) { setParsedLocations(current => current.map((item, row) => row === index ? null : item)); forgetProblem(placeField(index)) }
    setIntentSuggestion(null)
  }

  // Two members may share a name, so the weight follows the seat id when the server sends one.
  function rememberRoomWeight(person, weight) {
    if (person) roomWeights.current = { ...roomWeights.current, [person.id || person.label]: weight }
  }

  function updateCriterionWeight(key, value) {
    setCriterionWeights((current) => rebalanceWeights(current, key, value))
    setCriteriaProfile('custom')
    setIntentSuggestion(null)
  }

  async function interpretIntent() {
    if (interpreting) return
    const version = intentVersion.current
    const key = intentContextKey
    setError('')
    setIntentSuggestion(null)
    try {
      setInterpreting(true)
      const result = await api.interpretPreferences({
        text: intentText.trim(),
        // A room nobody has joined yet: day, hours and priorities can be written already.
        participants: intentParticipants.length < 2 ? [1, 2].map(n => ({ id: `user-${n}`, label: `Kişi ${n}`, delta_weight: 1 })) : intentParticipants,
        criterion_weights: criterionWeights,
        min_rating: minRating === '' ? null : Number(minRating),
        max_duration_minutes: maxDuration === '' ? null : Number(maxDuration),
        conditions, context_mode: contextMode, context_revision: String(version),
        ...(wishesByRule ? { mobility, accessible: scenarioForm.accessible, time_window: windowProblem(scenarioForm.time_window) ? null : scenarioForm.time_window } : {}),
      })
      if (version === intentVersion.current && key === currentIntentKey.current) setIntentSuggestion(result)
    } catch (err) {
      if (version === intentVersion.current && key === currentIntentKey.current) setError(err.message)
      refreshAiStatus()
    } finally {
      setInterpreting(false)
    }
  }

  /** Its buttons go away with it, so the focus moves on: to the row it stood in, or to the bar that shows the search. */
  function closeSuggestion(next = 'wish') { setIntentSuggestion(null); setFocusTarget(next) }

  function applyIntentSuggestion(findPlaces = false) {
    if (!intentSuggestion || intentSuggestion.questions?.length) return
    const next = wishSettings(intentSuggestion, wishForm), people = intentParticipants.length < 2 ? {} : next.participant_proximity_weights
    setCriterionWeights(next.criterion_weights)
    if (JSON.stringify(next.criterion_weights) !== JSON.stringify(criterionWeights)) setCriteriaProfile('custom')
    const weigh = (current) => current.map((item, index) => ({ ...item, delta_weight: people[`user-${index + 1}`] ?? item.delta_weight }))
    if (roomMode) {
      weigh(roomPeople).forEach(person => rememberRoomWeight(person, person.delta_weight))
      setRoomPeople(weigh)
    } else setTypedPeople(weigh)
    setMinRating(next.min_rating ?? '')
    setMaxDuration(next.max_duration_minutes ?? '')
    setConditions(next.conditions)
    setMobility(next.mobility)
    if (next.accessible !== scenarioForm.accessible || next.conditions.required_features.includes('accessible')) accessFromRoom.current = false
    setScenarioForm((current) => ({ ...current, accessible: next.accessible, time_window: next.time_window }))
    setContextMode('continue')
    closeSuggestion(findPlaces ? 'action-bar' : 'wish')
    if (canReuseRoutes && !needsNewSearch(wishForm, next)) setNextRun(findPlaces ? 'rank-and-show' : 'rank')
    else if (findPlaces && canStartSearch) setNextRun('search')
  }

  async function parseParticipantLocations() {
    if (inputMode !== 'link') return []
    const values = JSON.stringify(participantLocations.map((person) => person.value))
    if (parsedLocationValues.current === values && parsedLocations.length === participantLocations.length && parsedLocations.every((item) => item && !item.error && Number.isFinite(item.lat) && Number.isFinite(item.lng))) return parsedLocations
    setBusy('parse')
    try {
      const result = await api.parseLocations({ items: participantLocations.map(({ id: _seat, ...person }) => person) })
      setParsedLocations(result)
      parsedLocationValues.current = values
      const failed = result.findIndex((item) => item.error)
      // Each row says what is wrong with it; the first one takes the focus.
      if (failed >= 0) throw Object.assign(new Error('Bazı kişi konumları çözülemedi.'), { opens: ['people', placeField(failed)] })
      return result
    } finally {
      if (!pipelineInFlight.current) setBusy('')
    }
  }

  function preferencePayload() {
    return {
      scoring_mode: 'criteria_delta',
      priority_profile: 'balanced',
      lambda_value: null,
      advanced_preferences_enabled: false,
      fairness_weight: null,
      efficiency_weight: null,
      quality_weight: null,
      criterion_weights: criterionWeights,
    }
  }

  function participantProximityPayload(activeScenario = scenario) {
    const users = activeScenario?.users || participantLocations.map((participant, index) => ({
      id: `user-${index + 1}`,
      delta_weight: participant.delta_weight,
    }))
    return Object.fromEntries(users.map((user, index) => [
      user.id,
      Number(participantLocations[index]?.delta_weight ?? user.delta_weight ?? 1),
    ]))
  }

  function advancedPriorityPayload(activeScenario = scenario) {
    return {
      advanced_priority_enabled: false,
      priority_weights: initialPriorityWeights,
      criterion_weights: criterionWeights,
      participant_proximity_weights: participantProximityPayload(activeScenario),
      manual_candidate_costs: cleanNumberMap(manualCosts),
      focus_location: null,
      focus_user_id: null,
      focus_mode: null,
      use_adjusted_durations: false,
    }
  }

  function recommendationPayload(activeScenario = scenario) {
    return {
      scenario_id: activeScenario.id,
      k,
      max_duration_minutes: maxDuration === '' ? null : Number(maxDuration),
      min_rating: minRating === '' ? null : Number(minRating),
      category: scenarioForm.categories[0],
      categories: scenarioForm.categories,
      conditions,
      mobility,
      notice: CONSENT_VERSION,
      ...(canCompareHours && scenarioForm.time_window ? { time_window: scenarioForm.time_window } : {}),
      ...preferencePayload(),
      ...advancedPriorityPayload(activeScenario),
    }
  }

  async function buildScenarioPayload() {
    if (inputMode !== 'link') {
      return {
        ...scenarioForm,
        category: scenarioForm.categories[0],
        input_mode: 'synthetic',
        session_only: false,
      }
    }
    const parsed = await parseParticipantLocations()
    return {
      ...scenarioForm,
      category: scenarioForm.categories[0],
      group_size: participantLocations.length,
      input_mode: 'link',
      session_only: true,
      participant_locations: participantLocations.map(({ id: _seat, ...person }, index) => ({
        ...person,
        value: `${parsed[index].lat},${parsed[index].lng}`,
        travel_mode: person.travel_mode || null,
      })),
    }
  }

  /** The new search is created first, so a refused one leaves the old results in place. The old one goes afterwards. */
  async function createSearch(payload) {
    const created = await api.createScenario(payload)
    if (scenario?.session_only) void api.deleteScenario(scenario.id).catch(() => {})
    return created
  }

  /** The first field that keeps the search from starting. The step with the field opens, and the reason stands beside it. */
  function stoppedByField() {
    const hours = windowProblem(scenarioForm.time_window)
    const empty = inputMode === 'link' ? participantLocations.findIndex((person) => !person.value.trim()) : -1
    const found = !scenarioForm.city.trim() ? { step: 'where', field: 'city', text: 'Şehir yazın.' }
      : hours ? { step: 'where', field: `window-${hours.field}`, text: hours.text }
        : empty >= 0 ? { step: 'people', field: placeField(empty), text: `${participantLocations[empty].label || `${empty + 1}. kişi`} için başlangıç noktası yazın.` } : null
    setProblem(found)
    if (found) openStep(found.step, found.field)
    return Boolean(found)
  }

  /** A new or a deleted search ends a running vote on the server; a decision stays. */
  const mayEndVote = () => !voting || confirm('Bu işlem odadaki oylamayı bitirir; verilen oylar silinir. Devam edilsin mi?')

  async function runPipeline() {
    if ((!canStartSearch && !canResumeRoutes) || busy || pipelineInFlight.current) return
    setPlanNotice(''); setExpiredNotice(''); setSearchNotice(''); setError('')
    if (stoppedByField() || (!canResumeRoutes && !mayEndVote())) return
    pipelineInFlight.current = true
    const revision = ++recommendationVersion.current
    const ensureUnchangedInputs = () => {
      if (currentSearchContext.current !== searchContext || revision !== recommendationVersion.current) {
        throw new Error('Konumlar veya arama alanları değişti; işlem durduruldu. Güncel bilgilerle yeniden arayın.')
      }
    }
    let created = canResumeRoutes ? scenario : null
    let stage = canResumeRoutes ? 'routes' : 'scenario'
    let opens = null  // the step to go to; its fields are locked until the work is over
    try {
      setBusy('scenario')
      const config = await refreshRuntimeConfig()
      if (!canResumeRoutes) {
        checkSearchCapacity(config)
        const payload = await buildScenarioPayload()
        ensureUnchangedInputs()
        checkSearchCapacity(await refreshRuntimeConfig())
        setBusy('scenario')
        created = await createSearch(payload)
        if (revision !== recommendationVersion.current) { void api.deleteScenario(created.id).catch(() => {}); return }
        clearResults()
        setScenarioExpiresAt(Date.now() + Math.min(config.session_ttl_seconds || 7200, 7200) * 1000)
        setScenario(created)
        setScenarioContext(searchContext)
        if (voting) setRoom(undefined)  // the panel asks the server what is left of the vote
        ensureUnchangedInputs()
        stage = 'candidates'
        setBusy('candidates')
        const candidates = await api.searchCandidates({
          scenario_id: created.id,
          max_results: config.max_candidates || 3,
          radius_m: scenarioForm.radius_m,
        })
        setCounts((current) => ({ ...current, candidates: candidates.length }))
        setCandidateOptions(candidates.map(({ id, name }) => ({ id, name })))
        if (!candidates.length) throw new Error('Bu bölgede uygun mekân bulunamadı. Arama bilgilerini değiştirebilirsiniz.')
      }

      ensureUnchangedInputs()
      stage = 'routes'
      setBusy('routes')
      const routes = await api.buildRoutes({ scenario_id: created.id, provider: health?.google_configured ? 'google' : 'auto' })
      setCounts((current) => ({ ...current, routes: routes.length }))

      ensureUnchangedInputs()
      setBusy('recommend')
      const result = await api.recommend(recommendationPayload(created))
      ensureUnchangedInputs()
      if (preferences !== activePreferenceKey.current) throw new Error('Tercihler değişti. Rotalar korundu; güncel tercihlerle yeniden hesaplayın.')
      showResult(result)
      setRouteRecovery(null)
      opens = ['results']
    } catch (err) {
      if (created && err.status === 404) { searchLost(err); return }
      if (stage === 'routes' && created && err.status !== 422 && currentSearchContext.current === searchContext) setRouteRecovery({ scenarioId: created.id, context: searchContext })
      if (!err.opens) setError(err.message)
      opens = err.opens
    } finally {
      await refreshRuntimeConfig().catch(() => {})
      pipelineInFlight.current = false
      setBusy('')
      if (opens) openStep(...opens)
    }
  }

  function showResult(result) {
    // The priorities go with the result: its bars must explain this ranking, not a later change in the form.
    setResponse({ ...result, mobility })
    setResultPreferenceKey(preferences)
    setSelectedId(result.recommendations[0]?.candidate.id || null)
    setAnnouncement(result.recommendations.length ? `${result.recommendations.length} öneri bulundu.` : 'Uygun mekân bulunamadı.')
  }

  /** Sorts the found venues again with the current settings; no new paid search. */
  async function refreshRecommendations(show = false) {
    if (!canReuseRoutes || busy) return
    if (stoppedByField()) return
    const revision = ++recommendationVersion.current
    setError(''); setAnnouncement('')
    try {
      setBusy('recommend')
      const result = await api.recommend(recommendationPayload())
      if (revision !== recommendationVersion.current || preferences !== activePreferenceKey.current) return
      if (currentSearchContext.current !== searchContext) {
        throw new Error('Konumlar veya arama alanları değişti; eski rotalarla sonuç gösterilmedi. Güncel bilgilerle yeniden arayın.')
      }
      showResult(result)
      if (show) openStep('results')
    } catch (err) {
      if (err.status === 404) searchLost(err)
      else if (revision === recommendationVersion.current && preferences === activePreferenceKey.current) setError(err.message)
    } finally {
      setBusy('')
    }
  }

  /** True when there is a new comparison to show. */
  async function runExperiment() {
    if (!canReuseRoutes || busy) return false
    const key = activePreferenceKey.current
    setError('')
    try {
      setBusy('experiment')
      const result = await api.runExperiment({
        scenario_id: scenario.id,
        k,
        conditions, min_rating: minRating === '' ? null : Number(minRating),
        max_duration_minutes: maxDuration === '' ? null : Number(maxDuration), category: scenarioForm.categories[0], categories: scenarioForm.categories,
        mobility,
        ...preferencePayload(),
        ...advancedPriorityPayload(scenario),
      })
      if (key !== activePreferenceKey.current) return false
      setExperiment(result)
      return true
    } catch (err) {
      if (err.status === 404) searchLost(err)
      else setError(err.message)
      return false
    } finally {
      setBusy('')
    }
  }

  function chooseCriteriaProfile(profileId) {
    const profile = criteriaProfiles.find((item) => item.id === profileId)
    if (!profile) return
    setCriteriaProfile(profileId)
    setCriterionWeights(profile.weights)
    setIntentSuggestion(null)
    if (canReuseRoutes) setNextRun('rank')
  }

  async function deleteCurrentScenario() {
    if (!scenario || !mayEndVote()) return
    setBusy('delete')
    try {
      await api.deleteScenario(scenario.id)
      forgetSearch()
      // Room members stay in the room; an empty list makes the room panel hand their current places over again.
      if (roomMode) setRoomPeople([])
      else setTypedPeople(makeParticipantRows(scenarioForm.group_size))
      setIntentText('')
      setIntentSuggestion(null); intentVersion.current += 1
      setConditions(emptyConditions()); setManualCosts({})
      setError(''); setSearchNotice(''); setProblem(null)
      setAnnouncement('Arama silindi.'); setFocusTarget('results-heading')
    } catch (err) {
      setError(err.message); setFocusTarget('action-bar')
    } finally {
      setBusy('')
    }
  }

  async function transferPlan(plan) {
    if (busy || pipelineInFlight.current || transferringPlan) throw new Error('Mevcut işlemin tamamlanmasını bekleyin.')
    if (scenario && !mayEndVote()) return
    const next = planSearchInput(plan.handoff, runtimeConfig?.max_participants || 8)
    setTransferringPlan(true)
    try {
      if (scenario?.session_only) await api.deleteScenario(scenario.id)
      forgetSearch(); setSearchNotice(''); setExpiredNotice('')
      // What the plan does not mention stays as the user set it; an access need must never disappear on the way.
      setScenarioForm((current) => ({ ...initialScenario, city: next.city, categories: [next.category], group_size: next.group_size,
        travel_mode: current.travel_mode, accessible: next.accessible ?? current.accessible, time_window: next.time_window ?? current.time_window }))
      if (next.accessible !== null) accessFromRoom.current = false
      if (next.mobility) setMobility(next.mobility)
      if (roomMode) setRoomPeople([])
      else setMode('manual')
      setTypedPeople(makeParticipantRows(next.group_size))
      setCriterionWeights(next.weights); setCriteriaProfile(next.weights.cost === 60 ? 'cost' : 'balanced')
      setConditions(next.conditions); setContextMode('continue'); intentVersion.current += 1
      setIntentText(''); setIntentSuggestion(null); setMinRating(''); setMaxDuration(''); setManualCosts({})
      setError(''); setProblem(null)
      setPlanNotice(`${plan.title} aktarıldı. ${roomMode ? 'Odadaki kişilerle' : 'Kişi konumlarını girdikten sonra'} mekân arayabilirsiniz.`)
      formTouched.current = true
      go({ step: 'where' })
    } finally { setTransferringPlan(false) }
  }

  function chooseMode(next) {
    formTouched.current = true
    if (roomMode && next !== 'room') {
      // Names and places of guests leave the form together with the room.
      setRoomPeople([]); setGroupNeedsAccess(false)
      if (accessFromRoom.current) { accessFromRoom.current = false; updateForm('accessible', false) }
    }
    setMode(next); setIntentSuggestion(null); setProblem(null)
    setParsedLocations([]); parsedLocationValues.current = ''
    try { window.localStorage.setItem('ortayol-input-mode', next === 'sample' ? 'synthetic' : 'link') } catch { /* optional */ }
  }

  // What the room switched on goes off with the need, but not under the results that were found with it.
  useEffect(() => {
    if (groupNeedsAccess || scenario || !accessFromRoom.current) return
    accessFromRoom.current = false
    setScenarioForm((current) => ({ ...current, accessible: false }))
  }, [groupNeedsAccess, scenario])

  function syncRoom(points, info) {
    if (currentMode.current !== 'room') return  // an answer that arrives after the room was left
    if (points === undefined) { setGroupNeedsAccess(Boolean(info?.stepFree)); return }
    setParsedLocations([]); parsedLocationValues.current = ''
    setRoomPeople((points || []).map((point, index) => {
      const person = { id: point.id || '', label: point.label || `Kişi ${index + 1}`, value: `${point.lat},${point.lng}`, travel_mode: point.travel_mode || '', place: '' }
      return { ...person, delta_weight: roomWeights.current[person.id || person.label] ?? 1 }
    }))
    const needed = Boolean(info?.stepFree)
    // Switched on once per need: the host may still decide otherwise afterwards.
    if (needed && !access.current.needed && !access.current.on) { setScenarioForm((current) => ({ ...current, accessible: true })); accessFromRoom.current = true }
    // A new list means a new search, so this holds even while the old results are still on screen.
    else if (points && !needed && accessFromRoom.current) { setScenarioForm((current) => ({ ...current, accessible: false })); accessFromRoom.current = false }
    setGroupNeedsAccess(needed)
  }

  const maxParticipants = runtimeConfig?.max_participants || 8
  const roomWaiting = roomMode && participantLocations.length < 2
  const wishesByRule = Boolean(runtimeConfig?.capabilities?.wishes_v1)
  const timetableCities = Object.values(runtimeConfig?.transit_cities || {}).filter(city => city.available).map(city => city.name)
  const outdated = Boolean(response && resultPreferenceKey !== preferences)
  const empty = response && !recommendations.length ? emptyReasons(response.warnings || []) : null
  // Hours were asked for and none came back: the note with the reason must not wait in a closed row.
  const noHour = Boolean(response && JSON.parse(resultPreferenceKey).hours) && !recommendations.some(item => item.meeting_time)

  /** Ways out of an empty result: the ones the server's reasons name, else every limit that is set. */
  function emptyFixes() {
    const reasons = (response?.warnings || []).join(' '), wider = scenarioForm.time_window && canCompareHours && widerWindow(scenarioForm.time_window)
    const unverifiable = conditions.required_features.some(id => id !== 'accessible')
    const again = change => () => { setFocusTarget('action-bar'); change(); setNextRun('rank-and-show') }  // the button is locked meanwhile
    const fixes = [
      [maxDuration !== '', /En fazla süre sınırı/, 'Süre sınırını kaldır', again(() => setMaxDuration(''))],
      [minRating !== '', /puan koşuluna/, 'Puan sınırını kaldır', again(() => setMinRating(''))],
      [Boolean(wider), /seferi bulunamadı|arasında kapalı|yola çıkma zamanı/, 'Saat aralığını genişlet', again(() => updateForm('time_window', wider))],
      [unverifiable, /veri kaynağından doğrulanamaz/, 'Doğrulanamayan koşulları kaldır',
        again(() => setConditions(current => ({ ...current, required_features: current.required_features.filter(id => id === 'accessible') })))],
      [Boolean(conditions.budget_limit), /Bütçe sınırı/, 'Bütçe sınırını kaldır', again(() => setConditions(current => ({ ...current, budget_limit: null })))],
      [Boolean(scenarioForm.time_window), /seferi bulunamadı|yola çıkma zamanı/, 'Gün veya ulaşım seç', () => openStep('where', 'window-date')],
      [true, /basamaksız girişi/, '', null],  // only other venues help; the need itself is not up for removal
    ].filter(([possible]) => possible)
    const named = fixes.filter(([, reason]) => reason.test(reasons))
    const venue = [true, /./, 'Mekân türünü değiştir', () => { go({ step: 'where' }); go({ sheet: 'venues' }) }]
    return [...(named.length ? named : fixes).filter(([, , label]) => label), venue]
  }

  function selectPlace(item) {
    setSelectedId(item.candidate.id)
    if (wide) setAnnouncement(`${item.candidate.name} ayrıntıları gösteriliyor.`)
    else go({ sheet: 'detail' })
  }

  const placed = participantLocations.filter((person, index) => person.value.trim() && !parsedLocations[index]?.error).length
  const peopleReady = roomMode ? !roomWaiting : inputMode === 'synthetic' || placed === groupSize
  // A room hands its list over from two places on; until then its panel knows who has added one.
  const located = roomMode && roomWaiting ? room?.seats.filter(seat => seat.ready).length || 0 : placed
  const voteState = vote && (vote.decision ? 'karar verildi' : 'oylama sürüyor')
  const steps = [
    { id: 'where', name: 'Yer ve saat', ready: Boolean(scenarioForm.city.trim()) && !windowProblem(scenarioForm.time_window), value: placeSummary(scenarioForm) },
    { id: 'people', name: 'Kişiler', ready: peopleReady, value: `${roomMode ? Math.max(groupSize, located) : groupSize} kişi`, state: peopleReady ? '' : `${located} kişinin yeri belli` },
    { id: 'priorities', name: 'Öncelikler', ready: true, value: criteriaProfiles.find(item => item.id === criteriaProfile)?.label || 'Özel' },
    { id: 'results', name: 'Öneriler', ready: recommendations.length > 0 && !outdated, value: response ? `${recommendations.length} öneri` : voteState || '',
      state: !response ? voteState || 'henüz arama yapılmadı' : outdated ? 'güncel değil' : `${recommendations.length} öneri` },
  ]

  const noRoom = roomMode && room === null

  /** What stands in the way of the next step, right above its button. */
  function barMessage() {
    if (error) return <StatusNotice kind="error">{error}{error === lostSearch && <button type="button" className="secondary" disabled={Boolean(busy) || roomWaiting || !canStartSearch} onClick={fromBar(runPipeline)}>Yeniden ara</button>}</StatusNotice>
    const waiting = !roomWaiting || step === 'where' || response || room === undefined ? ''
      : noRoom ? step !== 'people' && 'Önce “Kişiler” adımında odayı kurun.' : 'Odada en az iki kişinin konum eklemesi bekleniyor.'
    if (searchNotice) return <StatusNotice>{[searchNotice, waiting].filter(Boolean).join(' ')}</StatusNotice>
    if (!runtimeConfig && health?.ai_status === 'backend_unreachable') return <StatusNotice kind="error">Uygulama servisine ulaşılamadı.
      <button type="button" className="secondary" disabled={checkingAi} onClick={fromBar(refreshAiStatus)}>Yeniden dene</button></StatusNotice>
    if (runtimeConfig && !canStartSearch && !(step === 'results' && response)) return <p className="hint" role="status">{selectedCapacity?.reason || runtimeConfig.google_unavailable_reason || 'Google kullanımı şu anda kapalı veya bağlantı doğrulanmadı.'}{canReuseRoutes && ' Mevcut önerilerin tercihlerini güncelleyebilirsiniz.'}</p>
    return waiting ? <p className="hint">{waiting}</p> : null
  }

  // A button that opens the next step or closes a sheet leaves another one under the finger. The second tap of a double
  // tap must not start a search or a room there.
  const taps = useRef([])
  const doubled = ({ timeStamp, clientX, clientY }) => {
    const [before] = taps.current
    return Boolean(before) && timeStamp - before.timeStamp < 500 && Math.hypot(clientX - before.clientX, clientY - before.clientY) < 25
  }
  /** The pressed button makes room for the progress, so the bar keeps the focus until there is something to show. */
  const fromBar = act => () => { setFocusTarget('action-bar'); act() }

  /** The most useful next action is the main button; beside it stands at most one other way on. */
  function barButtons() {
    const open = (next, name, kind = 'secondary') => <button key={next} type="button" className={kind} onClick={() => go({ step: next })}>{name}</button>
    const onward = step === 'where' ? open('people', 'Devam') : step === 'people' && open('priorities', 'Öncelikler')
    if (canReuseRoutes && outdated) return <>{onward}<button type="button" className="primary" onClick={fromBar(() => setNextRun('rank-and-show'))}><RefreshCcw size={18} aria-hidden="true" /> Sonuçları güncelle</button></>
    if (response && step === 'results') return null
    // The first step leads on, except after a change that took the results away: then only the search is missing.
    if (step === 'where' && (canReuseRoutes || !scenario || !peopleReady)) return open('people', 'Devam', 'primary')
    if (canReuseRoutes) return <>{onward}{open('results', 'Önerileri gör', 'primary')}</>
    if (noRoom) return step === 'people' ? <>{onward}<button key="create" type="submit" form="new-room" className="primary" onClick={event => { if (doubled(event)) event.preventDefault() }}><DoorOpen size={18} aria-hidden="true" /> Odayı kur</button></>
      : open('people', 'Kişilere dön', 'primary')
    const search = <button key="search" type="button" className={voting && vote ? 'secondary' : 'primary'} onClick={event => { if (!doubled(event)) fromBar(runPipeline)() }} disabled={roomWaiting || (!canStartSearch && !canResumeRoutes)}>
      <Play size={18} aria-hidden="true" /> {canResumeRoutes ? 'Rotaları tamamla' : 'Buluşma yerini bul'}</button>
    if (voting && vote) return <>{search}{step !== 'results' && open('results', 'Oylamayı gör', 'primary')}</>
    return <>{onward}{search}</>
  }

  const message = barMessage(), buttons = busy ? <Progress busy={busy} /> : barButtons()
  const themeAction = theme === 'dark' ? 'Açık temaya geç' : 'Koyu temaya geç'

  return (
    <Trail value={trail}><main className="product-shell" onClickCapture={event => { taps.current = [taps.current[1], event] }}>
      <header className="app-header">
        <div className="brand-mark">
          <img className="brand-symbol" src="/favicon.svg" alt="" />
          <div><h1>Ortayol</h1><span>Buluşacağımız yer</span></div>
        </div>
        <div className="header-actions">
          <button type="button" className="icon-button" onClick={() => go({ sheet: 'guide' })} title="Nasıl kullanılır?" aria-label="Nasıl kullanılır?"><CircleHelp size={20} aria-hidden="true" /></button>
          <button type="button" className="icon-button" onClick={() => setTheme(current => current === 'dark' ? 'light' : 'dark')} title={themeAction} aria-label={themeAction}>
            {theme === 'dark' ? <Sun size={20} aria-hidden="true" /> : <Moon size={20} aria-hidden="true" />}</button>
        </div>
        <nav className="engine-nav" aria-label="Ortayol bölümleri">
          <button type="button" aria-current={planning ? undefined : 'page'} onClick={() => { if (planning) go({ step: shown.current.find }) }}>Mekân bul</button>
          <button type="button" aria-current={planning ? 'page' : undefined} onClick={() => { if (!planning) go({ step: shown.current.plan }) }}>Buluşma planı</button>
        </nav>
      </header>

      <MeetingPlanner step={step} active={planning} sheet={sheet} go={go} onClose={close} onFocus={setFocusTarget} bar={barSpot} maxParticipants={maxParticipants} available={health?.ai_ready === true}
        onTransfer={transferPlan} transferring={transferringPlan || Boolean(busy)} />

      <div className="finder" hidden={planning}>
        <StepBar label="Adımlar" steps={steps} current={step} onStep={next => go({ step: next })} />

        <Step id="where" current={step} title="Nerede, ne yapacaksınız?">
          {expiredNotice && <div id="session-notice" tabIndex={-1}><StatusNotice kind="error">{expiredNotice}</StatusNotice></div>}
          {planNotice && <StatusNotice kind="success">{planNotice}</StatusNotice>}
          <WhereStep form={scenarioForm} onChange={updateForm} busy={Boolean(busy)} visible={step === 'where'} problem={problem}
            venuesOpen={sheet === 'venues'} onVenues={() => go({ sheet: 'venues' })} onCloseVenues={close}
            cities={timetableCities} hasResults={canReuseRoutes} comparesHours={canCompareHours} />
        </Step>

        <Step id="people" current={step} title="Kimler geliyor?">
          <PeopleStep mode={mode} onMode={chooseMode} people={participantLocations} onPerson={updateParticipant}
            count={scenarioForm.group_size} onCount={setGroupSize} maxCount={maxParticipants} transport={scenarioForm.travel_mode} onTransport={value => updateForm('travel_mode', value)}
            parsed={parsedLocations} problem={problem} busy={Boolean(busy)} accessible={scenarioForm.accessible} onAccessible={setAccessible} groupNeedsAccess={roomMode && groupNeedsAccess}
            room={roomsAvailable && { result: response, scenarioId: scenario?.id || '', onRoom: setRoom, onSync: syncRoom, onFocus: setFocusTarget,
              onWeight: (index, value) => updateParticipant(index, { delta_weight: value }), onSearch: () => setNextRun('search'),
              voteSpot, besideResults: step === 'results', onShowDecision: () => go({ step: 'results' }) }} />
        </Step>

        <Step id="priorities" current={step} title="Neye önem veriyorsunuz?">
          <PrioritiesStep profile={criteriaProfile} onProfile={chooseCriteriaProfile} mobility={mobility} onMobility={setMobility} busy={Boolean(busy)}
            details={{
              weights: criterionWeights, onWeight: updateCriterionWeight, minRating, onMinRating: setMinRating, maxDuration, onMaxDuration: setMaxDuration,
              count: k, onCount: setK, maxCount: runtimeConfig?.max_k || 3, conditions, onConditions: setConditions,
              places: candidateOptions, costs: manualCosts, onCost: (id, value) => setManualCosts(current => ({ ...current, [id]: value })),
            }}
            assistant={{
              health, checking: checkingAi, onCheck: refreshAiStatus, wishesByRule, text: intentText, onText: value => { setIntentText(value); setIntentSuggestion(null) },
              keep: contextMode === 'continue', onKeep: keep => setContextMode(keep ? 'continue' : 'new'), interpreting, onInterpret: interpretIntent,
              suggestion: intentSuggestion, onChange: setIntentSuggestion, participants: intentParticipants, form: wishForm, hasResults: Boolean(response), reusesRoutes: canReuseRoutes,
              googleConfigured: health?.google_configured === true, canFind: canReuseRoutes || (canStartSearch && !roomWaiting), onApply: applyIntentSuggestion, onDiscard: () => closeSuggestion(),
            }} />
        </Step>

        <Step id="results" current={step} title="Önerilen yerler" action={response && <span className="hint">{recommendations.length} öneri · {counts.candidates} aday arasından</span>}>
          <div className="stack">
            {response && <ResultNotes sample={recommendations.some(item => item.candidate.provider !== 'google')} notes={empty ? empty.notes : response.warnings || []} open={Boolean(empty) || noHour} />}
            {outdated && <StatusNotice>Tercihler veya saatler değişti. Gösterilen sonuçlar önceki hesaplamaya ait; “Sonuçları güncelle” aynı mekânları yeniden sıralar, yeni arama yapılmaz.</StatusNotice>}
            <div className="vote-spot" ref={setVoteSpot} />
            {recommendations.length > 0 ? <Recommendations items={recommendations} selected={selected} onSelect={selectPlace} wide={wide} vote={vote} busy={Boolean(busy)} />
              : response ? <NothingFound reasons={empty.reasons} fixes={emptyFixes()} busy={Boolean(busy)} /> : !vote && <NoSearchYet busy={Boolean(busy)} />}
          </div>
          {selected && <SelectedPlace item={selected} response={response} wide={wide} open={sheet === 'detail'} onClose={close} />}
          {scenario && <div className="stack">
            <div>
              <PlaceComparison key={response?.scenario?.id} items={recommendations} />
              <Research response={response} experiment={experiment} typedPlaces={(scenario?.input_mode || inputMode) === 'link'} outdated={outdated} busy={busy} onExperiment={runExperiment} />
            </div>
            <div className="action-row">
              <button type="button" className="secondary" onClick={() => go({ step: 'where' })}><Pencil size={16} aria-hidden="true" /> Düzenle</button>
              {scenario.session_only && <button type="button" className="secondary" onClick={deleteCurrentScenario} disabled={Boolean(busy)} title="Bu aramayı ve konumlarını sil"><Trash2 size={16} aria-hidden="true" /> Aramayı sil</button>}
            </div>
            {scenario.session_only && roomMode && <p className="hint">Aramayı silerseniz odadaki kişiler ve konumları odada kalır; silmek için odayı kapatın.</p>}
          </div>}
        </Step>
      </div>

      <HowTo open={sheet === 'guide'} onClose={close} />
      <p className="sr-only" role="status">{busy ? busyLabels[busy] : announcement}</p>
      <footer className="app-footer">
        <a href="/privacy.html" target="_blank" rel="noreferrer">Gizlilik</a>
        <a href="/terms.html" target="_blank" rel="noreferrer">Kullanım koşulları</a>
        <a href="/#sehir" target="_blank" rel="noreferrer">Şehir paneli</a>
        <span translate="no">Built with Meta Llama 3</span>
      </footer>
      <div className="bar-spot" ref={setBarSpot}>{!planning && (message || buttons) && <ActionBar message={message}>{buttons}</ActionBar>}</div>
    </main></Trail>
  )
}
