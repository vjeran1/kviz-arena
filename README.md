# Kviz Arena — Tehnička i funkcionalna dokumentacija

**Kviz Arena** je mobilna web / PWA (Pass & Play) kviz aplikacija za **2 ili više igrača** na jednom uređaju, s podrškom za lokalni Python backend (bez vanjskih paketa) i trajno spremanje na disk u JSON datoteke.

- **Putanja projekta:** `c:\Projekti\Kviz`
- **Jezik sučelja:** Hrvatski (`lang="hr"`)
- **Način rada:** Vanilla HTML/CSS/JS + Python `http.server` (`server.py`, port `8080`) + PWA (`manifest.json`, `sw.js`)

---

## 1. Struktura datoteka

| Datoteka | Uloga |
| --- | --- |
| `index.html` | Glavna HTML ljuska (`#view-duel`, gornja traka `.topbar` sa semaforom `.score-pill`, PWA install banner `#installBanner`). |
| `styles.css` | Tamna mobilna tema, stilovi za semafor, čipove, kartice pitanja, autocomplete, audio player, zamućene postere, konfete, Hall of Fame i forme. |
| `app.js` | Cjelokupna logika igre, stanje (`localStorage` + sync sa serverom), dohvat pitanja, bodovanje, krađa, tajmer, Web Audio SFX, Hall of Fame, statistika, Undo i vlastita pitanja. |
| `quotes.js` | `window.BUILTIN_QUOTES` (24 ugrađena filmska citata s hintovima) i `window.MOVIE_CATALOG` (131 poznati film s godinama izlaska za lokalni autocomplete). |
| `server.py` | Lokalni višenitni Python HTTP poslužitelj (`ThreadingTCPServer`, port `8080`) koji poslužuje statične datoteke i `/api/*` rute. |
| `manifest.json` | PWA manifest (`Kviz Arena`, `display: "standalone"`, `orientation: "portrait"`). |
| `sw.js` | Service Worker (`CACHE_NAME = "kviz-arena-v5"`), network-first za app shell, zaobilazi `/api/` i vanjske domene. |
| `icon.svg` | SVG ikona aplikacije. |

### Datoteke koje `server.py` stvara na disku pri korištenju
- `players.json` — trajno spremljena lista igrača (`id`, `name`, `color`, `active`).
- `hall_of_fame.json` — trajna povijest zabilježenih rundi i mečeva.
- `custom_questions.json` — vlastiti filmski citati i kviz pitanja dodani u tabu `✍️ Pitanja`.

---

## 2. Pokretanje i instalacija

```powershell
python c:\Projekti\Kviz\server.py
```

## Testovi

```powershell
python -m unittest discover -s tests -v
node --check app.js
python -m py_compile server.py
```

## Besplatna javna objava

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/vjeran1/kviz-arena)

Javna instalacija:

- **Render aplikacija:** https://kviz-arena-dcch.onrender.com
- Besplatna instanca se može uspavati nakon neaktivnosti i ponovno pokrenuti pri sljedećem posjetu.

Najjednostavnija opcija za ovaj projekt je **Render Web Service**:

1. Napravi GitHub repozitorij i u njega prebaci ovu mapu.
2. Na `render.com` odaberi **New > Blueprint** i poveži repozitorij.
3. Render će pročitati [render.yaml](/C:/Projekti/Kviz/render.yaml) i Dockerfile.
4. Za trajno spremanje podataka dodaj persistent disk na `/data` i postavi `DATA_DIR=/data`.
5. Render će dati javnu `https://...onrender.com` adresu.

Ova konfiguracija namjerava koristiti Python 3.14 i ne zahtijeva vanjske Python pakete.

