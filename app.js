const STORAGE_KEY = "family_practice_v1";

const DEFAULT_STATE = {
  schemaVersion: 1,
  settings: {
    lastProfileId: "prof_me",
    weekStartsOn: 0,
    metronomeSound: "woodblock",
    metronomeVolume: 0.4,
    theme: "light",
  },
  profiles: [
    { id: "prof_me", name: "Me", weeklyGoal: 5, color: "#2f6f62" },
    { id: "prof_kid1", name: "Kid 1", weeklyGoal: 4, color: "#c86d3b" },
    { id: "prof_kid2", name: "Kid 2", weeklyGoal: 4, color: "#46699f" },
  ],
  exercises: [
    {
      id: "ex_1",
      name: "CAGED Chord Switches",
      instrument: "guitar",
      defaultDurationSec: 180,
      goalBpm: 80,
      timeSignature: "4/4",
      notes: "Clean chord changes. Switch on beat 1.",
    },
    {
      id: "ex_2",
      name: "Alternate Picking Warmup",
      instrument: "guitar",
      defaultDurationSec: 180,
      goalBpm: 96,
      timeSignature: "4/4",
      notes: "Stay relaxed near the bridge.",
    },
    {
      id: "ex_3",
      name: "Circle of 5ths Inversions",
      instrument: "piano",
      defaultDurationSec: 300,
      goalBpm: 72,
      timeSignature: "4/4",
      notes: "LH root-fifth, RH closest inversion.",
    },
  ],
  progress: {
    prof_me: { ex_1: { currentBpm: 64 }, ex_3: { currentBpm: 56 } },
    prof_kid1: { ex_1: { currentBpm: 48 } },
  },
  routines: [
    {
      id: "rt_1",
      name: "Guitar 6-Min Warmup",
      instrument: "guitar",
      items: [
        { exerciseId: "ex_1", durationSec: 180 },
        { exerciseId: "ex_2", durationSec: 180 },
      ],
    },
    {
      id: "rt_2",
      name: "Piano Chords Focus",
      instrument: "piano",
      items: [{ exerciseId: "ex_3", durationSec: 300 }],
    },
  ],
  logs: [],
};

let state = loadState();
let activeView = "practice";
let routineFilter = "all";
let routineCollection = "active";
let exerciseCollection = "active";
let exerciseFilter = "all";
let exerciseSort = "newest";
let logMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
let selectedLogDate = localISO();
let logProfileFilter = "all";
let logInstrumentFilter = "all";
let session = null;
let timerInterval = null;
let wakeLock = null;
let audioCtx = null;
let metroRunning = false;
let nextNoteTime = 0;
let currentBeat = 0;
let metroSchedulerId = null;
let tapTimes = [];

function loadState() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return structuredClone(DEFAULT_STATE);
    const parsed = JSON.parse(saved);
    return { ...structuredClone(DEFAULT_STATE), ...parsed };
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function applyTheme() {
  const isDark = state.settings.theme === "dark";
  document.documentElement.dataset.theme = isDark ? "dark" : "light";
  document.querySelector('meta[name="theme-color"]').content = isDark
    ? "#151a17"
    : "#f6f3ec";
}

