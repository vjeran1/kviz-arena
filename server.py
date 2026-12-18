import http.server
import json
import os
import random
import re
import socketserver
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("PORT", "8080"))
DATA_DIR = os.environ.get("DATA_DIR", BASE_DIR)
os.makedirs(DATA_DIR, exist_ok=True)
HOF_FILE = os.path.join(DATA_DIR, "hall_of_fame.json")
CUSTOM_QUESTIONS_FILE = os.path.join(DATA_DIR, "custom_questions.json")
PLAYERS_FILE = os.path.join(DATA_DIR, "players.json")
USER_AGENT = "KvizArena/1.0 (+http://localhost)"
JSON_LOCK = threading.RLock()
MAX_JSON_ENTRIES = 5000
POST_WINDOW_SECONDS = 60
POST_LIMIT_PER_WINDOW = 30
POST_REQUESTS = {}
POST_REQUESTS_LOCK = threading.Lock()


def read_json_list(path):
    with JSON_LOCK:
        if not os.path.exists(path):
            return []
        try:
            with open(path, "r", encoding="utf-8") as fh:
                data = json.load(fh)
                return data if isinstance(data, list) else []
        except (OSError, json.JSONDecodeError):
            return []


def write_json_list(path, entries):
    with JSON_LOCK:
        tmp_path = f"{path}.tmp"
        with open(tmp_path, "w", encoding="utf-8") as fh:
            json.dump(entries, fh, ensure_ascii=False, indent=2)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, path)