- Na računalu: `http://localhost:8080`
- Na mobitelu (ista Wi-Fi mreža): `http://<IP-adresa-PC-a>:8080`
- Ako Service Worker drži staru verziju u pregledniku: tvrdo osvježavanje (`Ctrl + Shift + R`).
- **Fallback bez `server.py`:** Ako se aplikacija poslužuje statično bez `server.py`, `checkLocalApi()` vraća `false`. Aplikacija i dalje radi koristeći `localStorage`, OpenTDB i iTunes JSONP (`searchItunesJsonp`), ali se podaci ne spremaju na disk u `.json` datoteke i pretraga filmova nema IMDb sugestije.

---

## 3. Pravila igre i mehanika

### Igrači i rotacija
- Svi igrači mogu se slobodno uključivati/isključivati (`[data-toggle-player]`), preimenovati (`[data-rename-player]`), pojedinačno brisati (`[data-remove-player]`) ili obrisati odjednom (`#clearAllPlayersBtn`). Za pokretanje runde potreban je barem 1 aktivan igrač (krađa je aktivna kad igraju 2+ igrača).
- **Duljina runde** (`getAllowedRoundLengths`):
  - 0 igrača: zadano `6`, `10`, `14`; 1 igrač: `5`, `8`, `12`
  - 2 igrača: `6`, `10` ili `14` pitanja
  - $N \ge 3$ igrača: $2N$, $3N$ ili $4N$ pitanja
- Početni igrač svake runde rotira se u krugu: `startingPlayerIndex = (roundNumber - 1) % roundPlayers.length`.
- Pobjedu u rundi (za cilj meča: `Slobodno`, `Do 3 🏆`, `Do 5 🏆`, `Do 7 🏆`) osvaja samo igrač s jedinstvenim najvećim brojem bodova u rundi (`getRoundWinners`). U slučaju izjednačenja na vrhu, nitko ne dobiva pobjedu runde.

### Teme (`TOPICS` u `app.js`)
- `mix` (**Sve (Mix)**): audio pjesme, izvođač (6 opcija), godina pjesme (6 opcija), zamućeni posteri, filmski citati, vlastita pitanja + OpenTDB (film, glazba, TV serije).
- `music_mix` (**Glazba Mix**): 75% audio varijanti (`song`, `artist_mc`, `song_year`) + OpenTDB glazbeni kviz.
- `songs` (**Pogodi pjesmu**): 30s audio isječak + slobodan upis uz autocomplete.
- `artists` (**Izvođač (6)**): 30s audio isječak + 6 ponuđenih izvođača (`buildArtistMcItem`).
- `song_years` (**Godina pjesme**): 30s audio isječak + 6 bliskih godina (`buildSongYearItem`).
- `posters` (**Zamućeni posteri**): poster počinje zamućen (`18px`) + slobodan upis filma uz autocomplete.
- `film` (**Filmovi**): zamućeni posteri, filmski citati, godina filma (6 opcija, `buildMovieYearItem`) i OpenTDB filmski kviz.
- `tv` (**TV Serije**): OpenTDB kategorija `14`.
- `pub` (**Pub Kviz**): OpenTDB kategorije `15` (Videoigre), `9` (Opće znanje), `21` (Sport), `22` (Geografija), `23` (Povijest).
- `quotes` (**Samo citati**): ugrađeni citati (`BUILTIN_QUOTES`) + vlastiti citati.
- `custom` (**Naša pitanja**): isključivo pitanja i citati iz `state.customQuestions`.

### Bodovanje i hintovi (`computeDuelWorth`)
- **Slobodan upis (`song`, `quote`, `poster`):** početno **150 bod** (min. **40 bod**):
  - `song`: `artist` (-30), `yearGenre` (-15), `album` (-15)
  - `quote`: `yearGenre` (-15), `cast` (-15), `director` (-15), `tagline` (-15)
  - `poster`: `sharpen1` (-20, smanjuje blur s `18px` na `10px`), `sharpen2` (-20, smanjuje blur na `4px`), `yearGenre` (-15), `director` (-15)
  - Prazni/`"N/A"` hintovi automatski se filtriraju i ne prikazuju.
