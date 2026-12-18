/* Daily Check-In: compact comparisons of recorded exercise sessions. */
(function (global) {
  'use strict';

  const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[character]));
  const text = value => typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  const normalize = value => text(value).normalize('NFKC').replace(/\s+/g, ' ').toLowerCase();
  const number = value => {
    if ((typeof value !== 'number' && typeof value !== 'string') || text(value) === '') return null;
    const result = Number(value);
    return Number.isFinite(result) && result >= 0 ? result : null;
  };
  const format = value => value == null ? '—' : Number(value).toLocaleString('en-US', { maximumFractionDigits: 2 });

  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value + 'T12:00:00Z');
    return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
  }

  function today() {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date());
    const part = type => parts.find(item => item.type === type).value;
    return part('year') + '-' + part('month') + '-' + part('day');
  }

  function equipmentIdentity(row) {
    if (text(row.machineId)) return { key: 'machine:' + normalize(row.machineId), label: text(row.equipment) || 'Recorded machine' };
    if (text(row.equipmentId)) return { key: 'equipment:' + normalize(row.equipmentId), label: text(row.equipment) || 'Recorded equipment' };
    if (row.equipment && typeof row.equipment === 'object') {
      if (text(row.equipment.id)) return { key: 'equipment:' + normalize(row.equipment.id), label: text(row.equipment.name) || 'Recorded equipment' };
      if (text(row.equipment.name)) return { key: 'name:' + normalize(row.equipment.name), label: text(row.equipment.name) };
      return { key: 'unspecified-object', label: '' };
    }
    return text(row.equipment) ? { key: 'name:' + normalize(row.equipment), label: text(row.equipment) } : { key: 'unspecified', label: '' };
  }

  function loadIdentity(row) {
    let rawUnit = normalize(row.weightUnit || row.unit || 'lb');
    const unit = ['lb', 'lbs', 'pound', 'pounds'].includes(rawUnit) ? 'lb' : ['kg', 'kgs', 'kilogram', 'kilograms'].includes(rawUnit) ? 'kg' : rawUnit;
    const rawMultiplier = row.multiplier == null || row.multiplier === '' ? 1 : number(row.multiplier);
    const multiplier = rawMultiplier != null && rawMultiplier > 0 ? rawMultiplier : null;
    const declared = normalize(row.loadConvention || row.weightMode);
    const mode = declared || (multiplier === 2 ? 'each side' : multiplier === 1 ? 'total' : multiplier == null ? 'unspecified' : 'multiplier ' + multiplier);
    return { unit, multiplier, mode, key: JSON.stringify([unit, multiplier, mode]) };
  }

  function identity(row, index = 0) {
    const name = text(row.name), exerciseId = normalize(row.exerciseId), equipment = equipmentIdentity(row), load = loadIdentity(row);
    const comparable = Boolean(exerciseId || name);
    const exercise = exerciseId ? 'id:' + exerciseId : name ? 'name:' + normalize(name) : 'unnamed:' + index;
    return { key: JSON.stringify([exercise, equipment.key, load.key]), name: name || 'Unnamed exercise', equipment, load, comparable };
  }

  function groupSets(data) {
    const groups = new Map();
    const rows = Array.isArray(data?.strength) ? data.strength : [];
    rows.forEach((row, index) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) return;
      const info = identity(row, index);
      if (!groups.has(info.key)) groups.set(info.key, { ...info, sets: [] });
      groups.get(info.key).sets.push({ sets: number(row.sets), reps: number(row.reps), weight: number(row.weight) });
    });
    return [...groups.values()];
  }

  function completedSets(group) {
    return group.sets.filter(set => set.sets > 0 && set.reps > 0);
  }

  function historyRecords(records, selectedDate, currentDate) {
    if (!validDate(selectedDate) || !validDate(currentDate)) return [];
    const byDate = new Map();
    for (const record of Array.isArray(records) ? records : []) {
      if (!validDate(record?.entry_date) || record.entry_date >= selectedDate || record.entry_date > currentDate) continue;
      const prior = byDate.get(record.entry_date);
      if (!prior || (Number.isFinite(Date.parse(record.updated_at)) && Date.parse(record.updated_at) > (Date.parse(prior.updated_at) || 0))) {
        byDate.set(record.entry_date, record);
      }
    }
    return [...byDate.values()].sort((a, b) => b.entry_date.localeCompare(a.entry_date));
  }

  function snapshot(data, records, date, options = {}) {
    const currentDate = options.today || today();
    const history = historyRecords(records, date, currentDate).map(record => ({ date: record.entry_date, groups: groupSets(record.data) }));
    return groupSets(data).map(group => {
      const sessions = group.comparable ? history.flatMap(record => {
        const match = record.groups.find(item => item.key === group.key);
        return match && completedSets(match).length ? [{ date: record.date, sets: match.sets }] : [];
      }) : [];
      const candidates = [...sessions];
      if (validDate(date) && date <= currentDate) candidates.push({ date, sets: group.sets });
      const recordedLoads = candidates.flatMap(session => session.sets
        .filter(set => set.sets > 0 && set.reps > 0 && set.weight != null)
        .map(set => ({ ...set, date: session.date })));
      recordedLoads.sort((a, b) => b.weight - a.weight || b.reps - a.reps || b.date.localeCompare(a.date));
      return { ...group, previous: sessions[0] || null, previousSessions: sessions.length, highestRecorded: recordedLoads[0] || null };
    });
  }

  function loadText(weight, load) {
    if (weight == null) return 'load not logged';
    const amount = format(weight) + ' ' + load.unit;
    if (weight === 0) return amount + ' external load';
    return amount + (load.mode === 'total' ? ' total' : load.mode === 'each side' ? ' each side' : ' · ' + load.mode);
  }

  function setsText(sets, load) {
    return sets.map(set => format(set.sets) + ' × ' + format(set.reps) + ' at ' + loadText(set.weight, load)).join(' · ');
  }

  function render(data, records, date, options = {}) {
    const groups = snapshot(data, records, date, options);
    if (!groups.length) return '<p class="muted compact">No strength exercises logged.</p>';
    return groups.map(group => {
      const previous = group.previous
        ? '<p class="compact muted" data-training-previous>Previous · ' + escape(group.previous.date) + ': ' + escape(setsText(group.previous.sets, group.load)) + '</p>'
        : '<p class="compact muted" data-training-baseline>' + (group.comparable ? 'First matching session · baseline.' : 'Add an exercise name to compare sessions.') + '</p>';
      const highest = group.highestRecorded;
      const recorded = highest
        ? '<p class="compact">Highest recorded load: ' + escape(loadText(highest.weight, group.load)) + ' × ' + escape(format(highest.reps)) + ' reps · ' + escape(highest.date) + '</p>'
        : '<p class="compact muted">No completed set with a recorded load yet.</p>';
      const equipment = group.equipment.label
        ? 'Equipment: ' + group.equipment.label + '. '
        : 'Equipment was not specified; matching uses the recorded exercise name or ID. ';
      return '<div class="line" data-training-exercise="' + escape(group.key) + '"><b>' + escape(group.name) + '</b>'
        + '<p class="compact" data-training-current>This session · ' + escape(setsText(group.sets, group.load)) + '</p>' + previous
        + '<details class="dashdetail" data-training-history="' + escape(group.key) + '"><summary>History &amp; recorded load</summary>' + recorded
        + '<p class="compact muted">' + escape(equipment) + 'Loads use the same recorded convention and unit. Different machines or set/repetition choices can change what these numbers mean.</p></details></div>';
    }).join('');
  }

  global.DailyTraining = Object.freeze({ render, snapshot, groupSets, identity, setsText, validDate });
})(globalThis);