SONG_SEEDS = [
    # Pop / Mainstream / Dance / R&B / Hip-Hop
    ("queen hits", "US"), ("michael jackson", "US"), ("the beatles", "US"),
    ("madonna", "US"), ("abba", "US"), ("elton john", "US"),
    ("prince", "US"), ("whitney houston", "US"), ("bob marley", "US"),
    ("coldplay", "US"), ("daft punk", "US"), ("eminem", "US"),
    ("rihanna", "US"), ("beyonce", "US"), ("lady gaga", "US"),
    ("taylor swift", "US"), ("the weeknd", "US"), ("adele", "US"),
    ("bruno mars", "US"), ("billie eilish", "US"), ("dua lipa", "US"),
    ("harry styles", "US"), ("ed sheeran", "US"), ("katy perry", "US"),
    ("justin timberlake", "US"), ("maroon 5", "US"), ("imagine dragons", "US"),
    ("onerepublic", "US"), ("sia", "US"), ("calvin harris", "US"),
    ("david guetta", "US"), ("avicii", "US"), ("britney spears", "US"),
    ("backstreet boys", "US"), ("shakira", "US"), ("miley cyrus", "US"),
    ("ariana grande", "US"), ("olivia rodrigo", "US"), ("post malone", "US"),
    ("drake", "US"), ("kendrick lamar", "US"), ("snoop dogg", "US"),
    ("outkast", "US"), ("50 cent", "US"), ("kanye west", "US"),
    ("amy winehouse", "US"), ("george michael", "US"), ("phil collins", "US"),
    ("bee gees", "US"), ("celine dion", "US"), ("cher", "US"),
    ("80s greatest hits", "US"), ("90s hits", "US"), ("2000s pop hits", "US"),
    ("movie soundtrack hits", "US"), ("james bond theme", "US"),
    # Classic Rock / Alternative / Grunge / Punk
    ("led zeppelin", "US"), ("the rolling stones", "US"), ("pink floyd", "US"),
    ("david bowie", "US"), ("the doors", "US"), ("jimi hendrix", "US"),
    ("deep purple", "US"), ("creedence clearwater revival", "US"), ("lynyrd skynyrd", "US"),
    ("dire straits", "US"), ("bruce springsteen", "US"), ("aerosmith", "US"),
    ("bon jovi", "US"), ("bryan adams", "US"), ("u2", "US"),
    ("depeche mode", "US"), ("fleetwood mac", "US"), ("eagles", "US"),
    ("toto", "US"), ("journey", "US"), ("foreigner", "US"),
    ("billy idol", "US"), ("duran duran", "US"), ("tears for fears", "US"),
    ("roxette", "US"), ("the police", "US"), ("sting", "US"),
    ("nirvana", "US"), ("pearl jam", "US"), ("soundgarden", "US"),
    ("alice in chains", "US"), ("foo fighters", "US"), ("red hot chili peppers", "US"),
    ("r.e.m.", "US"), ("radiohead", "US"), ("oasis", "US"),
    ("arctic monkeys", "US"), ("muse", "US"), ("the killers", "US"),
    ("green day", "US"), ("blink-182", "US"), ("the offspring", "US"),
    ("the white stripes", "US"), ("kings of leon", "US"), ("franz ferdinand", "US"),
    ("the strokes", "US"), ("weezer", "US"), ("smashing pumpkins", "US"),
    ("scorpions", "US"), ("zz top", "US"), ("kiss", "US"),
    ("van halen", "US"), ("def leppard", "US"), ("the cure", "US"),
    # Metal (Heavy / Thrash / Nu-Metal / Industrial / Symphonic)
    ("metallica", "US"), ("ac dc", "US"), ("guns n roses", "US"),
    ("iron maiden", "US"), ("black sabbath", "US"), ("ozzy osbourne", "US"),
    ("judas priest", "US"), ("motorhead", "US"), ("megadeth", "US"),
    ("slayer", "US"), ("pantera", "US"), ("system of a down", "US"),
    ("linkin park", "US"), ("slipknot", "US"), ("korn", "US"),
    ("rage against the machine", "US"), ("rammstein", "US"), ("disturbed", "US"),
    ("avenged sevenfold", "US"), ("tool", "US"), ("sabaton", "US"),
    ("nightwish", "US"), ("evanescence", "US"), ("faith no more", "US"),
    # Croatian & Regional Pop / Rock
    ("dino dvornik", "HR"), ("oliver dragojevic", "HR"), ("parni valjak", "HR"),
    ("prljavo kazaliste", "HR"), ("gibonni", "HR"), ("azra", "HR"),
    ("haustor", "HR"), ("magazin", "HR"), ("severina", "HR"),
    ("psihomodo pop", "HR"), ("tbf", "HR"), ("hladno pivo", "HR"),
    ("bijelo dugme", "HR"), ("crvena jabuka", "HR"), ("zabranjeno pusenje", "HR"),
    ("bajaga", "HR"), ("ekatarina velika", "HR"), ("daleka obala", "HR"),
    ("majke", "HR"), ("urban & 4", "HR"), ("tony cetinski", "HR"),
    ("petar graso", "HR"), ("josipa lisac", "HR"), ("novi fosili", "HR"),
    ("let 3", "HR"), ("pips chips & videoclips", "HR"), ("vanna", "HR"),
    # More Pop / Electronic / Indie / Rock / Metal / Classics
    ("lana del rey", "US"), ("the neighbourhood", "US"), ("twenty one pilots", "US"),
    ("gorillaz", "US"), ("tame impala", "US"), ("florence + the machine", "US"),
    ("sam smith", "US"), ("lewis capaldi", "US"),
    ("shawn mendes", "US"), ("charlie puth", "US"), ("selena gomez", "US"),
    ("doja cat", "US"), ("sza", "US"), ("travis scott", "US"),
    ("khalid", "US"), ("halsey", "US"), ("ellie goulding", "US"),
    ("john legend", "US"), ("alicia keys", "US"), ("usher", "US"),
    ("ne-yo", "US"), ("timbaland", "US"), ("black eyed peas", "US"),
    ("pitbull", "US"), ("flo rida", "US"), ("lmfao", "US"),
    ("the chainsmokers", "US"), ("zedd", "US"), ("kygo", "US"),
    ("martin garrix", "US"), ("tiesto", "US"), ("swedish house mafia", "US"),
    ("prodigy", "US"), ("chemical brothers", "US"), ("fatboy slim", "US"),
    ("moby", "US"), ("deftones", "US"), ("incubus", "US"),
    ("queens of the stone age", "US"), ("royal blood", "US"), ("the black keys", "US"),
    ("kasabian", "US"), ("blur", "US"), ("pulp", "US"),
    ("the verve", "US"), ("placebo", "US"), ("the cranberries", "US"),
    ("alanis morissette", "US"), ("no doubt", "US"), ("talking heads", "US"),
    ("the smiths", "US"), ("joy division", "US"), ("new order", "US"),
    ("ramones", "US"), ("sex pistols", "US"), ("the clash", "US"),
    ("alice cooper", "US"), ("twisted sister", "US"),
    ("dio", "US"), ("manowar", "US"), ("helloween", "US"),
    ("blind guardian", "US"), ("in flames", "US"), ("opeth", "US"),
    ("gojira", "US"), ("mastodon", "US"), ("ghost", "US"),
    ("bring me the horizon", "US"), ("architects", "US"), ("three days grace", "US"),
    ("breaking benjamin", "US"), ("skillet", "US"), ("papa roach", "US"),
    ("limp bizkit", "US"), ("seether", "US"), ("shinedown", "US"),
    ("volbeat", "US"), ("tenacious d", "US"), ("nickelback", "US"),
    ("elvis presley", "US"), ("frank sinatra", "US"), ("johnny cash", "US"),
    ("stevie wonder", "US"), ("aretha franklin", "US"), ("marvin gaye", "US"),
    ("nina simone", "US"), ("eric clapton", "US"), ("b.b. king", "US"),
    ("hans zimmer", "US"), ("john williams", "US"), ("ennio morricone", "US"),
    ("tarantino soundtrack", "US"), ("guardians of the galaxy soundtrack", "US"),
    ("nina badric", "HR"), ("danijela martinovic", "HR"), ("jelena rozga", "HR"),
    ("zdravko colic", "HR"), ("plavi orkestar", "HR"), ("sars", "HR"),
    ("dubioza kolektiv", "HR"), ("elemental", "HR"), ("nola", "HR"),
]

