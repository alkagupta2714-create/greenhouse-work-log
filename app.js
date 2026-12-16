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
    if (showSpinner) $('resultCount').textContent = 'Loading records…';
    $('loadError').hidden = true;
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
      entries = all;
      renderRecords();
      renderStats();
    } catch (error) {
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

  function getVisibleEntries() {
    const raw = $('searchInput').value.trim().toLowerCase();
    const terms = raw.split(/\s+/).filter(Boolean);
    const period = $('periodFilter').value;
    return entries.filter((entry) => {
      if (!passesPeriod(entry, period)) return false;
      if (!terms.length) return true;
      const haystack = makeSearchHaystack(entry);
      return terms.every((term) => haystack.includes(term));
    });
  }

  function highlightDetails(details, search) {
    const safe = escapeHtml(details);
    const words = search.trim().split(/\s+/).filter((word) => word.length > 1).slice(0, 5);
    if (!words.length) return safe;
    const pattern = new RegExp(`(${words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'ig');
    return safe.replace(pattern, '<mark>$1</mark>');
  }

  function renderRecords() {
    const visible = getVisibleEntries();
    const list = $('recordsList');
    $('resultCount').textContent = `${visible.length} ${visible.length === 1 ? 'entry' : 'entries'}${visible.length !== entries.length ? ` · ${entries.length} total` : ''}`;
    $('emptyState').hidden = visible.length > 0;
    list.hidden = visible.length === 0;
    if (visible.length === 0) {
      const hasSearch = $('searchInput').value.trim() || $('periodFilter').value !== 'all';
      $('emptyTitle').textContent = hasSearch ? 'No matching records' : 'No entries yet';
      $('emptyText').textContent = hasSearch ? 'Try another word, number, date or period.' : 'Add the first greenhouse activity to start your shared record.';
      $('emptyAddBtn').hidden = hasSearch;
      return;
    }

    const query = $('searchInput').value;
    list.innerHTML = visible.map((entry) => {
      const iso = isoWeekFromDate(entry.work_date);
      const author = entry.created_by === currentUser?.id ? 'Added by you' : 'Added by team';
      return `<article class="record-card" data-id="${escapeHtml(entry.id)}">
        <div class="record-date">${escapeHtml(formatDate(entry.work_date))}<small>${escapeHtml(formatUpdated(entry.created_at))}</small></div>
        <div><span class="week-badge">${iso ? `KW ${iso.week} · ${iso.year}` : `KW ${escapeHtml(entry.week_number)}`}</span></div>
        <div class="record-place">${escapeHtml(entry.place)}</div>
        <div class="record-details">${highlightDetails(entry.details, query)}</div>
        <div class="record-meta"><span class="author-chip">${author}</span><button class="icon-button edit-entry" type="button" title="Edit entry" aria-label="Edit entry">✎</button><button class="icon-button delete delete-entry" type="button" title="Delete entry" aria-label="Delete entry">×</button></div>
      </article>`;
    }).join('');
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
    $('entryDate').value = entry?.work_date || localToday();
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
      const { error } = await db.from('work_log_entries').delete().eq('id', id);
      if (error) throw error;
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
      const text = String(value ?? '');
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
    $('searchInput').addEventListener('input', renderRecords);
    $('periodFilter').addEventListener('change', renderRecords);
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
    if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch((error) => console.warn('PWA service worker registration failed:', error));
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