- **6 ponuđenih opcija (`artist_mc`, `song_year`, `movie_year`):** početno **100 bod** (min. **30 bod**):
  - `50/50 Pomoć`: uklanja 3 kriva odgovora za **-35 bod**
  - `songMeta` hint (samo `song_year`): otkriva izvođača i naziv pjesme za **-25 bod**
- **4 ponuđene opcije (OpenTDB / custom trivia):** **80 bod** (`50/50` skida **-30 bod** na **50 bod**).
- **2 opcije (True/False ili 2-opcijski custom kviz):** **50 bod**.

### Krađa bodova (`stealEnabled`)
- Kada aktivni igrač pogriješi ili preskoči (ako je krađa uključena):
  - **2 igrača:** prilika odmah prelazi na drugog igrača.
  - **3+ igrača:** otvara se brzi izbor `⚡ KRAĐA! Tko želi pokušati?` s gumbom za svakog suparnika i gumbom `Nitko ne krade (0 bod)`.
- Uspješna krađa donosi **50%** preostale vrijednosti pitanja (`Math.max(15, Math.round(base * 0.5))`).
- Neuspješna krađa (pogrešan odgovor ili istek vremena) donosi kaznu **-25 bod** kradljivcu. Klik na `Odustani bez kazne (0 bod)` ne nosi kaznu.

### Tajmer, zvuk i Undo
- **Tajmer (`getQuestionTimeLimit`)** na bazi odabrane postavke (`0`, `20s`, `30s`):
  - `song`: `+25s` (45s / 55s)
  - `artist_mc`, `song_year`: `+20s` (40s / 50s)
  - `quote`, `poster`: `+15s` (35s / 45s)
  - `movie_year`: `+5s` (25s / 35s)
  - `trivia`: osnovno (`20s` / `30s`)
  - Na audio pitanjima odbrojavanje kreće tek nakon prvog pritiska na **Play (`▶`)**.
- **Audio player (`#duelAudio`):** zadana glasnoća `audioVolume: 0.2` (20%), pamti se pri promjeni (`volumechange`). Element `<audio>` se čuva pri kliku na hint/50-50/zvuk unutar istog pitanja da se reprodukcija ne prekida.
- **Zvučni efekti (`playSfx`):** sintetizirani preko Web Audio API-ja (`correct`, `wrong`, `steal`, `tick`, `win`).
- **Undo (`turnHistory`):** čuva do 15 snimaka stanja unutar runde (`↩️ Vrati potez`).

### Nepotrebno ponavljanje pitanja (`usedIds`)
- Pitanja se trajno bilježe u `state.duel.usedIds` tek kad se stvarno prikažu u igri (`markDuelQuestionUsed`).
- Za varijante pjesama (`artist_mc`, `song_year`) bilježi se i `q.songUid` tako da se ista pjesma ne pojavljuje u više različitih modova.

---

## 4. API rute u `server.py`

### `GET` rute
- `GET /api/health` → `{ "ok": true }`
- `GET /api/movies?q=<upit>` → pretražuje IMDb suggestion API (`v3.sg.media-imdb.com`), uz fallback na iTunes Search API. Vraća `{ "results": [{ "title", "year" }] }`.
- `GET /api/song-search?q=<upit>` → iTunes Search API (`country=US`, `entity=song`, `limit=40`), filtrira karaoke/tribute/instrumental/lullaby zapise.
- `GET /api/songs?batches=<1..8>` → nasumično bira kolekcije iz `SONG_SEEDS` (263 svjetska i regionalna pop, rock, metal, indie i soundtrack izvođača/kolekcije) i vraća pjesme s `previewUrl`.
- `GET /api/posters?batches=<1..8>` → nasumično bira iz `POSTER_SEEDS` (65 filmskih pojmova) i vraća filmove s `600x600bb` posterima.
- `GET /api/hof` → `{ "entries": [...], "exists": bool }` iz `hall_of_fame.json`.
- `GET /api/custom-questions` → `{ "entries": [...], "exists": bool }` iz `custom_questions.json`.
- `GET /api/players` → `{ "entries": [...], "exists": bool }` iz `players.json`.

