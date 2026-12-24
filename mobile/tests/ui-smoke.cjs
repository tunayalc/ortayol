async (page) => {
  // Playwright CLI fixture run only. These are NOT live Google or Llama results.
  const counts = {};
  const checks = [];
  let lastRecommendation;
  let lastScenario;
  let capacity = true;
  let partial = false;
  let recommendFails = false;
  let deleteFails = false;
  let closeFails = 0;  // how many times
  let newReady = 3, groupDown = false;  // seats with a place in a new room; requests about the room get no answer
  let recommendDelay = 0;
  let sessionFails = false;
  let emptyResult = null;
  let wish = null;
  let room = null;
  let lastPlan;
  let lastParse;
  let searchDelay = 0;
  let noHours = null;
  const people = [1, 2, 3].map(i => ({ id: `user-${i}`, label: `Kişi ${i}`, delta_weight: 1 }));
  const candidates = [1, 2, 3].map(i => ({ id: `p${i}`, place_id: `test-place-${i}`, name: `Test Kafe ${i}`, address: 'Kurgusal test adresi', rating: 4 + i / 10, review_count: i * 10, price_level: i === 1 ? null : i, provider: 'google', attributions: [] }));
  const scenario = { id: 'test-scenario', city: 'Ankara', category: 'cafe', session_only: true, users: people };
  const fulfill = (route, data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data), headers: { 'Access-Control-Allow-Origin': 'http://localhost:8081' } });
  const check = (ok, name) => { if (!ok) throw new Error(name); checks.push(name); };
  const click = (role, name) => page.getByRole(role, { name, exact: true }).click();
  const field = name => page.getByRole('textbox', { name, exact: true });
  const selected = async name => await page.getByRole('tab', { name, exact: true }).getAttribute('aria-selected') === 'true';
  const alerts = () => page.getByRole('alert').allTextContents();
  /** Wholly inside the part of the page that is not under a bar, once the page has moved. */
  const inView = async locator => {
    await page.waitForTimeout(150);
    return locator.evaluate(el => {
      let area = el.parentElement;
      while (getComputedStyle(area).overflowY !== 'auto') area = area.parentElement;
      const a = area.getBoundingClientRect(), r = el.getBoundingClientRect();
      return r.top >= a.top - 1 && r.bottom <= a.bottom + 1;
    });
  };
  const focused = () => page.evaluate(() => document.activeElement.getAttribute('aria-label'));
  /** A result card; the whole card is one button that opens the sheet. */
  const card = n => page.getByRole('button', { name: `${n}. öneri: Test Kafe ${n}`, exact: true });
  const sheet = page.locator('[aria-modal="true"]');  // its role comes only when it has faded in
  const closeSheet = async () => { await page.waitForFunction(() => document.querySelectorAll('[aria-modal]').length === 1); await click('button', 'Kapat'); await sheet.waitFor({ state: 'detached' }); };
  const escape = async () => { await page.getByRole('dialog').waitFor(); await page.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' }); };
  /** Height of the page that scrolls, and of what stands fixed around it. */
  const heights = () => page.evaluate(() => {
    const area = [...document.querySelectorAll('*')].find(el => getComputedStyle(el).overflowY === 'auto' && el.clientHeight > 60 && el.firstElementChild);
    return { content: Math.round(area.firstElementChild.getBoundingClientRect().height), fixed: innerHeight - area.clientHeight, top: area.scrollTop };
  });
  const within = async (limit, name) => { const { content, fixed } = await heights(); check(content + fixed <= limit, `${name}: ${content} + ${fixed} px of at most ${limit}`); };
  /** What every screen must keep: nothing beside the screen or cut off, targets of 44 px, no tiny text, the bars in view. */
  const audit = async name => {
    const wrong = await page.evaluate(() => {
      const shown = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }, called = el => (el.getAttribute('aria-label') || el.textContent).slice(0, 40), wrong = [];
      for (const el of document.querySelectorAll('input,textarea,[role="button"],[role="tab"],[role="radio"],[role="checkbox"],[role="heading"]')) if (shown(el)) {
        const r = el.getBoundingClientRect(), typed = el.matches('input,textarea');  // a field of 42 px stands in a frame of 44
        if (r.left < -1 || r.right > innerWidth + 1) wrong.push(`outside: ${called(el)}`);
        if (!el.matches('[role="heading"],[type="checkbox"],[type="range"]') && (r.height < (typed ? 42 : 43.5) || r.width < 43.5)) wrong.push(`small: ${called(el)} ${Math.round(r.width)}x${Math.round(r.height)}`);
      }
      for (const el of document.querySelectorAll('[dir]')) if (shown(el) && el.textContent.trim()) {
        if (parseFloat(getComputedStyle(el).fontSize) < 13) wrong.push(`tiny: ${called(el)}`);
        if (el.scrollWidth > el.clientWidth + 1) wrong.push(`cut: ${called(el)}`);
      }
      for (const el of document.querySelectorAll('[role="tab"]')) if (el.getBoundingClientRect().bottom > innerHeight + 1) wrong.push('the steps are out of view');
      return wrong;
    });
    check(wrong.length === 0, `${name} keeps to the screen ${wrong.join(' | ')}`);
  };
  // A window answered from the open timetables: hours, departures and warnings come with the results.
  const timed = (window, i) => window ? { meeting_time: `${window.date === '2026-12-26' ? 'Cumartesi 26 Aralık' : 'Pazar 27 Aralık'}, ${i ? '15:00' : '16:00'}`, time_reason: 'Denenen saatler içinde en uzun yolculuk bu saatte en kısa: 18 dk (14:00 için 40 dk).',
    time_options: [{ time: '14:00', longest_minutes: 40 }, { time: '15:00', longest_minutes: null }, { time: '16:00', longest_minutes: 18 }], opening_hours: '10:00–22:00', crowd_level: 'Orta' } : {};
  // A fixed Tuesday morning in Turkey, so that days, passed hours and the two-hour session can be tested.
  await page.clock.install({ time: new Date('2026-12-22T10:00:00+03:00') });
  await page.route('http://127.0.0.1:8013/**', async route => {
    const req = route.request(); const path = new URL(req.url()).pathname;
    counts[path] = (counts[path] || 0) + 1;
    const body = req.postDataJSON();
    if (path === '/mobile/session') return sessionFails ? fulfill(route, { detail: 'Test: sunucu kapalı.' }, 503) : fulfill(route, { access_token: 'ui-test-only', token_type: 'Bearer', expires_in: 7200 });
    if (path === '/runtime-config') return fulfill(route, { capabilities: { conditions_v1: true, plan_context_v1: true, group_invites_v1: true, venue_types_v1: true, travel_modes_v1: true, place_search_v1: true, rooms_v1: true, mobility_v1: true, accessibility_v1: true, time_window_v1: true, time_window_rerank_v1: true, wishes_v1: true, group_decision_v1: true }, transit_cities: { izmir: { name: 'İzmir', available: true }, konya: { name: 'Konya', available: true }, eski: { name: 'Eskişehir', available: false } }, production: true, max_participants: 8, max_candidates: 3, max_k: 3, session_ttl_seconds: 7200, google_available: capacity, google_unavailable_reason: 'Test kotası kapalı.', google_search_capacity: { resolved_coordinates: { 3: { available: capacity, reason: capacity ? '' : 'Test kotası kapalı.' } } } });
    if (path === '/health') return fulfill(route, { status: 'ok', ai_ready: true, ai_provider: 'ollama', ai_model: 'llama3:8b', ai_status: 'ready' });
    if (path === '/locations/parse') lastParse = body.items;
    if (path === '/locations/parse') return fulfill(route, body.items.map(p => ({ ...p, lat: p.value.includes('hatalı') ? null : 39.92, lng: 32.85, error: p.value.includes('hatalı') ? 'Test: konum çözülemedi.' : null })));
    if (path === '/preferences/interpret') {
      check(!body.participants.some(p => 'value' in p || 'lat' in p), 'LLM request excludes location fields');
      if (wish) return fulfill(route, { criterion_weights: body.criterion_weights, participant_proximity_weights: { 'user-1': 1, 'user-2': 1, 'user-3': 1 }, min_rating: null, max_duration_minutes: null, source: 'rules', model: '', explanation: 'UI fixture', warnings: [], conditions: body.conditions, mobility: body.mobility, accessible: body.accessible, time_window: body.time_window, ...wish });
      return fulfill(route, { criterion_weights: { rating: 20, cost: 60, proximity: 20 }, participant_proximity_weights: { 'user-1': 2, 'user-2': 1, 'user-3': 1 }, min_rating: null, max_duration_minutes: null, source: 'ollama', model: 'llama3:8b', explanation: 'UI fixture', warnings: [] });
    }
    if (path === '/scenarios') { lastScenario = body; return fulfill(route, scenario); }
    if (path === '/candidates/search') { if (searchDelay) await new Promise(done => setTimeout(done, searchDelay)); return fulfill(route, candidates); }
    if (path === '/routes/matrix') { check(body.provider === 'auto', 'Routes are asked with their real source'); return fulfill(route, partial ? [] : people.flatMap(p => candidates.map(c => ({ user_id: p.id, candidate_id: c.id, duration_seconds: 600, distance_meters: 1500, provider: lastScenario.time_window && p.id !== 'user-3' ? 'gtfs' : 'google' })))); }
    if (path === '/recommendations') {
      lastRecommendation = body;
      if (body.time_window) lastScenario = { ...lastScenario, time_window: body.time_window };
      if (recommendDelay) await new Promise(done => setTimeout(done, recommendDelay));
      if (recommendFails) return fulfill(route, { detail: 'Test: geçici sunucu hatası.' }, 503);
      return fulfill(route, { scenario, valid_alternatives: 3, criterion_weights: body.criterion_weights,
        warnings: noHours || (emptyResult && body.max_duration_minutes ? [emptyResult] : body.min_rating > 4.3 ? ['3 mekân en az 4.5 puan koşuluna uymadı.'] : lastScenario.time_window ? ['Toplu taşıma süreleri İzmir Büyükşehir Belediyesi Açık Veri sefer verisiyle hesaplandı; gecikmeler dahil değil.'] : []),
        recommendations: body.min_rating > 4.3 || (emptyResult && body.max_duration_minutes) ? [] : candidates.map((candidate, i) => ({ ...timed(noHours ? null : lastScenario.time_window, i), fairness: { jain_index: 0.97, spread_minutes: 6 + i, label: 'Çok adil' }, carbon: { group_co2_kg: 0.8 + i / 10, car_baseline_kg: 2.4, saved_vs_car_kg: 1.6 }, rank: i + 1, candidate, score: 0.8 - i / 10, t_avg_minutes: 12, t_max_minutes: 18, directions_url: 'https://www.google.com/maps/dir/?api=1&destination=39.92,32.85&origin=private', cost_source: i ? 'google_price_level' : 'unknown', constraint_status: { complete_route_matrix: true }, per_user: people.map((p, n) => ({ user_id: p.id, label: p.label, raw_duration_minutes: 12, distance_km: 1.5, co2_kg: 0.2, leave_at: lastScenario.time_window ? '15:40' : null, rides: lastScenario.time_window ? [2, 1, null][n] : null })), score_breakdown: { rating_component: 0.2, cost_component: 0.3, proximity_component: 0.3, rating_norm: 0.8, cost_norm: 0.6, proximity_norm: 0.9, fairness_score: 0.9, carbon_norm: 0.4, mobility_fairness_component: lastScenario.time_window ? 0.27 : 0, mobility_carbon_component: 0, proximity_contributions: people.map(p => ({ user_id: p.id, label: p.label, weight: 1 / 3, distance_km: 1.2 })) } })) });
    }
    if (path === '/locations/search') {
      check(body.query === 'Mogan Gölü', 'Place search sends only the typed text');
      return fulfill(route, [{ name: 'Mogan Gölü', address: 'Gölbaşı/Ankara', lat: 39.773, lng: 32.79 }]);
    }
    if (path === '/groups/mine' && groupDown) { if (req.method() === 'DELETE') room = null; return route.abort(); }
    if (path === '/groups/mine' && req.method() === 'GET') return fulfill(route, room);
    if (path === '/groups/mine' && req.method() === 'DELETE' && closeFails-- > 0) return fulfill(route, { detail: 'Test: oda kapatılamadı.' }, 503);
    if (path === '/groups/mine' && req.method() === 'DELETE') { room = null; return route.fulfill({ status: 204 }); }
    if (path === '/groups' && req.method() === 'POST') {
      check(body.room === true && body.name === 'Cuma ekibi', 'Room is created with its name');
      room = { room: true, name: body.name, saved: false, join: 'J'.repeat(43), capacity: 8, choices: [], expires_in: 7000, seats: people.map((p, i) => ({ name: p.label, ready: i < newReady, travel_mode: i === 0 ? 'transit' : null })) };
      return fulfill(route, room);
    }
    if (path === '/groups/save') { room = { ...room, saved: true, name: body.name, owner_key: 'K'.repeat(43) }; return fulfill(route, room); }
    if (path === '/groups/locations') return fulfill(route, room.seats.flatMap((s, i) => s.ready ? [{ lat: 39.9 + i / 100, lng: 32.8, label: s.name, travel_mode: s.travel_mode }] : []));
    if (path === '/groups/ballot') { room = { ...room, choices: body.candidates.map(id => ({ id, name: candidates.find(c => c.id === id).name, provider: 'google', attributions: [], votes: 0, meeting_time: 'Cumartesi 26 Aralık, 16:00' })) }; return fulfill(route, room); }
    if (path === '/groups/decide') { room = { ...room, decision: body.candidate_id }; return fulfill(route, room); }
    if (path === '/plans/interpret') return fulfill(route, { brief: { ...body.current, city: 'Konya', group_size: 4 }, source: 'ollama', model: 'test', warnings: [], questions: [], selected_plan_id: null });
    if (path === '/plans/recommend') {
      lastPlan = body;
      return fulfill(route, { plans: ['Müze ve kahve', 'Sergi ve yürüyüş'].map((title, i) => ({ id: `plan-${i}`, title, summary: 'Kurgusal özet.', reason: 'Kurgusal neden.', duration_minutes: 120, steps: [{ title: 'Sergi', minutes: 120 }], checks: [], handoff: { city: body.city, group_size: body.group_size, category: 'museum', criterion_weights: { rating: 40, cost: 30, proximity: 30 } } })), questions: [], warnings: [], source: 'activity_catalog' });
    }
    if (path === '/mobile/feedback') {
      check(Object.keys(body).sort().join(',') === 'criterion_weights,reason', 'AI report excludes prompt and personal data');
      return fulfill(route, { id: 'test-feedback' }, 201);
    }
    if (path === '/scenarios/test-scenario' && req.method() === 'DELETE') return deleteFails ? fulfill(route, { detail: 'Test: silme tamamlanamadı.' }, 503) : route.fulfill({ status: 204 });
    throw new Error(`Unexpected test endpoint: ${path}`);
  });
  await page.reload();
  await page.getByRole('button', { name: 'Kabul et ve devam et' }).waitFor();
  check(!counts['/mobile/session'] && !counts['/runtime-config'], 'No network request before the data-processing approval');
  check(await page.getByRole('button', { name: 'Kabul et ve devam et' }).isDisabled(), 'Approval button is disabled until the notice is confirmed');
  await page.getByRole('checkbox', { name: /^Yukarıdaki bildirimin tamamını/ }).click();
  await page.getByRole('button', { name: 'Kabul et ve devam et' }).click();
  // First launch: the how-to guide opens once; it can be skipped and reopened from the header.
  await page.getByText('Nasıl kullanılır? · 1/4', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'İleri', exact: true }).click();
  check(await page.getByText('Kimler geliyor?', { exact: true }).last().isVisible(), 'Guide moves to the next step');
  for (const [width, height] of [[320, 568], [844, 390], [390, 844]]) {
    await page.setViewportSize({ width, height });
    const box = await page.getByRole('button', { name: 'İleri', exact: true }).boundingBox();
    check(box.y >= 0 && box.y + box.height <= height, `The buttons of a dialog stay in reach at ${width}x${height}`);
  }
  await page.getByRole('button', { name: 'Rehberi kapat', exact: true }).click();
  await page.getByText(/^Nasıl kullanılır\? ·/).waitFor({ state: 'detached' });
  checks.push('Guide can be closed');
  await page.getByRole('button', { name: 'Nasıl kullanılır?', exact: true }).click();
  await page.getByRole('button', { name: 'Atla', exact: true }).click();
  check(await page.evaluate(() => localStorage.getItem('ortayol-guide')) === '3', 'Guide is remembered as seen, nothing else is stored');
  await sheet.waitFor({ state: 'detached' });
  await click('button', 'Gizlilik ve ayarlar');
  await page.getByRole('button', { name: 'Bağlantıyı yenile' }).waitFor();
  const background = () => sheet.evaluate(el => getComputedStyle([...el.querySelectorAll('*')].find(x => getComputedStyle(x).borderTopLeftRadius === '16px')).backgroundColor);
  const bright = await background();
  await click('radio', 'Görünüm: Koyu');
  check(await page.getByRole('radio', { name: 'Görünüm: Koyu', exact: true }).isChecked() && await background() !== bright, 'Theme control switches to dark');
  await page.getByRole('radio', { name: 'Görünüm: Sistem', exact: true }).click();
  check(await page.getByRole('radio', { name: 'Görünüm: Sistem', exact: true }).isChecked() && await background() === bright, 'System appearance can be restored');
  check(await page.getByText(/Kişi adları, konumlar, sonuçlar ve oturum anahtarı cihazda yalnızca bellekte tutulur/).isVisible(), 'The privacy notice stands in the settings');
  await escape();
  checks.push('Escape closes a sheet');
  check(await page.getByRole('button', { name: 'Bağlantıyı yenile', exact: true }).count() === 0, 'The header offers a new connection only when there is a problem');

  // Four steps, open in any order. What is missing is shown at its own field, wherever the search was started.
  check(await selected('Yer ve saat') && await field('1. kişinin konumu').count() === 0, 'Only the chosen step is on screen');
  await within(844, 'Place and time without hours');
  await field('Şehir').fill('');
  await click('button', 'Devam');
  await page.getByText('Şehir adını girin.', { exact: true }).waitFor();
  check(await selected('Yer ve saat') && await focused() === 'Şehir', 'The first step asks for its city before it leads on');
  await click('tab', 'Öncelikler');
  await click('button', 'Buluşma yeri bul');
  await page.getByText('Şehir adını girin.', { exact: true }).waitFor();
  check(await selected('Yer ve saat') && await focused() === 'Şehir', 'A missing city opens its step and is focused');
  await field('Şehir').fill('Ankara');
  check(await page.getByText('Şehir adını girin.', { exact: true }).count() === 0, 'The message goes when the field is filled in');
  await click('button', 'Devam');
  check(await selected('Kişiler'), 'The bar leads on to the people');
  await click('button', 'Buluşma yeri bul');
  await page.getByText('1. kişinin konumunu girin.', { exact: true }).waitFor();
  check(await selected('Kişiler') && await focused() === '1. kişinin konumu' && !counts['/locations/parse'], 'A missing place is focused before anything is sent');
  await page.getByRole('textbox', { name: '1. kişinin konumu', exact: true }).fill('Ankara Kalesi');
  await page.getByRole('radio', { name: 'Kişileri ekleme yolu: Oda kur', exact: true }).click();
  await page.getByRole('textbox', { name: 'Oda adı', exact: true }).fill('Cuma ekibi');
  await page.getByRole('button', { name: 'Oda kur', exact: true }).click();
  await page.getByRole('button', { name: 'Oda bağlantısını paylaş', exact: true }).waitFor();
  check(await page.getByText('Katılanlar (3/8), konum ekleyen: 3', { exact: true }).isVisible(), 'Host sees who joined the room');
  // Members joined with their own names and places; the host only sets weights.
  await click('button', 'Kişi 1 için ağırlık ve çıkarma');
  await page.getByLabel('Kişi 1 ağırlığı: 1×', { exact: true }).waitFor();
  check(await page.getByRole('textbox', { name: '1. kişinin konumu', exact: true }).count() === 0, 'Host does not type member names or places in a room');
  await page.getByRole('button', { name: 'Kişi 1 ağırlığı: artır', exact: true }).click();
  check(await page.getByLabel('Kişi 1 ağırlığı: 1.5×', { exact: true }).count() === 1, 'Host sets a member weight');
  check(counts['/groups/locations'] === 1, 'Ready room members are copied into the search once, by themselves');
  await click('button', 'Varsayılan ulaşım');
  check(await page.getByRole('radio', { name: 'Varsayılan ulaşım: Toplu taşıma', exact: true }).isVisible(), 'Default transport can be chosen in room mode');
  await click('button', 'Varsayılan ulaşım');
  await page.getByRole('tab', { name: 'Öncelikler', exact: true }).click();
  await page.getByRole('tab', { name: 'Kişiler', exact: true }).click();
  check(await page.getByLabel('Kişi 1 ağırlığı: 1.5×', { exact: true }).count() === 1, 'Room and weights survive a tab change');
  await page.getByRole('radio', { name: 'Kişileri ekleme yolu: Ben gireyim', exact: true }).click();
  const fields = await page.getByRole('textbox', { name: /kişinin konumu$/ }).evaluateAll(all => all.map(el => el.value));
  check(JSON.stringify(fields) === '["Ankara Kalesi","",""]', 'Back to typing: own entries return, no guest coordinates are shown');
  await page.getByRole('radio', { name: 'Kişileri ekleme yolu: Oda kur', exact: true }).click();
  await page.getByRole('button', { name: 'Oda bağlantısını paylaş', exact: true }).waitFor();
  await click('button', 'Kişi 1 için ağırlık ve çıkarma');
  await page.getByLabel('Kişi 1 ağırlığı: 1.5×', { exact: true }).waitFor();
  checks.push('The room is still open after typing, with its weights');
  await page.getByRole('button', { name: 'Oda ayarları', exact: true }).click();
  await page.getByRole('textbox', { name: 'Sık buluşuyorsanız odayı kaydedin', exact: true }).fill('Cuma ekibi');
  await page.getByRole('button', { name: 'Odayı kaydet', exact: true }).click();
  await page.getByText(/Oda kaydedildi/).waitFor();
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('ortayol-rooms') || '[]'));
  check(stored.length === 1 && stored[0].name === 'Cuma ekibi' && stored[0].join === 'J'.repeat(43), 'Saved room kept on device with its link');
  await page.getByRole('button', { name: 'Bu buluşmayı bitir', exact: true }).click();
  await page.getByRole('heading', { name: 'Kayıtlı odalarım' }).waitFor();
  check(await page.getByRole('button', { name: 'Cuma ekibi odasını aç', exact: true }).isVisible(), 'Saved room can be reopened later');
  await page.getByRole('radio', { name: 'Kişileri ekleme yolu: Ben gireyim', exact: true }).click();
  await click('tab', 'Yer ve saat');
  check(await page.getByRole('checkbox', { name: 'Kafe', exact: true }).isChecked() && await page.getByRole('checkbox', { name: 'Bowling', exact: true }).count() === 0, 'The page shows a few venue types');
  await click('button', 'Tüm türler');
  await field('Türlerde ara').fill('kahve');
  check(await sheet.getByRole('checkbox', { name: 'Kafe', exact: true }).count() === 1, 'Types are found by everyday words too');
  await field('Türlerde ara').fill('macera sporlari');
  check(await sheet.getByRole('checkbox').count() === 1, 'The list of types can be searched, without Turkish letters too');
  await sheet.getByRole('checkbox', { name: 'Paintball ve macera sporları', exact: true }).click();
  await field('Türlerde ara').fill('');
  await sheet.getByRole('checkbox', { name: 'Bowling', exact: true }).click();
  check(await page.getByText('3/5 seçildi', { exact: true }).isVisible(), 'The sheet counts the chosen types');
  await click('button', 'Tamam');
  await sheet.waitFor({ state: 'detached' });
  check(await page.getByText('Mekân veya etkinlik türü (3/5)', { exact: true }).isVisible(), 'Several venue types can be selected');
  await click('tab', 'Kişiler');
  check(await page.getByRole('radio', { name: 'Kişi 1 ulaşımı: Toplu taşıma', exact: true }).count() === 0, 'Per-person travel and weight stay folded away by default');
  await page.getByRole('button', { name: 'Kişi 1 için ulaşım ve öncelik', exact: true }).click();
  await page.getByRole('radio', { name: 'Kişi 1 ulaşımı: Toplu taşıma', exact: true }).click();
  await page.getByRole('textbox', { name: '1. kişinin konumu', exact: true }).fill('hatalı link');
  await page.getByRole('textbox', { name: '2. kişinin konumu', exact: true }).fill('hatalı ikinci');
  await page.getByRole('textbox', { name: '3. kişinin konumu', exact: true }).fill('Mogan Gölü');
  await page.getByRole('button', { name: 'Yer adıyla ara', exact: true }).nth(2).click();
  await page.getByRole('button', { name: 'Mogan Gölü, Gölbaşı/Ankara', exact: true }).click();
  check(await field('3. kişinin konumu').inputValue() === 'Mogan Gölü' && await page.getByText('Seçilen: Gölbaşı/Ankara', { exact: true }).isVisible(), 'Picked place is shown by its name and address');
  check(await page.getByRole('checkbox', { name: /^Bu kişilerin/ }).count() === 0, 'The step has no consent box of its own');
  await page.getByRole('tab', { name: 'Öncelikler', exact: true }).click();
  await page.getByRole('button', { name: 'Buluşma yeri bul', exact: true }).click();
  await page.getByText('Hatalı kişi konumlarını düzeltin.', { exact: true }).waitFor();
  check(!counts['/scenarios'], 'Invalid location never creates scenario');
  await page.getByText('Test: konum çözülemedi.', { exact: true }).first().waitFor();
  check(lastParse[2].value === '39.773,32.79', 'Picked place is sent as its coordinates');
  check(await selected('Kişiler') && await focused() === '1. kişinin konumu', 'A bad location opens the people and is focused');
  check((await alerts()).filter(text => text === 'Test: konum çözülemedi.').length === 2, 'Every person with a bad location is marked');
  await page.getByRole('textbox', { name: '1. kişinin konumu', exact: true }).fill('https://www.google.com/maps?q=39.92,32.85');
  check((await alerts()).join('|') === 'Test: konum çözülemedi.|Hatalı kişi konumlarını düzeltin.' && await focused() === '1. kişinin konumu', 'Correcting one person keeps the mark of the other, and the cursor stays');
  await click('tab', 'Yer ve saat');
  check((await alerts()).length === 0, 'The message stays with the step it is about');
  await click('tab', 'Kişiler');
  await field('2. kişinin konumu').fill('39.93,32.86');
  check((await alerts()).length === 0, 'With the last correction the message goes');
  await page.getByRole('tab', { name: 'Öncelikler', exact: true }).click();
  check(await page.getByRole('tab', { name: 'Öncelikler', exact: true }).getAttribute('aria-selected') === 'true', 'Selected tab state is accessible');
  check(await page.getByRole('radio', { name: 'Öncelik: Dengeli', exact: true }).isChecked(), 'Selected criterion profile state is accessible');
  check(await page.getByRole('textbox', { name: 'Buluşma tercihiniz' }).count() === 0, 'Free-text preferences are optional and folded away');
  await page.getByRole('button', { name: 'Kendi cümlenizle anlatın', exact: true }).click();
  await page.getByRole('textbox', { name: 'Buluşma tercihiniz' }).fill('Fiyat önemli; Kişi 1 iki kat önemli.');
  check(await page.getByRole('checkbox', { name: /^Tercih metnimin/ }).count() === 0, 'No extra AI consent after the first-launch notice');
  await page.getByRole('button', { name: 'Tercih önerisi oluştur' }).click();
  await page.getByRole('heading', { name: 'Öneriyi incele' }).waitFor();
  check(await page.getByText('Puan %34, Fiyat %33, Yakınlık %33', { exact: true }).count() === 1, 'AI preview does not mutate criteria');
  await page.getByRole('button', { name: 'Yapay zekâ önerisini bildir', exact: true }).click();
  await page.getByRole('button', { name: 'Tercihimi yanlış anladı', exact: true }).click();
  await page.getByText(/Bildiriminiz alındı/).waitFor();
  check(counts['/mobile/feedback'] === 1, 'AI report submitted without leaving app');
  await page.getByRole('button', { name: 'Tercih önerisi oluştur' }).click();
  await page.getByRole('heading', { name: 'Öneriyi incele' }).waitFor();
  check(await inView(page.getByRole('heading', { name: 'Öneriyi incele' })) && await page.getByRole('button', { name: 'Buluşma yeri bul', exact: true }).count() === 0, 'A suggestion comes into view and is decided before a search');
  await click('tab', 'Kişiler');
  const asked = counts['/locations/parse'];
  await click('button', 'Buluşma yeri bul');
  await page.getByText('Önce bu öneriyi uygulayın veya vazgeçin.', { exact: true }).waitFor();
  check(await selected('Öncelikler') && counts['/locations/parse'] === asked, 'No search leaves an open wish out in silence');
  await page.getByRole('button', { name: 'Bu tercihleri uygula' }).click();
  await page.getByRole('tab', { name: 'Kişiler', exact: true }).click();
  check(await page.getByLabel('Kişi 1 ağırlığı: 2×', { exact: true }).count() === 1, 'AI confirmation applies 2/1/1 delta');
  await page.getByRole('tab', { name: 'Öncelikler', exact: true }).click();
  partial = true;
  await page.getByRole('button', { name: 'Buluşma yeri bul', exact: true }).click();
  await page.getByText(/Bazı rotalar tamamlanamadı/).waitFor();
  check(!counts['/recommendations'], 'Partial matrix never rendered as recommendations');
  partial = false;
  recommendDelay = 700;
  await page.getByRole('button', { name: 'Eksik adımları tamamla', exact: true }).click();
  await page.getByRole('progressbar').waitFor();
  check(await page.getByText('Sıralama', { exact: true }).isVisible() && await page.getByRole('button', { name: 'Buluşma yeri bul', exact: true }).count() === 0, 'A running search shows its stages in place of the button');
  await card(1).waitFor();
  recommendDelay = 0;
  check(await selected('Öneriler') && (await heights()).top === 0, 'The results open by themselves, from the top');
  await within(1350, 'Three results');
  check(counts['/scenarios'] === 1 && counts['/candidates/search'] === 1 && counts['/locations/parse'] === 2, 'Resume reuses scenario, places and validated coordinates');
  check(lastScenario.participant_locations[0].value === '39.92,32.85', 'Scenario uses resolved coordinates not original URL');
  check(JSON.stringify(lastScenario.categories) === '["cafe","paintball","bowling"]', 'Scenario carries every selected venue type');
  check(lastScenario.participant_locations[0].travel_mode === 'transit' && lastScenario.participant_locations[1].travel_mode === null && lastScenario.travel_mode === 'driving', 'Scenario carries each person\'s transport mode');
  check(lastRecommendation.participant_proximity_weights['user-1'] === 2, 'Recommendation receives person delta');
  await card(1).click();
  check(await page.getByText('Fiyat bilinmiyor; nötr kabul edildi.', { exact: true }).isVisible(), 'Unknown price clearly neutral');
  await page.getByText('Mekân puanı yüksek ve herkese yakın. Yol süreleri birbirine yakın.', { exact: true }).waitFor();
  check(await page.getByText('%80 güçlü', { exact: true }).count() === 0, 'The scores stay folded under their one-line reason');
  await click('button', 'Neden bu mekân?');
  check(await page.getByText('%80 güçlü', { exact: true }).count() > 0, 'Why-this-place shows plain percentages, not raw components');
  check(await sheet.getByRole('button', { name: 'Yol tarifi: Test Kafe 1', exact: true }).isVisible(), 'Directions stay in reach under the details');
  await closeSheet();
  checks.push('The details close back to the results');
  const routeCalls = counts['/routes/matrix'];
  await page.getByRole('tab', { name: 'Öncelikler', exact: true }).click();
  const recalculated = page.waitForResponse(r => r.url().endsWith('/recommendations'));
  await page.getByRole('radio', { name: 'Öncelik: Puan', exact: true }).click();
  await recalculated;
  check(lastRecommendation.criterion_weights.rating === 0.6 && counts['/routes/matrix'] === routeCalls, 'Profile change reranks without route calls');
  await page.getByRole('tab', { name: 'Kişiler', exact: true }).click();
  const balanced = page.waitForResponse(r => r.url().endsWith('/recommendations'));
  await page.getByRole('button', { name: 'Kişi 1 ağırlığı: azalt', exact: true }).click();
  await page.getByRole('button', { name: 'Kişi 1 ağırlığı: azalt', exact: true }).click();
  await balanced;
  await page.waitForTimeout(600);
  check(Object.values(lastRecommendation.participant_proximity_weights).every(n => n === 1), 'Balanced people restores equal weights');
  await page.getByRole('tab', { name: 'Öncelikler', exact: true }).click();
  await click('button', 'Ayrıntılı ayarlar');
  await page.getByRole('switch', { name: 'En düşük mekân puanı', exact: true }).click();
  await page.getByRole('button', { name: 'Minimum puan: artır', exact: true }).click();
  await page.getByRole('tab', { name: 'Öneriler', exact: true }).click();
  await page.getByText(/Bu koşullara uygun mekân bulunamadı[^]*4.5 puan koşuluna/).waitFor();
  checks.push('Empty results show the reason of the server');
  await page.getByRole('button', { name: 'Puan sınırını kaldır', exact: true }).click();
  await card(1).waitFor();

  for (const [width, height] of [[320, 568], [390, 844], [844, 390], [1024, 1366], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    for (const theme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: theme });
      await card(1).scrollIntoViewIfNeeded();
      const overflow = await page.evaluate(() => {
        const v = innerWidth;
        return [...document.querySelectorAll('input,button,[role="button"],[role="tab"],[role="heading"]')].filter(el => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.left < -1 || r.right > v + 1); }).length;
      });
      check(overflow === 0, `${width}x${height} ${theme} layout no horizontal overflow`);
      await page.screenshot({ path: `output/playwright/mobile-${width}-${theme}.png` });
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByRole('tab', { name: 'Öncelikler', exact: true }).click();
  recommendFails = true;
  await page.getByRole('radio', { name: 'Öncelik: Fiyat', exact: true }).click();
  await page.getByText('Test: geçici sunucu hatası.', { exact: true }).waitFor();
  const failedCalls = counts['/recommendations'];
  await page.waitForTimeout(1200);
  check(counts['/recommendations'] === failedCalls, 'Failed recalculation does not loop or auto-retry');
  recommendFails = false;
  await click('button', 'Gizlilik ve ayarlar');
  check(await sheet.getByRole('alert').count() === 0, 'An older message does not stand beside the delete button');
  deleteFails = true;
  await page.getByRole('button', { name: 'Buluşma verilerimi sil' }).click();
  await page.getByRole('button', { name: 'Verileri sil', exact: true }).click();
  await page.getByText('Test: silme tamamlanamadı.', { exact: true }).waitFor();
  check(await page.getByText('Buluşma verileri temizlendi.').count() === 0, 'Failed deletion is not presented as success');
  deleteFails = false;
  await page.getByRole('button', { name: 'Buluşma verilerimi sil' }).click();
  await page.getByRole('button', { name: 'Verileri sil', exact: true }).click();
  await page.getByText('Buluşma verileri temizlendi.').waitFor();
  check(counts['/scenarios/test-scenario'] === 2, 'Delete reaches server before clearing state');
  await closeSheet();
  await page.getByRole('tab', { name: 'Kişiler', exact: true }).click();
  check(await page.getByRole('textbox', { name: '1. kişinin konumu', exact: true }).inputValue() === '', 'Device location form cleared');

  // Where and when: a window over the open timetables, then other hours for the same places.
  // Tall enough to show a whole step: the page scrolls inside the app, so a full-page picture would be cut.
  const picture = async name => {
    await page.setViewportSize({ width: 375, height: 2600 });
    for (const theme of ['light', 'dark']) { await page.emulateMedia({ colorScheme: theme }); await page.screenshot({ path: `output/playwright/${name}-${theme}.png` }); }
    await page.emulateMedia({ colorScheme: 'light' }); await page.setViewportSize({ width: 390, height: 844 });
  };
  const places = async () => { for (const i of [1, 2, 3]) await page.getByRole('textbox', { name: `${i}. kişinin konumu`, exact: true }).fill('38.42,27.14'); };
  await places();
  await click('button', 'Kişi 1 için ulaşım ve öncelik');  // folded again
  await within(1080, 'Three people');
  await audit('People');
  await click('button', 'Varsayılan ulaşım');
  await click('radio', 'Varsayılan ulaşım: Toplu taşıma');
  await click('tab', 'Yer ve saat');
  await page.getByRole('textbox', { name: 'Şehir', exact: true }).fill('İzmir');
  await click('radio', 'Ne zaman?: Saat aralığı seç');
  await within(1000, 'Place and time with hours');
  check(await page.getByText('Cumartesi 26 Aralık', { exact: true }).isVisible() && await page.getByRole('radio', { name: 'Gün: Cumartesi 26', exact: true }).isChecked(), 'The coming Saturday is suggested');
  check(await page.getByText(/yalnızca toplu taşımayla gelenler için ve açık sefer verisi olan şehirlerde \(İzmir, Konya\)/).isVisible(), 'For whom hours are compared is said openly, and only covered cities are named');
  await click('radio', 'Gün: Bugün');
  await click('button', 'En erken: azalt');
  check(await page.getByLabel('En erken: 13:30', { exact: true }).isVisible(), 'Hours move by half an hour');
  await click('button', 'Sonraki hafta');
  await click('radio', 'Gün: Cumartesi 2');
  check(await page.getByText('Cumartesi 2 Ocak', { exact: true }).isVisible(), 'The next weeks can be chosen');
  await click('button', 'Önceki hafta');
  await click('radio', 'Gün: Cumartesi 26');
  await click('button', 'En erken: artır');
  for (const width of [320, 360, 393]) {
    await page.setViewportSize({ width, height: 844 });
    const cut = await page.evaluate(() => [...document.querySelectorAll('[role="radio"] [dir], [aria-live] , [role="radio"]')].filter(el => el.getBoundingClientRect().width > 0 && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 2 || el.getBoundingClientRect().right > innerWidth + 1)).map(el => el.textContent));
    check(cut.length === 0, `Choices are not cut off at ${width} px ${cut.join('|')}`);
  }
  for (const [width, height] of [[320, 568], [390, 844], [844, 390]]) {
    await page.setViewportSize({ width, height });
    for (const step of ['Kişiler', 'Öncelikler', 'Yer ve saat']) { await click('tab', step); await audit(`${step} at ${width}x${height}`); }
  }
  // What a tap opens is seen on low screens too, not only from the arrow that turned.
  for (const [width, height] of [[320, 568], [375, 667], [844, 390]]) {
    await page.setViewportSize({ width, height });
    await click('tab', 'Yer ve saat');
    await click('radio', 'Ne zaman?: Saat fark etmez');
    await click('radio', 'Ne zaman?: Saat aralığı seç');
    check(await inView(page.getByRole('radio', { name: 'Gün: Cumartesi 26', exact: true })) && await inView(page.getByLabel('En geç: 19:00', { exact: true })), `Chosen hours open in view at ${width}x${height}`);
    await click('tab', 'Kişiler');
    check(await inView(field('1. kişinin adı')), `The first person is in view at ${width}x${height}`);
    await click('tab', 'Öncelikler');
    for (const title of ['Ayrıntılı ayarlar', 'Ayrıntılı ayarlar']) await click('button', title);  // it was open: closed and opened again
    check(await inView(page.getByText('Mekân puanı', { exact: true })), `Folded settings open in view at ${width}x${height}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await click('tab', 'Kişiler');
  await click('button', 'Varsayılan ulaşım');
  await click('radio', 'Varsayılan ulaşım: Araç');
  check(await page.getByText('Saat önerisi için en az bir kişi toplu taşımayla gelmeli.', { exact: true }).isVisible(), 'Hours that cannot be suggested are told where it can be changed');
  await click('button', 'Varsayılan ulaşım');
  await click('radio', 'Varsayılan ulaşım: Toplu taşıma');
  check(await page.getByText('Saat önerisi için en az bir kişi toplu taşımayla gelmeli.', { exact: true }).count() === 0, 'and the note goes with the change');
  await click('tab', 'Yer ve saat');
  await picture('mobile-time-window');
  await click('tab', 'Öncelikler');
  await click('button', 'Ayrıntılı ayarlar');
  await click('button', 'Kendi cümlenizle anlatın');
  await within(1000, 'Priorities');
  await click('button', 'Ayrıntılı ayarlar');
  await click('button', 'Kendi cümlenizle anlatın');
  searchDelay = 1200;
  await click('button', 'Buluşma yeri bul');
  await page.getByRole('progressbar').waitFor();
  await click('tab', 'Kişiler');
  check(await field('2. kişinin konumu').inputValue() === '38.42,27.14' && await page.getByRole('button', { name: 'Düzenle ve yeniden ara', exact: true }).count() === 0, 'A running search leaves the entries where they are');
  await click('radio', 'Bölüm: Buluşma planı');
  check(await field('Plan şehri').isEditable(), 'A plan can be written while the search runs');
  await click('radio', 'Bölüm: Mekân bul');
  await card(1).waitFor();
  searchDelay = 0;
  check(JSON.stringify(lastScenario.time_window) === '{"date":"2026-12-26","start":"14:00","end":"19:00","step_minutes":30}', 'Scenario carries the window');
  check(lastRecommendation.mobility.fairness === 30 && Boolean(lastRecommendation.notice), 'Fairness counts by default and the accepted notice version is sent');
  check(await page.getByText('Cumartesi 26 Aralık, 16:00', { exact: true }).isVisible(), 'Timetable rows lead to results with a meeting time');
  check(await page.getByText('En uzun yol 12 dk · fark 6 dk', { exact: true }).isVisible(), 'A card says the longest way and the difference');
  await click('button', 'Süreler hakkında 1 not');
  check(await page.getByText(/İzmir Büyükşehir Belediyesi Açık Veri/).isVisible(), 'Source and limits of the data are visible');
  await within(1350, 'Three results with hours');
  await picture('mobile-results');
  await card(1).click();
  await page.getByText('Önerilen buluşma saati', { exact: true }).waitFor();
  check(await page.getByText("en geç 15:40'ta çıkmalı, 1 aktarma", { exact: true }).first().isVisible(), 'Departure and transfers are shown per person');
  await audit('Details');
  await click('button', 'Denenen saatler');
  check(await page.getByText('15:00: uygun değil', { exact: true }).isVisible() && await page.getByText(/genel saat örüntüsü, canlı veri değil/).isVisible(), 'Compared hours and the crowd note are in the detail');
  await click('button', 'Adalet ve çevre');
  check(await page.getByText(/Herkes araçla gelseydi 2,4 kg olurdu; 1,6 kg daha az\. Kişi kişi: Kişi 1 0,2 kg/).isVisible(), 'Carbon is compared with the car and split by person');
  await click('button', 'Neden bu mekân?');
  check(await page.getByLabel('Adil yol süresi yüzde 90', { exact: true }).isVisible(), 'Fairness has its own bar');
  await page.getByRole('dialog').waitFor();  // faded in
  await picture('mobile-details');
  await escape();
  await click('button', 'İki mekânı karşılaştır');
  check(await page.getByText(/^A: Cumartesi 26 Aralık, 16:00\s+B: Cumartesi 26 Aralık, 15:00$/).isVisible() && await page.getByText('Kişiler arasındaki yol farkı', { exact: true }).isVisible(), 'Comparison covers time and fairness');
  const paid = [counts['/scenarios'], counts['/candidates/search'], counts['/routes/matrix']].join();
  await click('button', 'Günü veya saati değiştir');
  check(await selected('Yer ve saat') && await page.getByText('İzmir · Kafe', { exact: true }).isVisible(), 'The hours are changed in their own step, over what was searched');
  check(await page.getByRole('radio', { name: 'Ne zaman?: Saat fark etmez', exact: true }).isDisabled(), 'Turning the window off needs a new search');
  recommendDelay = 700;
  await page.setViewportSize({ width: 360, height: 740 });  // the longer header text must not wrap here either
  const sunday = page.getByRole('radio', { name: 'Gün: Pazar 27', exact: true });
  await sunday.scrollIntoViewIfNeeded();
  const before = await sunday.boundingBox();
  const reranked = page.waitForResponse(res => res.url().endsWith('/recommendations'));
  await sunday.click();
  await page.getByText('Öneriler güncelleniyor', { exact: true }).waitFor();
  const during = await sunday.boundingBox();
  check(before.y === during.y && await sunday.isEnabled(), 'Re-ranking neither moves the page nor locks the controls');
  await reranked; recommendDelay = 0;
  await page.setViewportSize({ width: 390, height: 844 });
  check(lastRecommendation.time_window.date === '2026-12-27' && paid === [counts['/scenarios'], counts['/candidates/search'], counts['/routes/matrix']].join(), 'Another day ranks the same places without a paid search');
  await click('tab', 'Öneriler');
  await page.getByText('Pazar 27 Aralık, 16:00', { exact: true }).waitFor();

  // Hours were asked for and none was found: the reason is read without opening anything.
  noHours = ['Kültürpark kapalı olabilir.', 'Saat seçimi yalnızca toplu taşıma sürelerini karşılaştırır. Grupta toplu taşıma kullanan olmadığı için saat önerilmedi.'];
  await click('tab', 'Yer ve saat');
  await click('radio', 'Gün: Cumartesi 26');
  await click('tab', 'Öneriler');
  const reason = page.getByText(/kullanan olmadığı için saat önerilmedi/);
  await reason.waitFor();
  check((await reason.boundingBox()).y < (await card(1).boundingBox()).y && await reason.count() === 1 && await page.getByRole('button', { name: 'Süreler hakkında 1 not', exact: true }).isVisible(), 'Without an hour the reason stands above the places, apart from the other notes');
  noHours = null;
  await click('tab', 'Yer ve saat');
  await click('radio', 'Gün: Pazar 27');
  await click('tab', 'Öneriler');
  await page.getByText('Pazar 27 Aralık, 16:00', { exact: true }).waitFor();

  // Nothing fits: the reason and the setting to change.
  emptyResult = 'En fazla süre sınırı (30 dk) bütün mekânları eledi; en kısa seçenekte en uzun yol 41 dk.';
  await click('tab', 'Öncelikler');
  await click('switch', 'Kişi başına süre sınırı');
  await page.getByText('Bu ayarlarla öneri kalmıyor.', { exact: true }).waitFor();
  await click('button', 'Nedenini gör');
  check(await selected('Öneriler'), 'A limit that empties the list says so where it is set');
  await page.getByText(/en kısa seçenekte en uzun yol 41 dk/).waitFor();
  check(await page.getByRole('button', { name: 'Puan sınırını kaldır', exact: true }).count() === 0, 'Only the matching setting is offered');
  await click('button', 'Süre sınırını kaldır');
  await card(1).waitFor();
  emptyResult = null;

  // A wish that changes the search itself: applied, results hidden, a new search asked for.
  wish = { mobility: { fairness: 50, carbon: 30, avoid_crowds: false }, accessible: true };
  await click('tab', 'Öncelikler');
  await page.getByRole('textbox', { name: 'Buluşma tercihiniz' }).fill('Basamaksız olsun, herkes kesinlikle eşit yol gitsin, çevreci olsun.');
  await click('button', 'Tercih önerisi oluştur');
  await page.getByText('• Basamaksız erişim aranır', { exact: true }).waitFor();
  check(await page.getByText('• Herkese adil yol süresi: Çok önemli', { exact: true }).isVisible() && await page.getByText('• Düşük karbon: Önemli', { exact: true }).isVisible(), 'Wishes are previewed as plain changes');
  await picture('mobile-wishes');
  const ranked = counts['/recommendations'];
  await click('button', 'Bu tercihleri uygula');
  await page.getByText(/sonuç için yeniden arayın/).waitFor();
  await page.waitForTimeout(600);
  check(counts['/recommendations'] === ranked && await page.getByRole('radio', { name: 'Herkese adil yol süresi: Çok önemli', exact: true }).isChecked(), 'A new search is asked for instead of a re-ranking');
  await click('button', 'Buluşma yeri bul');
  await card(1).waitFor();
  check(lastScenario.accessible === true && lastScenario.time_window.date === '2026-12-27' && lastRecommendation.mobility.carbon === 30, 'The new search carries the applied wishes');
  await click('button', 'Düzenle ve yeniden ara');
  await page.getByText(/Girdikleriniz duruyor/).waitFor();
  await picture('mobile-edit');
  const editable = await selected('Yer ve saat') && await field('Şehir').inputValue() === 'İzmir' && await field('Şehir').isEditable();
  await click('tab', 'Kişiler');
  check(editable && await field('2. kişinin konumu').inputValue() === '38.42,27.14' && await field('2. kişinin konumu').isEditable() && await page.getByRole('switch', { name: 'Basamaksız erişim gerekli', exact: true }).isChecked(), 'Editing keeps people, city and settings');

  // Two hours later: the data is cleared, the connection comes back by itself and a search works.
  await page.clock.fastForward('02:05:00');
  await page.getByText(/Oturum süresi doldu/).waitFor();
  check(await page.getByRole('textbox', { name: '2. kişinin konumu', exact: true }).inputValue() === '', 'Expired session clears the locations');
  await places();
  await click('tab', 'Öncelikler');
  await click('button', 'Buluşma yeri bul');
  await card(1).waitFor();
  checks.push('A search works after the session has expired');
  await click('button', 'Buluşmayı sil');
  await click('button', 'Verileri sil');
  await page.getByText('Buluşma verileri temizlendi.').waitFor();

  // The plan: its ideas are on screen as soon as the button is pressed, and one of them fills in the search.
  await click('radio', 'Bölüm: Buluşma planı');
  check(await page.getByRole('tab').count() === 0, 'The steps belong to the search, not to the plan');
  await click('button', 'Plan öner');
  await page.getByText('Şehir adını girin.', { exact: true }).waitFor();
  check(await page.getByText('Kaç kişi olduğunuzu yazın.', { exact: true }).isVisible() && await focused() === 'Plan şehri' && !lastPlan, 'A plan without a city stays on its form and marks what is missing');
  // A draft is taken or dropped in the bar; until then no plan is made beside it.
  await field('Buluşmayı anlat').fill('Konya’da dört arkadaş müze gezmek istiyoruz.');
  await click('button', 'Anlattıklarımdan taslak çıkar');
  await page.getByText('Konya, 4 kişi, 120 dk', { exact: true }).waitFor();
  check(await inView(page.getByRole('heading', { name: 'Taslağı incele' })) && await page.getByRole('button', { name: 'Plan öner', exact: true }).count() === 0, 'A draft comes into view and is decided before a plan is made');
  await click('button', 'Vazgeç');
  check(await field('Plan şehri').inputValue() === '' && await page.getByRole('button', { name: 'Plan öner', exact: true }).isVisible(), 'A dropped draft changes nothing');
  await field('Plan şehri').fill('İzmir');
  await field('Kaç kişisiniz?').fill('3');
  await click('checkbox', 'Kültür');
  await audit('Plan form');
  await click('button', 'Plan öner');
  await page.getByText('Müze ve kahve', { exact: true }).waitFor();
  check((await heights()).top === 0 && (await page.getByText('Müze ve kahve', { exact: true }).boundingBox()).y < 300 && lastPlan.interests.join() === 'culture', 'Plan ideas are on screen without scrolling');
  await audit('Plan ideas');
  await click('button', 'Bilgileri değiştir');
  check(await field('Plan şehri').inputValue() === 'İzmir', 'The form of the plan keeps what was typed');
  await click('button', 'Fikirleri gör');
  await page.getByRole('button', { name: 'Ortayol’da mekân bul', exact: true }).first().click();
  await click('button', 'Bilgileri aktar');
  await page.getByText(/^Plan aktarıldı/).waitFor();
  check(await selected('Yer ve saat') && await field('Şehir').inputValue() === 'İzmir' && await page.getByRole('checkbox', { name: 'Müze', exact: true }).isChecked(), 'A plan fills in the first step');

  // A member who joins while the host is on another step is part of the search, and coming back changes nothing.
  await click('tab', 'Kişiler');
  await click('radio', 'Kişileri ekleme yolu: Oda kur');
  await page.getByRole('textbox', { name: 'Oda adı', exact: true }).fill('Cuma ekibi');
  await click('button', 'Oda kur');
  await click('button', 'Kişi 2 için ağırlık ve çıkarma');
  await click('button', 'Kişi 2 ağırlığı: artır');
  room = { ...room, seats: room.seats.map((s, i) => i === 2 ? { ...s, ready: false } : s), revision: 2 };
  await page.getByText('Katılanlar (3/8), konum ekleyen: 2', { exact: true }).waitFor();
  await click('tab', 'Öncelikler');
  room = { ...room, seats: room.seats.map(s => ({ ...s, ready: true })), revision: 3, step_free: true };
  await click('button', 'Buluşma yeri bul');
  await card(1).waitFor();
  check(lastScenario.participant_locations.length === 3 && lastScenario.participant_locations[1].delta_weight === 1.5 && lastScenario.accessible === true, 'The search uses the room as it is now, with weights and the step-free need');
  const rankings = counts['/recommendations'];
  await click('tab', 'Kişiler');
  await page.waitForTimeout(800);
  check(counts['/recommendations'] === rankings && await page.getByLabel('Kişi 2 ağırlığı: 1.5×', { exact: true }).isVisible() && await page.getByRole('button', { name: 'Güncel bilgilerle yeniden ara', exact: true }).count() === 0, 'Returning to the room changes neither people nor results');
  await click('tab', 'Öneriler');
  await click('button', 'Sonuçları odada oylamaya aç');
  await page.getByRole('heading', { name: 'Grup oyları' }).waitFor();
  checks.push('The vote can be opened right under the results');
  await click('button', 'Kararı açıkla: Test Kafe 1');
  await page.getByRole('heading', { name: 'Grubun kararı' }).waitFor();
  const announced = room.decision;
  await click('button', 'Kararı değiştir');
  await page.getByRole('button', { name: /^Yeni karar: Test Kafe 2/ }).click();
  await page.getByText(/^Test Kafe 2, .*Siz değiştirene veya geri alana kadar geçerlidir\.$/).waitFor();
  check(announced && room.decision && room.decision !== announced, 'The host announces a decision and can change it');
  await click('button', 'Kararı geri al');
  await page.getByRole('button', { name: 'Oylamayı iptal et', exact: true }).waitFor();
  await page.getByRole('heading', { name: 'Grup oyları' }).waitFor();
  await picture('mobile-vote');
  await click('tab', 'Kişiler');
  check(await page.getByRole('heading', { name: 'Grup oyları' }).count() === 0, 'The vote has one place: under the results');
  await audit('Room');
  await picture('mobile-room');
  await click('tab', 'Öneriler');
  await click('button', 'Buluşmayı sil');
  check(await page.getByText('Odadaki kişiler ve konumları odada kalır; silmek için odayı kapatın.', { exact: true }).isVisible(), 'Deleting the search says that the room stays');
  await closeSheet();
  await click('button', 'Gizlilik ve ayarlar');
  await click('button', 'Buluşma verilerimi sil');
  await click('button', 'Verileri sil');
  await page.getByText('Buluşma verileri temizlendi.').waitFor();
  check(room === null, 'Deleting everything closes the room as well');
  await closeSheet();
  await click('tab', 'Kişiler');
  await click('radio', 'Kişileri ekleme yolu: Ben gireyim');
  // In a room: a group that changed can always be searched for again, and everything is said once.
  await click('radio', 'Kişileri ekleme yolu: Oda kur');
  await field('Oda adı').fill('Cuma ekibi');
  await click('button', 'Oda kur');
  await page.getByText('Katılanlar (3/8), konum ekleyen: 3', { exact: true }).waitFor();
  const here = (count, revision) => { room = { ...room, revision, seats: room.seats.map((s, i) => ({ ...s, ready: i < count })) }; };
  await click('tab', 'Yer ve saat');
  await field('Şehir').fill('Ankara');
  await click('radio', 'Ne zaman?: Saat aralığı seç');
  await click('radio', 'Gün: Bugün');
  await click('tab', 'Kişiler');
  here(1, 2);
  await page.getByText('Katılanlar (3/8), konum ekleyen: 1', { exact: true }).waitFor();
  const tooFew = page.getByText('Arama için odada en az iki kişinin konum eklemesi gerekiyor.', { exact: true });
  check(await tooFew.count() === 1, 'A room with one place says what is missing');
  await click('button', 'Buluşma yeri bul');
  await page.getByRole('alert').filter({ hasText: 'Arama için odada' }).waitFor();
  check(await tooFew.count() === 1, 'The same sentence does not stand on the page and in the bar');
  here(3, 3);
  await page.getByText('Katılanlar (3/8), konum ekleyen: 3', { exact: true }).waitFor();
  await click('button', 'Buluşma yeri bul');
  await card(1).waitFor();
  const again = page.getByRole('button', { name: 'Güncel bilgilerle yeniden ara', exact: true }), searches = counts['/scenarios'];
  here(2, 4);
  await again.waitFor();
  capacity = false;
  await again.click();
  await page.getByRole('alert').filter({ hasText: 'Test kotası kapalı.' }).waitFor();
  await page.waitForTimeout(300);
  check(await again.isVisible() && await page.getByRole('button', { name: 'Sonuçları odada oylamaya aç', exact: true }).count() === 0 && counts['/scenarios'] === searches, 'A new search that could not start is still offered, and the old results are not put to the vote');
  capacity = true;
  for (let i = 0; i < 5; i++) { await page.clock.fastForward('01:35:00'); await page.waitForTimeout(150); }
  await again.click();
  await page.getByText(/^Bu saat aralığı bugün için geçti/).waitFor();
  check(await selected('Yer ve saat') && await card(1).count() === 0 && counts['/scenarios'] === searches, 'Hours that have passed lead to the hours');
  await click('radio', 'Gün: Yarın');
  await again.click();
  await card(1).waitFor();
  check(counts['/scenarios'] === searches + 1 && lastScenario.participant_locations.length === 2, 'With other hours the new group is searched for');
  await click('button', 'Buluşmayı sil');
  await click('button', 'Verileri sil');
  await page.getByText('Buluşma verileri temizlendi.').waitFor();
  await click('tab', 'Yer ve saat');
  await field('Şehir').fill('Ankara');
  await click('tab', 'Öncelikler');
  await page.waitForTimeout(500);
  room = null;
  await click('button', 'Buluşma yeri bul');
  await page.getByText(/^Açık bir oda yok/).waitFor();
  check(await page.getByText(/Odanın süresi doldu/).count() === 0, 'A room that has ended is told once');
  newReady = 0;
  await field('Oda adı').fill('Cuma ekibi');
  await click('button', 'Oda kur');
  await page.getByText('Katılanlar (3/8), konum ekleyen: 0', { exact: true }).waitFor();
  check(await page.getByText(/^Açık bir oda yok/).count() === 0, 'A new room takes the message that none is open');
  newReady = 3; room = { ...room, seats: room.seats.map(s => ({ ...s, ready: true })) };
  await page.clock.fastForward('00:08');
  await page.getByText('Katılanlar (3/8), konum ekleyen: 3', { exact: true }).waitFor();
  closeFails = 2;
  await click('button', 'Gizlilik ve ayarlar');
  await click('button', 'Buluşma verilerimi sil');
  await click('button', 'Verileri sil');
  await page.getByText('Test: oda kapatılamadı.', { exact: true }).first().waitFor();
  await closeSheet();
  check(await page.getByText('Test: oda kapatılamadı.', { exact: true }).count() === 1, 'A room that could not be closed is told once');
  closeFails = 1;
  await click('button', 'Gizlilik ve ayarlar');
  await click('button', 'Buluşma verilerimi sil');
  await click('button', 'Verileri sil');
  await page.getByText('Buluşma verileri temizlendi.').waitFor();
  await closeSheet();
  await page.clock.fastForward('00:20');
  await page.waitForTimeout(300);
  check(room === null && await page.getByText(/Odanın süresi doldu|kapatılamadı/).count() === 0, 'A room that closes at the second attempt has not run out of time');
  await click('tab', 'Kişiler');
  await field('Oda adı').fill('Cuma ekibi');
  await click('button', 'Oda kur');
  await page.getByText('Katılanlar (3/8), konum ekleyen: 3', { exact: true }).waitFor();
  groupDown = true;
  await click('button', 'Gizlilik ve ayarlar');
  await click('button', 'Buluşma verilerimi sil');
  await click('button', 'Verileri sil');
  await page.getByText(/^Sunucuya ulaşılamıyor/).first().waitFor();
  await closeSheet();
  groupDown = false;
  await page.clock.fastForward('00:20');
  await page.getByText('Oda kapatıldı.', { exact: true }).waitFor();
  check(await page.getByText(/Odanın süresi doldu/).count() === 0, 'A room whose closing was not answered is closed, not out of time');
  await click('button', 'Gizlilik ve ayarlar');
  await click('button', 'Buluşma verilerimi sil');
  await click('button', 'Verileri sil');
  await page.getByText('Buluşma verileri temizlendi.').waitFor();
  await closeSheet();
  await click('radio', 'Kişileri ekleme yolu: Ben gireyim');
  // What was found for a text goes with the text.
  await field('1. kişinin konumu').fill('Mogan Gölü');
  await page.getByRole('button', { name: 'Yer adıyla ara', exact: true }).first().click();
  const hit = page.getByRole('button', { name: 'Mogan Gölü, Gölbaşı/Ankara', exact: true });
  await hit.waitFor();
  await click('button', 'Gizlilik ve ayarlar');
  await click('button', 'Buluşma verilerimi sil');
  await click('button', 'Verileri sil');
  await page.getByText('Buluşma verileri temizlendi.').waitFor();
  await closeSheet();
  check(await hit.count() === 0 && await field('1. kişinin konumu').inputValue() === '', 'Deleting the data takes the places that were found with it');
  sessionFails = true;
  await page.clock.fastForward('02:05:00');
  await page.getByText(/Oturum süresi doldu/).waitFor();
  await click('tab', 'Öncelikler');
  await page.getByText(/Sunucuyla bağlantı yok/).waitFor();
  sessionFails = false;
  await click('button', 'Yeniden bağlan');
  await page.getByRole('button', { name: 'Buluşma yeri bul', exact: true }).waitFor();
  checks.push('Without a connection the search button explains itself and reconnects');

  capacity = false;
  await click('button', 'Gizlilik ve ayarlar');
  await click('button', 'Bağlantıyı yenile');
  await closeSheet();
  await page.getByRole('tab', { name: 'Öncelikler', exact: true }).click();
  await page.getByText('Test kotası kapalı.', { exact: true }).waitFor();
  check(await page.getByRole('button', { name: 'Buluşma yeri bul', exact: true }).isDisabled(), 'Quota disables new search');
  await page.context().setOffline(true);
  await page.getByText('İnternet bağlantısı yok. Yeni aramalar gönderilmiyor.').waitFor();
  check(await page.getByRole('button', { name: 'Bağlantıyı yenile', exact: true }).isDisabled(), 'Offline state blocks new calls');
  await page.context().setOffline(false);
  await page.getByRole('tab', { name: 'Yer ve saat', exact: true }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: 'Şehir', exact: true }).waitFor();
  checks.push('Keyboard can navigate tabs');
  await page.unroute('http://127.0.0.1:8013/**');
  await page.reload();
  return { mode: 'mocked UI only, no Google or Llama generation', passed: checks.length, checks, endpointCounts: counts };
}
