(() => {
  const STORAGE_KEY = "movie_quotes_hub_v1";
  const HINT_COST = 15;
  const PLAYER_PALETTE = ["#ffd166", "#2ec4b6", "#ff6b35", "#a78bfa", "#38bdf8", "#f472b6", "#4ade80", "#fb7185"];
  const DEFAULT_PLAYERS = [
    { id: "p1", name: "Igrač 1", color: "#ffd166", active: true },
    { id: "p2", name: "Igrač 2", color: "#2ec4b6", active: true }
  ];

  const defaultDuel = {
    topic: "mix",       // "mix" | "songs" | "film" | "music" | "quotes" | "custom"
    roundLength: 6,
    targetWins: 0,      // 0 | 3 | 5 | 7
    timerSeconds: 20,   // 0 | 20 | 30
    stealEnabled: true,
    soundEnabled: true,
    audioVolume: 0.2,
    roundNumber: 0,
    status: "idle",     // "idle" | "playing" | "round_end"
    roundSavedToHof: false,
    matchSavedToHof: false,
    lastRoundHofId: "",
    lastMatchHofId: "",
    scores: {},
    roundPlayerIds: [],
    startingPlayerIndex: 0,
    questions: [],
    currentIndex: 0,
    stealPhase: false,
    stealActorId: null,
    usedIds: {},
    triviaQueue: [],
    songQueue: [],
    posterQueue: [],
    opentdbToken: "",
    revealedHints: [],
    eliminatedOptions: [],
    wrongOptionIndices: [],
    answered: null
  };

  let state = loadState();
  let deferredInstallPrompt = null;
  const remoteMovieCache = {};
  const remoteSongCache = {};
  let jsonpSeq = 0;
  let localApiPromise = null;
  let duelLoading = false;
  let duelError = "";
  let duelTimerHandle = null;
  let duelTimerRemaining = 0;
  let duelTimerQuestionKey = "";
  let duelTimerWaitingForAudio = false;
  let audioCtx = null;
  let editingHofId = null;
  let addingHofEntry = false;
  let showAllHof = false;
  let showResetPanel = false;
  let activeTab = "play"; // "play" | "hof" | "custom"
  let showScoreAdjust = false;
  let customFormType = "quote"; // "quote" | "trivia"
  let turnHistory = [];

  function checkLocalApi() {
    if (window.location.protocol === "file:") return Promise.resolve(false);
    if (!localApiPromise) {
      localApiPromise = fetch("./api/health", { cache: "no-store" })
        .then((res) => res.ok)
        .catch(() => false);
    }
    return localApiPromise;
  }

  function normalizeSavedPlayers(list) {
    const raw = Array.isArray(list) ? list : [];
    const byId = new Map();
    for (const p of raw) {
      if (!p || !p.id || !p.name) continue;
      byId.set(String(p.id), {
        id: String(p.id),
        name: String(p.name).trim(),
        color: p.color || PLAYER_PALETTE[byId.size % PLAYER_PALETTE.length],
        active: p.active !== false
      });
    }
    return Array.from(byId.values());
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        return {
          duel: structuredClone(defaultDuel),
          hallOfFame: [],
          customQuestions: [],
          savedPlayers: DEFAULT_PLAYERS.map((p) => ({ ...p }))
        };
      }
      const parsed = JSON.parse(raw);
      const duel = { ...structuredClone(defaultDuel), ...(parsed.duel || {}) };
      if (!parsed.duel?.scores || typeof parsed.duel.scores !== "object") {
        duel.scores = {};
      }
      const savedPlayers = Array.isArray(parsed.savedPlayers)
        ? normalizeSavedPlayers(parsed.savedPlayers)
        : DEFAULT_PLAYERS.map((p) => ({ ...p }));
      return {
        ...parsed,
        hallOfFame: Array.isArray(parsed.hallOfFame) ? parsed.hallOfFame : [],
        customQuestions: Array.isArray(parsed.customQuestions) ? parsed.customQuestions : [],
        savedPlayers,
        duel
      };
    } catch {
      return {
        duel: structuredClone(defaultDuel),
        hallOfFame: [],
        customQuestions: [],
        savedPlayers: DEFAULT_PLAYERS.map((p) => ({ ...p }))
      };
    }
  }

  function getSavedPlayers() {
    state.savedPlayers = normalizeSavedPlayers(state.savedPlayers);
    return state.savedPlayers;
  }

  function getActivePlayers() {
    return getSavedPlayers().filter((p) => p.active);
  }

  function getPlayerById(id) {
    return getSavedPlayers().find((p) => p.id === id) || {
      id: String(id || "p"),
      name: String(id || "Igrač"),
      color: "#ffd166",
      active: true
    };
  }

  function getRoundPlayers() {
    const d = state.duel;
    if ((d.status === "playing" || d.status === "round_end") && Array.isArray(d.roundPlayerIds) && d.roundPlayerIds.length >= 1) {
      return d.roundPlayerIds.map(getPlayerById);
    }
    return getActivePlayers();
  }

  function getPlayerScore(playerId) {
    if (!state.duel.scores || typeof state.duel.scores !== "object") {
      state.duel.scores = {};
    }
    if (!state.duel.scores[playerId]) {
      state.duel.scores[playerId] = { round: 0, total: 0, wins: 0 };
    }
    return state.duel.scores[playerId];
  }

  function getAllowedRoundLengths(count) {
    if (count <= 0) return [6, 10, 14];
    if (count === 1) return [5, 8, 12];
    if (count === 2) return [6, 10, 14];
    return [count * 2, count * 3, count * 4];
  }

  function syncRoundLengthForPlayers() {
    const count = getActivePlayers().length;
    const allowed = getAllowedRoundLengths(count);
    if (!allowed.includes(Number(state.duel.roundLength))) {
      state.duel.roundLength = allowed[0];
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore quota errors cleanly.
    }
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function hashText(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function shuffleArray(arr) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function normalizeTitle(str) {
    return String(str || "")
      .replace(/\(\s*\d{4}\s*\)\s*$/g, "")
      .toLowerCase()
      .replace(/[đð]/g, "d")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/^(the|a|an)\s+/i, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isGuessCorrect(guess, quoteObj) {
    const cleanGuess = normalizeTitle(guess);
    if (!cleanGuess) return false;
    const candidates = [quoteObj.movie, ...(quoteObj.aliases || [])].map(normalizeTitle);
    return candidates.includes(cleanGuess);
  }

  function cleanSongTitle(str) {
    return String(str || "")
      .replace(/\s*[\(\[].*?[\)\]]\s*/g, " ")
      .replace(/\s+-\s+(remaster(ed)?|live|radio\s+edit|single\s+version|album\s+version|mono|stereo|acoustic|deluxe|bonus\s+track|\d{4}).*$/i, "")
      .replace(/\s+(feat\.|ft\.)\s+.*$/i, "")
      .toLowerCase()
      .replace(/[đð]/g, "d")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isSongGuessCorrect(guess, songObj) {
    const raw = guess.trim();
    if (!raw) return false;
    const cleanGuess = cleanSongTitle(raw);
    const targetTitle = cleanSongTitle(songObj.title);
    const targetWithArtist = cleanSongTitle(`${songObj.title} ${songObj.artist}`);
    const artistWithTarget = cleanSongTitle(`${songObj.artist} ${songObj.title}`);
    return Boolean(
      cleanGuess &&
      (cleanGuess === targetTitle ||
        cleanGuess === targetWithArtist ||
        cleanGuess === artistWithTarget ||
        (targetTitle.length >= 4 && cleanGuess.includes(targetTitle)))
    );
  }

  // -------------------- AUTOCOMPLETE (MOVIES & SONGS) --------------------

  function getMovieCatalog() {
    const map = new Map();
    const entries = [
      ...(window.MOVIE_CATALOG || []),
      ...(window.BUILTIN_QUOTES || []).map((q) => ({ title: q.movie, year: q.year }))
    ];
    for (const item of entries) {
      if (!item?.title) continue;
      const key = `${item.title.toLowerCase()}::${item.year || ""}`;
      if (!map.has(key)) {
        map.set(key, { title: item.title, year: item.year || "" });
      }
    }
    return Array.from(map.values()).sort((a, b) => a.title.localeCompare(b.title));
  }

  function rankMatches(query, items) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const qNoArticle = q.replace(/^(the|a|an)\s+/i, "");

    const starts = [];
    const contains = [];
    const rest = [];
    for (const item of items) {
      const titleLower = item.title.toLowerCase();
      const titleNoArticle = titleLower.replace(/^(the|a|an)\s+/i, "");
      if (titleLower.startsWith(q) || titleNoArticle.startsWith(qNoArticle)) {
        starts.push(item);
      } else if (titleLower.includes(q) || titleNoArticle.includes(qNoArticle)) {
        contains.push(item);
      } else {
        rest.push(item);
      }
    }
    return [...starts, ...contains, ...rest];
  }

  function findMovieAutocompleteMatches(query) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const localMatches = rankMatches(q, getMovieCatalog()).filter((item) => {
      const t = item.title.toLowerCase();
      const tNoArt = t.replace(/^(the|a|an)\s+/i, "");
      const qNoArt = q.replace(/^(the|a|an)\s+/i, "");
      return t.includes(q) || tNoArt.includes(qNoArt);
    });
    const remoteMatches = remoteMovieCache[q] || [];
    const map = new Map();
    for (const list of [localMatches, remoteMatches]) {
      for (const item of list) {
        if (!item?.title) continue;
        const key = `${item.title.toLowerCase()}::${item.year || ""}`;
        if (!map.has(key)) map.set(key, { title: item.title, year: item.year || "" });
      }
    }
    return rankMatches(q, Array.from(map.values())).slice(0, 40);
  }

  function findSongAutocompleteMatches(query) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const seen = new Map();
    for (const item of remoteSongCache[q] || []) {
      if (!item?.title) continue;
      const key = `${item.title.toLowerCase()}::${(item.artist || "").toLowerCase()}`;
      if (!seen.has(key)) seen.set(key, item);
    }
    return rankMatches(q, Array.from(seen.values())).slice(0, 35);
  }

  function searchItunesJsonp(q, media = "movie", entity = "movie") {
    return new Promise((resolve) => {
      const cbName = `__mqItunesCb_${++jsonpSeq}`;
      const script = document.createElement("script");
      let settled = false;

      const cleanup = () => {
        delete window[cbName];
        if (script.parentNode) script.parentNode.removeChild(script);
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve([]);
      }, 5000);

      window[cbName] = (data) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        const parsed = (data?.results || [])
          .filter((r) => r?.trackName)
          .map((r) => ({
            id: r.trackId || `${r.trackName}-${r.artistName || ""}`,
            title: String(r.trackName).trim(),
            artist: String(r.artistName || "").trim(),
            album: String(r.collectionName || "").trim(),
            genre: String(r.primaryGenreName || "Pop").trim(),
            year: r.releaseDate ? String(r.releaseDate).slice(0, 4) : "",
            previewUrl: String(r.previewUrl || "").trim(),
            posterUrl: r.artworkUrl100 ? String(r.artworkUrl100).replace("100x100bb", "600x600bb") : "",
            tagline: String(r.shortDescription || r.longDescription || "").trim().slice(0, 160)
          }));
        resolve(parsed);
      };

      script.onerror = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        cleanup();
        resolve([]);
      };

      script.src = `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&country=US&media=${media}&entity=${entity}&limit=50&callback=${cbName}`;
      script.async = true;
      document.head.appendChild(script);
    });
  }

  async function searchMoviesRemote(query) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    if (remoteMovieCache[q]) return remoteMovieCache[q];

    if (await checkLocalApi()) {
      try {
        const res = await fetch(`./api/movies?q=${encodeURIComponent(q)}`);
        if (res.ok) {
          const data = await res.json();
          const parsed = (data?.results || []).filter((r) => r?.title);
          if (parsed.length) {
            remoteMovieCache[q] = parsed;
            return parsed;
          }
        }
      } catch {
        // Fall through.
      }
    }

    try {
      const res = await fetch(
        `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&country=US&media=movie&entity=movie&limit=50`
      );
      if (res.ok) {
        const data = await res.json();
        const parsed = (data?.results || [])
          .filter((r) => r?.trackName)
          .map((r) => ({
            title: String(r.trackName).trim(),
            year: r.releaseDate ? String(r.releaseDate).slice(0, 4) : ""
          }));
        if (parsed.length) remoteMovieCache[q] = parsed;
        return parsed;
      }
    } catch {
      // Fall back to JSONP.
    }

    const jsonpResults = await searchItunesJsonp(q, "movie", "movie");
    if (jsonpResults.length) remoteMovieCache[q] = jsonpResults;
    return jsonpResults;
  }

  async function searchSongsRemote(query) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    if (remoteSongCache[q]) return remoteSongCache[q];

    if (await checkLocalApi()) {
      try {
        const res = await fetch(`./api/song-search?q=${encodeURIComponent(q)}`);
        if (res.ok) {
          const data = await res.json();
          const parsed = (data?.results || []).filter((r) => r?.title);
          if (parsed.length) {
            remoteSongCache[q] = parsed;
            return parsed;
          }
        }
      } catch {
        // Fall through.
      }
    }

    const jsonpResults = await searchItunesJsonp(q, "music", "song");
    if (jsonpResults.length) remoteSongCache[q] = jsonpResults;
    return jsonpResults;
  }

  function bindTitleAutocomplete(input, acList, mode, onSubmitCallback) {
    let matches = [];
    let activeIndex = -1;
    let debounceTimer = null;
    let latestQuery = "";
    let searchingRemote = false;

    const modeConfig = {
      movie: {
        local: findMovieAutocompleteMatches,
        remote: searchMoviesRemote,
        cache: remoteMovieCache,
        status: "Pretražujem katalog filmova..."
      },
      song: {
        local: findSongAutocompleteMatches,
        remote: searchSongsRemote,
        cache: remoteSongCache,
        status: "Pretražujem katalog pjesama..."
      }
    }[mode];

    const closeAc = () => {
      clearTimeout(debounceTimer);
      acList.classList.add("hidden");
      acList.innerHTML = "";
      matches = [];
      activeIndex = -1;
      searchingRemote = false;
    };

    const renderAc = () => {
      if (!matches.length && !searchingRemote) {
        closeAc();
        return;
      }
      const itemsHtml = matches
        .map(
          (m, idx) => `
            <button type="button" class="autocomplete-item ${idx === activeIndex ? "active" : ""}" data-ac-idx="${idx}" role="option">
              <span class="autocomplete-title">${escapeHtml(m.title)}${m.artist ? ` — <span style="color:var(--muted);font-weight:500;">${escapeHtml(m.artist)}</span>` : m.genre ? ` <span style="color:var(--muted);font-weight:500;">(${escapeHtml(m.genre)})</span>` : ""}</span>
              ${m.year ? `<span class="autocomplete-year">(${escapeHtml(m.year)})</span>` : ""}
            </button>
          `
        )
        .join("");
      const statusHtml = searchingRemote
        ? `<div class="autocomplete-status">${escapeHtml(modeConfig.status)}</div>`
        : "";

      acList.innerHTML = itemsHtml + statusHtml;
      acList.classList.remove("hidden");

      acList.querySelectorAll("[data-ac-idx]").forEach((btn) => {
        btn.addEventListener("mousedown", (ev) => {
          ev.preventDefault();
          const picked = matches[Number(btn.dataset.acIdx)];
          if (picked) {
            input.value = picked.title;
            closeAc();
            input.focus();
          }
        });
      });
    };

    input.addEventListener("input", () => {
      const query = input.value.trim();
      latestQuery = query;
      clearTimeout(debounceTimer);
      if (!query) {
        closeAc();
        return;
      }
      matches = modeConfig.local(query);
      activeIndex = -1;
      const alreadyCached = Boolean(modeConfig.cache[query.toLowerCase()]);
      searchingRemote = !alreadyCached;
      renderAc();

      if (!alreadyCached) {
        debounceTimer = setTimeout(async () => {
          await modeConfig.remote(query);
          if (input.value.trim() !== latestQuery) return;
          searchingRemote = false;
          matches = modeConfig.local(query);
          renderAc();
        }, 200);
      }
    });

    input.addEventListener("keydown", (e) => {
      if (acList.classList.contains("hidden") || !matches.length) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        activeIndex = (activeIndex + 1) % matches.length;
        renderAc();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        activeIndex = (activeIndex - 1 + matches.length) % matches.length;
        renderAc();
      } else if (e.key === "Enter" && activeIndex >= 0) {
        e.preventDefault();
        input.value = matches[activeIndex].title;
        closeAc();
      } else if (e.key === "Escape") {
        closeAc();
      }
    });

    input.addEventListener("blur", () => {
      setTimeout(closeAc, 120);
    });

    return () => {
      closeAc();
      onSubmitCallback();
    };
  }

  // -------------------- SFX, CONFETTI & TIMER --------------------

  function playSfx(type) {
    if (!state.duel.soundEnabled) return;
    const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextCtor) return;
    try {
      if (!audioCtx) audioCtx = new AudioContextCtor();
      if (audioCtx.state === "suspended") audioCtx.resume();
      const now = audioCtx.currentTime;
      const playTone = (freq, start, dur, wave = "sine", gainVal = 0.08) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = wave;
        osc.frequency.setValueAtTime(freq, now + start);
        gain.gain.setValueAtTime(gainVal, now + start);
        gain.gain.exponentialRampToValueAtTime(0.001, now + start + dur);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + start);
        osc.stop(now + start + dur);
      };

      if (type === "correct") {
        playTone(523.25, 0, 0.12, "triangle", 0.1);
        playTone(659.25, 0.1, 0.22, "triangle", 0.11);
      } else if (type === "wrong") {
        // Dissonant low game-show buzzer dropping down
        const osc1 = audioCtx.createOscillator();
        const osc2 = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc1.type = "sawtooth";
        osc2.type = "square";
        osc1.frequency.setValueAtTime(145, now);
        osc1.frequency.exponentialRampToValueAtTime(95, now + 0.38);
        osc2.frequency.setValueAtTime(154, now);
        osc2.frequency.exponentialRampToValueAtTime(101, now + 0.38);
        gain.gain.setValueAtTime(0.075, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.4);
        osc1.connect(gain);
        osc2.connect(gain);
        gain.connect(audioCtx.destination);
        osc1.start(now);
        osc2.start(now);
        osc1.stop(now + 0.4);
        osc2.stop(now + 0.4);
      } else if (type === "steal") {
        playTone(440, 0, 0.09, "square", 0.05);
        playTone(587.33, 0.09, 0.14, "square", 0.05);
      } else if (type === "tick") {
        playTone(880, 0, 0.04, "sine", 0.03);
      } else if (type === "win") {
        playTone(523.25, 0, 0.12, "triangle", 0.1);
        playTone(659.25, 0.11, 0.12, "triangle", 0.1);
        playTone(783.99, 0.22, 0.14, "triangle", 0.1);
        playTone(1046.5, 0.34, 0.35, "triangle", 0.12);
      }
    } catch {
      // Ignore audio restriction errors cleanly.
    }
  }

  function launchConfetti() {
    const existing = document.getElementById("confettiLayer");
    if (existing) existing.remove();
    const layer = document.createElement("div");
    layer.id = "confettiLayer";
    layer.className = "confetti-layer";
    const colors = ["#ffd166", "#2ec4b6", "#ff6b35", "#ff5c77", "#ffffff"];
    for (let i = 0; i < 42; i += 1) {
      const piece = document.createElement("span");
      piece.className = "confetti-piece";
      piece.style.left = `${Math.random() * 100}%`;
      piece.style.background = colors[i % colors.length];
      piece.style.animationDelay = `${Math.random() * 0.6}s`;
      piece.style.animationDuration = `${1.8 + Math.random() * 1.1}s`;
      layer.appendChild(piece);
    }
    document.body.appendChild(layer);
    setTimeout(() => layer.remove(), 3200);
  }

  function isAudioQuestion(q) {
    return q?.kind === "song" || q?.kind === "artist_mc" || q?.kind === "song_year";
  }

  function getQuestionTimeLimit(q) {
    const base = Number(state.duel.timerSeconds) || 0;
    if (!base) return 0;
    if (q?.kind === "song") return base + 25;
    if (q?.kind === "artist_mc" || q?.kind === "song_year") return base + 20;
    if (q?.kind === "quote" || q?.kind === "poster") return base + 15;
    if (q?.kind === "movie_year") return base + 5;
    return base;
  }

  function getQuestionTimerKey() {
    const d = state.duel;
    return `${d.roundNumber}-${d.currentIndex}-${d.stealPhase ? `steal-${d.stealActorId || "wait"}` : "main"}`;
  }

  function pauseDuelAudio() {
    const audioEl = document.getElementById("duelAudio");
    if (audioEl && !audioEl.paused) {
      audioEl.pause();
    }
  }

  function stopDuelTimer() {
    if (duelTimerHandle) {
      clearInterval(duelTimerHandle);
      duelTimerHandle = null;
    }
  }

  function updateTimerDom(total) {
    const textEl = document.getElementById("duelTimerText");
    const fillEl = document.getElementById("duelTimerBar");
    if (!textEl || !fillEl) return;
    const clamped = Math.max(0, duelTimerRemaining);
    textEl.textContent = duelTimerWaitingForAudio
      ? `⏱ Čeka ▶ (${clamped}s)`
      : `⏱ ${clamped}s`;
    fillEl.style.width = `${Math.round((clamped / total) * 100)}%`;
    fillEl.classList.toggle("low", !duelTimerWaitingForAudio && clamped <= 5);
  }

  function beginTimerInterval(q, total) {
    if (duelTimerHandle) return;
    duelTimerWaitingForAudio = false;
    updateTimerDom(total);
    duelTimerHandle = setInterval(() => {
      if (state.duel.status !== "playing" || state.duel.answered) {
        stopDuelTimer();
        return;
      }
      duelTimerRemaining -= 1;
      if (duelTimerRemaining > 0 && duelTimerRemaining <= 5) {
        playSfx("tick");
      }
      updateTimerDom(total);
      if (duelTimerRemaining <= 0) {
        stopDuelTimer();
        handleDuelMiss(q, "Vrijeme je isteklo!");
      }
    }, 1000);
  }

  function isWaitingForStealClaim() {
    const d = state.duel;
    return Boolean(d.stealPhase && !d.stealActorId && !d.answered);
  }

  function startDuelTimerForQuestion(q) {
    const total = getQuestionTimeLimit(q);
    if (!total || state.duel.answered || state.duel.status !== "playing" || isWaitingForStealClaim()) {
      stopDuelTimer();
      return;
    }

    const qKey = getQuestionTimerKey();
    if (duelTimerQuestionKey !== qKey) {
      stopDuelTimer();
      duelTimerQuestionKey = qKey;
      duelTimerRemaining = total;
      duelTimerWaitingForAudio = isAudioQuestion(q);
    } else if (duelTimerHandle) {
      updateTimerDom(total);
      return;
    }

    updateTimerDom(total);
    if (duelTimerWaitingForAudio) {
      const audioEl = document.getElementById("duelAudio");
      if (audioEl && !audioEl.paused) {
        beginTimerInterval(q, total);
      } else if (audioEl) {
        audioEl.addEventListener("play", () => beginTimerInterval(q, total), { once: true });
      }
      return;
    }

    beginTimerInterval(q, total);
  }

  // -------------------- QUESTION SOURCES (NEVER REPEAT) --------------------

  const OPENTDB_LABELS = {
    11: "Filmski kviz",
    12: "Glazbeni kviz",
    14: "TV Serije",
    15: "Videoigre",
    9: "Opće znanje",
    21: "Sport",
    22: "Geografija",
    23: "Povijest"
  };

  function getTopicTriviaCategories(topic) {
    if (topic === "film") return [11];
    if (topic === "music") return [12];
    if (topic === "tv") return [14];
    if (topic === "pub") return [15, 9, 21, 22, 23];
    if (topic === "mix") return [11, 12, 14];
    return [];
  }

  async function ensureOpenTdbToken() {
    if (state.duel.opentdbToken) return state.duel.opentdbToken;
    const res = await fetch("https://opentdb.com/api_token.php?command=request");
    const data = await res.json();
    if (data?.response_code === 0 && data.token) {
      state.duel.opentdbToken = data.token;
      saveState();
      return data.token;
    }
    return "";
  }

  async function fetchOpenTdbCategory(categoryId, amount = 25) {
    let token = await ensureOpenTdbToken();
    const buildUrl = (tok) =>
      `https://opentdb.com/api.php?amount=${amount}&category=${categoryId}&encode=url3986${tok ? `&token=${encodeURIComponent(tok)}` : ""}`;

    let res = await fetch(buildUrl(token));
    let data = await res.json();

    if ((data?.response_code === 3 || data?.response_code === 4) && token) {
      state.duel.opentdbToken = "";
      token = await ensureOpenTdbToken();
      res = await fetch(buildUrl(token));
      data = await res.json();
    }

    if (data?.response_code === 5) {
      await new Promise((r) => setTimeout(r, 5100));
      res = await fetch(buildUrl(token));
      data = await res.json();
    }

    if (data?.response_code !== 0 || !Array.isArray(data.results)) {
      return [];
    }

    return data.results.map((raw) => {
      const question = decodeURIComponent(raw.question || "");
      const correctAnswer = decodeURIComponent(raw.correct_answer || "");
      const incorrect = (raw.incorrect_answers || []).map((a) => decodeURIComponent(a));
      const options = raw.type === "boolean" ? ["True", "False"] : shuffleArray([correctAnswer, ...incorrect]);
      const diff = decodeURIComponent(raw.difficulty || "medium");
      return {
        uid: `otdb-${hashText(question)}`,
        kind: "trivia",
        categoryId,
        categoryLabel: OPENTDB_LABELS[categoryId] || "Kviz",
        difficulty: diff.charAt(0).toUpperCase() + diff.slice(1),
        question,
        options,
        correctIndex: options.indexOf(correctAnswer),
        correctAnswer
      };
    });
  }

  function convertQuoteToDuelItem(q) {
    return {
      uid: `quote-${q.id}`,
      kind: "quote",
      categoryLabel: "Filmski citat",
      difficulty: q.difficulty || "Medium",
      quote: q.quote,
      movie: q.movie,
      aliases: q.aliases || [],
      year: q.year,
      genre: q.genre,
      cast: q.cast || [],
      director: q.director,
      tagline: q.tagline
    };
  }

  function getUnusedLocalQuotes() {
    const used = state.duel.usedIds || {};
    return shuffleArray(
      (window.BUILTIN_QUOTES || [])
        .map(convertQuoteToDuelItem)
        .filter((item) => !used[item.uid])
    );
  }

  function convertCustomToDuelItem(c) {
    const uid = `custom-${c.id}`;
    if (c.kind === "quote") {
      return {
        uid,
        isCustom: true,
        kind: "quote",
        categoryLabel: "Naš citat",
        difficulty: "Naše",
        quote: c.quote,
        movie: c.movie,
        aliases: c.aliases || [],
        year: c.year || "",
        genre: c.genre || "",
        cast: [],
        director: "",
        tagline: c.tagline || ""
      };
    }
    const rawOptions = Array.isArray(c.options) ? c.options.filter(Boolean) : [];
    const options = shuffleArray(rawOptions);
    const correctAnswer = c.correctAnswer || rawOptions[0] || "";
    return {
      uid,
      isCustom: true,
      kind: "trivia",
      categoryLabel: c.categoryLabel || "Naše pitanje",
      difficulty: "Naše",
      question: c.question,
      options,
      correctIndex: options.indexOf(correctAnswer),
      correctAnswer
    };
  }

  function getUnusedCustomQuestions(kindFilter = null) {
    const used = state.duel.usedIds || {};
    return shuffleArray(
      (state.customQuestions || [])
        .filter((c) => !kindFilter || c.kind === kindFilter)
        .map(convertCustomToDuelItem)
        .filter((item) => !used[item.uid] && (item.kind !== "trivia" || item.options.length >= 2))
    );
  }

  function filterUnusedTrivia(topic) {
    const used = state.duel.usedIds || {};
    const allowed = new Set(getTopicTriviaCategories(topic));
    return (state.duel.triviaQueue || []).filter((item) => {
      if (used[item.uid]) return false;
      const catId = item.categoryId || (item.categoryLabel === "Filmski kviz" ? 11 : 12);
      return allowed.has(catId);
    });
  }

  function filterUnusedSongs() {
    const used = state.duel.usedIds || {};
    return (state.duel.songQueue || []).filter((item) => !used[item.uid] && item.previewUrl);
  }

  function filterUnusedPosters() {
    const used = state.duel.usedIds || {};
    return (state.duel.posterQueue || []).filter((item) => !used[item.uid] && item.posterUrl);
  }

  async function refillTriviaQueueIfNeeded(topic) {
    const allCats = getTopicTriviaCategories(topic);
    if (!allCats.length) return;
    if (filterUnusedTrivia(topic).length >= state.duel.roundLength) return;

    const used = state.duel.usedIds || {};
    const countsByCat = new Map(allCats.map((id) => [id, 0]));
    for (const item of state.duel.triviaQueue || []) {
      if (!used[item.uid] && countsByCat.has(item.categoryId)) {
        countsByCat.set(item.categoryId, countsByCat.get(item.categoryId) + 1);
      }
    }
    const minCount = Math.min(...countsByCat.values());
    const candidates = shuffleArray(allCats.filter((id) => countsByCat.get(id) === minCount));
    const fetched = await fetchOpenTdbCategory(candidates[0], 35);

    const existingIds = new Set((state.duel.triviaQueue || []).map((x) => x.uid));
    for (const item of fetched) {
      if (!used[item.uid] && !existingIds.has(item.uid)) {
        state.duel.triviaQueue.push(item);
        existingIds.add(item.uid);
      }
    }
    saveState();
  }

  async function refillSongQueueIfNeeded(topic) {
    const audioTopics = new Set(["songs", "artists", "song_years", "music_mix", "mix"]);
    if (!audioTopics.has(topic)) return;
    if (filterUnusedSongs().length >= Math.max(12, state.duel.roundLength)) return;

    let rawSongs = [];
    if (await checkLocalApi()) {
      try {
        const res = await fetch("./api/songs?batches=5");
        if (res.ok) {
          const data = await res.json();
          rawSongs = data?.results || [];
        }
      } catch {
        // Fallback below.
      }
    }

    if (!rawSongs.length) {
      const fallbackSeeds = ["queen", "michael jackson", "metallica", "nirvana", "coldplay", "dua lipa"];
      const pick = fallbackSeeds[Math.floor(Math.random() * fallbackSeeds.length)];
      rawSongs = await searchItunesJsonp(pick, "music", "song");
    }

    const used = state.duel.usedIds || {};
    const existingIds = new Set((state.duel.songQueue || []).map((x) => x.uid));
    for (const s of rawSongs) {
      if (!s?.title || !s?.previewUrl) continue;
      const uid = `song-${s.id || hashText(`${s.title}-${s.artist}`)}`;
      if (!used[uid] && !existingIds.has(uid)) {
        state.duel.songQueue.push({
          uid,
          kind: "song",
          categoryLabel: "Pogodi pjesmu (30s)",
          difficulty: "Mix",
          title: s.title,
          artist: s.artist || "Nepoznato",
          album: s.album || "N/A",
          genre: s.genre || "Pop",
          year: s.year || "N/A",
          previewUrl: s.previewUrl
        });
        existingIds.add(uid);
      }
    }
    saveState();
  }

  async function refillPosterQueueIfNeeded(topic) {
    if (topic !== "posters" && topic !== "film" && topic !== "mix") return;
    if (filterUnusedPosters().length >= state.duel.roundLength) return;

    try {
      let rawPosters = [];
      if (await checkLocalApi()) {
        const res = await fetch("./api/posters?batches=5");
        if (res.ok) {
          const data = await res.json();
          rawPosters = data?.results || [];
        }
      }
      if (!rawPosters.length) {
        const fallbackSeeds = ["batman", "matrix", "inception", "gladiator", "avatar", "dune", "interstellar"];
        const pick = fallbackSeeds[Math.floor(Math.random() * fallbackSeeds.length)];
        const jsonp = await searchItunesJsonp(pick, "movie", "movie");
        rawPosters = jsonp.map((m) => ({
          id: m.id,
          movie: m.title,
          year: m.year,
          genre: m.genre,
          director: m.artist,
          tagline: m.tagline,
          posterUrl: m.posterUrl
        }));
      }
      const used = state.duel.usedIds || {};
      const existingIds = new Set((state.duel.posterQueue || []).map((x) => x.uid));
      for (const p of rawPosters) {
        if (!p?.movie || !p?.posterUrl) continue;
        const uid = `poster-${p.id || hashText(p.movie)}`;
        if (!used[uid] && !existingIds.has(uid)) {
          state.duel.posterQueue.push({
            uid,
            kind: "poster",
            categoryLabel: "Zamućeni poster",
            movie: p.movie,
            aliases: [],
            year: p.year || "N/A",
            genre: p.genre || "Film",
            director: p.director || "N/A",
            tagline: p.tagline || "N/A",
            posterUrl: p.posterUrl
          });
          existingIds.add(uid);
        }
      }
      saveState();
    } catch {
      // Ignore poster fetch error cleanly.
    }
  }

  // -------------------- MULTI-PLAYER GAMEPLAY --------------------

  function getDuelTurnPlayer() {
    const d = state.duel;
    const players = getRoundPlayers();
    const startIdx = Number(d.startingPlayerIndex || 0);
    return players[(startIdx + d.currentIndex) % players.length] || players[0];
  }

  function getDuelActiveActor() {
    const d = state.duel;
    const base = getDuelTurnPlayer();
    if (!d.stealPhase) return base;
    if (d.stealActorId) return getPlayerById(d.stealActorId);
    const players = getRoundPlayers();
    if (players.length === 2) {
      return players.find((p) => p.id !== base.id) || base;
    }
    return null;
  }

  function playerDisplayName(playerOrId) {
    if (!playerOrId) return "Igrač";
    if (typeof playerOrId === "object") return playerOrId.name || "Igrač";
    return getPlayerById(playerOrId).name;
  }

  const FALLBACK_ARTISTS = [
    "Queen", "Michael Jackson", "The Beatles", "Nirvana", "Metallica", "Madonna",
    "Coldplay", "Daft Punk", "Eminem", "Rihanna", "Lady Gaga", "Taylor Swift",
    "The Weeknd", "Adele", "Bruno Mars", "Dua Lipa", "Billie Eilish", "AC/DC",
    "Guns N' Roses", "Iron Maiden", "Linkin Park", "Red Hot Chili Peppers",
    "Arctic Monkeys", "Pink Floyd", "Led Zeppelin", "Rolling Stones", "ABBA",
    "Dino Dvornik", "Oliver Dragojević", "Parni Valjak", "Prljavo Kazalište",
    "Gibonni", "Azra", "Bijelo Dugme", "Hladno Pivo", "Rammstein", "System of a Down"
  ];

  function buildYearOptions(targetYear) {
    const y = parseInt(targetYear, 10);
    const maxYear = new Date().getFullYear();
    if (!Number.isFinite(y) || y < 1930 || y > maxYear) return null;
    const offsets = shuffleArray([-8, -6, -5, -4, -3, -2, -1, 1, 2, 3, 4, 5, 6, 8]);
    const years = new Set([y]);
    for (const off of offsets) {
      if (years.size >= 6) break;
      const cand = y + off;
      if (cand >= 1930 && cand <= maxYear) years.add(cand);
    }
    return Array.from(years)
      .sort((a, b) => a - b)
      .map(String);
  }

  function buildArtistMcItem(s, songPool) {
    const poolArtists = new Set(FALLBACK_ARTISTS);
    for (const item of [...songPool, ...(state.duel.songQueue || [])]) {
      if (item?.artist) poolArtists.add(item.artist);
    }
    const distractors = shuffleArray(
      Array.from(poolArtists).filter((a) => normalizeTitle(a) !== normalizeTitle(s.artist))
    ).slice(0, 5);
    const options = shuffleArray([s.artist, ...distractors]);
    return {
      uid: `artmc-${s.uid}`,
      songUid: s.uid,
      kind: "artist_mc",
      categoryLabel: "Izaberi izvođača (6 opcija)",
      difficulty: "Srednje",
      question: "Poslušaj isječak i izaberi točnog izvođača:",
      title: s.title,
      artist: s.artist,
      year: s.year,
      previewUrl: s.previewUrl,
      options,
      correctIndex: options.indexOf(s.artist),
      correctAnswer: s.artist
    };
  }

  function buildSongYearItem(s) {
    const options = buildYearOptions(s.year);
    if (!options) return null;
    return {
      uid: `syear-${s.uid}`,
      songUid: s.uid,
      kind: "song_year",
      categoryLabel: "Godina pjesme (6 opcija)",
      difficulty: "Srednje",
      question: "Poslušaj isječak — koje je godine izašla ova pjesma?",
      title: s.title,
      artist: s.artist,
      year: s.year,
      previewUrl: s.previewUrl,
      options,
      correctIndex: options.indexOf(String(parseInt(s.year, 10))),
      correctAnswer: String(parseInt(s.year, 10))
    };
  }

  function buildMovieYearItem(m) {
    const options = buildYearOptions(m.year);
    if (!options) return null;
    return {
      uid: `myear-${hashText(`${m.movie}-${m.year}`)}`,
      kind: "movie_year",
      categoryLabel: "Godina filma (6 opcija)",
      difficulty: "Srednje",
      question: `Koje je godine izašao film: "${m.movie}"?`,
      movie: m.movie,
      director: m.director || "N/A",
      genre: m.genre || "Film",
      options,
      correctIndex: options.indexOf(String(parseInt(m.year, 10))),
      correctAnswer: String(parseInt(m.year, 10))
    };
  }

  function markDuelQuestionUsed(q) {
    if (!q || !q.uid) return;
    const d = state.duel;
    d.usedIds[q.uid] = true;
    if (q.songUid) d.usedIds[q.songUid] = true;
    d.triviaQueue = (d.triviaQueue || []).filter((x) => x.uid !== q.uid);
    d.songQueue = (d.songQueue || []).filter((x) => x.uid !== q.uid && x.uid !== q.songUid);
    d.posterQueue = (d.posterQueue || []).filter((x) => x.uid !== q.uid);
  }

  async function startNewDuelRound() {
    if (duelLoading) return;
    const roundPlayers = getActivePlayers();
    if (!roundPlayers.length) {
      duelError = "Dodaj ili uključi barem jednog igrača prije početka runde.";
      renderDuelView();
      return;
    }
    stopDuelTimer();
    pauseDuelAudio();
    duelLoading = true;
    duelError = "";
    renderDuelView();

    try {
      const d = state.duel;
      syncRoundLengthForPlayers();
      const roundSize = Number(d.roundLength) || 6;
      const triviaTopic = d.topic === "music_mix" ? "music" : d.topic;
      await Promise.all([
        refillTriviaQueueIfNeeded(triviaTopic).catch(() => {}),
        refillSongQueueIfNeeded(d.topic).catch(() => {}),
        refillPosterQueueIfNeeded(d.topic).catch(() => {})
      ]);

      const unusedQuotes = getUnusedLocalQuotes();
      const unusedCustomAll = getUnusedCustomQuestions();
      const unusedCustomQuotes = unusedCustomAll.filter((c) => c.kind === "quote");
      const unusedTrivia = shuffleArray(filterUnusedTrivia(triviaTopic));
      const unusedSongs = shuffleArray(filterUnusedSongs());
      const unusedPosters = shuffleArray(filterUnusedPosters());
      let picked = [];
      let topicExtras = [];

      if (d.topic === "custom") {
        picked = unusedCustomAll.slice(0, roundSize);
      } else if (d.topic === "quotes") {
        picked = shuffleArray([...unusedCustomQuotes, ...unusedQuotes]).slice(0, roundSize);
      } else if (d.topic === "songs") {
        picked = unusedSongs.slice(0, roundSize);
      } else if (d.topic === "artists") {
        picked = unusedSongs.slice(0, roundSize).map((s) => buildArtistMcItem(s, unusedSongs));
      } else if (d.topic === "song_years") {
        picked = unusedSongs.map(buildSongYearItem).filter(Boolean).slice(0, roundSize);
      } else if (d.topic === "posters") {
        picked = unusedPosters.slice(0, roundSize);
      } else if (d.topic === "music_mix") {
        const songPool = unusedSongs.slice(0, roundSize * 2);
        const variants = [];
        songPool.forEach((s, i) => {
          const mod = i % 3;
          if (mod === 0) variants.push(s);
          else if (mod === 1) variants.push(buildArtistMcItem(s, songPool));
          else {
            const sy = buildSongYearItem(s);
            variants.push(sy || buildArtistMcItem(s, songPool));
          }
        });
        const audioCount = Math.min(variants.length, Math.ceil(roundSize * 0.75));
        picked = shuffleArray([
          ...variants.slice(0, audioCount),
          ...unusedTrivia.slice(0, roundSize - audioCount)
        ]);
        topicExtras = [...variants, ...unusedTrivia];
      } else if (d.topic === "music" || d.topic === "tv" || d.topic === "pub") {
        picked = unusedTrivia.slice(0, roundSize);
      } else if (d.topic === "film") {
        const usedMap = d.usedIds || {};
        const movieYearPool = shuffleArray(
          (window.MOVIE_CATALOG || [])
            .map((m) => buildMovieYearItem({ movie: m.title, year: m.year }))
            .filter((x) => x && !usedMap[x.uid])
        );
        const quotePool = shuffleArray([...unusedCustomQuotes, ...unusedQuotes]);
        const posterTarget = Math.min(unusedPosters.length, Math.max(1, Math.floor(roundSize / 4)));
        const quoteTarget = Math.min(quotePool.length, Math.max(1, Math.floor(roundSize / 4)));
        const yearTarget = Math.min(movieYearPool.length, Math.max(1, Math.floor(roundSize / 4)));
        picked = shuffleArray([
          ...unusedPosters.slice(0, posterTarget),
          ...quotePool.slice(0, quoteTarget),
          ...movieYearPool.slice(0, yearTarget),
          ...unusedTrivia.slice(0, Math.max(0, roundSize - posterTarget - quoteTarget - yearTarget))
        ]);
        topicExtras = [...unusedPosters, ...quotePool, ...movieYearPool, ...unusedTrivia];
      } else {
        // "mix": Typed Songs + Artist 6-opt + Song Year 6-opt + Blurred Posters + Quotes + Custom + Trivia
        const songPool = unusedSongs.slice(0, roundSize * 2);
        const audioVariants = [];
        songPool.forEach((s, i) => {
          const mod = i % 3;
          if (mod === 0) audioVariants.push(s);
          else if (mod === 1) audioVariants.push(buildArtistMcItem(s, songPool));
          else audioVariants.push(buildSongYearItem(s) || buildArtistMcItem(s, songPool));
        });

        const customTarget = Math.min(unusedCustomAll.length, Math.max(1, Math.floor(roundSize / 5)));
        const audioTarget = Math.min(audioVariants.length, Math.max(2, Math.floor(roundSize / 2)));
        const posterTarget = Math.min(unusedPosters.length, Math.max(1, Math.floor(roundSize / 5)));
        const quoteTarget = Math.min(unusedQuotes.length, Math.max(1, Math.floor(roundSize / 5)));
        const audioPicked = shuffleArray(audioVariants).slice(0, audioTarget);
        const triviaTarget = Math.max(0, roundSize - audioPicked.length - posterTarget - quoteTarget - customTarget);

        picked = shuffleArray([
          ...audioPicked,
          ...unusedCustomAll.slice(0, customTarget),
          ...unusedPosters.slice(0, posterTarget),
          ...unusedQuotes.slice(0, quoteTarget),
          ...unusedTrivia.slice(0, triviaTarget)
        ]);
        topicExtras = [
          ...unusedCustomAll,
          ...unusedPosters,
          ...audioVariants,
          ...unusedTrivia,
          ...unusedQuotes
        ];
      }

      if (picked.length < roundSize && topicExtras.length) {
        const usedNow = new Set(picked.map((p) => p.uid));
        const usedSongsNow = new Set(picked.map((p) => p.songUid || p.uid));
        for (const item of topicExtras) {
          if (picked.length >= roundSize) break;
          const songKey = item.songUid || item.uid;
          if (usedNow.has(item.uid) || (item.songUid && usedSongsNow.has(songKey))) continue;
          picked.push(item);
          usedNow.add(item.uid);
          if (item.songUid || item.kind === "song") usedSongsNow.add(songKey);
        }
      }
      picked = picked.slice(0, roundSize);

      if (!picked.length) {
        duelError = d.topic === "custom"
          ? "Nema neiskorištenih vlastitih pitanja! Dodaj nova u tabu 'Pitanja' ili resetiraj popis odigranih."
          : "Nema više neiskorištenih pitanja u ovoj temi! Promijeni temu ili resetiraj odigrana pitanja.";
        return;
      }

      const roundPlayers = getActivePlayers();
      d.roundNumber += 1;
      d.roundPlayerIds = roundPlayers.map((p) => p.id);
      d.startingPlayerIndex = (d.roundNumber - 1) % roundPlayers.length;
      for (const p of getSavedPlayers()) {
        getPlayerScore(p.id).round = 0;
      }
      d.roundSavedToHof = false;
      d.matchSavedToHof = false;
      d.lastRoundHofId = "";
      d.lastMatchHofId = "";
      d.questions = picked;
      d.currentIndex = 0;
      markDuelQuestionUsed(picked[0]);
      d.stealPhase = false;
      d.stealActorId = null;
      d.revealedHints = [];
      d.eliminatedOptions = [];
      d.wrongOptionIndices = [];
      d.answered = null;
      d.status = "playing";
      turnHistory = [];
      showScoreAdjust = false;
      duelTimerQuestionKey = "";
      saveState();
    } catch (err) {
      duelError = err?.message || "Nije moguće učitati nova pitanja. Pokušaj ponovno za par sekundi.";
    } finally {
      duelLoading = false;
      renderDuelView();
    }
  }

  function awardDuelPoints(playerOrId, pts) {
    const id = typeof playerOrId === "object" ? playerOrId.id : playerOrId;
    if (!id) return;
    const sc = getPlayerScore(id);
    sc.round += pts;
    sc.total += pts;
  }

  function computeDuelWorth(q) {
    const d = state.duel;
    let base = 100;

    if (q.options) {
      if (q.options.length >= 6) {
        const hintPenalty = d.eliminatedOptions.length ? 35 : 0;
        const songHintPenalty = d.revealedHints.includes("songMeta") ? 25 : 0;
        base = Math.max(30, 100 - hintPenalty - songHintPenalty);
      } else if (q.options.length <= 2) {
        base = 50;
      } else {
        base = d.eliminatedOptions.length ? 50 : 80;
      }
    } else if (q.kind === "song") {
      const hintCost = d.revealedHints.reduce((sum, h) => sum + (h === "artist" ? 30 : 15), 0);
      base = Math.max(40, 150 - hintCost);
    } else if (q.kind === "poster") {
      const hintCost = d.revealedHints.reduce((sum, h) => sum + (h === "sharpen1" || h === "sharpen2" ? 20 : 15), 0);
      base = Math.max(40, 150 - hintCost);
    } else {
      base = Math.max(40, 150 - d.revealedHints.length * HINT_COST);
    }
    return d.stealPhase ? Math.max(15, Math.round(base * 0.5)) : base;
  }

  function formatCorrectReveal(q) {
    if (q.kind === "quote" || q.kind === "poster") return `${q.movie}${q.year && q.year !== "N/A" ? ` (${q.year})` : ""}`;
    if (q.kind === "song") return `${q.title} — ${q.artist}${q.year && q.year !== "N/A" ? ` (${q.year})` : ""}`;
    if (q.kind === "artist_mc") return `${q.artist} — "${q.title}"${q.year && q.year !== "N/A" ? ` (${q.year})` : ""}`;
    if (q.kind === "song_year") return `${q.correctAnswer} (${q.artist} — "${q.title}")`;
    if (q.kind === "movie_year") return `${q.correctAnswer} (${q.movie})`;
    return q.correctAnswer;
  }

  function cloneScoresMap(scoresObj) {
    const out = {};
    for (const [k, v] of Object.entries(scoresObj || {})) {
      out[k] = { round: Number(v.round || 0), total: Number(v.total || 0), wins: Number(v.wins || 0) };
    }
    return out;
  }

  function pushTurnSnapshot() {
    const d = state.duel;
    turnHistory.push({
      scores: cloneScoresMap(d.scores),
      currentIndex: d.currentIndex,
      stealPhase: d.stealPhase,
      stealActorId: d.stealActorId || null,
      revealedHints: [...(d.revealedHints || [])],
      eliminatedOptions: [...(d.eliminatedOptions || [])],
      wrongOptionIndices: [...(d.wrongOptionIndices || [])],
      answered: d.answered ? { ...d.answered } : null
    });
    if (turnHistory.length > 15) turnHistory.shift();
  }

  function undoLastTurn() {
    const snap = turnHistory.pop();
    if (!snap) return;
    stopDuelTimer();
    pauseDuelAudio();
    const d = state.duel;
    d.scores = cloneScoresMap(snap.scores);
    d.currentIndex = snap.currentIndex;
    d.stealPhase = snap.stealPhase;
    d.stealActorId = snap.stealActorId || null;
    d.revealedHints = snap.revealedHints;
    d.eliminatedOptions = snap.eliminatedOptions;
    d.wrongOptionIndices = snap.wrongOptionIndices;
    d.answered = snap.answered;
    duelTimerQuestionKey = "";
    saveState();
    renderDuelView();
  }

  function getRoundWinners(players) {
    if (!players.length) return [];
    const maxScore = Math.max(...players.map((p) => getPlayerScore(p.id).round));
    return players.filter((p) => getPlayerScore(p.id).round === maxScore);
  }

  function getChampionPlayer() {
    const d = state.duel;
    if (!d.targetWins || d.targetWins <= 0) return null;
    const players = getActivePlayers();
    if (!players.length) return null;
    const maxWins = Math.max(...players.map((p) => getPlayerScore(p.id).wins));
    if (maxWins < d.targetWins) return null;
    const leaders = players.filter((p) => getPlayerScore(p.id).wins === maxWins);
    return leaders.length === 1 ? leaders[0] : null;
  }

  function resetMatchOnly() {
    const d = state.duel;
    d.roundNumber = 0;
    d.status = "idle";
    d.roundSavedToHof = false;
    d.matchSavedToHof = false;
    d.lastRoundHofId = "";
    d.lastMatchHofId = "";
    d.roundPlayerIds = [];
    d.startingPlayerIndex = 0;
    for (const p of getSavedPlayers()) {
      d.scores[p.id] = { round: 0, total: 0, wins: 0 };
    }
    d.questions = [];
    d.currentIndex = 0;
    d.stealPhase = false;
    d.stealActorId = null;
    d.revealedHints = [];
    d.eliminatedOptions = [];
    d.wrongOptionIndices = [];
    d.answered = null;
    turnHistory = [];
    showScoreAdjust = false;
    showResetPanel = false;
    saveState();
    renderDuelView();
  }

  function handleDuelMiss(q, reasonText, chosenIdx = null, isStealPass = false) {
    pushTurnSnapshot();
    const d = state.duel;
    const roundPlayers = getRoundPlayers();
    if (chosenIdx !== null && !d.wrongOptionIndices.includes(chosenIdx)) {
      d.wrongOptionIndices.push(chosenIdx);
    }

    if (d.stealEnabled && !d.stealPhase && roundPlayers.length >= 2) {
      d.stealPhase = true;
      if (roundPlayers.length === 2) {
        const turnId = getDuelTurnPlayer().id;
        d.stealActorId = roundPlayers.find((p) => p.id !== turnId)?.id || null;
      } else {
        d.stealActorId = null;
      }
      duelTimerQuestionKey = "";
      pauseDuelAudio();
      playSfx("wrong");
      saveState();
      renderDuelView();
      return;
    }

    stopDuelTimer();
    pauseDuelAudio();
    playSfx("wrong");

    let penalty = 0;
    let prefix = reasonText;
    const activeActor = getDuelActiveActor();
    if (d.stealPhase && !isStealPass && activeActor) {
      penalty = 25;
      awardDuelPoints(activeActor.id, -penalty);
      prefix = `${reasonText} (-${penalty} bod za neuspjelu krađu!)`;
    }

    d.answered = {
      correct: false,
      points: -penalty,
      chosenIndex: chosenIdx,
      feedbackText: `${prefix} Točan odgovor: ${formatCorrectReveal(q)}`
    };
    saveState();
    renderDuelView();
  }

  function finishCurrentRound() {
    stopDuelTimer();
    pauseDuelAudio();
    const d = state.duel;
    const roundPlayers = getRoundPlayers();
    const winners = getRoundWinners(roundPlayers);
    if (winners.length === 1) {
      getPlayerScore(winners[0].id).wins += 1;
    }
    d.status = "round_end";
    turnHistory = [];
    playSfx("win");
    if (winners.length === 1 || getChampionPlayer()) {
      launchConfetti();
    }
    saveState();
    renderDuelView();
  }

  function advanceDuelQuestion() {
    stopDuelTimer();
    pauseDuelAudio();
    const d = state.duel;
    if (d.currentIndex + 1 < d.questions.length) {
      pushTurnSnapshot();
      d.currentIndex += 1;
      markDuelQuestionUsed(d.questions[d.currentIndex]);
      d.stealPhase = false;
      d.stealActorId = null;
      d.revealedHints = [];
      d.eliminatedOptions = [];
      d.wrongOptionIndices = [];
      d.answered = null;
      duelTimerQuestionKey = "";
      saveState();
      renderDuelView();
    } else {
      finishCurrentRound();
    }
  }

  function renderHeader() {
    const players = getRoundPlayers();
    const titleEl = document.querySelector(".brand-title");
    if (titleEl) {
      titleEl.textContent = players.length > 2
        ? `Kviz Arena (${players.length} igrača)`
        : "Kviz Arena";
    }
    const pillEl = document.querySelector(".score-pill");
    if (pillEl) {
      if (!players.length) {
        pillEl.innerHTML = `<span>Nema igrača</span>`;
      } else if (players.length === 2) {
        const w0 = getPlayerScore(players[0].id).wins;
        const w1 = getPlayerScore(players[1].id).wins;
        pillEl.innerHTML = `<span>${escapeHtml(players[0].name)} <strong>${w0}</strong></span><span>:</span><span><strong>${w1}</strong> ${escapeHtml(players[1].name)}</span>`;
      } else {
        pillEl.innerHTML = players
          .map((p) => `<span>${escapeHtml(p.name)} <strong>${getPlayerScore(p.id).wins}</strong></span>`)
          .join("<span>•</span>");
      }
    }
  }

  function renderDuelScoreboard() {
    const d = state.duel;
    const players = getRoundPlayers();
    const activeActor = d.status === "playing" && !d.answered ? getDuelActiveActor() : null;
    const renderAdj = (playerId) => {
      if (!showScoreAdjust) return "";
      const winBtns = d.status !== "playing"
        ? `
          <button type="button" class="score-adj-btn minus" data-adj-player="${escapeHtml(playerId)}" data-adj-type="win" data-adj-delta="-1">-1 🏆</button>
          <button type="button" class="score-adj-btn plus" data-adj-player="${escapeHtml(playerId)}" data-adj-type="win" data-adj-delta="1">+1 🏆</button>
        `
        : "";
      return `
        <div class="score-adjust-row">
          <button type="button" class="score-adj-btn minus" data-adj-player="${escapeHtml(playerId)}" data-adj-type="pts" data-adj-delta="-25">-25</button>
          <button type="button" class="score-adj-btn minus" data-adj-player="${escapeHtml(playerId)}" data-adj-type="pts" data-adj-delta="-10">-10</button>
          <button type="button" class="score-adj-btn plus" data-adj-player="${escapeHtml(playerId)}" data-adj-type="pts" data-adj-delta="10">+10</button>
          <button type="button" class="score-adj-btn plus" data-adj-player="${escapeHtml(playerId)}" data-adj-type="pts" data-adj-delta="25">+25</button>
          ${winBtns}
        </div>
      `;
    };

    if (!players.length) {
      return `
        <div class="card" style="margin-top:0;text-align:center;color:var(--muted);font-size:0.86rem;">
          Nema aktivnih igrača. Dodaj igrača ispod ili uključi postojećeg za početak igre.
        </div>
      `;
    }

    const boxesHtml = players.map((p) => {
      const sc = getPlayerScore(p.id);
      const isActive = activeActor && activeActor.id === p.id;
      return `
        <div class="player-box ${isActive ? "active-turn" : ""}" style="--player-color:${escapeHtml(p.color)};">
          <div class="player-name">
            <span><span class="player-dot"></span>${escapeHtml(p.name)}</span>
            <span>🏆 ${sc.wins}${d.targetWins ? `/${d.targetWins}` : ""}</span>
          </div>
          <div class="player-round-score">${sc.round} <span style="font-size:0.78rem;color:var(--muted);font-weight:600;">bod</span></div>
          <div class="player-meta">Ukupno meč: ${sc.total} bod</div>
          ${renderAdj(p.id)}
        </div>
      `;
    }).join("");

    const targetInfo = d.targetWins > 0
      ? `🏅 Prvi do ${d.targetWins} pobjeda`
      : `Slobodna igra (${players.length} igrača)`;

    return `
      <div class="duel-board">${boxesHtml}</div>
      <div class="scoreboard-toolbar">
        <span>${escapeHtml(targetInfo)}</span>
        <button type="button" class="btn btn-ghost btn-sm" id="toggleScoreAdjustBtn" style="padding:3px 9px;font-size:0.73rem;">
          ${showScoreAdjust ? "✅ Zatvori bodove" : "🔧 Ispravi bodove"}
        </button>
      </div>
    `;
  }

  const TOPICS = [
    { id: "mix", short: "Sve (Mix)", label: "Sve (Mix)", hint: "Pjesme (150), izvođači i godine (100), zamućeni posteri (150), citati (150), kviz (80) + naša pitanja." },
    { id: "music_mix", short: "Glazba Mix", label: "Glazba Mix", hint: "Kombinacija pogađanja pjesme (150), izvođača (100), godine (100) i glazbenog kviza (80)." },
    { id: "songs", short: "Pogodi pjesmu", label: "Pogodi pjesmu (Upis)", hint: "30s audio isječak — slobodan upis naziva pjesme (150 bod)." },
    { id: "artists", short: "Izvođač (6)", label: "Pogodi izvođača (6 opcija)", hint: "30s audio isječak — biraš izvođača između 6 ponuđenih opcija (100 bod)." },
    { id: "song_years", short: "Godina pjesme", label: "Godina pjesme (6 opcija)", hint: "30s audio isječak — pogađaš godinu izlaska između 6 bliskih godina (100 bod)." },
    { id: "posters", short: "Zamućeni posteri", label: "Zamućeni posteri", hint: "Slobodan upis filma uz postupno izoštravanje zamućenog postera (150 bod)." },
    { id: "film", short: "Filmovi", label: "Filmovi (Citati + Posteri + Kviz)", hint: "Filmski citati, posteri, godine filmova (6 opcija) i filmski kviz." },
    { id: "tv", short: "📺 TV Serije", label: "TV Serije", hint: "Kviz pitanja o poznatim TV serijama (80 bod / Točno-Netočno 50 bod)." },
    { id: "pub", short: "🌍 Pub Kviz", label: "Pub Kviz (Igre/Sport/Povijest/Geo)", hint: "Miks općeg znanja, videoigara, sporta, geografije i povijesti." },
    { id: "quotes", short: "Samo citati", label: "Samo filmski citati", hint: "Slobodan upis filma prema citatu uz progresivne hintove (150 bod)." },
    { id: "custom", short: "✍️ Naša pitanja", label: "Naša pitanja", hint: "Isključivo vaša vlastita pitanja i citati dodani u tabu Pitanja." }
  ];

  function getTopicLabel(topicId) {
    return TOPICS.find((t) => t.id === topicId)?.label || topicId;
  }

  function renderDuelSetupCard(buttonLabel) {
    const d = state.duel;
    const savedPlayers = getSavedPlayers();
    const activePlayers = getActivePlayers();
    syncRoundLengthForPlayers();
    const activeTopic = TOPICS.find((t) => t.id === d.topic) || TOPICS[0];
    const topicChips = TOPICS
      .map((t) => `<button type="button" class="chip ${d.topic === t.id ? "active" : ""}" data-duel-topic="${t.id}">${escapeHtml(t.short)}</button>`)
      .join("");

    const rosterHtml = savedPlayers.length
      ? savedPlayers
        .map((p) => `
          <span class="roster-chip-wrap">
            <button type="button" class="chip ${p.active ? "active" : ""}" data-toggle-player="${escapeHtml(p.id)}">
              <span class="player-dot" style="--player-color:${escapeHtml(p.color)};background:${escapeHtml(p.color)};"></span>${escapeHtml(p.name)}
            </button>
            <button type="button" class="roster-edit-btn" data-rename-player="${escapeHtml(p.id)}" title="Preimenuj igrača">✏️</button>
            <button type="button" class="roster-remove-btn" data-remove-player="${escapeHtml(p.id)}" title="Obriši igrača">×</button>
          </span>
        `)
        .join("")
      : `<div style="font-size:0.8rem;color:var(--muted);">Nema spremljenih igrača. Dodaj prvog igrača ispod!</div>`;

    const lenChips = getAllowedRoundLengths(activePlayers.length)
      .map((n) => `<button type="button" class="chip ${Number(d.roundLength) === n ? "active" : ""}" data-duel-len="${n}">${n} pitanja</button>`)
      .join("");

    const targetChips = [
      { val: 0, label: "Slobodno" },
      { val: 3, label: "Do 3 🏆" },
      { val: 5, label: "Do 5 🏆" },
      { val: 7, label: "Do 7 🏆" }
    ]
      .map((t) => `<button type="button" class="chip ${Number(d.targetWins || 0) === t.val ? "active" : ""}" data-duel-target="${t.val}">${escapeHtml(t.label)}</button>`)
      .join("");

    const timerChips = [
      { val: 0, label: "Bez tajmera" },
      { val: 20, label: "Normalan (20s/45s)" },
      { val: 30, label: "Duži (30s/55s)" }
    ]
      .map((t) => `<button type="button" class="chip ${Number(d.timerSeconds) === t.val ? "active" : ""}" data-duel-timer="${t.val}">${escapeHtml(t.label)}</button>`)
      .join("");

    const usedCount = Object.keys(d.usedIds || {}).length;

    return `
      <div class="card">
        <div class="card-meta">
          <strong>Igrači i postavke</strong>
          <span>${usedCount} odigranih bez ponavljanja</span>
        </div>

        <div class="setup-label" style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
          <span>Igrači (${activePlayers.length} aktivnih)</span>
          ${savedPlayers.length ? `<button type="button" class="btn btn-ghost btn-sm" id="clearAllPlayersBtn" style="padding:2px 8px;font-size:0.72rem;color:var(--danger);">🗑️ Obriši sve</button>` : ""}
        </div>
        <div class="chip-grid">${rosterHtml}</div>
        <form class="guess-form" id="addPlayerForm" style="margin-top:8px;">
          <input class="input" id="newPlayerNameInput" type="text" maxlength="20" placeholder="Dodaj igrača (npr. Luka) — pamti se trajno..." />
          <button type="submit" class="btn btn-secondary btn-sm">➕ Dodaj</button>
        </form>

        <div class="setup-label">Tema</div>
        <div class="chip-grid">${topicChips}</div>
        <div class="topic-hint">${escapeHtml(activeTopic.hint)}</div>

        <div class="setup-label">Broj pitanja u rundi${activePlayers.length > 0 ? ` (${Math.round(Number(d.roundLength) / activePlayers.length)} po igraču)` : ""}</div>
        <div class="chip-row">${lenChips}</div>

        <div class="setup-label">Cilj meča (sezona)</div>
        <div class="chip-row">${targetChips}</div>

        <div class="setup-label">Tajmer po potezu</div>
        <div class="chip-row">${timerChips}</div>

        <div class="action-row">
          <button type="button" class="chip ${d.stealEnabled ? "active" : ""}" id="toggleStealBtn">
            Krađa: ${d.stealEnabled ? "ON" : "OFF"}
          </button>
          <button type="button" class="chip ${d.soundEnabled ? "active" : ""}" id="toggleSoundBtn">
            Zvukovi: ${d.soundEnabled ? "ON" : "OFF"}
          </button>
        </div>
        <div style="margin-top:14px;">
          <button type="button" class="btn btn-primary" style="width:100%;" id="startDuelRoundBtn" ${duelLoading || !activePlayers.length ? "disabled" : ""}>
            ${duelLoading ? "Učitavam svježa pitanja..." : !activePlayers.length ? "Dodaj ili uključi igrača za početak" : escapeHtml(buttonLabel)}
          </button>
        </div>
        ${
          usedCount > 0 || d.roundNumber > 0 || (state.hallOfFame || []).length > 0
            ? `<div style="margin-top:10px;text-align:center;">
                 <button type="button" class="btn btn-ghost btn-sm" id="toggleResetPanelBtn">
                   ${showResetPanel ? "Sakrij opcije reseta ▲" : "⚙️ Opcije reseta na nulu ▼"}
                 </button>
               </div>
               ${
                 showResetPanel
                   ? `<div class="reset-panel">
                        <div class="reset-grid">
                          <button type="button" class="btn btn-secondary btn-sm" id="resetMatchOnlyBtn">
                            🔄 Novi meč (bodovi 0:0)
                          </button>
                          <button type="button" class="btn btn-secondary btn-sm" id="resetUsedQuestionsBtn">
                            🧹 Resetiraj pitanja (${usedCount})
                          </button>
                          <button type="button" class="btn btn-danger btn-sm" id="resetHofOnlyBtn" ${(state.hallOfFame || []).length ? "" : "disabled"}>
                            🗑️ Isprazni Hall of Fame
                          </button>
                          <button type="button" class="btn btn-danger btn-sm" id="resetAllZeroBtn">
                            💣 Postavi SVE na nulu
                          </button>
                        </div>
                        <div style="font-size:0.74rem;color:var(--muted);text-align:center;">
                          "Novi meč" vraća rezultat na 0:0, ali pamti odigrana pitanja i dodane igrače.
                        </div>
                      </div>`
                   : ""
               }`
            : ""
        }
      </div>
    `;
  }

  async function postListApi(endpoint, payload) {
    if (!(await checkLocalApi())) return;
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (!res.ok) {
        console.warn(`Kviz Arena: spremanje na server nije uspjelo (${res.status}).`);
      }
    } catch {
      // LocalStorage already persisted the change.
    }
  }

  async function syncListFromServer(endpoint, stateKey, sortFn) {
    if (!(await checkLocalApi())) return;
    try {
      const res = await fetch(endpoint, { cache: "no-store" });
      if (!res.ok) return;
      const data = await res.json();
      const serverEntries = Array.isArray(data?.entries) ? data.entries : [];
      if (data?.exists) {
        state[stateKey] = sortFn ? serverEntries.sort(sortFn) : serverEntries;
        if (stateKey === "savedPlayers") {
          state.savedPlayers = normalizeSavedPlayers(state.savedPlayers);
          syncRoundLengthForPlayers();
        }
      } else if ((state[stateKey] || []).length > 0) {
        await postListApi(endpoint, { action: "replace", entries: state[stateKey] });
      }
      saveState();
      if (state.duel.status !== "playing") renderDuelView();
    } catch {
      // Ignore network errors cleanly.
    }
  }

  function normalizeHofEntry(e) {
    if (Array.isArray(e?.players) && e.players.length > 0) {
      const players = e.players.map((p) => ({
        id: String(p.id || normalizeTitle(p.name) || "p"),
        name: String(p.name || "Igrač"),
        color: p.color || getPlayerById(p.id).color || "#ffd166",
        score: Number(p.score ?? 0),
        points: Number(p.points ?? p.score ?? 0)
      }));
      let winnerId = e.winnerId || e.winner || "tie";
      let winnerName = e.winnerName || "";
      if (!winnerName) {
        winnerName = winnerId === "tie"
          ? "Neriješeno"
          : (players.find((p) => p.id === winnerId)?.name || winnerId);
      }
      return { ...e, players, winnerId, winnerName };
    }
    const p1Score = Number(e?.p1Score ?? e?.score1 ?? 0);
    const p2Score = Number(e?.p2Score ?? e?.score2 ?? 0);
    const winnerId = e?.winnerId || (p1Score > p2Score ? "p1" : (p2Score > p1Score ? "p2" : "tie"));
    const winnerName = winnerId === "p1" ? "Igrač 1" : (winnerId === "p2" ? "Igrač 2" : "Neriješeno");
    return {
      ...e,
      players: [
        { id: "p1", name: "Igrač 1", color: "#ffd166", score: p1Score, points: p1Score },
        { id: "p2", name: "Igrač 2", color: "#2ec4b6", score: p2Score, points: p2Score }
      ],
      winnerId,
      winnerName
    };
  }

  function resolveAutoWinner(players) {
    if (!players.length) return { winnerId: "tie", winnerName: "Neriješeno" };
    const maxScore = Math.max(...players.map((p) => Number(p.score || 0)));
    const top = players.filter((p) => Number(p.score || 0) === maxScore);
    if (top.length === 1) {
      return { winnerId: top[0].id, winnerName: top[0].name };
    }
    return { winnerId: "tie", winnerName: "Neriješeno" };
  }

  async function recordToHallOfFame(mode) {
    const d = state.duel;
    const isMatch = mode === "match";
    const playersList = (isMatch ? getActivePlayers() : getRoundPlayers()).map((p) => {
      const sc = getPlayerScore(p.id);
      return {
        id: p.id,
        name: p.name,
        color: p.color,
        score: isMatch ? sc.wins : sc.round,
        points: isMatch ? sc.total : sc.round
      };
    });
    const { winnerId, winnerName } = resolveAutoWinner(playersList);

    const entry = {
      id: `hof-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: Date.now(),
      dateText: new Date().toLocaleString("hr-HR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
      }),
      kind: isMatch ? "Meč" : `Runda ${d.roundNumber}`,
      topic: getTopicLabel(d.topic),
      topicId: d.topic,
      players: playersList,
      winnerId,
      winnerName,
      winner: winnerId
    };

    state.hallOfFame = [entry, ...(state.hallOfFame || [])];
    if (isMatch) {
      d.matchSavedToHof = true;
      d.lastMatchHofId = entry.id;
    } else {
      d.roundSavedToHof = true;
      d.lastRoundHofId = entry.id;
    }
    saveState();

    await postListApi("./api/hof", { entry });
    playSfx("win");
    renderDuelView();
  }

  async function deleteHofEntry(entryId, skipConfirm = false) {
    if (!entryId) return;
    if (!skipConfirm && !window.confirm("Obrisati ovaj upis iz Hall of Famea?")) return;
    state.hallOfFame = (state.hallOfFame || []).filter((e) => e.id !== entryId);
    if (editingHofId === entryId) editingHofId = null;
    if (state.duel.lastRoundHofId === entryId) {
      state.duel.roundSavedToHof = false;
      state.duel.lastRoundHofId = "";
    }
    if (state.duel.lastMatchHofId === entryId) {
      state.duel.matchSavedToHof = false;
      state.duel.lastMatchHofId = "";
    }
    saveState();
    renderDuelView();
    await postListApi("./api/hof", { action: "delete", id: entryId });
  }

  async function clearAllHallOfFame() {
    state.hallOfFame = [];
    state.duel.roundSavedToHof = false;
    state.duel.matchSavedToHof = false;
    state.duel.lastRoundHofId = "";
    state.duel.lastMatchHofId = "";
    editingHofId = null;
    addingHofEntry = false;
    saveState();
    renderDuelView();
    await postListApi("./api/hof", { action: "clear" });
  }

  async function cancelCurrentRound(fromRoundEnd = false) {
    const d = state.duel;
    const msg = fromRoundEnd
      ? `Poništiti zadnju rundu (Runda ${d.roundNumber}) i vratiti bodove i pobjedu na stanje prije runde?`
      : `Poništiti trenutnu rundu (Runda ${d.roundNumber})? Bodovi iz ove runde neće se računati.`;
    if (!window.confirm(msg)) return;

    stopDuelTimer();
    pauseDuelAudio();
    const roundPlayers = getRoundPlayers();
    if (fromRoundEnd) {
      const winners = getRoundWinners(roundPlayers);
      if (winners.length === 1) {
        const wsc = getPlayerScore(winners[0].id);
        wsc.wins = Math.max(0, wsc.wins - 1);
      }
      if (d.roundSavedToHof && d.lastRoundHofId) {
        await deleteHofEntry(d.lastRoundHofId, true);
      }
    }
    for (const p of roundPlayers) {
      const sc = getPlayerScore(p.id);
      sc.total -= sc.round;
      sc.round = 0;
    }
    d.roundNumber = Math.max(0, d.roundNumber - 1);
    d.roundPlayerIds = [];
    d.roundSavedToHof = false;
    d.lastRoundHofId = "";
    d.questions = [];
    d.currentIndex = 0;
    d.stealPhase = false;
    d.stealActorId = null;
    d.revealedHints = [];
    d.eliminatedOptions = [];
    d.wrongOptionIndices = [];
    d.answered = null;
    d.status = "idle";
    turnHistory = [];
    duelTimerQuestionKey = "";
    saveState();
    renderDuelView();
  }

  function renderHofForm(entry) {
    const norm = entry ? normalizeHofEntry(entry) : null;
    const isNew = !norm;
    const formPlayers = norm
      ? norm.players
      : getActivePlayers().map((p) => ({ id: p.id, name: p.name, color: p.color, score: 0, points: 0 }));
    const auto = resolveAutoWinner(formPlayers);
    const selectedWinner = isNew || norm.winnerId === auto.winnerId ? "auto" : norm.winnerId;

    const winnerOptionsHtml = [
      `<option value="auto" ${selectedWinner === "auto" ? "selected" : ""}>Automatski (po rezultatu)</option>`,
      ...formPlayers.map((p) => `<option value="${escapeHtml(p.id)}" ${selectedWinner === p.id ? "selected" : ""}>${escapeHtml(p.name)}</option>`),
      `<option value="tie" ${selectedWinner === "tie" ? "selected" : ""}>Neriješeno</option>`
    ].join("");

    const playerFieldsHtml = formPlayers.map((p) => `
      <div class="hof-edit-grid" data-hof-player-row="${escapeHtml(p.id)}" data-hof-player-name="${escapeHtml(p.name)}" data-hof-player-color="${escapeHtml(p.color)}">
        <div>
          <label class="hof-field-label">${escapeHtml(p.name)} rezultat (pob/bod)</label>
          <input class="input" data-hof-pscore="${escapeHtml(p.id)}" type="number" value="${escapeHtml(p.score)}" />
        </div>
        <div>
          <label class="hof-field-label">${escapeHtml(p.name)} bodovi (za zbroj)</label>
          <input class="input" data-hof-ppoints="${escapeHtml(p.id)}" type="number" value="${escapeHtml(p.points)}" />
        </div>
      </div>
    `).join("");

    return `
      <form class="hof-edit-box" id="hofEditForm" data-hof-form-id="${escapeHtml(norm?.id || "")}">
        <div style="font-size:0.82rem;font-weight:700;color:var(--accent);">
          ${isNew ? "➕ Ručni upis u Hall of Fame" : "✏️ Uredi upis u Hall of Fame"}
        </div>
        <div class="hof-edit-grid">
          <div>
            <label class="hof-field-label" for="hofEditKind">Oznaka</label>
            <input class="input" id="hofEditKind" type="text" value="${escapeHtml(norm?.kind || "Meč")}" placeholder="npr. Meč / Runda 1" />
          </div>
          <div>
            <label class="hof-field-label" for="hofEditWinner">Pobjednik</label>
            <select class="input" id="hofEditWinner">${winnerOptionsHtml}</select>
          </div>
        </div>
        <div>
          <label class="hof-field-label" for="hofEditTopic">Tema / napomena</label>
          <input class="input" id="hofEditTopic" type="text" value="${escapeHtml(norm?.topic || getTopicLabel(state.duel.topic))}" placeholder="Tema ili opis" />
        </div>
        ${playerFieldsHtml}
        <div class="action-row" style="margin-top:4px;">
          <button type="submit" class="btn btn-primary btn-sm">Spremi izmjene</button>
          <button type="button" class="btn btn-ghost btn-sm" id="cancelHofEditBtn">Odustani</button>
        </div>
      </form>
    `;
  }

  function computeHofStats(rawList) {
    const list = rawList.map(normalizeHofEntry);
    const byPlayer = new Map();
    const ensureStat = (p) => {
      if (!byPlayer.has(p.id)) {
        byPlayer.set(p.id, {
          id: p.id,
          name: p.name,
          color: p.color || "#ffd166",
          wins: 0,
          points: 0,
          games: 0,
          curStreak: 0,
          bestStreak: 0,
          musicWins: 0,
          filmWins: 0
        });
      }
      return byPlayer.get(p.id);
    };

    let ties = 0;
    const chrono = [...list].sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));

    for (const e of chrono) {
      const topicStr = `${e.topicId || ""} ${e.topic || ""}`.toLowerCase();
      const isMusic = /music|song|artist|glazb|pjesm|izvo/.test(topicStr);
      const isFilm = /film|quote|poster|citat|tv|serij/.test(topicStr);

      for (const p of e.players) {
        const st = ensureStat(p);
        st.games += 1;
        st.points += Number(p.points || 0);
        if (e.winnerId === p.id) {
          st.wins += 1;
          st.curStreak += 1;
          if (st.curStreak > st.bestStreak) st.bestStreak = st.curStreak;
          if (isMusic) st.musicWins += 1;
          else if (isFilm) st.filmWins += 1;
        } else {
          st.curStreak = 0;
        }
      }
      if (e.winnerId === "tie") ties += 1;
    }

    const ranked = Array.from(byPlayer.values()).sort((a, b) => b.wins - a.wins || b.points - a.points);
    return { entries: list, ranked, ties };
  }

  function renderHallOfFameCard() {
    const rawList = state.hallOfFame || [];
    const { entries: list, ranked, ties } = computeHofStats(rawList);

    let leaderText = "Još nema zabilježenih natjecanja";
    if (list.length > 0 && ranked.length > 0) {
      const topWins = ranked[0].wins;
      const topPlayers = ranked.filter((p) => p.wins === topWins);
      if (topPlayers.length === 1) {
        leaderText = `👑 Ukupno vodi: ${topPlayers[0].name} (${topWins} pob.)`;
      } else {
        leaderText = `🤝 Izjednačeni: ${topPlayers.map((p) => p.name).join(" & ")} (${topWins} pob.)`;
      }
    }

    const standingsSummary = ranked.length
      ? ranked.map((p) => `${p.name}: ${p.wins} pob (${p.points} bod)`).join(" • ") + (ties ? ` • Neriješeno: ${ties}` : "")
      : "Završi rundu ili meč i klikni Zabilježi.";

    const visibleLimit = showAllHof ? list.length : 10;
    const rowsHtml = list.slice(0, visibleLimit).map((e) => {
      if (editingHofId === e.id) {
        return renderHofForm(e);
      }

      const scoreSummary = e.players.map((p) => `${p.name} ${p.score}`).join(" : ");
      const hasExtraPts = e.players.some((p) => Number(p.points) !== Number(p.score));
      const ptsSuffix = hasExtraPts
        ? ` • (${e.players.map((p) => `${p.name} ${p.points}`).join(" : ")} bod)`
        : "";
      const badgeCls = e.winnerId === "tie" ? "" : "medium";
      const badgeText = e.winnerId === "tie" ? "Neriješeno" : `Pobjednik: ${e.winnerName}`;

      return `
        <div class="hof-row">
          <div style="min-width:0;flex:1;">
            <div class="hof-row-title">${escapeHtml(e.kind)} • ${escapeHtml(scoreSummary)}</div>
            <div class="hof-row-meta">${escapeHtml(e.dateText)} • ${escapeHtml(e.topic)}${escapeHtml(ptsSuffix)}</div>
          </div>
          <div class="hof-row-actions">
            <span class="badge ${badgeCls}">${escapeHtml(badgeText)}</span>
            <button type="button" class="hof-icon-btn" data-hof-edit="${escapeHtml(e.id)}" title="Uredi upis">✏️</button>
            <button type="button" class="hof-icon-btn danger" data-hof-delete="${escapeHtml(e.id)}" title="Obriši upis">🗑️</button>
          </div>
        </div>
      `;
    }).join("");

    const statsGridHtml = list.length > 0 && ranked.length > 0
      ? `
        <div class="stats-grid">
          <div class="stat-tile">
            <div class="stat-num">${escapeHtml(ranked.map((p) => Math.round(p.points / (p.games || 1))).join(" : "))}</div>
            <div class="stat-label">Prosjek bodova (${escapeHtml(ranked.map((p) => p.name).join(" : "))})</div>
          </div>
          <div class="stat-tile">
            <div class="stat-num">🔥 ${escapeHtml(ranked.map((p) => p.bestStreak).join(" : "))}</div>
            <div class="stat-label">Najdulji niz pobjeda</div>
          </div>
          <div class="stat-tile">
            <div class="stat-num">🎵 ${escapeHtml(ranked.map((p) => p.musicWins).join(" : "))}</div>
            <div class="stat-label">Pobjede u glazbi</div>
          </div>
          <div class="stat-tile">
            <div class="stat-num">🎬 ${escapeHtml(ranked.map((p) => p.filmWins).join(" : "))}</div>
            <div class="stat-label">Pobjede u film/TV</div>
          </div>
        </div>
      `
      : "";

    return `
      <div class="card">
        <div class="card-meta">
          <strong>🏆 Hall of Fame (${list.length})</strong>
          <div class="hof-row-actions">
            <button type="button" class="btn btn-secondary btn-sm" id="toggleAddHofBtn">
              ${addingHofEntry ? "Zatvori" : "➕ Ručni upis"}
            </button>
          </div>
        </div>
        <div class="hof-leader">
          <div>
            <div style="font-weight:800;font-size:0.95rem;">${escapeHtml(leaderText)}</div>
            <div style="font-size:0.76rem;color:var(--muted);margin-top:2px;">
              ${escapeHtml(standingsSummary)}
            </div>
          </div>
        </div>
        ${statsGridHtml}
        <div class="hof-list">
          ${addingHofEntry ? renderHofForm(null) : ""}
          ${rowsHtml || (!addingHofEntry ? '<div style="font-size:0.84rem;color:var(--muted);padding:6px 2px;">Završi rundu ili meč i klikni "Zabilježi u Hall of Fame" da uđe u trajnu statistiku.</div>' : "")}
        </div>
        ${
          list.length > 10
            ? `<div style="margin-top:10px;text-align:center;">
                 <button type="button" class="btn btn-ghost btn-sm" id="toggleShowAllHofBtn">
                   ${showAllHof ? "Prikaži zadnjih 10" : `Prikaži sve (${list.length})`}
                 </button>
               </div>`
            : ""
        }
        <div class="action-row" style="justify-content:space-between;border-top:1px solid var(--border);padding-top:12px;">
          <div class="hof-row-actions">
            <button type="button" class="btn btn-secondary btn-sm" id="exportHofBtn" ${list.length ? "" : "disabled"}>💾 Izvezi JSON</button>
            <button type="button" class="btn btn-secondary btn-sm" id="importHofBtn">📂 Uvezi JSON</button>
            <input type="file" id="importHofInput" accept=".json,application/json" class="hidden" />
          </div>
          ${list.length ? `<button type="button" class="btn btn-danger btn-sm" id="clearHofCardBtn">🗑️ Isprazni sve</button>` : ""}
        </div>
      </div>
    `;
  }

  function renderCustomQuestionsCard() {
    const list = state.customQuestions || [];
    const used = state.duel.usedIds || {};
    const formFieldsHtml = customFormType === "quote"
      ? `
        <div>
          <label class="hof-field-label" for="customQuoteText">Filmski citat *</label>
          <input class="input" id="customQuoteText" type="text" placeholder="npr. Say hello to my little friend!" required />
        </div>
        <div class="hof-edit-grid">
          <div>
            <label class="hof-field-label" for="customQuoteMovie">Naziv filma *</label>
            <input class="input" id="customQuoteMovie" type="text" placeholder="npr. Scarface" required />
          </div>
          <div>
            <label class="hof-field-label" for="customQuoteYear">Godina (opcionalno)</label>
            <input class="input" id="customQuoteYear" type="text" placeholder="npr. 1983" />
          </div>
        </div>
        <div class="hof-edit-grid">
          <div>
            <label class="hof-field-label" for="customQuoteGenre">Žanr (opcionalno)</label>
            <input class="input" id="customQuoteGenre" type="text" placeholder="npr. Crime / Drama" />
          </div>
          <div>
            <label class="hof-field-label" for="customQuoteHint">Dodatni hint (opcionalno)</label>
            <input class="input" id="customQuoteHint" type="text" placeholder="npr. Al Pacino" />
          </div>
        </div>
      `
      : `
        <div>
          <label class="hof-field-label" for="customTriviaQuestion">Pitanje *</label>
          <input class="input" id="customTriviaQuestion" type="text" placeholder="npr. Kako se zove naš omiljeni kafić?" required />
        </div>
        <div class="hof-edit-grid">
          <div>
            <label class="hof-field-label" for="customTriviaCorrect">Točan odgovor *</label>
            <input class="input" id="customTriviaCorrect" type="text" placeholder="Točan odgovor" required />
          </div>
          <div>
            <label class="hof-field-label" for="customTriviaCat">Kategorija (opcionalno)</label>
            <input class="input" id="customTriviaCat" type="text" placeholder="npr. Naš kviz" />
          </div>
        </div>
        <div class="hof-edit-grid">
          <div>
            <label class="hof-field-label" for="customTriviaWrong1">Krivi odgovor 1 *</label>
            <input class="input" id="customTriviaWrong1" type="text" placeholder="Netočna opcija 1" required />
          </div>
          <div>
            <label class="hof-field-label" for="customTriviaWrong2">Krivi odgovor 2</label>
            <input class="input" id="customTriviaWrong2" type="text" placeholder="Netočna opcija 2" />
          </div>
        </div>
        <div>
          <label class="hof-field-label" for="customTriviaWrong3">Krivi odgovor 3</label>
          <input class="input" id="customTriviaWrong3" type="text" placeholder="Netočna opcija 3" />
        </div>
      `;

    const rowsHtml = list.map((c) => {
      const uid = `custom-${c.id}`;
      const isUsed = Boolean(used[uid]);
      const title = c.kind === "quote"
        ? `🎬 “${c.quote}”`
        : `❓ ${c.question}`;
      const meta = c.kind === "quote"
        ? `${c.movie}${c.year ? ` (${c.year})` : ""}`
        : `Točno: ${c.correctAnswer} • ${(c.options || []).length} opcija`;

      return `
        <div class="hof-row">
          <div style="min-width:0;flex:1;">
            <div class="hof-row-title">${escapeHtml(title)}</div>
            <div class="hof-row-meta">${escapeHtml(meta)}</div>
          </div>
          <div class="hof-row-actions">
            <span class="badge ${isUsed ? "" : "solved"}">${isUsed ? "Odigrano" : "Novo"}</span>
            ${isUsed ? `<button type="button" class="hof-icon-btn" data-custom-requeue="${escapeHtml(c.id)}" title="Vrati u igru">🔄</button>` : ""}
            <button type="button" class="hof-icon-btn danger" data-custom-delete="${escapeHtml(c.id)}" title="Obriši pitanje">🗑️</button>
          </div>
        </div>
      `;
    }).join("");

    return `
      <div class="card">
        <div class="card-meta">
          <strong>✍️ Naša interna pitanja (${list.length})</strong>
          <span style="font-size:0.75rem;color:var(--muted);">Ulaze u temu "Naša pitanja" i "Sve (Mix)"</span>
        </div>
        <div class="action-row" style="margin-top:0;margin-bottom:10px;">
          <button type="button" class="chip ${customFormType === "quote" ? "active" : ""}" data-custom-type="quote">🎬 Filmski citat</button>
          <button type="button" class="chip ${customFormType === "trivia" ? "active" : ""}" data-custom-type="trivia">❓ Kviz (2–4 opcije)</button>
        </div>
        <form class="hof-edit-box" id="customQuestionForm">
          ${formFieldsHtml}
          <div class="action-row" style="margin-top:4px;">
            <button type="submit" class="btn btn-primary btn-sm">➕ Dodaj pitanje</button>
          </div>
        </form>
        <div class="hof-list" style="margin-top:12px;">
          ${rowsHtml || '<div style="font-size:0.84rem;color:var(--muted);padding:6px 2px;">Još niste dodali vlastita pitanja. Dodajte interne fore, citate ili kviz pitanja iznad!</div>'}
        </div>
      </div>
    `;
  }

  function renderTabBar() {
    const hofCount = (state.hallOfFame || []).length;
    const customCount = (state.customQuestions || []).length;
    return `
      <div class="tab-bar" role="tablist">
        <button type="button" class="tab-btn ${activeTab === "play" ? "active" : ""}" data-tab="play">🎮 Igra</button>
        <button type="button" class="tab-btn ${activeTab === "hof" ? "active" : ""}" data-tab="hof">🏆 Hall of Fame (${hofCount})</button>
        <button type="button" class="tab-btn ${activeTab === "custom" ? "active" : ""}" data-tab="custom">✍️ Pitanja (${customCount})</button>
      </div>
    `;
  }

  function renderDuelView() {
    renderHeader();
    const container = document.getElementById("view-duel");
    const d = state.duel;
    const scoreboardHtml = renderDuelScoreboard();
    const errorHtml = duelError ? `<div class="notice-box">${escapeHtml(duelError)}</div>` : "";

    if (d.status !== "playing") {
      stopDuelTimer();
      pauseDuelAudio();
      const tabBarHtml = renderTabBar();
      let mainBodyHtml = "";

      if (activeTab === "hof") {
        mainBodyHtml = renderHallOfFameCard();
      } else if (activeTab === "custom") {
        mainBodyHtml = renderCustomQuestionsCard();
      } else if (d.status === "round_end") {
        const roundPlayers = getRoundPlayers();
        const roundWinners = getRoundWinners(roundPlayers);
        const winnerTitle = roundWinners.length === 1
          ? `🏆 ${roundWinners[0].name} osvaja rundu ${d.roundNumber}!`
          : `🤝 Runda ${d.roundNumber} je neriješena (${roundWinners.map((p) => p.name).join(" & ")})!`;
        const roundScoreLine = roundPlayers
          .map((p) => `<strong>${escapeHtml(p.name)} ${getPlayerScore(p.id).round}</strong>`)
          .join(" — ");
        const matchWinsLine = getActivePlayers()
          .map((p) => getPlayerScore(p.id).wins)
          .join(":");
        const champion = getChampionPlayer();
        const championBannerHtml = champion
          ? `<div class="champion-banner">🎉 PRVAK MEČA: ${escapeHtml(champion.name.toUpperCase())} (${escapeHtml(matchWinsLine)})!</div>`
          : "";

        mainBodyHtml = `
          <div class="card duel-summary">
            ${championBannerHtml}
            <div class="badge">Runda ${d.roundNumber} završena</div>
            <div class="duel-winner">${escapeHtml(winnerTitle)}</div>
            <div style="color:var(--muted);font-size:0.9rem;">
              Rezultat runde: ${roundScoreLine}
            </div>
            <div class="action-row" style="justify-content:center;margin-top:14px;">
              <button type="button" class="btn ${d.roundSavedToHof || champion ? "btn-secondary" : "btn-primary"} btn-sm" id="saveRoundHofBtn" ${d.roundSavedToHof ? "disabled" : ""}>
                ${d.roundSavedToHof ? "✅ Runda u Hall of Fame" : "🏆 Zabilježi rundu"}
              </button>
              ${
                d.roundNumber > 1 || champion
                  ? `<button type="button" class="btn ${champion && !d.matchSavedToHof ? "btn-primary" : "btn-secondary"} btn-sm" id="saveMatchHofBtn" ${d.matchSavedToHof ? "disabled" : ""}>
                       ${d.matchSavedToHof ? "✅ Meč zabilježen" : `🏅 Zabilježi meč (${escapeHtml(matchWinsLine)})`}
                     </button>`
                  : ""
              }
              <button type="button" class="btn btn-danger btn-sm" id="cancelEndedRoundBtn">
                ↩️ Poništi rundu
              </button>
            </div>
            ${
              champion
                ? `<div style="margin-top:12px;">
                     <button type="button" class="btn btn-secondary btn-sm" id="startFreshMatchFromSummaryBtn">🔄 Započni novi meč (0:0)</button>
                   </div>`
                : ""
            }
          </div>
          ${renderDuelSetupCard(champion ? `Nastavi dalje (Runda ${d.roundNumber + 1})` : `Pokreni rundu ${d.roundNumber + 1}`)}
        `;
      } else {
        mainBodyHtml = renderDuelSetupCard(`Započni rundu ${d.roundNumber + 1}`);
      }

      container.innerHTML = `
        ${scoreboardHtml}
        ${tabBarHtml}
        ${errorHtml}
        ${mainBodyHtml}
      `;
      bindDuelSetupEvents();
      return;
    }

    const q = d.questions[d.currentIndex];
    if (!q) {
      d.status = "idle";
      saveState();
      renderDuelView();
      return;
    }

    const turnPlayer = getDuelTurnPlayer();
    const activeActor = getDuelActiveActor();
    const waitingClaim = isWaitingForStealClaim();
    const actorName = activeActor ? activeActor.name : turnPlayer.name;
    const isAnswered = Boolean(d.answered);
    const worthPts = computeDuelWorth(q);
    const currentQKey = getQuestionTimerKey();
    const hasValidHintVal = (val) => Boolean(val && val !== "N/A" && val !== "Nepoznato");

    let preservedAudio = null;
    let preservedAudioPlaying = false;
    const existingAudio = document.getElementById("duelAudio");
    if (existingAudio && !isAnswered && existingAudio.dataset.qKey === currentQKey && existingAudio.src) {
      preservedAudioPlaying = !existingAudio.paused;
      existingAudio.remove();
      preservedAudio = existingAudio;
    } else if (existingAudio && !existingAudio.paused) {
      existingAudio.pause();
    }

    let questionBodyHtml = "";
    if (!q.options) {
      let hintDefs = [];
      let promptHtml = "";
      let inputPlaceholder = `${actorName}: upiši naziv filma...`;

      if (q.kind === "quote") {
        const yg = [q.year, q.genre].filter(hasValidHintVal).join(" • ");
        hintDefs = [
          { key: "yearGenre", label: "Godina i žanr", value: yg, cost: 15 },
          { key: "cast", label: "Glumci", value: (q.cast || []).join(", "), cost: 15 },
          { key: "director", label: "Redatelj", value: q.director || "", cost: 15 },
          { key: "tagline", label: "Tagline", value: q.tagline || "", cost: 15 }
        ].filter((h) => hasValidHintVal(h.value));
        promptHtml = `<div class="quote-text">“${escapeHtml(q.quote)}”</div>`;
      } else if (q.kind === "poster") {
        const sharpenCount = (d.revealedHints.includes("sharpen1") ? 1 : 0) + (d.revealedHints.includes("sharpen2") ? 1 : 0);
        const blurPx = isAnswered ? 0 : sharpenCount >= 2 ? 4 : sharpenCount === 1 ? 10 : 18;
        const yg = [q.year, q.genre].filter(hasValidHintVal).join(" • ");
        hintDefs = [
          { key: "sharpen1", label: "Izoštri sliku 1", value: "Slika izoštrena", cost: 20 },
          { key: "sharpen2", label: "Izoštri sliku 2", value: "Slika jako izoštrena", cost: 20 },
          { key: "yearGenre", label: "Godina i žanr", value: yg, cost: 15 },
          { key: "director", label: "Redatelj", value: q.director || "", cost: 15 }
        ].filter((h) => h.key.startsWith("sharpen") || hasValidHintVal(h.value));
        promptHtml = `
          <div class="poster-stage">
            <img class="poster-img" src="${escapeHtml(q.posterUrl)}" alt="Filmski poster" style="filter: blur(${blurPx}px);" />
          </div>
        `;
      } else {
        const yg = [q.year, q.genre].filter(hasValidHintVal).join(" • ");
        hintDefs = [
          { key: "artist", label: "Izvođač", value: q.artist || "", cost: 30 },
          { key: "yearGenre", label: "Godina i žanr", value: yg, cost: 15 },
          { key: "album", label: "Album", value: q.album || "", cost: 15 }
        ].filter((h) => hasValidHintVal(h.value));
        promptHtml = `
          <div class="audio-box">
            <div style="font-size:0.86rem;font-weight:700;color:var(--accent);">🎵 Poslušaj isječak i pogodi NAZIV PJESME:</div>
            <audio id="duelAudio" data-q-key="${escapeHtml(currentQKey)}" controls preload="auto" src="${escapeHtml(q.previewUrl)}"></audio>
          </div>
        `;
        inputPlaceholder = `${actorName}: upiši naziv pjesme...`;
      }

      const hintsHtml = hintDefs
        .map((h) => {
          const shown = isAnswered || d.revealedHints.includes(h.key);
          return `
            <button type="button" class="hint-btn ${shown ? "revealed" : ""}" data-duel-hint="${h.key}" ${shown ? "disabled" : ""}>
              <div class="hint-label">
                <span>${escapeHtml(h.label)}</span>
                <span>${shown ? "Otkriveno" : `-${h.cost} bod`}</span>
              </div>
              <div class="hint-value">${shown ? escapeHtml(h.value) : "Klikni za hint"}</div>
            </button>
          `;
        })
        .join("");

      questionBodyHtml = `
        <div class="card-meta">
          <span class="badge">${escapeHtml(q.categoryLabel)}</span>
          <span>Vrijedi <strong>${worthPts} bod</strong>${d.stealPhase ? " (50% krađa)" : ""}</span>
        </div>
        ${promptHtml}
        <div class="hints-grid">${hintsHtml}</div>
        ${
          isAnswered
            ? `<div class="feedback ${d.answered.correct ? "ok" : "err"}">${escapeHtml(d.answered.feedbackText)}</div>`
            : waitingClaim
              ? ""
              : `
              <form class="guess-form" id="duelGuessForm">
                <div class="guess-wrap">
                  <input class="input" id="duelGuessInput" type="text" placeholder="${escapeHtml(inputPlaceholder)}" autocomplete="off" />
                  <div id="duelAutocompleteList" class="autocomplete-list hidden" role="listbox"></div>
                </div>
                <button class="btn btn-primary" type="submit">Pogodi</button>
              </form>
              <div class="card-actions">
                <button type="button" class="btn btn-ghost btn-sm" id="duelSkipBtn">
                  ${d.stealPhase ? "Odustani bez kazne (0 bod)" : (d.stealEnabled ? "Preskoči (daj krađu)" : "Preskoči / Otkrij (0 bod)")}
                </button>
              </div>
            `
        }
      `;
    } else {
      const can5050 = q.options.length > 2 && d.eliminatedOptions.length === 0 && !isAnswered && !d.stealPhase;
      const fiftyCost = q.options.length >= 6 ? 35 : 30;
      const isTwoCol = q.options.length >= 6;
      const audioPromptHtml = q.previewUrl
        ? `
          <div class="audio-box">
            <div style="font-size:0.86rem;font-weight:700;color:var(--accent);">🎵 Poslušaj isječak i odaberi odgovor:</div>
            <audio id="duelAudio" data-q-key="${escapeHtml(currentQKey)}" controls preload="auto" src="${escapeHtml(q.previewUrl)}"></audio>
          </div>
        `
        : "";
      const songMetaHintShown = isAnswered || d.revealedHints.includes("songMeta");
      const songMetaHintBtn = q.kind === "song_year"
        ? `
          <div class="hints-grid" style="grid-template-columns:1fr;margin-bottom:4px;">
            <button type="button" class="hint-btn ${songMetaHintShown ? "revealed" : ""}" data-duel-hint="songMeta" ${songMetaHintShown || waitingClaim ? "disabled" : ""}>
              <div class="hint-label">
                <span>Hint: Izvođač &amp; Naziv pjesme</span>
                <span>${songMetaHintShown ? "Otkriveno" : "-25 bod"}</span>
              </div>
              <div class="hint-value">${songMetaHintShown ? escapeHtml(`${q.artist} — ${q.title}`) : "Klikni za hint"}</div>
            </button>
          </div>
        `
        : "";

      const optionsHtml = q.options
        .map((opt, idx) => {
          const isEliminated = d.eliminatedOptions.includes(idx);
          const isPrevWrong = d.wrongOptionIndices.includes(idx);
          let cls = "";
          if (isAnswered) {
            if (idx === q.correctIndex) cls = "correct";
            else if (idx === d.answered.chosenIndex && !d.answered.correct) cls = "wrong";
            else if (isPrevWrong) cls = "wrong";
          } else if (isEliminated || isPrevWrong) {
            cls = "eliminated";
          }
          return `
            <button type="button" class="option-btn ${cls}" data-duel-option="${idx}" ${isAnswered || isEliminated || isPrevWrong || waitingClaim ? "disabled" : ""}>
              ${escapeHtml(opt)}
            </button>
          `;
        })
        .join("");

      questionBodyHtml = `
        <div class="card-meta">
          <span class="badge">${escapeHtml(q.categoryLabel)} • ${escapeHtml(q.difficulty || "Mix")}</span>
          <span>Vrijedi <strong>${worthPts} bod</strong>${d.stealPhase ? " (50% krađa)" : ""}</span>
        </div>
        <div class="quote-text" style="font-family:inherit;font-size:1.12rem;font-weight:700;">${escapeHtml(q.question)}</div>
        ${audioPromptHtml}
        ${songMetaHintBtn}
        <div class="options-grid ${isTwoCol ? "two-col" : ""}">${optionsHtml}</div>
        ${
          isAnswered
            ? `<div class="feedback ${d.answered.correct ? "ok" : "err"}">${escapeHtml(d.answered.feedbackText)}</div>`
            : waitingClaim
              ? ""
              : `
              <div class="card-actions">
                ${can5050 ? `<button type="button" class="btn btn-secondary btn-sm" id="duel5050Btn">50/50 Pomoć (-${fiftyCost} bod)</button>` : `<span></span>`}
                ${d.stealPhase ? `<button type="button" class="btn btn-ghost btn-sm" id="duelSkipBtn">Odustani bez kazne (0 bod)</button>` : ""}
              </div>
            `
        }
      `;
    }

    const roundPlayers = getRoundPlayers();
    const stealClaimHtml = waitingClaim
      ? `
        <div class="steal-claim-box">
          <div style="font-weight:800;color:var(--accent-2);font-size:0.9rem;">
            ⚡ KRAĐA (+${worthPts} bod, promašaj = -25 bod)! Tko želi pokušati?
          </div>
          <div class="steal-claim-grid">
            ${roundPlayers
              .filter((p) => p.id !== turnPlayer.id)
              .map((p) => `
                <button type="button" class="btn btn-secondary btn-sm" data-claim-steal="${escapeHtml(p.id)}" style="border-color:${escapeHtml(p.color)};">
                  <span class="player-dot" style="background:${escapeHtml(p.color)};"></span>${escapeHtml(p.name)} krade
                </button>
              `)
              .join("")}
            <button type="button" class="btn btn-ghost btn-sm" id="nobodyStealsBtn">Nitko ne krade (0 bod)</button>
          </div>
        </div>
      `
      : "";

    const questionTotalTime = getQuestionTimeLimit(q);
    const timerHtml = questionTotalTime && !isAnswered && !waitingClaim
      ? `
        <div class="timer-wrap">
          <div class="timer-row">
            <span>${d.stealPhase ? "Vrijeme za krađu" : "Preostalo vrijeme"}</span>
            <span id="duelTimerText">⏱ ${questionTotalTime}s</span>
          </div>
          <div class="timer-track"><div id="duelTimerBar" class="timer-fill"></div></div>
        </div>
      `
      : "";

    const bannerCls = d.stealPhase ? "steal" : "active-turn";
    const bannerStyle = !d.stealPhase && activeActor ? `style="--player-color:${escapeHtml(activeActor.color)};"` : "";
    const bannerText = waitingClaim
      ? `⚡ PRILIKA ZA KRAĐU (+${worthPts} bod)`
      : d.stealPhase
        ? `⚡ KRAĐA! ${actorName.toUpperCase()}: +${worthPts} bod (promašaj = -25 bod)`
        : `⚡ NA REDU JE: ${actorName.toUpperCase()}`;

    container.innerHTML = `
      ${scoreboardHtml}
      ${errorHtml}
      <div class="turn-banner ${bannerCls}" ${bannerStyle}>
        <span>${escapeHtml(bannerText)}</span>
        <span>Runda ${d.roundNumber} • ${d.currentIndex + 1}/${d.questions.length}</span>
      </div>
      ${timerHtml}
      <div class="card quote-card">
        ${questionBodyHtml}
        ${stealClaimHtml}
        ${
          isAnswered
            ? `<div style="margin-top:14px;">
                 <button type="button" class="btn btn-primary" style="width:100%;" id="duelNextBtn">
                   ${d.currentIndex + 1 < d.questions.length ? "Sljedeće pitanje →" : "Završi rundu →"}
                 </button>
               </div>`
            : ""
        }
      </div>
      <div class="card-actions" style="margin-top:12px;">
        <div class="hof-row-actions">
          <button type="button" class="chip ${d.soundEnabled ? "active" : ""}" id="toggleSoundInlineBtn">
            ${d.soundEnabled ? "🔊 Zvuk ON" : "🔇 Zvuk OFF"}
          </button>
          ${turnHistory.length ? `<button type="button" class="btn btn-secondary btn-sm" id="undoTurnBtn">↩️ Vrati potez</button>` : ""}
        </div>
        <div class="hof-row-actions">
          <button type="button" class="btn btn-danger btn-sm" id="cancelRoundBtn">Poništi rundu</button>
          <button type="button" class="btn btn-ghost btn-sm" id="endRoundEarlyBtn">Završi ranije</button>
        </div>
      </div>
    `;

    if (preservedAudio) {
      const placeholder = document.getElementById("duelAudio");
      if (placeholder) {
        placeholder.replaceWith(preservedAudio);
        if (preservedAudioPlaying) {
          preservedAudio.play().catch(() => {});
        }
      }
    }

    bindDuelPlayEvents(q, activeActor || turnPlayer);
    startDuelTimerForQuestion(q);
  }

  function bindScoreboardEvents() {
    document.getElementById("toggleScoreAdjustBtn")?.addEventListener("click", () => {
      showScoreAdjust = !showScoreAdjust;
      renderDuelView();
    });

    document.querySelectorAll("[data-adj-player]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const playerId = btn.dataset.adjPlayer;
        const type = btn.dataset.adjType;
        const delta = Number(btn.dataset.adjDelta || 0);
        const sc = getPlayerScore(playerId);
        if (type === "win") {
          sc.wins = Math.max(0, sc.wins + delta);
        } else if (state.duel.status === "playing") {
          awardDuelPoints(playerId, delta);
        } else {
          sc.total += delta;
        }
        saveState();
        renderDuelView();
      });
    });
  }

  function bindDuelSetupEvents() {
    bindScoreboardEvents();

    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeTab = btn.dataset.tab;
        renderDuelView();
      });
    });

    document.querySelectorAll("[data-toggle-player]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.togglePlayer;
        const players = getSavedPlayers();
        const target = players.find((p) => p.id === id);
        if (!target) return;
        target.active = !target.active;
        syncRoundLengthForPlayers();
        saveState();
        renderDuelView();
        postListApi("./api/players", { action: "replace", entries: state.savedPlayers });
      });
    });

    document.getElementById("clearAllPlayersBtn")?.addEventListener("click", async () => {
      if (!state.savedPlayers.length) return;
      if (!window.confirm("Obrisati SVE igrače iz liste?")) return;
      state.savedPlayers = [];
      if (state.duel.status !== "playing") {
        state.duel.scores = {};
        state.duel.roundPlayerIds = [];
      }
      syncRoundLengthForPlayers();
      saveState();
      renderDuelView();
      await postListApi("./api/players", { action: "clear" });
    });

    document.querySelectorAll("[data-rename-player]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.renamePlayer;
        const players = getSavedPlayers();
        const target = players.find((p) => p.id === id);
        if (!target) return;
        const nextName = window.prompt("Novo ime igrača:", target.name);
        if (nextName === null) return;
        const trimmed = nextName.trim().slice(0, 20);
        if (!trimmed) return;
        const dup = players.find((p) => p.id !== id && normalizeTitle(p.name) === normalizeTitle(trimmed));
        if (dup) {
          window.alert(`Igrač "${dup.name}" već postoji.`);
          return;
        }
        target.name = trimmed;
        saveState();
        renderDuelView();
        await postListApi("./api/players", { action: "replace", entries: state.savedPlayers });
      });
    });

    document.querySelectorAll("[data-remove-player]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.removePlayer;
        const players = getSavedPlayers();
        const target = players.find((p) => p.id === id);
        if (!target) return;
        if (!window.confirm(`Obrisati igrača "${target.name}" iz spremljene liste?`)) return;
        state.savedPlayers = players.filter((p) => p.id !== id);
        if (state.duel.scores && state.duel.status !== "playing") {
          delete state.duel.scores[id];
        }
        syncRoundLengthForPlayers();
        saveState();
        renderDuelView();
        postListApi("./api/players", { action: "delete", id });
      });
    });

    document.getElementById("addPlayerForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = document.getElementById("newPlayerNameInput");
      const name = input?.value.trim() || "";
      if (!name) return;
      const existing = getSavedPlayers().find((p) => normalizeTitle(p.name) === normalizeTitle(name));
      if (existing) {
        existing.active = true;
        syncRoundLengthForPlayers();
        saveState();
        renderDuelView();
        await postListApi("./api/players", { action: "replace", entries: state.savedPlayers });
        return;
      }
      const newPlayer = {
        id: `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        name,
        color: PLAYER_PALETTE[state.savedPlayers.length % PLAYER_PALETTE.length],
        active: true
      };
      state.savedPlayers.push(newPlayer);
      getPlayerScore(newPlayer.id);
      syncRoundLengthForPlayers();
      saveState();
      renderDuelView();
      await postListApi("./api/players", { action: "replace", entries: state.savedPlayers });
    });

    document.querySelectorAll("[data-duel-topic]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.duel.topic = btn.dataset.duelTopic;
        saveState();
        renderDuelView();
      });
    });

    document.querySelectorAll("[data-duel-len]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.duel.roundLength = Number(btn.dataset.duelLen);
        saveState();
        renderDuelView();
      });
    });

    document.querySelectorAll("[data-duel-target]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.duel.targetWins = Number(btn.dataset.duelTarget);
        saveState();
        renderDuelView();
      });
    });

    document.querySelectorAll("[data-duel-timer]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.duel.timerSeconds = Number(btn.dataset.duelTimer);
        saveState();
        renderDuelView();
      });
    });

    document.getElementById("toggleStealBtn")?.addEventListener("click", () => {
      state.duel.stealEnabled = !state.duel.stealEnabled;
      saveState();
      renderDuelView();
    });

    document.getElementById("toggleSoundBtn")?.addEventListener("click", () => {
      state.duel.soundEnabled = !state.duel.soundEnabled;
      saveState();
      renderDuelView();
    });

    document.getElementById("startDuelRoundBtn")?.addEventListener("click", startNewDuelRound);
    document.getElementById("startFreshMatchFromSummaryBtn")?.addEventListener("click", () => {
      if (window.confirm("Započeti novi meč s rezultatom 0 : 0? (Odigrana pitanja ostaju zapamćena)")) {
        resetMatchOnly();
      }
    });

    document.getElementById("saveRoundHofBtn")?.addEventListener("click", () => recordToHallOfFame("round"));
    document.getElementById("saveMatchHofBtn")?.addEventListener("click", () => recordToHallOfFame("match"));
    document.getElementById("cancelEndedRoundBtn")?.addEventListener("click", () => cancelCurrentRound(true));

    document.getElementById("toggleResetPanelBtn")?.addEventListener("click", () => {
      showResetPanel = !showResetPanel;
      renderDuelView();
    });

    document.getElementById("resetMatchOnlyBtn")?.addEventListener("click", () => {
      if (window.confirm("Pokrenuti novi meč s rezultatom 0 : 0? (Povijest odigranih pitanja i Hall of Fame ostaju sačuvani)")) {
        resetMatchOnly();
      }
    });

    document.getElementById("resetUsedQuestionsBtn")?.addEventListener("click", () => {
      if (window.confirm("Resetirati popis odigranih pitanja? Pitanja će se ponovno moći pojavljivati.")) {
        state.duel.usedIds = {};
        state.duel.triviaQueue = [];
        state.duel.songQueue = [];
        state.duel.posterQueue = [];
        state.duel.opentdbToken = "";
        saveState();
        renderDuelView();
      }
    });

    const confirmClearHof = () => {
      if (window.confirm("Sigurno obrisati SVE upise iz Hall of Famea i postaviti ljestvicu na 0?")) {
        clearAllHallOfFame();
      }
    };
    document.getElementById("resetHofOnlyBtn")?.addEventListener("click", confirmClearHof);
    document.getElementById("clearHofCardBtn")?.addEventListener("click", confirmClearHof);

    document.getElementById("resetAllZeroBtn")?.addEventListener("click", async () => {
      if (window.confirm("PAŽNJA: Postaviti SVE na nulu (trenutni meč, povijest pitanja i cijeli Hall of Fame)?")) {
        const keepAudio = state.duel.audioVolume;
        const keepSound = state.duel.soundEnabled;
        state.duel = {
          ...structuredClone(defaultDuel),
          audioVolume: keepAudio,
          soundEnabled: keepSound
        };
        syncRoundLengthForPlayers();
        turnHistory = [];
        showScoreAdjust = false;
        showResetPanel = false;
        await clearAllHallOfFame();
      }
    });

    document.getElementById("toggleAddHofBtn")?.addEventListener("click", () => {
      addingHofEntry = !addingHofEntry;
      editingHofId = null;
      renderDuelView();
    });

    document.getElementById("toggleShowAllHofBtn")?.addEventListener("click", () => {
      showAllHof = !showAllHof;
      renderDuelView();
    });

    document.getElementById("exportHofBtn")?.addEventListener("click", () => {
      const payload = {
        version: 1,
        exportedAt: new Date().toISOString(),
        entries: state.hallOfFame || []
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `kviz-arena-hall-of-fame-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });

    document.getElementById("importHofBtn")?.addEventListener("click", () => {
      document.getElementById("importHofInput")?.click();
    });

    document.getElementById("importHofInput")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const rawEntries = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.entries) ? parsed.entries : null);
        if (!rawEntries) {
          window.alert("Neispravna JSON datoteka za Hall of Fame.");
          return;
        }
        const valid = rawEntries.filter((x) => x && typeof x === "object" && x.id && (x.winner || x.winnerId || Array.isArray(x.players)));
        if (!valid.length) {
          window.alert("U datoteci nema valjanih Hall of Fame upisa.");
          return;
        }
        const map = new Map();
        for (const item of [...(state.hallOfFame || []), ...valid]) {
          if (item?.id) map.set(item.id, item);
        }
        state.hallOfFame = Array.from(map.values()).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
        saveState();
        renderDuelView();
        await postListApi("./api/hof", { action: "replace", entries: state.hallOfFame });
      } catch {
        window.alert("Greška pri čitanju JSON datoteke.");
      } finally {
        e.target.value = "";
      }
    });

    document.querySelectorAll("[data-hof-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.hofEdit;
        editingHofId = editingHofId === id ? null : id;
        addingHofEntry = false;
        renderDuelView();
      });
    });

    document.querySelectorAll("[data-hof-delete]").forEach((btn) => {
      btn.addEventListener("click", () => {
        deleteHofEntry(btn.dataset.hofDelete, false);
      });
    });

    document.getElementById("cancelHofEditBtn")?.addEventListener("click", () => {
      editingHofId = null;
      addingHofEntry = false;
      renderDuelView();
    });

    document.getElementById("hofEditForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const targetId = form.dataset.hofFormId || "";
      const kind = document.getElementById("hofEditKind")?.value.trim() || "Meč";
      const topic = document.getElementById("hofEditTopic")?.value.trim() || "Ručni unos";
      const playersList = Array.from(form.querySelectorAll("[data-hof-player-row]")).map((row) => {
        const pid = row.dataset.hofPlayerRow;
        const pname = row.dataset.hofPlayerName || pid;
        const pcolor = row.dataset.hofPlayerColor || "#ffd166";
        const score = Number(row.querySelector(`[data-hof-pscore="${pid}"]`)?.value || 0);
        const points = Number(row.querySelector(`[data-hof-ppoints="${pid}"]`)?.value || 0);
        return { id: pid, name: pname, color: pcolor, score, points };
      });
      const winnerChoice = document.getElementById("hofEditWinner")?.value || "auto";
      const resolved = winnerChoice === "auto"
        ? resolveAutoWinner(playersList)
        : {
          winnerId: winnerChoice,
          winnerName: winnerChoice === "tie" ? "Neriješeno" : (playersList.find((p) => p.id === winnerChoice)?.name || winnerChoice)
        };

      let savedEntry = null;
      if (targetId) {
        state.hallOfFame = (state.hallOfFame || []).map((item) => {
          if (item.id !== targetId) return item;
          savedEntry = {
            ...item,
            kind,
            topic,
            players: playersList,
            winnerId: resolved.winnerId,
            winnerName: resolved.winnerName,
            winner: resolved.winnerId
          };
          return savedEntry;
        });
      } else {
        savedEntry = {
          id: `hof-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: Date.now(),
          dateText: new Date().toLocaleString("hr-HR", {
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit"
          }),
          kind,
          topic,
          players: playersList,
          winnerId: resolved.winnerId,
          winnerName: resolved.winnerName,
          winner: resolved.winnerId
        };
        state.hallOfFame = [savedEntry, ...(state.hallOfFame || [])];
      }

      editingHofId = null;
      addingHofEntry = false;
      saveState();
      renderDuelView();
      if (savedEntry) {
        await postListApi("./api/hof", { entry: savedEntry });
      }
    });

    document.querySelectorAll("[data-custom-type]").forEach((btn) => {
      btn.addEventListener("click", () => {
        customFormType = btn.dataset.customType;
        renderDuelView();
      });
    });

    document.getElementById("customQuestionForm")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      let entry = null;
      if (customFormType === "quote") {
        const quote = document.getElementById("customQuoteText")?.value.trim();
        const movie = document.getElementById("customQuoteMovie")?.value.trim();
        if (!quote || !movie) return;
        entry = {
          id: `cq-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: Date.now(),
          kind: "quote",
          quote,
          movie,
          year: document.getElementById("customQuoteYear")?.value.trim() || "",
          genre: document.getElementById("customQuoteGenre")?.value.trim() || "Naš citat",
          tagline: document.getElementById("customQuoteHint")?.value.trim() || ""
        };
      } else {
        const question = document.getElementById("customTriviaQuestion")?.value.trim();
        const correctAnswer = document.getElementById("customTriviaCorrect")?.value.trim();
        const seenOpts = new Set([normalizeTitle(correctAnswer)]);
        const wrong = [
          document.getElementById("customTriviaWrong1")?.value.trim(),
          document.getElementById("customTriviaWrong2")?.value.trim(),
          document.getElementById("customTriviaWrong3")?.value.trim()
        ].filter((opt) => {
          if (!opt) return false;
          const norm = normalizeTitle(opt);
          if (seenOpts.has(norm)) return false;
          seenOpts.add(norm);
          return true;
        });
        if (!question || !correctAnswer || !wrong.length) {
          window.alert("Unesi pitanje, točan odgovor i barem jedan različit netočan odgovor.");
          return;
        }
        entry = {
          id: `ct-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          timestamp: Date.now(),
          kind: "trivia",
          categoryLabel: document.getElementById("customTriviaCat")?.value.trim() || "Naše pitanje",
          question,
          correctAnswer,
          options: [correctAnswer, ...wrong]
        };
      }
      state.customQuestions = [entry, ...(state.customQuestions || [])];
      saveState();
      renderDuelView();
      await postListApi("./api/custom-questions", { entry });
    });

    document.querySelectorAll("[data-custom-delete]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.customDelete;
        if (!id || !window.confirm("Obrisati ovo vlastito pitanje?")) return;
        state.customQuestions = (state.customQuestions || []).filter((c) => c.id !== id);
        saveState();
        renderDuelView();
        await postListApi("./api/custom-questions", { action: "delete", id });
      });
    });

    document.querySelectorAll("[data-custom-requeue]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.customRequeue;
        if (!id) return;
        delete state.duel.usedIds[`custom-${id}`];
        saveState();
        renderDuelView();
      });
    });
  }

  function bindDuelPlayEvents(q, activeActor) {
    bindScoreboardEvents();
    const actorName = playerDisplayName(activeActor);

    const audioEl = document.getElementById("duelAudio");
    if (audioEl && !audioEl.dataset.volBound) {
      audioEl.dataset.volBound = "1";
      const savedVol = typeof state.duel.audioVolume === "number" ? state.duel.audioVolume : 0.2;
      audioEl.volume = Math.min(1, Math.max(0, savedVol));
      audioEl.addEventListener("volumechange", () => {
        state.duel.audioVolume = Number(audioEl.volume.toFixed(2));
        saveState();
      });
    }

    document.querySelectorAll("[data-duel-hint]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.duelHint;
        if (!state.duel.revealedHints.includes(key)) {
          pushTurnSnapshot();
          state.duel.revealedHints.push(key);
          saveState();
          renderDuelView();
        }
      });
    });

    document.getElementById("duel5050Btn")?.addEventListener("click", () => {
      pushTurnSnapshot();
      const wrongIndices = q.options
        .map((_, i) => i)
        .filter((i) => i !== q.correctIndex && !state.duel.wrongOptionIndices.includes(i));
      const removeCount = Math.max(1, Math.floor(q.options.length / 2));
      state.duel.eliminatedOptions = shuffleArray(wrongIndices).slice(0, removeCount);
      saveState();
      renderDuelView();
    });

    document.querySelectorAll("[data-duel-option]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.duelOption);
        const isCorrect = idx === q.correctIndex;
        if (isCorrect) {
          pushTurnSnapshot();
          stopDuelTimer();
          pauseDuelAudio();
          const pts = computeDuelWorth(q);
          awardDuelPoints(activeActor, pts);
          playSfx("correct");
          state.duel.answered = {
            correct: true,
            points: pts,
            chosenIndex: idx,
            feedbackText: `${state.duel.stealPhase ? "Ukrao! " : "Točno! "}${actorName} osvaja +${pts} bod.`
          };
          saveState();
          renderDuelView();
        } else {
          handleDuelMiss(q, `${actorName} je pogriješio!`, idx);
        }
      });
    });

    const duelGuessForm = document.getElementById("duelGuessForm");
    if (duelGuessForm) {
      const input = document.getElementById("duelGuessInput");
      const acList = document.getElementById("duelAutocompleteList");
      const mode = q.kind === "song" ? "song" : "movie";
      const submitGuess = bindTitleAutocomplete(input, acList, mode, () => {
        const guess = input.value.trim();
        if (!guess) return;
        const ok = q.kind === "song"
          ? isSongGuessCorrect(guess, q)
          : isGuessCorrect(guess, q);
        if (ok) {
          pushTurnSnapshot();
          stopDuelTimer();
          pauseDuelAudio();
          const pts = computeDuelWorth(q);
          awardDuelPoints(activeActor, pts);
          playSfx("correct");
          state.duel.answered = {
            correct: true,
            points: pts,
            feedbackText: `${state.duel.stealPhase ? "Ukrao! " : "Točno! "}${formatCorrectReveal(q)} — ${actorName} osvaja +${pts} bod.`
          };
          saveState();
          renderDuelView();
        } else {
          handleDuelMiss(q, `${actorName} nije pogodio!`);
        }
      });

      duelGuessForm.addEventListener("submit", (e) => {
        e.preventDefault();
        submitGuess();
      });
    }

    document.querySelectorAll("[data-claim-steal]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const claimId = btn.dataset.claimSteal;
        if (!claimId) return;
        pushTurnSnapshot();
        state.duel.stealActorId = claimId;
        duelTimerQuestionKey = "";
        playSfx("steal");
        saveState();
        renderDuelView();
      });
    });

    document.getElementById("nobodyStealsBtn")?.addEventListener("click", () => {
      handleDuelMiss(q, "Nitko nije pokušao ukrasti.", null, true);
    });

    document.getElementById("duelSkipBtn")?.addEventListener("click", () => {
      const isStealPass = Boolean(state.duel.stealPhase);
      handleDuelMiss(q, `${actorName} je ${isStealPass ? "odustao od krađe." : "preskočio!"}`, null, isStealPass);
    });

    document.getElementById("duelNextBtn")?.addEventListener("click", advanceDuelQuestion);
    document.getElementById("undoTurnBtn")?.addEventListener("click", undoLastTurn);

    document.getElementById("toggleSoundInlineBtn")?.addEventListener("click", () => {
      state.duel.soundEnabled = !state.duel.soundEnabled;
      saveState();
      renderDuelView();
    });

    document.getElementById("cancelRoundBtn")?.addEventListener("click", () => cancelCurrentRound(false));

    document.getElementById("endRoundEarlyBtn")?.addEventListener("click", finishCurrentRound);
  }

  // -------------------- PWA INSTALL & INIT --------------------

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    document.getElementById("installBanner")?.classList.remove("hidden");
  });

  document.getElementById("installBtn")?.addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    document.getElementById("installBanner")?.classList.add("hidden");
  });

  document.getElementById("dismissInstallBtn")?.addEventListener("click", () => {
    document.getElementById("installBanner")?.classList.add("hidden");
  });

  if ("serviceWorker" in navigator && window.location.protocol !== "file:") {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  renderDuelView();
  syncListFromServer("./api/players", "savedPlayers", null);
  syncListFromServer("./api/hof", "hallOfFame", (a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  syncListFromServer("./api/custom-questions", "customQuestions", (a, b) => (b.timestamp || 0) - (a.timestamp || 0));
})();