POSTER_SEEDS = [
    "batman", "star wars", "lord of the rings", "matrix", "harry potter",
    "avengers", "jurassic park", "godfather", "pulp fiction", "inception",
    "interstellar", "gladiator", "alien", "terminator", "pirates of the caribbean",
    "toy story", "shrek", "spider-man", "indiana jones", "die hard",
    "john wick", "mad max", "back to the future", "forrest gump", "shawshank",
    "fight club", "joker", "dune", "titanic", "avatar",
    "blade runner", "rocky", "scarface", "goodfellas", "se7en",
    "parasite", "whiplash", "django", "oppenheimer", "barbie",
    "deadpool", "guardians of the galaxy", "iron man", "ghostbusters", "jaws",
    "shining", "top gun", "braveheart", "truman show", "big lebowski",
    "fargo", "memento", "prestige", "snatch", "arrival",
    "get out", "knives out", "ratatouille", "spirited away", "lion king",
    "wall-e", "up", "skyfall", "casino royale", "taxi driver",
]


def fetch_json(url, timeout=8):
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def search_imdb_movies(query):
    clean = query.strip().lower()
    if not clean:
        return []
    first = re.sub(r"[^a-z0-9]", "", clean)[:1] or "x"
    encoded = urllib.parse.quote(clean)
    url = f"https://v3.sg.media-imdb.com/suggestion/{first}/{encoded}.json"
    data = fetch_json(url)
    results = []
    for item in data.get("d", []):
        qid = (item.get("qid") or "").lower()
        qtype = (item.get("q") or "").lower()
        # Keep movies/features; skip actors/series unless clearly a movie.
        if qid and qid not in ("movie", "tvmovie", "video", "short"):
            continue
        if not qid and qtype and qtype not in ("feature", "tv movie", "video", "short"):
            continue
        title = (item.get("l") or "").strip()
        if not title:
            continue
        results.append({"title": title, "year": item.get("y") or ""})
    return results


def search_itunes_movies(query):
    encoded = urllib.parse.quote(query.strip())
    url = (
        f"https://itunes.apple.com/search?term={encoded}"
        f"&country=US&media=movie&entity=movie&limit=50"
    )
    data = fetch_json(url)
    results = []
    for item in data.get("results", []):
        title = (item.get("trackName") or "").strip()
        if not title:
            continue
        year = (item.get("releaseDate") or "")[:4]
        results.append({"title": title, "year": year})
    return results


def safe_int(val, default, lo, hi):
    try:
        parsed = int(val)
    except (TypeError, ValueError):
        return default
    return min(hi, max(lo, parsed))


def validate_json_entries(entries):
    if not isinstance(entries, list):
        return False
    if len(entries) > MAX_JSON_ENTRIES:
        return False
    for entry in entries:
        if not isinstance(entry, dict):
            return False
        entry_id = entry.get("id")
        if not isinstance(entry_id, str) or not entry_id.strip():
            return False
        if len(entry_id) > 256:
            return False
    return True