### `POST` rute
Sve `POST` rute (`/api/hof`, `/api/custom-questions`, `/api/players`) koriste `handle_list_mutation` (limit tijela 5 MB) i podržavaju isti JSON protokol:
- `{ "action": "clear" }` — prazni listu na disku.
- `{ "action": "delete", "id": "<id>" }` — briše zapis po `id`.
- `{ "action": "replace", "entries": [...] }` — zamjenjuje cijelu listu.
- `{ "entry": { "id": "...", ... } }` — dodaje novi zapis na početak ili ažurira postojeći po `id`.

---

## 5. Struktura stanja u `localStorage`

Ključ u `localStorage`: `movie_quotes_hub_v1`

```json
{
  "duel": {
    "topic": "mix",
    "roundLength": 6,
    "targetWins": 0,
    "timerSeconds": 20,
    "stealEnabled": true,
    "soundEnabled": true,
    "audioVolume": 0.2,
    "roundNumber": 0,
    "status": "idle",
    "roundSavedToHof": false,
    "matchSavedToHof": false,
    "lastRoundHofId": "",
    "lastMatchHofId": "",
    "scores": {
      "p1": { "round": 0, "total": 0, "wins": 0 },
      "p2": { "round": 0, "total": 0, "wins": 0 }
    },
    "roundPlayerIds": [],
    "startingPlayerIndex": 0,
    "questions": [],
    "currentIndex": 0,
    "stealPhase": false,
    "stealActorId": null,
    "usedIds": {},
    "triviaQueue": [],
    "songQueue": [],
    "posterQueue": [],
    "opentdbToken": "",
    "revealedHints": [],
    "eliminatedOptions": [],
    "wrongOptionIndices": [],
    "answered": null
  },
  "hallOfFame": [],
  "customQuestions": [],
  "savedPlayers": [
    { "id": "p1", "name": "Igrač 1", "color": "#ffd166", "active": true },
    { "id": "p2", "name": "Igrač 2", "color": "#2ec4b6", "active": true }
  ]
}
```

### Shema zapisa u `hallOfFame`
```json
{
  "id": "hof-...",
  "timestamp": 1734520000000,
  "dateText": "18. 12. 2026. 13:45",
  "kind": "Meč | Runda N",
  "topic": "Naziv teme",
  "topicId": "mix",
  "players": [
    { "id": "p1", "name": "Igrač 1", "color": "#ffd166", "score": 3, "points": 820 }
  ],
  "winnerId": "p1 | tie",
  "winnerName": "Igrač 1 | Neriješeno",
  "winner": "p1 | tie"
}
```

### Shema zapisa u `customQuestions`
- Citat: `{ id, timestamp, kind: "quote", quote, movie, year, genre, tagline }`
- Kviz: `{ id, timestamp, kind: "trivia", categoryLabel, question, correctAnswer, options }`

---

## 6. Napomene za nastavak razvoja

1. **Terminal i radni direktorij:** pokreni naredbe iz `c:\Projekti\Kviz`.
2. **Cache busting:** Pri svakoj izmjeni u `index.html`, `styles.css`, `app.js` ili `quotes.js` obavezno podigni `CACHE_NAME` u `sw.js` (trenutno `"kviz-arena-v5"`).
3. **Vanjski servisi bez API ključa:**
   - OpenTDB (`opentdb.com`) — pitanja su na engleskom; ima rate limit od 1 zahtjeva svakih 5 sekundi po IP-u.
   - iTunes Search API (`itunes.apple.com`) — vraća 30s audio previewe i 600x600 postere.
   - IMDb Suggestion API (`v3.sg.media-imdb.com`) — autocomplete filmova s godinama.
4. **Lokalni podaci:** Ako korisnik već ima starije zapise u `localStorage` pod ključem `movie_quotes_hub_v1`, `savedPlayers` i `hallOfFame` čitaju se iz preglednika i sinkroniziraju sa serverom ako lokalne `.json` datoteke još ne postoje.
