// HowLongToBeat integration for PlayLog (v0.22.0).
//
// HLTB has no official API. This uses the same unofficial search
// endpoint the site itself uses (as of 2027-01):
//   GET  /api/search/site/init?t=<ms>  -> { token }
//   POST /api/search/site              -> { data: [...] }
// The token embeds the caller's IP + User-Agent, so init and search
// must go out with the same User-Agent from the same network; on a
// phone that holds naturally. A 403 ("Session expired or invalid
// fingerprint") triggers one token refresh + retry. The endpoint has
// moved before (api/find, api/bleed, ...) and may move again; every
// failure here is soft and callers fall back to the IGDB estimate.
//
// The User-Agent names the app instead of impersonating a browser:
// since late 2026 HLTB answers browser/curl UAs with a bot challenge
// while a self-identifying client gets the data (verified live
// 2027-01-02: init + search returned Celeste comp_main=29959s,
// comp_main_count=3618).

import { TimeToBeat } from "./core"
import { stripDiacritics } from "./igdb"

const BASE_URL = "https://howlongtobeat.com/"
const USER_AGENT = "PlayLog (+https://github.com/Taichi00/play-log)"
const NETWORK_TIMEOUT_MS = 15000

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: any
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("HowLongToBeatへの通信がタイムアウトしました")),
      NETWORK_TIMEOUT_MS
    )
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

let cachedToken: string | null = null

async function fetchToken(): Promise<string> {
  const res = await withTimeout(
    fetch(`${BASE_URL}api/search/site/init?t=${Date.now()}`, {
      headers: { "User-Agent": USER_AGENT, Referer: BASE_URL },
    } as any)
  )
  const text = await withTimeout(res.text())
  if (!res.ok) throw new Error(`HLTB init failed (HTTP ${res.status})`)
  const json = JSON.parse(text)
  if (!json || typeof json.token !== "string" || !json.token) {
    throw new Error("HLTB init response has no token")
  }
  cachedToken = json.token
  return cachedToken
}

async function searchRaw(term: string, retry = true): Promise<any[]> {
  const token = cachedToken ?? (await fetchToken())
  const payload: any = {
    searchType: "games",
    searchTerms: term.split(/\s+/).filter(Boolean),
    searchPage: 1,
    size: 20,
    searchOptions: {
      games: {
        userId: 0,
        platform: "",
        sortCategory: "popular",
        rangeCategory: "main",
        rangeTime: { min: 0, max: 0 },
        gameplay: { perspective: "", flow: "", genre: "", difficulty: "" },
        rangeYear: { min: "", max: "" },
        modifier: "",
      },
      users: { sortCategory: "postcount" },
      lists: { sortCategory: "follows" },
      filter: "",
      sort: 0,
      randomizer: 0,
    },
    useCache: true,
  }
  const res = await withTimeout(
    fetch(`${BASE_URL}api/search/site`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "*/*",
        "User-Agent": USER_AGENT,
        Referer: BASE_URL,
        Origin: "https://howlongtobeat.com",
        "X-Auth-Token": token,
      },
      body: JSON.stringify(payload),
    } as any)
  )
  const text = await withTimeout(res.text())
  if (res.status === 403 && retry) {
    // Token fingerprint went stale (network change etc.): refresh once.
    cachedToken = null
    await fetchToken()
    return searchRaw(term, false)
  }
  if (!res.ok) throw new Error(`HLTB search failed (HTTP ${res.status})`)
  const json = JSON.parse(text)
  return Array.isArray(json && json.data) ? json.data : []
}

// Loose title key: accents, case, punctuation and spacing ignored,
// "&" read as "and", roman numerals kept as-is (they distinguish
// sequels). "Pokémon Legends: Z-A" and "Pokemon Legends: Z-A" agree.
export function hltbTitleKey(value: string): string {
  return stripDiacritics(value)
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9぀-ヿ一-鿿]/g, "")
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      )
    }
    prev = cur
  }
  return prev[b.length]
}

// 0..1 similarity between two titles on their loose keys.
export function titleSimilarity(a: string, b: string): number {
  const ka = hltbTitleKey(a)
  const kb = hltbTitleKey(b)
  if (!ka || !kb) return 0
  if (ka === kb) return 1
  const dist = levenshtein(ka, kb)
  return 1 - dist / Math.max(ka.length, kb.length)
}

export type HltbMatch = {
  timeToBeat: TimeToBeat
  similarity: number
}

// Pick the HLTB entry for a game title, or null when nothing matches
// confidently. Matching is deliberately strict so a different game
// (sequel, DLC, remake) is not picked up by accident:
// - similarity is measured against the entry name and each alias
// - DLC entries only count on an exact title match (an expansion
//   registered as its own game, e.g. a Sunbreak-style entry)
// - exact match wins; otherwise similarity >= 0.88 is required, and
//   when the release year is known a gap of 3+ years rejects
//   near-matches (same-name reboots), exact matches exempt
// - comp_main (Main Story, seconds) must be > 0
export function pickHltbMatch(
  rows: any[],
  title: string,
  releaseYear?: number
): HltbMatch | null {
  let best: HltbMatch | null = null
  for (const r of rows) {
    if (!r || typeof r.game_name !== "string") continue
    if (typeof r.comp_main !== "number" || !(r.comp_main > 0)) continue
    const names = [r.game_name]
    if (typeof r.game_alias === "string" && r.game_alias) {
      for (const alias of r.game_alias.split(",")) {
        const t = alias.trim()
        if (t) names.push(t)
      }
    }
    const similarity = Math.max(
      ...names.map((n) => titleSimilarity(title, n))
    )
    if (r.game_type === "dlc" && similarity < 1) continue
    if (similarity < 0.88) continue
    if (
      similarity < 1 &&
      releaseYear &&
      typeof r.release_world === "number" &&
      r.release_world > 0 &&
      Math.abs(r.release_world - releaseYear) >= 3
    ) {
      continue
    }
    const count =
      typeof r.comp_main_count === "number" && r.comp_main_count >= 0
        ? Math.round(r.comp_main_count)
        : undefined
    const candidate: HltbMatch = {
      similarity,
      timeToBeat: {
        hastily: Math.round(r.comp_main),
        count,
        source: "hltb",
        hltbId: typeof r.game_id === "number" ? r.game_id : undefined,
        hltbName: r.game_name,
      },
    }
    if (
      !best ||
      candidate.similarity > best.similarity ||
      (candidate.similarity === best.similarity &&
        (candidate.timeToBeat.count || 0) > (best.timeToBeat.count || 0))
    ) {
      best = candidate
    }
  }
  return best
}

// Main Story estimate for one game by its original (English) title.
// Returns null when HLTB has no confident match. Throws on network /
// endpoint failure so callers can retry on a later launch instead of
// marking the game as checked.
export async function fetchHltbTimeToBeat(
  title: string,
  releaseYear?: number
): Promise<TimeToBeat | null> {
  const term = title.trim()
  if (!term) return null
  const rows = await searchRaw(term)
  const match = pickHltbMatch(rows, term, releaseYear)
  return match ? match.timeToBeat : null
}