function uid(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function createdAtValue(item) {
  const timestamp = Date.parse(item.createdAt || "");
  return Number.isNaN(timestamp) ? null : timestamp;
}

function compareNewest(a, b) {
  const aTimestamp = createdAtValue(a.item);
  const bTimestamp = createdAtValue(b.item);
  if (aTimestamp !== null && bTimestamp !== null && aTimestamp !== bTimestamp)
    return bTimestamp - aTimestamp;
  if (aTimestamp !== null && bTimestamp === null) return -1;
  if (aTimestamp === null && bTimestamp !== null) return 1;
  return b.index - a.index;
}

function newestFirst(items) {
  return items
    .map((item, index) => ({ item, index }))
    .sort(compareNewest)
    .map(({ item }) => item);
}

function localISO(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getWeekDates() {
  const now = new Date();
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(now.getDate() - now.getDay());
  return Array.from({ length: 7 }, (_, i) => {
    const day = new Date(start);
    day.setDate(start.getDate() + i);
    return localISO(day);
  });
}

function sessionsThisWeek(profileId) {
  const week = new Set(getWeekDates());
  return state.logs.filter(
    (log) => log.profileId === profileId && week.has(log.date),
  );
}

function activeProfile() {
  return (
    state.profiles.find(
      (profile) => profile.id === state.settings.lastProfileId,
    ) || state.profiles[0]
  );
}

function getBpm(profileId, exercise) {
  return (
    state.progress[profileId]?.[exercise.id]?.currentBpm ??
    exercise.goalBpm ??
    70
  );
}

function getGoalBpm(profileId, exercise) {
  return (
    state.progress[profileId]?.[exercise.id]?.goalBpm ?? exercise.goalBpm ?? 70
  );
}

function setBpm(profileId, exerciseId, bpm) {
  const clamped = Math.max(5, Math.min(300, bpm));
  state.progress[profileId] ??= {};
  state.progress[profileId][exerciseId] = {
    ...state.progress[profileId][exerciseId],
    currentBpm: clamped,
    lastPracticed: localISO(),
  };
  saveState();
}

function setGoalBpm(profileId, exerciseId, bpm) {
  const clamped = Math.max(5, Math.min(300, bpm));
  state.progress[profileId] ??= {};
  state.progress[profileId][exerciseId] = {
    ...state.progress[profileId][exerciseId],
    goalBpm: clamped,
  };
}

function getMeter(exercise) {
  const match = /^(\d{1,2})\/(2|4|8|16)$/.exec(exercise.timeSignature || "4/4");
  return match
    ? { beatsPerBar: Number(match[1]), beatUnit: Number(match[2]) }
    : { beatsPerBar: 4, beatUnit: 4 };
}

function formatTime(seconds) {
  const safe = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(safe / 60)).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}`;
}

function formatDuration(seconds) {
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return remainingSeconds
    ? `${minutes} min ${remainingSeconds} sec`
    : `${minutes} min`;
}

function routineDurationSec(routine) {
  return routine.items.reduce((sum, item) => sum + item.durationSec, 0);
}

function ensureAudio() {
  if (!audioCtx) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AudioContextClass();
  }
  if (audioCtx.state === "suspended") audioCtx.resume();
}

function playChime() {
  ensureAudio();
  const now = audioCtx.currentTime;
  [523.25, 783.99].forEach((frequency, index) => {
    const oscillator = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    const start = now + index * 0.16;
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(frequency, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(0.18, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.55);
    oscillator.connect(gain);
    gain.connect(audioCtx.destination);
    oscillator.start(start);
    oscillator.stop(start + 0.6);
  });
}

function scheduleClick(time, downbeat) {
  const style =
    document.getElementById("metro-style")?.value ||
    state.settings.metronomeSound;
  const delay = Math.max(0, (time - audioCtx.currentTime) * 1000);
  setTimeout(() => {
    document.getElementById("timer-ring")?.classList.add("pulse");
    setTimeout(
      () => document.getElementById("timer-ring")?.classList.remove("pulse"),
      90,
    );
  }, delay);
  if (style === "visual") return;

  const oscillator = audioCtx.createOscillator();
  const gain = audioCtx.createGain();
  oscillator.type = style === "woodblock" ? "triangle" : "sine";
  const frequency =
    style === "woodblock" ? (downbeat ? 900 : 660) : downbeat ? 740 : 540;
  oscillator.frequency.setValueAtTime(frequency, time);
  oscillator.frequency.exponentialRampToValueAtTime(
    frequency * 0.65,
    time + 0.035,
  );
  const peak = downbeat
    ? state.settings.metronomeVolume
    : state.settings.metronomeVolume * 0.55;
  gain.gain.setValueAtTime(0.0001, time);
  gain.gain.linearRampToValueAtTime(peak, time + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.045);
  oscillator.connect(gain);
  gain.connect(audioCtx.destination);
  oscillator.start(time);
  oscillator.stop(time + 0.05);
}

function metroLoop() {
  if (!metroRunning || !session) return;
  const secondsPerBeat = (60 / session.bpm) * (4 / session.beatUnit);
  while (nextNoteTime < audioCtx.currentTime + 0.1) {
    scheduleClick(nextNoteTime, currentBeat % session.beatsPerBar === 0);
    nextNoteTime += secondsPerBeat;
    currentBeat += 1;
  }
}

function startMetronome() {
  ensureAudio();
  metroRunning = true;
  currentBeat = 0;
  nextNoteTime = audioCtx.currentTime + 0.05;
  metroSchedulerId = setInterval(metroLoop, 25);
  document.getElementById("btn-metro-toggle").textContent = "Metronome: On";
}

function stopMetronome() {
  metroRunning = false;
  clearInterval(metroSchedulerId);
  const button = document.getElementById("btn-metro-toggle");
  if (button) button.textContent = "Metronome: Off";
}

async function requestWakeLock() {
  try {
    if ("wakeLock" in navigator)
      wakeLock = await navigator.wakeLock.request("screen");
  } catch {
    wakeLock = null;
  }
}

function releaseWakeLock() {
  wakeLock?.release?.();
  wakeLock = null;
}

function renderPractice() {
  const profile = activeProfile();
  const logCount = sessionsThisWeek(profile.id).length;
  const dots = Array.from(
    { length: profile.weeklyGoal },
    (_, i) => `<span class="dot ${i < logCount ? "filled" : ""}"></span>`,
  ).join("");
  const family = state.profiles
    .filter((item) => item.id !== profile.id)
    .map(
      (item) =>
        `${item.name} (${sessionsThisWeek(item.id).length}/${item.weeklyGoal})`,
    )
    .join(" · ");
  const routines = newestFirst(state.routines).filter(
    (routine) =>
      routine.archived !== true &&
      (routineFilter === "all" || routine.instrument === routineFilter),
  );

  document.getElementById("view-practice").innerHTML = `
    <div class="card">
      <div class="row">
        <div><strong>${profile.name} — Practices this week</strong><div class="muted">Each completed timed session or manual log counts once toward this weekly goal. ${family || ""}</div></div>
        <div class="dots">${dots}<span>${logCount}/${profile.weeklyGoal} practices</span></div>
      </div>
    </div>
    <p class="muted help-copy">A weekly goal is the number of practice sessions you want to complete. “Log practice” records practice done away from the timer.</p>
    <div class="pills filter-pills" role="group" aria-label="Filter practice routines by instrument">
      ${["all", "guitar", "piano", "both"]
        .map(
          (filter) => `
        <button class="pill ${routineFilter === filter ? "active" : ""}" data-filter="${filter}" type="button">${filter[0].toUpperCase() + filter.slice(1)}</button>
      `,
        )
        .join("")}
    </div>
    ${
      routines.length
        ? routines
            .map((routine) => {
              return `<div class="card row routine-card">
        <div><strong>${routine.name}</strong><div class="muted">${routine.instrument} · ${routine.items.length} exercises · Total ${formatDuration(routineDurationSec(routine))}</div></div>
        <button class="btn btn-primary" data-start-routine="${routine.id}" type="button">Start</button>
      </div>`;
            })
            .join("")
        : `<div class="card muted">No active routines match this filter. Add or restore a routine from the Routines tab.</div>`
    }
  `;
  document.querySelectorAll("[data-filter]").forEach((button) => {
    button.onclick = () => {
      routineFilter = button.dataset.filter;
      renderPractice();
    };
  });
  document.querySelectorAll("[data-start-routine]").forEach((button) => {
    button.onclick = () => startSession(button.dataset.startRoutine);
  });
}

function renderExercises() {
  const profile = activeProfile();
  const exercises = state.exercises
    .map((exercise, index) => ({ exercise, index }))
    .filter(({ exercise }) =>
      exerciseCollection === "archived"
        ? exercise.archived === true
        : exercise.archived !== true,
    )
    .filter(
      ({ exercise }) =>
        exerciseFilter === "all" || exercise.instrument === exerciseFilter,
    )
    .sort((a, b) => {
      if (exerciseSort === "instrument") {
        const instrumentOrder = a.exercise.instrument.localeCompare(
          b.exercise.instrument,
        );
        if (instrumentOrder) return instrumentOrder;
      }
      return compareNewest(
        { item: a.exercise, index: a.index },
        { item: b.exercise, index: b.index },
      );
    });
  document.getElementById("view-exercises").innerHTML = `
    <div class="row section-heading">
      <h2>Exercise Library</h2>
      ${exerciseCollection === "active" ? `<button id="btn-add-ex" class="btn btn-primary" type="button">+ New Exercise</button>` : ""}
    </div>
    <div class="pills routine-tabs" role="group" aria-label="Exercise collection">
      <button class="pill ${exerciseCollection === "active" ? "active" : ""}" data-exercise-set="active" type="button">Active (${state.exercises.filter((exercise) => exercise.archived !== true).length})</button>
      <button class="pill ${exerciseCollection === "archived" ? "active" : ""}" data-exercise-set="archived" type="button">Archived (${state.exercises.filter((exercise) => exercise.archived === true).length})</button>
    </div>
    <div class="pills filter-pills" role="group" aria-label="Filter exercises by instrument">
      ${["all", "guitar", "piano", "both"]
        .map(
          (filter) => `
        <button class="pill ${exerciseFilter === filter ? "active" : ""}" data-exercise-filter="${filter}" type="button">${filter[0].toUpperCase() + filter.slice(1)}</button>
      `,
        )
        .join("")}
    </div>
    <label class="exercise-sort">Sort exercises
      <select id="exercise-sort">
        <option value="newest" ${exerciseSort === "newest" ? "selected" : ""}>Newest first</option>
        <option value="instrument" ${exerciseSort === "instrument" ? "selected" : ""}>By instrument</option>
      </select>
    </label>
    ${exercises.length
      ? exercises
      .map(
        ({ exercise }) => `
      <div class="card row exercise-row">
        <div><strong>${exercise.name}</strong><div class="muted">${exercise.instrument} · ${Math.round(exercise.defaultDurationSec / 60)} min · ${exercise.timeSignature} · Your tempo ${getBpm(profile.id, exercise)} / goal ${getGoalBpm(profile.id, exercise)} BPM</div>${exercise.notes ? `<div class="muted">${exercise.notes}</div>` : ""}</div>
        <div class="exercise-actions"><button class="btn btn-secondary" data-edit-ex="${exercise.id}" type="button">Edit</button><button class="btn btn-secondary" data-archive-ex="${exercise.id}" type="button">${exercise.archived === true ? "Restore" : "Archive"}</button><button class="icon-btn" data-delete-ex="${exercise.id}" type="button" aria-label="Delete ${exercise.name}">×</button></div>
      </div>
    `,
      )
      .join("")
      : `<div class="card muted">${exerciseCollection === "active" ? exerciseFilter === "all" ? "No active exercises yet. Add one here, or restore an exercise from Archived." : "No active exercises match this instrument filter." : exerciseFilter === "all" ? "No archived exercises. Archive an exercise to keep it here without showing it in the active library." : "No archived exercises match this instrument filter."}</div>`}
  `;
  document.getElementById("btn-add-ex")?.addEventListener("click", openExerciseDialog);
  document.querySelectorAll("[data-exercise-set]").forEach((button) => {
    button.onclick = () => {
      exerciseCollection = button.dataset.exerciseSet;
      renderExercises();
    };
  });
  document.querySelectorAll("[data-exercise-filter]").forEach((button) => {
    button.onclick = () => {
      exerciseFilter = button.dataset.exerciseFilter;
      renderExercises();
    };
  });
  document.getElementById("exercise-sort").onchange = (event) => {
    exerciseSort = event.target.value;
    renderExercises();
  };
  document.querySelectorAll("[data-edit-ex]").forEach((button) => {
    button.onclick = () => openExerciseDialog(button.dataset.editEx);
  });
  document.querySelectorAll("[data-archive-ex]").forEach((button) => {
    button.onclick = () => {
      const exercise = state.exercises.find(
        (item) => item.id === button.dataset.archiveEx,
      );
      if (!exercise) return;
      exercise.archived = exercise.archived !== true;
      exerciseCollection = exercise.archived ? "archived" : "active";
      saveState();
      render();
    };
  });
  document.querySelectorAll("[data-delete-ex]").forEach((button) => {
    button.onclick = () => {
      if (!confirm("Delete this exercise?")) return;
      state.exercises = state.exercises.filter(
        (exercise) => exercise.id !== button.dataset.deleteEx,
      );
      saveState();
      render();
    };
  });
}

function renderRoutines() {
  const routines = state.routines
    .map((routine, index) => ({ routine, index }))
    .filter(({ routine }) =>
      (routineCollection === "archived"
        ? routine.archived === true
        : routine.archived !== true) &&
        (routineFilter === "all" || routine.instrument === routineFilter),
    )
    .sort((a, b) =>
      compareNewest(
        { item: a.routine, index: a.index },
        { item: b.routine, index: b.index },
      ),
    );
  const activeCount = state.routines.filter(
    (routine) => routine.archived !== true,
  ).length;
  const archivedCount = state.routines.filter(
    (routine) => routine.archived === true,
  ).length;
  document.getElementById("view-routines").innerHTML = `
    <div class="row section-heading"><h2>Routines</h2>${routineCollection === "active" ? `<button id="btn-add-routine" class="btn btn-primary" type="button">+ New Routine</button>` : ""}</div>
    <div class="pills routine-tabs" role="group" aria-label="Routine collection">
      <button class="pill ${routineCollection === "active" ? "active" : ""}" data-routine-set="active" type="button">Active (${activeCount})</button>
      <button class="pill ${routineCollection === "archived" ? "active" : ""}" data-routine-set="archived" type="button">Archived (${archivedCount})</button>
    </div>
    <div class="pills filter-pills" role="group" aria-label="Filter routines by instrument">
      ${["all", "guitar", "piano", "both"]
        .map(
          (filter) => `
        <button class="pill ${routineFilter === filter ? "active" : ""}" data-routine-filter="${filter}" type="button">${filter[0].toUpperCase() + filter.slice(1)}</button>
      `,
        )
        .join("")}
    </div>
    ${
      routines.length
        ? routines
            .map(
              ({ routine, index }) => `
      <div class="card">
        <div class="row routine-heading">
          <div><strong>${routine.name}</strong><div class="muted">${routine.instrument} · ${routine.items.length} exercises · Total ${formatDuration(routineDurationSec(routine))}</div></div>
          <div class="routine-actions">
            ${routine.archived !== true ? `<button class="btn btn-primary" data-start-routine="${routine.id}" type="button">Start</button>` : ""}
            <button class="btn btn-secondary" data-edit-routine="${routine.id}" type="button">Edit</button>
            <button class="btn btn-secondary" data-archive-routine="${routine.id}" type="button">${routine.archived === true ? "Restore" : "Archive"}</button>
            <button class="icon-btn" data-delete-routine="${routine.id}" type="button" aria-label="Delete ${routine.name}">×</button>
          </div>
        </div>
        ${routine.items
          .map((item, itemIndex) => {
            const exercise = state.exercises.find(
              (entry) => entry.id === item.exerciseId,
            );
            return `<div class="row routine-item">
            <span>${itemIndex + 1}. ${exercise?.name || "Exercise"} (${Math.round(item.durationSec / 60)}m)</span>
            ${
              routine.archived !== true
                ? `<div>
              <button class="icon-btn" data-move="${index}:${itemIndex}:-1" type="button" aria-label="Move up">↑</button>
              <button class="icon-btn" data-move="${index}:${itemIndex}:1" type="button" aria-label="Move down">↓</button>
            </div>`
                : ""
            }
          </div>`;
          })
          .join("")}
      </div>
    `,
            )
            .join("")
        : `<div class="card muted">${routineCollection === "active" ? routineFilter === "all" ? "No active routines yet. Create one here, or restore a routine from Archived." : "No active routines match this instrument filter." : routineFilter === "all" ? "No archived routines. Archive a routine to keep it here without showing it in your practice list." : "No archived routines match this instrument filter."}</div>`
    }
  `;
  document.querySelectorAll("[data-routine-set]").forEach((button) => {
    button.onclick = () => {
      routineCollection = button.dataset.routineSet;
      renderRoutines();
    };
  });
  document.querySelectorAll("[data-routine-filter]").forEach((button) => {
    button.onclick = () => {
      routineFilter = button.dataset.routineFilter;
      renderRoutines();
    };
  });
  document
    .getElementById("btn-add-routine")
    ?.addEventListener("click", openRoutineDialog);
  document.querySelectorAll("[data-edit-routine]").forEach((button) => {
    button.onclick = () => openRoutineDialog(button.dataset.editRoutine);
  });
  document.querySelectorAll("[data-archive-routine]").forEach((button) => {
    button.onclick = () => {
      const routine = state.routines.find(
        (item) => item.id === button.dataset.archiveRoutine,
      );
      if (!routine) return;
      routine.archived = routine.archived !== true;
      routineCollection = routine.archived ? "archived" : "active";
      saveState();
      renderPractice();
      renderRoutines();
    };
  });
  document.querySelectorAll("[data-start-routine]").forEach((button) => {
    button.onclick = () => startSession(button.dataset.startRoutine);
  });
  document.querySelectorAll("[data-delete-routine]").forEach((button) => {
    button.onclick = () => {
      if (!confirm("Delete this routine?")) return;
      state.routines = state.routines.filter(
        (routine) => routine.id !== button.dataset.deleteRoutine,
      );
      saveState();
      renderRoutines();
    };
  });
  document.querySelectorAll("[data-move]").forEach((button) => {
    button.onclick = () => {
      const [routineIndex, itemIndex, delta] = button.dataset.move
        .split(":")
        .map(Number);
      const items = state.routines[routineIndex].items;
      const target = itemIndex + delta;
      if (target < 0 || target >= items.length) return;
      [items[itemIndex], items[target]] = [items[target], items[itemIndex]];
      saveState();
      renderRoutines();
    };
  });
}

function downloadBackup() {
  const blob = new Blob([JSON.stringify(state, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `practice-backup-${localISO()}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function isValidBackup(value) {
  if (
    !value ||
    typeof value !== "object" ||
    value.schemaVersion !== 1 ||
    !value.settings ||
    typeof value.settings !== "object" ||
    Array.isArray(value.settings) ||
    !Array.isArray(value.profiles) ||
    value.profiles.length === 0 ||
    !Array.isArray(value.exercises) ||
    !Array.isArray(value.routines) ||
    !Array.isArray(value.logs) ||
    !value.progress ||
    typeof value.progress !== "object" ||
    Array.isArray(value.progress)
  ) {
    return false;
  }
  const profileIds = value.profiles.map((profile) => profile?.id);
  return (
    value.profiles.every(
      (profile) =>
        typeof profile?.id === "string" &&
        profile.id.length > 0 &&
        typeof profile.name === "string" &&
        profile.name.trim().length > 0,
    ) && new Set(profileIds).size === profileIds.length
  );
}

async function handleBackupImport(event) {
  const input = event.currentTarget;
  const file = input.files?.[0];
  if (!file) return;

  try {
    let imported;
    try {
      imported = JSON.parse(await file.text());
    } catch {
      alert("The selected file is not valid JSON.");
      return;
    }
    if (!isValidBackup(imported)) {
      alert("This file is not a valid practice backup.");
      return;
    }
    if (
      !window.confirm(
        "Replace current data with this backup? This replaces profiles, exercises, routines, settings, and practice records.",
      )
    ) {
      return;
    }

    state = imported;
    if (
      !state.profiles.some(
        (profile) => profile.id === state.settings.lastProfileId,
      )
    ) {
      state.settings.lastProfileId = state.profiles[0].id;
    }
    logProfileFilter = "all";
    saveState();
    const dialog = document.getElementById("sheet-dialog");
    if (dialog.open) dialog.close();
    render();
  } finally {
    input.value = "";
  }
}

function renderLog() {
  const monthName = logMonth.toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
  });
  const daysInMonth = new Date(
    logMonth.getFullYear(),
    logMonth.getMonth() + 1,
    0,
  ).getDate();
  const leadingDays = new Date(
    logMonth.getFullYear(),
    logMonth.getMonth(),
    1,
  ).getDay();
  const visibleLogs = state.logs.filter(
    (log) =>
      (logProfileFilter === "all" || log.profileId === logProfileFilter) &&
      (logInstrumentFilter === "all" ||
        log.instrument === logInstrumentFilter),
  );
  const weekLogs = state.logs.filter(
    (log) =>
      logInstrumentFilter === "all" ||
      log.instrument === logInstrumentFilter,
  );
  const dateCells = [];
  for (let i = 0; i < leadingDays; i += 1) {
    dateCells.push(`<span class="calendar-empty" aria-hidden="true"></span>`);
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = localISO(
      new Date(logMonth.getFullYear(), logMonth.getMonth(), day),
    );
    const dayLogs = visibleLogs.filter((log) => log.date === date);
    const practiceMarkers = dayLogs.length
      ? calendarPracticeMarkers(dayLogs)
      : "";
    dateCells.push(`
      <button class="calendar-day ${date === selectedLogDate ? "selected" : ""} ${date === localISO() ? "today" : ""}" data-calendar-date="${date}" type="button" aria-label="${date}: ${dayLogs.length} practice logs${dayLogs.length ? `, ${calendarPracticeDescription(dayLogs)}` : ""}">
        <span>${day}</span>${dayLogs.length ? `<small>${dayLogs.length} ${dayLogs.length === 1 ? "practice" : "practices"}</small>${practiceMarkers}` : ""}
      </button>
    `);
  }
  const selectedLogs = visibleLogs
    .map((log, index) => ({ log, index }))
    .filter(({ log }) => log.date === selectedLogDate)
    .sort((a, b) => {
      const aTimestamp = createdAtValue(a.log);
      const bTimestamp = createdAtValue(b.log);
      if (aTimestamp !== null && bTimestamp !== null && aTimestamp !== bTimestamp)
        return bTimestamp - aTimestamp;
      if (aTimestamp !== null && bTimestamp === null) return -1;
      if (aTimestamp === null && bTimestamp !== null) return 1;
      return a.index - b.index;
    })
    .map(({ log }) => log);
  const selectedList = selectedLogs.length
    ? selectedLogs
        .map(
          (log) => `
      <div class="card row recent-row">
            <div><strong>${state.profiles.find((profile) => profile.id === log.profileId)?.name || "Unknown"}</strong><div class="muted">${log.routineName || "Practice"} · ${log.source === "manual" ? "Logged manually" : "Timed session"} · ${instrumentName(log.instrument)}</div></div>
        <div class="row"><strong>${Math.round(log.durationSec / 60)}m</strong><button class="icon-btn" data-delete-log="${log.id}" type="button" aria-label="Delete log">×</button></div>
      </div>
    `,
        )
        .join("")
    : `<p class="muted">No practice logged for this day.</p>`;
  const week = getWeekDates();
  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const profileLegend = state.profiles
    .map(
      (profile) =>
        `<span>${profileInitials(profile)} = ${profile.name}</span>`,
    )
    .join("");
  const rows = state.profiles
    .map((profile) => {
      const cells = week
        .map((date) => {
          const logs = weekLogs.filter(
            (log) => log.profileId === profile.id && log.date === date,
          );
          return `<td>${logs.length ? `<span>${logs.length}×</span>${instrumentMarkers(logs)}` : "·"}</td>`;
        })
        .join("");
      return `<tr><td><strong>${profile.name}</strong></td>${cells}</tr>`;
    })
    .join("");

  document.getElementById("view-log").innerHTML = `
    <div class="row section-heading"><h2>Practice Calendar</h2><button id="btn-manage-profiles" class="btn btn-secondary" type="button">Profiles</button></div>
    <details class="card weekly-details" open>
      <summary>This week at a glance</summary>
      <div class="grid-card"><table class="grid-week"><thead><tr><th>Who</th>${dayNames.map((day) => `<th>${day}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div>
      <div class="instrument-legend muted"><span>G = Guitar</span><span>P = Piano</span><span>G+P = Guitar and piano</span><span>? = Not specified</span></div>
    </details>
    <div class="card calendar-card">
      <div class="row calendar-controls">
        <button id="btn-prev-month" class="icon-btn" type="button" aria-label="Previous month">‹</button>
        <h3 id="calendar-month">${monthName}</h3>
        <button id="btn-next-month" class="icon-btn" type="button" aria-label="Next month">›</button>
      </div>
      <label class="calendar-filter">Show practices for
        <select id="calendar-profile">
          <option value="all" ${logProfileFilter === "all" ? "selected" : ""}>Everyone</option>
          ${state.profiles.map((profile) => `<option value="${profile.id}" ${logProfileFilter === profile.id ? "selected" : ""}>${profile.name}</option>`).join("")}
        </select>
      </label>
      <label class="calendar-filter">Instrument
        <select id="calendar-instrument">
          <option value="all" ${logInstrumentFilter === "all" ? "selected" : ""}>All instruments</option>
          <option value="guitar" ${logInstrumentFilter === "guitar" ? "selected" : ""}>Guitar</option>
          <option value="piano" ${logInstrumentFilter === "piano" ? "selected" : ""}>Piano</option>
          <option value="both" ${logInstrumentFilter === "both" ? "selected" : ""}>Guitar and piano</option>
        </select>
      </label>
      <div class="instrument-legend muted">${profileLegend}<span>G = Guitar</span><span>P = Piano</span><span>G+P = Guitar and piano</span><span>? = Not specified</span></div>
      <div class="calendar-grid calendar-weekdays">${dayNames.map((day) => `<span>${day}</span>`).join("")}</div>
      <div class="calendar-grid">${dateCells.join("")}</div>
      <h3>${new Date(`${selectedLogDate}T00:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</h3>
      ${selectedList}
    </div>
    <div class="card row backup-row">
      <button id="btn-export" class="btn btn-secondary" type="button">Export JSON</button>
      <label class="btn btn-secondary import-label">Import JSON<input id="import-file" type="file" accept="application/json" hidden></label>
    </div>
  `;
  document.getElementById("btn-prev-month").onclick = () => {
    logMonth = new Date(logMonth.getFullYear(), logMonth.getMonth() - 1, 1);
    selectedLogDate = localISO(logMonth);
    renderLog();
  };
  document.getElementById("btn-next-month").onclick = () => {
    logMonth = new Date(logMonth.getFullYear(), logMonth.getMonth() + 1, 1);
    selectedLogDate = localISO(logMonth);
    renderLog();
  };
  document.getElementById("calendar-profile").onchange = (event) => {
    logProfileFilter = event.target.value;
    renderLog();
  };
  document.getElementById("calendar-instrument").onchange = (event) => {
    logInstrumentFilter = event.target.value;
    renderLog();
  };
  document.querySelectorAll("[data-calendar-date]").forEach((button) => {
    button.onclick = () => {
      selectedLogDate = button.dataset.calendarDate;
      renderLog();
    };
  });
  document.getElementById("btn-export").onclick = downloadBackup;
  document.getElementById("import-file").onchange = handleBackupImport;
  document.getElementById("btn-manage-profiles").onclick = openProfileDialog;
  document.querySelectorAll("[data-delete-log]").forEach((button) => {
    button.onclick = () => {
      state.logs = state.logs.filter(
        (log) => log.id !== button.dataset.deleteLog,
      );
      saveState();
      render();
    };
  });
}

function render() {
  applyTheme();
  renderPractice();
  renderExercises();
  renderRoutines();
  renderLog();
}

function instrumentName(instrument) {
  if (instrument === "guitar") return "Guitar";
  if (instrument === "piano") return "Piano";
  if (instrument === "both") return "Guitar and piano";
  return "Instrument not specified";
}

function instrumentCode(instrument) {
  if (instrument === "guitar") return "G";
  if (instrument === "piano") return "P";
  if (instrument === "both") return "G+P";
  return "?";
}

function instrumentMarkers(logs) {
  const instruments = [...new Set(logs.map((log) => log.instrument || ""))];
  return `<span class="instrument-markers">${instruments
    .map(
      (instrument) =>
        `<span class="instrument-marker" title="${instrumentName(instrument)}">${instrumentCode(instrument)}</span>`,
    )
    .join("")}</span>`;
}

function profileInitials(profile) {
  if (!profile) return "?";
  const initialsFor = (name) =>
    name
      .trim()
      .split(/\s+/)
      .map((part) => (/^\d+$/.test(part) ? part : part[0]))
      .join("")
      .toUpperCase()
      .slice(0, 3);
  const initials = initialsFor(profile.name);
  const matchingProfiles = state.profiles.filter(
    (item) => initialsFor(item.name) === initials,
  );
  return matchingProfiles.length > 1
    ? `${initials}${state.profiles.indexOf(profile) + 1}`
    : initials || "?";
}

function calendarPracticeDetails(logs) {
  const detailsByProfile = new Map();
  logs.forEach((log) => {
    const profile = state.profiles.find((item) => item.id === log.profileId);
    const key = log.profileId || "unknown";
    if (!detailsByProfile.has(key)) {
      detailsByProfile.set(key, {
        profile,
        name: profile?.name || "Unknown",
        instruments: new Set(),
      });
    }
    detailsByProfile.get(key).instruments.add(log.instrument || "");
  });
  return [...detailsByProfile.values()];
}

function calendarPracticeMarkers(logs) {
  return `<span class="calendar-practice-markers">${calendarPracticeDetails(logs)
    .map(({ profile, name, instruments }) => {
      const codes = [...instruments].map(instrumentCode).join("/");
      const instrumentNames = [...instruments]
        .map(instrumentName)
        .join(", ");
      return `<span class="calendar-practice-marker" title="${name}: ${instrumentNames}">${profileInitials(profile)}·${codes}</span>`;
    })
    .join("")}</span>`;
}

function calendarPracticeDescription(logs) {
  return calendarPracticeDetails(logs)
    .map(
      ({ name, instruments }) =>
        `${name}: ${[...instruments].map(instrumentName).join(", ")}`,
    )
    .join("; ");
}

function startSession(routineId) {
  const routine = state.routines.find((item) => item.id === routineId);
  if (!routine?.items.length) return;
  session = {
    routine,
    index: 0,
    remainingSec: routine.items[0].durationSec,
    elapsedTotalSec: 0,
    exerciseElapsedSec: 0,
    exerciseDurationSec: routine.items[0].durationSec,
    running: true,
    bpm: 72,
    beatsPerBar: 4,
    beatUnit: 4,
    timeUp: false,
    metronomeWasRunning: false,
  };
  loadExerciseIntoSession(0);
  document.getElementById("metro-style").value =
    state.settings.metronomeSound || "woodblock";
  document.getElementById("session-modal").classList.remove("hidden");
  ensureAudio();
  requestWakeLock();
  startTimerLoop();
}

function loadExerciseIntoSession(index) {
  const item = session.routine.items[index];
  const exercise = state.exercises.find(
    (entry) => entry.id === item.exerciseId,
  );
  if (!exercise) return;
  session.index = index;
  session.timeUp = false;
  const resumeMetronome = session.metronomeWasRunning;
  session.metronomeWasRunning = false;
  session.remainingSec = item.durationSec;
  session.exerciseElapsedSec = 0;
  session.exerciseDurationSec = item.durationSec;
  session.bpm = getBpm(activeProfile().id, exercise);
  const meter = getMeter(exercise);
  session.beatsPerBar = meter.beatsPerBar;
  session.beatUnit = meter.beatUnit;
  document.getElementById("session-meter").textContent =
    `Time signature ${exercise.timeSignature} · accent on beat 1`;
  document.getElementById("session-time-up").classList.add("hidden");
  document.getElementById("btn-pause-resume").disabled = false;
  document.getElementById("btn-pause-resume").textContent = "Pause";
  document.getElementById("btn-plus-min").textContent = "+1 min";
  document.getElementById("btn-next-ex").textContent =
    index + 1 < session.routine.items.length ? "Next" : "Finish";
  document.getElementById("btn-prev-ex").disabled = index === 0;
  if (metroRunning && audioCtx) {
    currentBeat = 0;
    nextNoteTime = audioCtx.currentTime + 0.05;
  }
  document.getElementById("session-progress").textContent =
    `Exercise ${index + 1} of ${session.routine.items.length}`;
  document.getElementById("session-routine-name").textContent =
    session.routine.name;
  document.getElementById("session-exercise-name").textContent = exercise.name;
  document.getElementById("session-notes").textContent = exercise.notes || "";
  updateSessionReadouts(exercise);
  if (resumeMetronome && !metroRunning) startMetronome();
}

function updateSessionReadouts(exercise) {
  document.getElementById("timer-display").textContent = formatTime(
    session.remainingSec,
  );
  document.getElementById("timer-elapsed").textContent = formatTime(
    session.exerciseElapsedSec,
  );
  document.getElementById("timer-total").textContent = formatTime(
    session.exerciseDurationSec,
  );
  const progress = Math.min(
    100,
    session.exerciseDurationSec > 0
      ? (session.exerciseElapsedSec / session.exerciseDurationSec) * 100
      : 0,
  );
  document
    .getElementById("timer-ring")
    .style.setProperty("--timer-progress", `${progress}%`);
  document.getElementById("tempo-readout").textContent = session.bpm;
  document.getElementById("tempo-goal-readout").textContent =
    `Goal: ${exercise ? getGoalBpm(activeProfile().id, exercise) : "—"} BPM · ${activeProfile().name}`;
  const bpmInput = document.getElementById("session-bpm-input");
  if (document.activeElement !== bpmInput) bpmInput.value = session.bpm;
}

function startTimerLoop() {
  clearInterval(timerInterval);
  timerInterval = setInterval(() => {
    if (!session?.running) return;
    session.remainingSec = Math.max(0, session.remainingSec - 1);
    session.elapsedTotalSec += 1;
    session.exerciseElapsedSec += 1;
    const exercise = state.exercises.find(
      (entry) => entry.id === session.routine.items[session.index].exerciseId,
    );
    updateSessionReadouts(exercise);
    if (session.remainingSec === 0) {
      session.running = false;
      session.timeUp = true;
      session.metronomeWasRunning = metroRunning;
      playChime();
      stopMetronome();
      document.getElementById("session-time-up-message").textContent =
        session.index + 1 < session.routine.items.length
          ? "Move on to the next exercise, or add a minute to keep practicing."
          : "This is the last exercise. Add a minute to keep practicing, or finish the routine.";
      document.getElementById("session-time-up").classList.remove("hidden");
      document.getElementById("btn-pause-resume").disabled = true;
      document.getElementById("btn-next-ex").textContent =
        session.index + 1 < session.routine.items.length
          ? "Next exercise"
          : "Finish routine";
    }
  }, 1000);
}

function finishSession() {
  if (!session) return;
  const profile = activeProfile();
  state.logs.unshift({
    id: uid("log"),
    createdAt: new Date().toISOString(),
    profileId: profile.id,
    date: localISO(),
    routineId: session.routine.id,
    routineName: session.routine.name,
    instrument: session.routine.instrument,
    durationSec: Math.max(1, session.elapsedTotalSec),
    source: "session",
    notes: "",
  });
  saveState();
  exitSession();
  render();
}

function exitSession() {
  clearInterval(timerInterval);
  stopMetronome();
  releaseWakeLock();
  session = null;
  document.getElementById("session-modal").classList.add("hidden");
}

function openDialog(title, body, submitLabel, onSubmit) {
  const dialog = document.getElementById("sheet-dialog");
  const form = document.getElementById("sheet-form");
  form.innerHTML = `<h3>${title}</h3>${body}<div class="row dialog-actions">
    <button type="button" class="btn" id="dlg-cancel">Cancel</button>
    <button type="submit" class="btn btn-primary">${submitLabel}</button>
  </div>`;
  form.querySelector("#dlg-cancel").onclick = () => dialog.close();
  form.onsubmit = (event) => {
    event.preventDefault();
    onSubmit(new FormData(form));
  };
  dialog.showModal();
}

function openLogPracticeDialog() {
  const profile = activeProfile();
  openDialog(
    `Log practice for ${profile.name}`,
    `
    <p class="muted">Use this to record practice you did without starting the app timer. It counts as one practice toward the weekly goal.</p>
    <label>What did you practice?<input name="label" value="Practice away from timer" required></label>
    <label>Instrument<select name="instrument" required>
      <option value="" selected disabled>Choose an instrument</option>
      <option value="guitar">Guitar</option>
      <option value="piano">Piano</option>
      <option value="both">Both</option>
    </select></label>
    <label>Minutes<input name="minutes" type="number" min="1" max="240" value="15" required></label>
  `,
    "Save",
    (form) => {
      state.logs.unshift({
        id: uid("log"),
        createdAt: new Date().toISOString(),
        profileId: profile.id,
        date: localISO(),
        routineId: null,
        routineName: form.get("label"),
        instrument: form.get("instrument"),
        durationSec: Number(form.get("minutes")) * 60,
        source: "manual",
        notes: "",
      });
      saveState();
      document.getElementById("sheet-dialog").close();
      render();
    },
  );
}

function openExerciseDialog(exerciseId) {
  const exercise = state.exercises.find((item) => item.id === exerciseId);
  const profile = activeProfile();
  openDialog(
    exercise ? `Edit ${exercise.name} for ${profile.name}` : "New Exercise",
    `
    <label>Name<input name="name" value="${exercise?.name || ""}" required></label>
    <label>Instrument<select name="instrument">
      <option value="guitar" ${exercise?.instrument === "guitar" ? "selected" : ""}>Guitar</option>
      <option value="piano" ${exercise?.instrument === "piano" ? "selected" : ""}>Piano</option>
      <option value="both" ${exercise?.instrument === "both" ? "selected" : ""}>Both</option>
    </select></label>
    <label>Default Minutes<input name="minutes" type="number" min="1" max="60" value="${exercise ? Math.round(exercise.defaultDurationSec / 60) : 5}" required></label>
    <label>Time Signature<select name="timeSignature">
      ${["2/4", "3/4", "4/4", "5/4", "6/8", "7/8", "9/8", "12/8"].map((meter) => `<option value="${meter}" ${(exercise?.timeSignature || "4/4") === meter ? "selected" : ""}>${meter}</option>`).join("")}
    </select></label>
    <label>Default Goal BPM<input name="goalBpm" type="number" min="5" max="300" value="${exercise?.goalBpm ?? 80}" required></label>
    <label>${profile.name}’s goal BPM for this exercise<input name="profileGoalBpm" type="number" min="5" max="300" value="${exercise ? getGoalBpm(profile.id, exercise) : 80}" required></label>
    <p class="muted">Each profile keeps its own goal and saved practice tempo. This goal only changes for ${profile.name}.</p>
    <label>Notes<input name="notes" value="${exercise?.notes || ""}"></label>
  `,
    exercise ? "Save changes" : "Add",
    (form) => {
      const values = {
        name: form.get("name"),
        instrument: form.get("instrument"),
        defaultDurationSec: Number(form.get("minutes")) * 60,
        goalBpm: Number(form.get("goalBpm")),
        timeSignature: form.get("timeSignature"),
        notes: form.get("notes") || "",
      };
      if (exercise) Object.assign(exercise, values);
      else {
        const newExercise = {
          id: uid("ex"),
          createdAt: new Date().toISOString(),
          ...values,
        };
        state.exercises.push(newExercise);
      }
      const targetExercise =
        exercise || state.exercises[state.exercises.length - 1];
      setGoalBpm(
        profile.id,
        targetExercise.id,
        Number(form.get("profileGoalBpm")),
      );
      saveState();
      document.getElementById("sheet-dialog").close();
      render();
    },
  );
}

function openRoutineDialog(routineId) {
  const routine = state.routines.find((item) => item.id === routineId);
  openDialog(
    routine ? "Edit Routine" : "New Routine",
    `
    <label>Name<input name="name" value="${routine?.name || ""}" required></label>
    <label>Instrument<select name="instrument">
      <option value="guitar" ${routine?.instrument === "guitar" ? "selected" : ""}>Guitar</option>
      <option value="piano" ${routine?.instrument === "piano" ? "selected" : ""}>Piano</option>
      <option value="both" ${routine?.instrument === "both" ? "selected" : ""}>Both</option>
    </select></label>
    <div id="routine-exercise-list"></div>
    <p id="routine-total-duration" class="muted"></p>
    <button id="btn-add-routine-exercise" class="btn btn-secondary" type="button">+ Add Exercise</button>
  `,
    routine ? "Save changes" : "Create",
    (form) => {
      const exerciseIds = form.getAll("exerciseId");
      const durations = form.getAll("minutes");
      const values = {
        name: form.get("name"),
        instrument: form.get("instrument"),
        items: exerciseIds.map((exerciseId, index) => ({
          exerciseId,
          durationSec: Number(durations[index]) * 60,
        })),
      };
      if (routine) Object.assign(routine, values);
      else
        state.routines.push({
          id: uid("rt"),
          createdAt: new Date().toISOString(),
          archived: false,
          ...values,
        });
      saveState();
      document.getElementById("sheet-dialog").close();
      render();
    },
  );
  const exerciseList = document.getElementById("routine-exercise-list");
  const updateTotalDuration = () => {
    const totalSeconds = [
      ...exerciseList.querySelectorAll('input[name="minutes"]'),
    ].reduce((sum, input) => sum + Number(input.value || 0) * 60, 0);
    document.getElementById("routine-total-duration").textContent =
      `Total routine time: ${formatDuration(totalSeconds)}`;
  };
  const addExerciseRow = (item) => {
    const row = document.createElement("fieldset");
    row.className = "routine-exercise-fields";
    const currentRoutineExerciseIds = new Set(
      routine?.items.map((routineItem) => routineItem.exerciseId) || [],
    );
    const exerciseOptions = newestFirst(
      state.exercises.filter(
        (exercise) =>
          exercise.archived !== true ||
          currentRoutineExerciseIds.has(exercise.id),
      ),
    )
      .map(
        (exercise) =>
          `<option value="${exercise.id}" ${exercise.id === item?.exerciseId ? "selected" : ""}>${exercise.name}</option>`,
      )
      .join("");
    row.innerHTML = `
      <legend>Exercise ${exerciseList.children.length + 1}</legend>
      <label>Exercise<select name="exerciseId" required>${exerciseOptions}</select></label>
      <label>Duration Minutes<input name="minutes" type="number" min="1" max="60" value="${Math.max(1, Math.round((item?.durationSec ?? 300) / 60))}" required></label>
      ${exerciseList.children.length ? '<button class="btn btn-secondary" data-remove-routine-exercise type="button">Remove Exercise</button>' : ""}
    `;
    exerciseList.append(row);
    updateTotalDuration();
  };
  const initialItems = routine?.items.length
    ? routine.items
    : [{ exerciseId: state.exercises[0]?.id, durationSec: 300 }];
  initialItems.forEach(addExerciseRow);
  document.getElementById("btn-add-routine-exercise").onclick = () =>
    addExerciseRow();
  exerciseList.addEventListener("input", updateTotalDuration);
  exerciseList.onclick = (event) => {
    const removeButton = event.target.closest("[data-remove-routine-exercise]");
    if (!removeButton) return;
    removeButton.closest("fieldset").remove();
    [...exerciseList.children].forEach((row, index) => {
      row.querySelector("legend").textContent = `Exercise ${index + 1}`;
    });
    if (exerciseList.children.length === 1) {
      exerciseList.querySelector("[data-remove-routine-exercise]")?.remove();
    }
    updateTotalDuration();
  };
}

function openProfileDialog() {
  const fields = state.profiles
    .map(
      (profile) => `
    <fieldset>
      <legend>${profile.name}</legend>
      <div class="profile-fields">
        <label>Name<input name="name_${profile.id}" value="${profile.name}" required></label>
        <label>Weekly Goal<input name="goal_${profile.id}" type="number" min="1" max="7" value="${profile.weeklyGoal}" required></label>
      </div>
      <label class="profile-remove-control"><input name="remove_${profile.id}" type="checkbox">Remove profile and all its data</label>
    </fieldset>
  `,
    )
    .join("");
  openDialog(
    "Family Profiles",
    `
    <p class="muted">Practice tempo and BPM goal are saved separately for each person and exercise.</p>
    ${fields}
    <fieldset>
      <legend>Add a person</legend>
      <label>Name<input name="newProfileName" autocomplete="off"></label>
      <label>Weekly practice goal<input name="newProfileGoal" type="number" min="1" max="7" value="4"></label>
    </fieldset>
    <p id="profile-validation-error" class="profile-validation-error" role="alert" hidden></p>
  `,
    "Save",
    (form) => {
      const removedProfiles = state.profiles.filter(
        (profile) => form.get(`remove_${profile.id}`) === "on",
      );
      const removedIds = new Set(removedProfiles.map((profile) => profile.id));
      const remainingProfiles = state.profiles.filter(
        (profile) => !removedIds.has(profile.id),
      );
      const validationError = document.getElementById(
        "profile-validation-error",
      );
      if (remainingProfiles.length === 0) {
        validationError.textContent = "Keep at least one profile.";
        validationError.hidden = false;
        return;
      }

      const updatedProfiles = remainingProfiles.map((profile) => ({
        ...profile,
        name: String(form.get(`name_${profile.id}`) || "").trim(),
        weeklyGoal: Math.max(
          1,
          Math.min(7, Number(form.get(`goal_${profile.id}`))),
        ),
      }));
      if (updatedProfiles.some((profile) => !profile.name)) {
        validationError.textContent = "Profile names cannot be empty.";
        validationError.hidden = false;
        return;
      }

      if (removedProfiles.length) {
        const removedLogs = state.logs.filter((log) =>
          removedIds.has(log.profileId),
        ).length;
        const names = removedProfiles.map((profile) => profile.name).join(", ");
        const records = `${removedLogs} practice record${removedLogs === 1 ? "" : "s"}`;
        if (
          !window.confirm(
            `Remove ${names}, their ${records}, and saved tempos/goals? This cannot be undone unless you have a backup.`,
          )
        ) {
          return;
        }
      }

      state.profiles = updatedProfiles;
      state.logs = state.logs.filter((log) => !removedIds.has(log.profileId));
      removedIds.forEach((profileId) => delete state.progress[profileId]);
      if (removedIds.has(state.settings.lastProfileId)) {
        state.settings.lastProfileId = updatedProfiles[0].id;
      }
      if (removedIds.has(logProfileFilter)) logProfileFilter = "all";

      const newName = String(form.get("newProfileName") || "").trim();
      if (newName) {
        state.profiles.push({
          id: uid("profile"),
          name: newName,
          weeklyGoal: Math.max(
            1,
            Math.min(7, Number(form.get("newProfileGoal")) || 4),
          ),
          color: "#46699f",
        });
      }
      saveState();
      document.getElementById("sheet-dialog").close();
      render();
    },
  );
}

function openSettingsDialog() {
  const dialog = document.getElementById("sheet-dialog");
  openDialog(
    "Settings",
    `
    <label>Whose practice is this?
      <select name="profileId">
        ${state.profiles.map((profile) => `<option value="${profile.id}" ${profile.id === state.settings.lastProfileId ? "selected" : ""}>${profile.name}</option>`).join("")}
      </select>
    </label>
    <label class="setting-switch">Dark mode
      <input name="darkMode" type="checkbox" role="switch" ${state.settings.theme === "dark" ? "checked" : ""}>
    </label>
    <label>Default metronome sound
      <select name="metronomeSound">
        <option value="woodblock" ${state.settings.metronomeSound === "woodblock" ? "selected" : ""}>Woodblock</option>
        <option value="click" ${state.settings.metronomeSound === "click" ? "selected" : ""}>Soft Click</option>
        <option value="visual" ${state.settings.metronomeSound === "visual" ? "selected" : ""}>Visual Only</option>
      </select>
    </label>
    <button class="btn btn-secondary settings-profile-button" type="button">Manage profiles</button>
    <div class="settings-backup">
      <strong>Backup &amp; restore</strong>
      <p class="muted">Download or restore profiles, exercises, tempo settings, routines, and practice records. Uploading replaces the current data.</p>
      <div class="row backup-row">
        <button id="settings-export" class="btn btn-secondary" type="button">Download JSON</button>
        <label class="btn btn-secondary import-label">Upload JSON<input id="settings-import-file" type="file" accept="application/json" hidden></label>
      </div>
    </div>
  `,
    "Save settings",
    (form) => {
      saveSettings(form);
      saveState();
      dialog.close();
      render();
    },
  );
  document.getElementById("settings-export").onclick = downloadBackup;
  document.getElementById("settings-import-file").onchange = handleBackupImport;
  document.querySelector(".settings-profile-button").onclick = () => {
    saveSettings(new FormData(document.getElementById("sheet-form")));
    saveState();
    dialog.close();
    render();
    setTimeout(openProfileDialog, 0);
  };
}

function saveSettings(form) {
  state.settings.lastProfileId = form.get("profileId");
  state.settings.theme = form.get("darkMode") ? "dark" : "light";
  state.settings.metronomeSound = form.get("metronomeSound");
}

document.querySelectorAll(".nav-btn").forEach((button) => {
  button.onclick = () => {
    activeView = button.dataset.view;
    document
      .querySelectorAll(".nav-btn")
      .forEach((item) => item.classList.toggle("active", item === button));
    document
      .querySelectorAll(".view")
      .forEach((view) =>
        view.classList.toggle("active", view.id === `view-${activeView}`),
      );
  };
});

document.getElementById("btn-quick-log").onclick = openLogPracticeDialog;
document.getElementById("btn-settings").onclick = openSettingsDialog;
document.getElementById("btn-session-exit").onclick = exitSession;
document.getElementById("btn-pause-resume").onclick = (event) => {
  if (!session || session.timeUp) return;
  session.running = !session.running;
  event.target.textContent = session.running ? "Pause" : "Resume";
};
document.getElementById("btn-plus-min").onclick = () => {
  if (!session) return;
  const resumeAfterTimeUp = session.timeUp;
  const resumeMetronome = session.metronomeWasRunning;
  session.timeUp = false;
  session.metronomeWasRunning = false;
  session.remainingSec += 60;
  session.exerciseDurationSec += 60;
  if (resumeAfterTimeUp) {
    session.running = true;
    document.getElementById("session-time-up").classList.add("hidden");
    document.getElementById("btn-pause-resume").disabled = false;
    document.getElementById("btn-pause-resume").textContent = "Pause";
    document.getElementById("btn-next-ex").textContent =
      session.index + 1 < session.routine.items.length ? "Next" : "Finish";
    if (resumeMetronome && !metroRunning) startMetronome();
  }
  const exercise = state.exercises.find(
    (entry) => entry.id === session.routine.items[session.index].exerciseId,
  );
  updateSessionReadouts(exercise);
};
document.getElementById("btn-prev-ex").onclick = () => {
  if (session?.index > 0) loadExerciseIntoSession(session.index - 1);
};
document.getElementById("btn-next-ex").onclick = () => {
  if (!session) return;
  if (session.index + 1 < session.routine.items.length)
    loadExerciseIntoSession(session.index + 1);
  else finishSession();
};
document.getElementById("btn-metro-toggle").onclick = () => {
  metroRunning ? stopMetronome() : startMetronome();
};
document.getElementById("metro-style").onchange = (event) => {
  state.settings.metronomeSound = event.target.value;
  saveState();
};
document.getElementById("btn-tap-tempo").onclick = () => {
  ensureAudio();
  const now = performance.now();
  tapTimes = [...tapTimes.filter((time) => now - time < 2500), now];
  if (tapTimes.length >= 2 && session) {
    const intervals = tapTimes.slice(1).map((time, i) => time - tapTimes[i]);
    const average =
      intervals.reduce((sum, interval) => sum + interval, 0) / intervals.length;
    session.bpm = Math.max(5, Math.min(300, Math.round(60000 / average)));
    setBpm(
      activeProfile().id,
      session.routine.items[session.index].exerciseId,
      session.bpm,
    );
    const exercise = state.exercises.find(
      (entry) => entry.id === session.routine.items[session.index].exerciseId,
    );
    updateSessionReadouts(exercise);
  }
};
document.getElementById("btn-bpm-minus").onclick = () => adjustSessionBpm(-2);
document.getElementById("btn-bpm-plus").onclick = () => adjustSessionBpm(2);
document.getElementById("btn-bpm-minus-10").onclick = () =>
  adjustSessionBpm(-10);
document.getElementById("btn-bpm-plus-10").onclick = () => adjustSessionBpm(10);
document.getElementById("session-bpm-input").onchange = (event) => {
  const bpm = Number(event.target.value);
  if (!Number.isFinite(bpm) || bpm < 5 || bpm > 300) {
    event.target.value = session?.bpm ?? "";
    return;
  }
  setSessionBpm(bpm);
};

function adjustSessionBpm(delta) {
  if (!session) return;
  setSessionBpm(session.bpm + delta);
}

function setSessionBpm(bpm) {
  if (!session) return;
  const exerciseId = session.routine.items[session.index].exerciseId;
  session.bpm = Math.max(5, Math.min(300, Math.round(bpm)));
  setBpm(activeProfile().id, exerciseId, session.bpm);
  const exercise = state.exercises.find((entry) => entry.id === exerciseId);
  updateSessionReadouts(exercise);
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () =>
    navigator.serviceWorker.register("./service-worker.js"),
  );
}

render();
