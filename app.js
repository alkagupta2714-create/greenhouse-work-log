(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const config = window.APP_CONFIG || {};
  const configured = Boolean(
    config.SUPABASE_URL &&
    config.SUPABASE_ANON_KEY &&
    !String(config.SUPABASE_URL).includes('YOUR_') &&
    !String(config.SUPABASE_ANON_KEY).includes('YOUR_')
  );

  let db = null;
  let currentUser = null;
  let entries = [];
  let realtimeChannel = null;
  let toastTimer = null;
  let modalReturnFocus = null;
  let passwordPromptShown = false;
  let viewMode = 'timeline';
  let calendarMonth = localToday().slice(0, 7);
  let selectedDay = '';
  let loading = false;
  let loadFailed = false;
  const PAGE_SIZE = 500;

  function setSyncStatus(label, offline = false) {
    $('syncLabel').textContent = label;
    $('syncStatus').classList.toggle('offline', offline);
  }

  function setMessage(id, message, success = false) {
    const el = $(id);
    el.textContent = message || '';
    el.classList.toggle('success', Boolean(success));
  }

  function showToast(message) {
    const el = $('toast');
    el.textContent = message;
    el.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('visible'), 2700);
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
  }

  function localToday() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function isoWeekFromDate(dateString) {
    if (!dateString) return null;
    const parts = dateString.split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
    const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    if (Number.isNaN(date.getTime())) return null;
    const day = date.getUTCDay() || 7;
    date.setUTCDate(date.getUTCDate() + 4 - day);
    const year = date.getUTCFullYear();
    const yearStart = new Date(Date.UTC(year, 0, 1));
    const week = Math.ceil((((date - yearStart) / 86400000) + 1) / 7);
    return { week, year };
  }

  function dateFromISO(value) {
    if (!value) return null;
    const [year, month, day] = value.slice(0, 10).split('-').map(Number);
    return new Date(year, month - 1, day, 12, 0, 0);
  }

  function formatDate(value, options = {}) {
    const date = dateFromISO(value);
    if (!date || Number.isNaN(date.getTime())) return value || '—';
    return new Intl.DateTimeFormat('en-GB', {
      day: '2-digit', month: 'short', year: options.year === false ? undefined : 'numeric'
    }).format(date);
  }

  function formatUpdated(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).format(date);
  }

  function getCurrentISOWeek() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return isoWeekFromDate(`${y}-${m}-${d}`);
  }

  function updateWeekPreview() {
    const iso = isoWeekFromDate($('entryDate').value);
    $('weekNumberPreview').textContent = iso ? `KW ${iso.week}` : 'KW —';
    $('weekYearPreview').textContent = iso ? `ISO year ${iso.year}` : 'ISO week';
  }

  function renderAuth() {
    const signedIn = Boolean(currentUser);
    $('loginView').hidden = signedIn || !configured;
    $('appView').hidden = !signedIn;
    $('signOutBtn').hidden = !signedIn;
    $('changePasswordBtn').hidden = !signedIn;
    $('configNotice').hidden = configured;
    if (signedIn) $('signedInAs').textContent = currentUser.email || 'Team member';
  }

  async function loadEntries(showSpinner = false) {
    if (!db || !currentUser) return;
    const userId = currentUser.id;
    loading = true;
    loadFailed = false;
    if (showSpinner) $('resultCount').textContent = 'Loading records…';
    $('loadError').hidden = true;
    $('emptyState').hidden = true;
    try {
      let all = [];
      let from = 0;
      while (true) {
        const to = from + PAGE_SIZE - 1;
        const { data, error } = await db.from('work_log_entries')
          .select('id, work_date, week_number, week_year, place, details, created_by, created_at, updated_at')
          .order('work_date', { ascending: false })
          .order('created_at', { ascending: false })
          .range(from, to);
        if (error) throw error;
        all = all.concat(data || []);
        if (!data || data.length < PAGE_SIZE || all.length >= 20000) break;
        from += PAGE_SIZE;
      }
      if (currentUser?.id !== userId) return;
      entries = all;
      loading = false;
      renderRecords();
      renderStats();
    } catch (error) {
      if (currentUser?.id !== userId) return;
      loading = false;
      loadFailed = true;
      console.error('Could not load work log:', error);
      $('loadError').hidden = false;
      $('loadError').textContent = `Could not load records. ${error.message || 'Check your internet connection and database permissions.'}`;
      setSyncStatus('Sync unavailable', true);
      $('resultCount').textContent = 'Records could not be loaded';
    }
  }

  function makeSearchHaystack(entry) {
    const iso = isoWeekFromDate(entry.work_date);
    const date = dateFromISO(entry.work_date);
    const dateLabels = [];
    if (date && !Number.isNaN(date.getTime())) {
      const day2 = String(date.getDate()).padStart(2, '0');
      const month2 = String(date.getMonth() + 1).padStart(2, '0');
      const day = String(date.getDate());
      const month = String(date.getMonth() + 1);
      const year = String(date.getFullYear());
      dateLabels.push(
        `${day2}.${month2}.${year}`, `${day}.${month}.${year}`,
        `${day2}.${month2}`, `${day}.${month}`,
        new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date),
        new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'numeric', year: 'numeric' }).format(date),
        new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(date),
        entry.work_date
      );
    }
    const week = iso ? `week ${iso.week} kw ${iso.week} w${iso.week} ${iso.week}/${iso.year}` : '';
    return [entry.place, entry.details, week, entry.week_number, entry.week_year, ...dateLabels].join(' ').toLowerCase();
  }

  function passesPeriod(entry, filter) {
    if (filter === 'all') return true;
    if (filter === 'custom') {
      const from = $('dateFrom').value, to = $('dateTo').value;
      return (!from || entry.work_date >= from) && (!to || entry.work_date <= to);
    }
    const date = dateFromISO(entry.work_date);
    if (!date) return false;
    const now = new Date();
    if (filter === 'year') return date.getFullYear() === now.getFullYear();
    if (filter === 'month') return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth();
    if (filter === 'week') {
      const a = isoWeekFromDate(entry.work_date);
      const b = getCurrentISOWeek();
      return Boolean(a && b && a.week === b.week && a.year === b.year);
    }
    return true;
  }

  function weekKey(date) {
    const w = isoWeekFromDate(date);
    return w ? `${w.year}-W${String(w.week).padStart(2, '0')}` : '';
  }

  function placeKey(place) { return String(place ?? '').trim().toLowerCase(); }

  function refreshOptions(select, options, allLabel) {
    const selected = select.value || 'all';
    const oldLabel = select.selectedOptions[0]?.textContent || selected;
    select.replaceChildren(new Option(allLabel, 'all'));
    for (const [value, label] of options) select.add(new Option(label, value));
    if (selected !== 'all' && !options.some(([value]) => value === selected)) {
      select.add(new Option(oldLabel, selected));
    }
    select.value = selected;
  }

  function updateFilterOptions() {
    const weeks = new Set(entries.map(entry => weekKey(entry.work_date)).filter(Boolean));
    const places = new Map();
    for (const e of entries) if (placeKey(e.place) && !places.has(placeKey(e.place))) places.set(placeKey(e.place), e.place.trim());
    refreshOptions($('weekFilter'), [...weeks].sort().reverse().map(key => {
      const [year, week] = key.split('-W'); return [key, `KW ${week} · ${year}`];
    }), 'All weeks');
    refreshOptions($('placeFilter'), [...places].sort((a,b) => a[1].localeCompare(b[1], undefined, {numeric:true})).map(([key,label]) => ['place:' + key,label]), 'All places');
  }

  function getFilteredEntries() {
    const raw = $('searchInput').value.trim().toLowerCase();
    const terms = raw.split(/\s+/).filter(Boolean);
    const period = $('periodFilter').value;
    const place = $('placeFilter').value;
    const week = $('weekFilter').value;
    const order = $('sortFilter').value === 'oldest' ? 1 : -1;
    return entries.filter(entry => {
      if (!passesPeriod(entry, period)) return false;
      if (week !== 'all' && weekKey(entry.work_date) !== week) return false;
      if (place !== 'all' && 'place:' + placeKey(entry.place) !== place) return false;
      return !terms.length || terms.every(term => makeSearchHaystack(entry).includes(term));
    }).sort((a,b) => order * String(a.work_date).localeCompare(String(b.work_date)) || order * String(a.created_at).localeCompare(String(b.created_at)));
  }

  function getVisibleEntries(filtered = getFilteredEntries()) {
    if (viewMode !== 'calendar') return filtered;
    return filtered.filter(e => e.work_date.slice(0,7) === calendarMonth && (!selectedDay || e.work_date === selectedDay));
  }

  function highlightDetails(details, search) {
    const original = String(details ?? '');
    const words = search.trim().split(/\s+/).filter(word => word.length > 1).slice(0, 8);
    if (!words.length) return escapeHtml(original);
    const pattern = new RegExp(`(${words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'ig');
    return original.split(pattern).map((part,i) => i % 2 ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part)).join('');
  }

  function formatMonth(key) {
    return new Intl.DateTimeFormat('en-GB', {month:'long',year:'numeric'}).format(dateFromISO(key + '-01'));
  }

  function syncFilterControls() {
    const extra = Number($('weekFilter').value !== 'all') + Number($('placeFilter').value !== 'all') + Number($('sortFilter').value !== 'newest');
    $('filterCount').hidden = extra === 0;
    $('filterCount').textContent = extra;
    $('rangeFilters').hidden = $('periodFilter').value !== 'custom';
    $('rangeMessage').hidden = !($('periodFilter').value === 'custom' && $('dateFrom').value && $('dateTo').value && $('dateFrom').value > $('dateTo').value);
    $('clearFiltersBtn').hidden = !(extra || $('periodFilter').value !== 'all' || $('searchInput').value.trim() || selectedDay);
    $('timelineBtn').setAttribute('aria-pressed', String(viewMode === 'timeline'));
    $('calendarBtn').setAttribute('aria-pressed', String(viewMode === 'calendar'));
    $('calendarPanel').hidden = viewMode !== 'calendar';
  }

  function resetFilters() {
    for (const id of ['searchInput','dateFrom','dateTo']) $(id).value = '';
    for (const id of ['periodFilter','weekFilter','placeFilter']) $(id).value = 'all';
    $('sortFilter').value = 'newest';
    selectedDay = '';
    renderRecords();
  }

  function filterChanged() {
    if (viewMode === 'calendar') {
      const matching = getFilteredEntries();
      if (matching.length && !matching.some(e => e.work_date.startsWith(calendarMonth))) {
        calendarMonth = matching[0].work_date.slice(0,7);
        selectedDay = '';
      } else if (selectedDay && !matching.some(e => e.work_date === selectedDay)) {
        selectedDay = '';
      }
    }
    renderRecords();
  }

  function setView(mode) {
    if (mode === viewMode) return;
    viewMode = mode;
    selectedDay = '';
    if (mode === 'calendar') {
      const matching = getFilteredEntries();
      const currentMonth = localToday().slice(0,7);
      calendarMonth = matching.some(e => e.work_date.startsWith(currentMonth)) ? currentMonth : (matching[0]?.work_date.slice(0,7) || currentMonth);
    }
    renderRecords();
  }

  function moveMonth(delta) {
    const [year,month] = calendarMonth.split('-').map(Number);
    const d = new Date(year, month - 1 + delta, 1, 12);
    calendarMonth = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`;
    selectedDay = '';
    renderRecords();
  }

  function renderCalendar(filtered) {
    if (viewMode !== 'calendar') return;
    const month = calendarMonth;
    const monthEntries = filtered.filter(e => e.work_date.startsWith(month));
    const days = new Map();
    for (const e of monthEntries) {
      if (!days.has(e.work_date)) days.set(e.work_date, []);
      days.get(e.work_date).push(e);
    }
    const [year, m] = month.split('-').map(Number);
    const offset = (new Date(year,m-1,1,12).getDay()+6)%7;
    const dayCount = new Date(year,m,0,12).getDate();
    const today = localToday();
    let html = '<div class="calendar-blank" aria-hidden="true"></div>'.repeat(offset);
    for (let d=1; d<=dayCount; d++) {
      const key = `${month}-${String(d).padStart(2,'0')}`;
      const list = days.get(key) || [];
      const count = list.length;
      const label = `${formatDate(key)}, ${count} ${count === 1 ? 'entry' : 'entries'}`;
      html += `<button type="button" class="calendar-day${count?' has-records':''}${key===today?' is-today':''}" data-day="${key}" aria-label="${escapeHtml(label)}" aria-pressed="${selectedDay===key}"><span class="calendar-number">${d}</span>${count?`<span class="calendar-count">${count} ${count===1?'entry':'entries'}</span><span class="calendar-preview">${escapeHtml(list[0].details)}</span>`:''}</button>`;
    }
    html += '<div class="calendar-blank" aria-hidden="true"></div>'.repeat((7-(offset+dayCount)%7)%7);
    $('calendarTitle').textContent = formatMonth(month);
    $('calendarGrid').innerHTML = html;
    $('calendarSelection').textContent = selectedDay ? `Showing ${formatDate(selectedDay)}` : `Showing all matching entries in ${formatMonth(month)}`;
    $('clearDayBtn').hidden = !selectedDay;
  }

  function recordCard(entry, query) {
    const author = entry.created_by === currentUser?.id ? 'Added by you' : 'Added by team';
    return `<article class="record-card" data-id="${escapeHtml(entry.id)}">
      <div class="record-details">${highlightDetails(entry.details, query)}</div>
      <div class="record-bottom">
        <div class="record-location"><strong>Place:</strong><span class="record-place">${escapeHtml(entry.place)}</span></div>
        <div class="record-meta"><span class="author-chip">${author} · ${escapeHtml(formatUpdated(entry.created_at))}</span>
        <button class="record-action edit-entry" type="button" aria-label="Edit entry"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 5 5 5M4 20l5-1 12-12-5-5L4 14z"/></svg> Edit</button>
        <button class="record-action delete-entry" type="button" aria-label="Delete entry"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m3 0-1 14H7L6 7m4 4v6m4-6v6"/></svg> Delete</button></div>
      </div>
    </article>`;
  }

  function renderRecords() {
    updateFilterOptions();
    syncFilterControls();
    const filtered = getFilteredEntries();
    const visible = getVisibleEntries(filtered);
    const list = $('recordsList');
    renderCalendar(filtered);
    $('resultCount').textContent = loading ? 'Loading records…' : loadFailed ? 'Records could not be loaded' : `${visible.length} ${visible.length === 1 ? 'entry' : 'entries'}${visible.length !== entries.length ? ` · ${entries.length} total` : ''}`;
    $('emptyState').hidden = visible.length > 0 || loading || loadFailed;
    list.hidden = visible.length === 0;
    if (visible.length === 0) {
      list.replaceChildren();
      const hasSearch = Boolean($('searchInput').value.trim() || $('periodFilter').value !== 'all' || $('weekFilter').value !== 'all' || $('placeFilter').value !== 'all');
      $('emptyTitle').textContent = hasSearch || viewMode === 'calendar' ? 'No matching entries' : 'No entries yet';
      $('emptyText').textContent = hasSearch ? 'Try another search or clear the filters.' : viewMode === 'calendar' ? 'No activities recorded in this period.' : 'Add your first greenhouse activity.';
      $('emptyAddBtn').hidden = hasSearch;
      return;
    }
    const query = $('searchInput').value;
    const groups = new Map();
    for (const entry of visible) {
      if (!groups.has(entry.work_date)) groups.set(entry.work_date, []);
      groups.get(entry.work_date).push(entry);
    }
    let month = '', html = '';
    for (const [date, records] of groups) {
      const nextMonth = date.slice(0,7);
      if (month !== nextMonth) {
        month = nextMonth;
        html += `<h2 class="month-heading">${escapeHtml(formatMonth(month))}</h2>`;
      }
      const week = isoWeekFromDate(date);
      const weekday = new Intl.DateTimeFormat('en-GB',{weekday:'long'}).format(dateFromISO(date));
      html += `<section class="day-group" aria-label="${escapeHtml(formatDate(date))}"><div class="day-heading"><h3>${escapeHtml(formatDate(date,{year:false}))}</h3><span class="day-weekday">${weekday}${date===localToday()?' · Today':''}</span><span class="week-badge">${week?`KW ${week.week} · ${week.year}`:''}</span></div><div class="day-entries">${records.map(e => recordCard(e,query)).join('')}</div></section>`;
    }
    list.innerHTML = html;
  }

  function renderStats() {
    const current = getCurrentISOWeek();
    const weekEntries = entries.filter((entry) => {
      const w = isoWeekFromDate(entry.work_date);
      return w && current && w.week === current.week && w.year === current.year;
    });
    const places = new Set(entries.map((entry) => entry.place.trim().toLowerCase()).filter(Boolean));
    $('statTotal').textContent = entries.length.toLocaleString('en-GB');
    $('statWeek').textContent = weekEntries.length.toLocaleString('en-GB');
    $('statPlaces').textContent = places.size.toLocaleString('en-GB');
    $('statWeekLabel').textContent = current ? `KW ${current.week} · ${current.year}` : 'Current calendar week';
  }

  function openEntryModal(entry = null) {
    modalReturnFocus = document.activeElement;
    $('entryForm').reset();
    $('entryId').value = entry?.id || '';
    $('entryDate').value = entry?.work_date || (viewMode === 'calendar' && selectedDay) || localToday();
    $('entryPlace').value = entry?.place || '';
    $('entryDetails').value = entry?.details || '';
    $('modalTitle').textContent = entry ? 'Edit entry' : 'Add an entry';
    $('saveEntryBtn').innerHTML = entry ? 'Save changes <span aria-hidden="true">→</span>' : 'Save entry <span aria-hidden="true">→</span>';
    setMessage('entryMessage', '');
    updateWeekPreview();
    $('entryModal').hidden = false;
    document.body.style.overflow = 'hidden';
    setTimeout(() => $('entryDate').focus(), 30);
  }

  function closeEntryModal() {
    $('entryModal').hidden = true;
    document.body.style.overflow = '';
    if (modalReturnFocus && typeof modalReturnFocus.focus === 'function') modalReturnFocus.focus();
  }

  async function saveEntry(event) {
    event.preventDefault();
    const id = $('entryId').value;
    const payload = {
      work_date: $('entryDate').value,
      place: $('entryPlace').value.trim(),
      details: $('entryDetails').value.trim()
    };
    if (!payload.work_date || !payload.place || !payload.details) {
      setMessage('entryMessage', 'Please complete the date, place and details.');
      return;
    }
    const button = $('saveEntryBtn');
    button.disabled = true;
    button.textContent = id ? 'Saving changes…' : 'Saving…';
    setMessage('entryMessage', '');
    try {
      let result;
      if (id) {
        result = await db.from('work_log_entries').update(payload).eq('id', id)
          .select('id, work_date, week_number, week_year, place, details, created_by, created_at, updated_at').single();
      } else {
        result = await db.from('work_log_entries').insert({ ...payload, created_by: currentUser.id })
          .select('id, work_date, week_number, week_year, place, details, created_by, created_at, updated_at').single();
      }
      if (result.error) throw result.error;
      upsertEntry(result.data);
      if (!id && viewMode === 'calendar') { calendarMonth = payload.work_date.slice(0,7); if (selectedDay) selectedDay = payload.work_date; }
      if (!id && !getVisibleEntries().some(e => e.id === result.data.id)) resetFilters();
      renderRecords();
      renderStats();
      closeEntryModal();
      showToast(id ? 'Entry updated for the team.' : 'Entry saved and shared with the team.');
    } catch (error) {
      console.error('Could not save entry:', error);
      setMessage('entryMessage', error.message || 'Could not save this entry. Please try again.');
    } finally {
      button.disabled = false;
      button.innerHTML = id ? 'Save changes <span aria-hidden="true">→</span>' : 'Save entry <span aria-hidden="true">→</span>';
    }
  }

  function upsertEntry(entry) {
    const index = entries.findIndex((item) => item.id === entry.id);
    if (index >= 0) entries[index] = entry;
    else entries.unshift(entry);
    entries.sort((a, b) => String(b.work_date).localeCompare(String(a.work_date)) || String(b.created_at).localeCompare(String(a.created_at)));
  }

  async function deleteEntry(id) {
    const entry = entries.find((item) => item.id === id);
    if (!entry || !window.confirm(`Delete this shared entry from ${formatDate(entry.work_date)} at ${entry.place}? This cannot be undone.`)) return;
    try {
      const { data, error } = await db.from('work_log_entries').delete().eq('id', id).select('id');
      if (error) throw error;
      if (!data?.length) throw new Error('No entry was deleted. Refresh the log and check your permissions.');
      entries = entries.filter((item) => item.id !== id);
      renderRecords();
      renderStats();
      showToast('Entry deleted from the shared log.');
    } catch (error) {
      showToast(error.message || 'Could not delete the entry.');
    }
  }

  function exportCSV() {
    const visible = getVisibleEntries();
    if (!visible.length) {
      showToast('There are no records to export.');
      return;
    }
    const headers = ['Date', 'ISO week', 'ISO week year', 'Place', 'What happened', 'Created at'];
    const rows = visible.map((entry) => [
      entry.work_date,
      entry.week_number,
      entry.week_year,
      entry.place,
      entry.details,
      entry.created_at
    ]);
    const csv = [headers, ...rows].map((row) => row.map((value) => {
      const raw = String(value ?? '');
      const text = /^[\s]*[=+@-]/.test(raw) || /^[\t\r\n]/.test(raw) ? "'" + raw : raw;
      return `"${text.replace(/"/g, '""')}"`;
    }).join(';')).join('\r\n');
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `greenhouse-work-log-${localToday()}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  function openPasswordModal() {
    $('passwordForm').reset();
    setMessage('passwordMessage', '');
    $('passwordModal').hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function closePasswordModal() {
    $('passwordModal').hidden = true;
    document.body.style.overflow = '';
  }

  function handleRealtime() {
    if (realtimeChannel) db.removeChannel(realtimeChannel);
    realtimeChannel = db.channel('greenhouse-work-log-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'work_log_entries' }, (payload) => {
        if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
          upsertEntry(payload.new);
        } else if (payload.eventType === 'DELETE') {
          const id = payload.old?.id;
          if (id) entries = entries.filter((entry) => entry.id !== id);
        }
        renderRecords();
        renderStats();
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') setSyncStatus('Live sync on');
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') setSyncStatus('Sync reconnecting', true);
      });
  }

  async function signIn(event) {
    event.preventDefault();
    setMessage('loginMessage', '');
    const button = $('loginForm').querySelector('button[type="submit"]');
    button.disabled = true;
    button.textContent = 'Signing in…';
    try {
      const { error } = await db.auth.signInWithPassword({
        email: $('loginEmail').value.trim(),
        password: $('loginPassword').value
      });
      if (error) throw error;
    } catch (error) {
      setMessage('loginMessage', error.message || 'Sign-in failed. Check your email and password.');
    } finally {
      button.disabled = false;
      button.innerHTML = 'Sign in <span aria-hidden="true">→</span>';
    }
  }

  async function requestPasswordReset() {
    const email = $('loginEmail').value.trim();
    if (!email) {
      setMessage('loginMessage', 'Enter your email address first, then select Forgot password.');
      $('loginEmail').focus();
      return;
    }
    setMessage('loginMessage', '');
    try {
      const { error } = await db.auth.resetPasswordForEmail(email, { redirectTo: window.location.href.split('#')[0] });
      if (error) throw error;
      setMessage('loginMessage', 'Password reset link sent. Check your email.', true);
    } catch (error) {
      setMessage('loginMessage', error.message || 'Could not send a reset email.');
    }
  }

  async function updatePassword(event) {
    event.preventDefault();
    const password = $('newPassword').value;
    const confirm = $('confirmPassword').value;
    if (password.length < 8) {
      setMessage('passwordMessage', 'Use at least 8 characters.');
      return;
    }
    if (password !== confirm) {
      setMessage('passwordMessage', 'The passwords do not match.');
      return;
    }
    try {
      const { error } = await db.auth.updateUser({ password });
      if (error) throw error;
      closePasswordModal();
      history.replaceState({}, document.title, window.location.pathname + window.location.search);
      showToast('Password updated.');
    } catch (error) {
      setMessage('passwordMessage', error.message || 'Could not update password.');
    }
  }

  async function signOut() {
    const { error } = await db.auth.signOut();
    if (error) showToast(error.message || 'Could not sign out.');
  }

  function wireEvents() {
    $('loginForm').addEventListener('submit', signIn);
    $('forgotPasswordBtn').addEventListener('click', requestPasswordReset);
    $('signOutBtn').addEventListener('click', signOut);
    $('changePasswordBtn').addEventListener('click', openPasswordModal);
    $('addEntryBtn').addEventListener('click', () => openEntryModal());
    $('emptyAddBtn').addEventListener('click', () => openEntryModal());
    $('closeModalBtn').addEventListener('click', closeEntryModal);
    $('cancelModalBtn').addEventListener('click', closeEntryModal);
    $('entryModal').addEventListener('click', (event) => { if (event.target === $('entryModal')) closeEntryModal(); });
    $('entryForm').addEventListener('submit', saveEntry);
    $('entryDate').addEventListener('change', updateWeekPreview);
    $('searchInput').addEventListener('input', filterChanged);
    $('periodFilter').addEventListener('change', filterChanged);
    for (const id of ['dateFrom','dateTo','weekFilter','placeFilter','sortFilter']) $(id).addEventListener('change', filterChanged);
    $('moreFiltersBtn').addEventListener('click', () => {
      const opening = $('advancedFilters').hidden;
      $('advancedFilters').hidden = !opening;
      $('moreFiltersBtn').setAttribute('aria-expanded', String(opening));
    });
    $('clearFiltersBtn').addEventListener('click', resetFilters);
    $('timelineBtn').addEventListener('click', () => setView('timeline'));
    $('calendarBtn').addEventListener('click', () => setView('calendar'));
    $('prevMonthBtn').addEventListener('click', () => moveMonth(-1));
    $('nextMonthBtn').addEventListener('click', () => moveMonth(1));
    $('todayMonthBtn').addEventListener('click', () => { calendarMonth = localToday().slice(0,7); selectedDay = ''; renderRecords(); });
    $('clearDayBtn').addEventListener('click', () => { selectedDay = ''; renderRecords(); });
    $('calendarGrid').addEventListener('click', event => {
      const day = event.target.closest('[data-day]');
      if (!day) return;
      const key = day.dataset.day;
      selectedDay = selectedDay === key ? '' : key;
      renderRecords();
      $('calendarGrid').querySelector(`[data-day="${key}"]`)?.focus();
    });
    $('exportBtn').addEventListener('click', exportCSV);
    $('recordsList').addEventListener('click', (event) => {
      const card = event.target.closest('.record-card');
      if (!card) return;
      if (event.target.closest('.edit-entry')) {
        const record = entries.find((entry) => entry.id === card.dataset.id);
        if (record) openEntryModal(record);
      } else if (event.target.closest('.delete-entry')) {
        deleteEntry(card.dataset.id);
      }
    });
    $('closePasswordModalBtn').addEventListener('click', closePasswordModal);
    $('cancelPasswordBtn').addEventListener('click', closePasswordModal);
    $('passwordModal').addEventListener('click', (event) => { if (event.target === $('passwordModal')) closePasswordModal(); });
    $('passwordForm').addEventListener('submit', updatePassword);
    document.addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && currentUser) {
        event.preventDefault();
        $('searchInput').focus();
      }
      if (event.key === 'Escape') {
        if (!$('entryModal').hidden) closeEntryModal();
        if (!$('passwordModal').hidden) closePasswordModal();
      }
    });
  }

  function checkInviteOrRecoveryLink() {
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const query = new URLSearchParams(window.location.search);
    const type = hash.get('type') || query.get('type');
    if (!passwordPromptShown && (type === 'invite' || type === 'recovery')) {
      // A Supabase invite/recovery link establishes a session; then the user can set a password.
      passwordPromptShown = true;
      setTimeout(() => {
        if (currentUser) openPasswordModal();
      }, 500);
    }
  }

  async function init() {
    wireEvents();
    const today = localToday();
    const week = isoWeekFromDate(today);
    $('journalToday').textContent = `${new Intl.DateTimeFormat('en-GB', {weekday:'long', day:'numeric', month:'long', year:'numeric'}).format(dateFromISO(today))} · KW ${week.week}`;
    if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch((error) => console.warn('PWA service worker registration failed:', error));
    }

    if (!configured) {
      renderAuth();
      setSyncStatus('Database setup needed', true);
      return;
    }
    if (!window.supabase?.createClient) {
      $('configNotice').hidden = false;
      $('configNotice').querySelector('p').textContent = 'The database library could not load. Check your internet connection and reload the page.';
      setSyncStatus('Connection unavailable', true);
      return;
    }

    db = window.supabase.createClient(config.SUPABASE_URL, config.SUPABASE_ANON_KEY, {
      auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: true }
    });

    db.auth.onAuthStateChange((event, session) => {
      const previousUserId = currentUser?.id || null;
      currentUser = session?.user || null;
      const nextUserId = currentUser?.id || null;
      renderAuth();
      if (event === 'PASSWORD_RECOVERY' && currentUser) {
        setTimeout(() => { if (currentUser) openPasswordModal(); }, 250);
      }

      // Do not call database queries while Supabase is still processing its auth lock.
      // Also avoid reloading the full log on every token refresh.
      if (nextUserId && nextUserId !== previousUserId) {
        entries = [];
        loading = true;
        loadFailed = false;
        resetFilters();
        renderStats();
        setSyncStatus('Connecting to shared log');
        setTimeout(() => {
          if (currentUser?.id !== nextUserId) return;
          loadEntries(true);
          handleRealtime();
          checkInviteOrRecoveryLink();
        }, 0);
      } else if (!nextUserId && previousUserId) {
        passwordPromptShown = false;
        entries = [];
        loading = false;
        loadFailed = false;
        viewMode = 'timeline';
        resetFilters();
        if (realtimeChannel) db.removeChannel(realtimeChannel);
        realtimeChannel = null;
        renderRecords();
        renderStats();
        setSyncStatus('Private team log');
      }
    });
  }

  init();
})();