def search_itunes_posters(query, limit=10):
    encoded = urllib.parse.quote(query.strip())
    url = (
        f"https://itunes.apple.com/search?term={encoded}"
        f"&country=US&media=movie&entity=movie&limit={limit}"
    )
    data = fetch_json(url)
    results = []
    for item in data.get("results", []):
        title = (item.get("trackName") or "").strip()
        art = (item.get("artworkUrl100") or "").strip()
        if not title or not art:
            continue
        poster_url = art.replace("100x100bb", "600x600bb")
        desc = (item.get("shortDescription") or item.get("longDescription") or "").strip()
        if len(desc) > 160:
            desc = desc[:157].rstrip() + "..."
        results.append({
            "id": item.get("trackId") or title,
            "movie": title,
            "year": (item.get("releaseDate") or "")[:4],
            "genre": (item.get("primaryGenreName") or "Movie").strip(),
            "director": (item.get("artistName") or "N/A").strip(),
            "tagline": desc or "N/A",
            "posterUrl": poster_url,
        })
    return results


EXCLUDED_SONG_TERMS = (
    "karaoke", "tribute", "made famous by", "instrumental",
    "lullaby", "ringtone", "8-bit", "originally performed by",
)


def search_itunes_songs(query, country="US", limit=35):
    encoded = urllib.parse.quote(query.strip())
    url = (
        f"https://itunes.apple.com/search?term={encoded}"
        f"&country={country}&media=music&entity=song&limit={limit}"
    )
    data = fetch_json(url)
    results = []
    seen = set()
    for item in data.get("results", []):
        title = (item.get("trackName") or "").strip()
        artist = (item.get("artistName") or "").strip()
        album = (item.get("collectionName") or "").strip()
        preview = (item.get("previewUrl") or "").strip()
        if not title or not artist:
            continue
        haystack = f"{title} {artist} {album}".lower()
        if any(term in haystack for term in EXCLUDED_SONG_TERMS):
            continue
        dedup_key = (title.lower(), artist.lower())
        if dedup_key in seen:
            continue
        seen.add(dedup_key)
        results.append({
            "id": item.get("trackId") or f"{title}-{artist}",
            "title": title,
            "artist": artist,
            "album": album,
            "genre": (item.get("primaryGenreName") or "Pop").strip(),
            "year": (item.get("releaseDate") or "")[:4],
            "previewUrl": preview,
        })
    return results


class AppHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=BASE_DIR, **kwargs)

    def end_headers(self):
        if not self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header("X-Frame-Options", "SAMEORIGIN")
        super().end_headers()

    def send_json(self, payload, status=200):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def is_request_allowed(self):
        origin = self.headers.get("Origin")
        if origin:
            origin_host = urllib.parse.urlparse(origin).hostname
            request_host = urllib.parse.urlsplit(f"//{self.headers.get('Host', '')}").hostname
            if origin_host and request_host and origin_host.lower() != request_host.lower():
                return False

        now = time.time()
        client = self.client_address[0]
        with POST_REQUESTS_LOCK:
            timestamps = POST_REQUESTS.setdefault(client, [])
            timestamps[:] = [timestamp for timestamp in timestamps if now - timestamp < POST_WINDOW_SECONDS]
            if len(timestamps) >= POST_LIMIT_PER_WINDOW:
                return False
            timestamps.append(now)
        return True

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)

        if parsed.path == "/api/health":
            return self.send_json({"ok": True})

        if parsed.path == "/api/movies":
            params = urllib.parse.parse_qs(parsed.query)
            query = (params.get("q") or [""])[0].strip()
            if not query:
                return self.send_json({"results": []})
            try:
                results = search_imdb_movies(query)
                if not results:
                    results = search_itunes_movies(query)
                return self.send_json({"results": results})
            except Exception as exc:
                try:
                    return self.send_json({"results": search_itunes_movies(query)})
                except Exception:
                    return self.send_json({"error": str(exc), "results": []}, status=502)

        if parsed.path == "/api/song-search":
            params = urllib.parse.parse_qs(parsed.query)
            query = (params.get("q") or [""])[0].strip()
            if not query:
                return self.send_json({"results": []})
            try:
                return self.send_json({"results": search_itunes_songs(query, "US", 40)})
            except Exception as exc:
                return self.send_json({"error": str(exc), "results": []}, status=502)

        if parsed.path == "/api/posters":
            params = urllib.parse.parse_qs(parsed.query)
            count = safe_int((params.get("batches") or ["4"])[0], 4, 1, 8)
            chosen = random.sample(POSTER_SEEDS, min(count, len(POSTER_SEEDS)))
            posters = []
            for seed in chosen:
                try:
                    posters.extend(search_itunes_posters(seed, 8))
                except Exception:
                    continue
            random.shuffle(posters)
            return self.send_json({"results": posters})

        if parsed.path == "/api/songs":
            params = urllib.parse.parse_qs(parsed.query)
            count = safe_int((params.get("batches") or ["5"])[0], 5, 1, 8)
            chosen_seeds = random.sample(SONG_SEEDS, min(count, len(SONG_SEEDS)))
            songs = []
            for seed, country in chosen_seeds:
                try:
                    found = search_itunes_songs(seed, country, 20)
                    songs.extend([s for s in found if s.get("previewUrl")])
                except Exception:
                    continue
            random.shuffle(songs)
            return self.send_json({"results": songs})

        if parsed.path == "/api/hof":
            return self.send_json({
                "entries": read_json_list(HOF_FILE),
                "exists": os.path.exists(HOF_FILE),
            })

        if parsed.path == "/api/custom-questions":
            return self.send_json({
                "entries": read_json_list(CUSTOM_QUESTIONS_FILE),
                "exists": os.path.exists(CUSTOM_QUESTIONS_FILE),
            })

        if parsed.path == "/api/players":
            return self.send_json({
                "entries": read_json_list(PLAYERS_FILE),
                "exists": os.path.exists(PLAYERS_FILE),
            })

        return super().do_GET()

    def handle_list_mutation(self, file_path):
        try:
            length = safe_int(self.headers.get("Content-Length"), 0, 0, 10 * 1024 * 1024)
            if length > 5 * 1024 * 1024:
                return self.send_json({"error": "Payload too large"}, status=413)
            raw = self.rfile.read(length).decode("utf-8")
            payload = json.loads(raw)
            if not isinstance(payload, dict):
                return self.send_json({"error": "Invalid payload"}, status=400)

            action = payload.get("action")
            if action == "clear":
                write_json_list(file_path, [])
                return self.send_json({"entries": []})

            if action == "delete":
                target_id = payload.get("id")
                if not isinstance(target_id, str) or not target_id.strip() or len(target_id) > 256:
                    return self.send_json({"error": "Missing id"}, status=400)
                entries = [e for e in read_json_list(file_path) if e.get("id") != target_id]
                write_json_list(file_path, entries)
                return self.send_json({"entries": entries})

            if action == "replace":
                entries = payload.get("entries")
                if not validate_json_entries(entries):
                    return self.send_json({"error": "Invalid entries"}, status=400)
                write_json_list(file_path, entries)
                return self.send_json({"entries": entries})

            entry = payload.get("entry")
            if not validate_json_entries([entry]):
                return self.send_json({"error": "Invalid entry"}, status=400)
            existing = read_json_list(file_path)
            updated = False
            entries = []
            for item in existing:
                if item.get("id") == entry["id"]:
                    entries.append(entry)
                    updated = True
                else:
                    entries.append(item)
            if not updated:
                entries.insert(0, entry)
            write_json_list(file_path, entries)
            return self.send_json({"entries": entries})
        except Exception as exc:
            return self.send_json({"error": str(exc)}, status=500)

    def do_POST(self):
        if not self.is_request_allowed():
            return self.send_json({"error": "Too many requests"}, status=429)
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/hof":
            return self.handle_list_mutation(HOF_FILE)
        if parsed.path == "/api/custom-questions":
            return self.handle_list_mutation(CUSTOM_QUESTIONS_FILE)
        if parsed.path == "/api/players":
            return self.handle_list_mutation(PLAYERS_FILE)
        return self.send_json({"error": "Not found"}, status=404)


if __name__ == "__main__":
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    host = os.environ.get("HOST", "0.0.0.0")
    with socketserver.ThreadingTCPServer((host, PORT), AppHandler) as httpd:
        print(f"Kviz Arena running on http://{host}:{PORT}")
        httpd.serve_forever()
