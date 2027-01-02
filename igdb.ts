// IGDB integration for PlayLog.
//
// Auth: Twitch OAuth client_credentials. The user's Client ID / Client
// Secret are entered in the settings screen and stored only in the
// per-script Keychain. They are never written to code, data files, or
// backups. The access token is cached in memory only.
//
// Search: POST https://api.igdb.com/v4/games with an Apicalypse query.
// Japanese title / cover: a follow-up query to /v4/game_localizations
// (region 3 = Japan; note this differs from release_date_regions where
// Japan is 5), plus /v4/alternative_names with comment "Japanese title"
// as a fallback. If those queries fail or have no match, we fall back
// to the default name/cover, so search keeps working either way.

import { Path } from "scripting"
import { TimeToBeat, coversDir } from "./core"

declare const Keychain: any
declare const FileManager: any
declare const Data: any

const KEY_CLIENT_ID = "igdbClientId"
const KEY_CLIENT_SECRET = "igdbClientSecret"

export function getCredentials(): { clientId: string; clientSecret: string } {
  try {
    return {
      clientId: Keychain.get(KEY_CLIENT_ID) || "",
      clientSecret: Keychain.get(KEY_CLIENT_SECRET) || "",
    }
  } catch (e) {
    return { clientId: "", clientSecret: "" }
  }
}

export function saveCredentials(clientId: string, clientSecret: string) {
  Keychain.set(KEY_CLIENT_ID, clientId.trim())
  Keychain.set(KEY_CLIENT_SECRET, clientSecret.trim())
  cachedToken = null
}

export function clearCredentials() {
  try {
    Keychain.remove(KEY_CLIENT_ID)
    Keychain.remove(KEY_CLIENT_SECRET)
  } catch (e) {}
  cachedToken = null
}

export function hasCredentials(): boolean {
  const c = getCredentials()
  return !!(c.clientId && c.clientSecret)
}

let cachedToken: { value: string; expiresAt: number } | null = null

// Scripting's fetch has no built-in timeout we can rely on, and a stuck
// request would leave spinners running forever. Race every network
// operation against a timer so the UI always recovers; the underlying
// request may still finish in the background, its result is ignored.
const NETWORK_TIMEOUT_MS = 15000

function withTimeout<T>(promise: Promise<T>, ms = NETWORK_TIMEOUT_MS): Promise<T> {
  let timer: any
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("通信がタイムアウトしました。電波の良い場所でもう一度試してください。")),
      ms
    )
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

async function accessToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60000) {
    return cachedToken.value
  }
  const { clientId, clientSecret } = getCredentials()
  if (!clientId || !clientSecret) {
    throw new Error("設定画面でIGDBのClient IDとClient Secretを入力してください")
  }
  const url =
    "https://id.twitch.tv/oauth2/token" +
    `?client_id=${encodeURIComponent(clientId)}` +
    `&client_secret=${encodeURIComponent(clientSecret)}` +
    "&grant_type=client_credentials"
  const res = await withTimeout(fetch(url, { method: "POST" } as any))
  const text = await withTimeout(res.text())
  if (!res.ok) {
    throw new Error(`Twitch認証に失敗しました (HTTP ${res.status})`)
  }
  const json = JSON.parse(text)
  if (!json.access_token) throw new Error("アクセストークンを取得できませんでした")
  cachedToken = {
    value: json.access_token,
    expiresAt: Date.now() + (Number(json.expires_in) || 3600) * 1000,
  }
  return cachedToken.value
}

async function igdbQuery(endpoint: string, query: string): Promise<any[]> {
  const { clientId } = getCredentials()
  const token = await accessToken()
  const res = await withTimeout(fetch(`https://api.igdb.com/v4/${endpoint}`, {
    method: "POST",
    headers: {
      "Client-ID": clientId,
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    },
    body: query,
  } as any))
  const text = await withTimeout(res.text())
  if (!res.ok) {
    throw new Error(`IGDBへの問い合わせに失敗しました (HTTP ${res.status})`)
  }
  const json = JSON.parse(text)
  return Array.isArray(json) ? json : []
}

export type IgdbCandidate = {
  igdbId: number
  title: string // Japanese title when available, else default name
  originalTitle?: string
  coverUrl?: string // Japanese cover when available, else default cover
  platforms: string[]
  genres: string[] // IGDB genre names (English); display via genreLabel()
  companies: string[] // developer/publisher names as-is (e.g. "Nintendo")
  // Estimated main-story clear time; undefined = fetch failed (the
  // launch backfill will retry), null = IGDB has no data.
  timeToBeat?: TimeToBeat | null
  releaseYear?: number
}

function coverUrlFromImageId(imageId?: string): string | undefined {
  // t_cover_big_2x is the Retina variant (528x704) of t_cover_big (264x374).
  return imageId
    ? `https://images.igdb.com/igdb/image/upload/t_cover_big_2x/${imageId}.jpg`
    : undefined
}

// Games registered before v0.1.4 stored the low-res t_cover_big URL.
// Returns the hi-res URL when an upgrade is possible, else undefined.
export function hiResCoverUrl(url?: string): string | undefined {
  return url && url.includes("/t_cover_big/")
    ? url.replace("/t_cover_big/", "/t_cover_big_2x/")
    : undefined
}

function escapeApicalypse(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
}

const GAME_FIELDS =
  "fields name, cover.image_id, platforms.name, platforms.abbreviation, " +
  "genres.name, involved_companies.company.name, " +
  "involved_companies.developer, involved_companies.publisher, " +
  "first_release_date; "

function genreNames(r: any): string[] {
  if (!Array.isArray(r.genres)) return []
  return Array.from(
    new Set(r.genres.map((g: any) => g && g.name).filter(Boolean))
  )
}

// Developers and publishers only; porting/supporting-only companies are
// excluded so the メーカー filter stays meaningful.
function companyNames(r: any): string[] {
  if (!Array.isArray(r.involved_companies)) return []
  return Array.from(
    new Set(
      r.involved_companies
        .filter((c: any) => c && (c.developer || c.publisher))
        .map((c: any) => c.company && c.company.name)
        .filter(Boolean)
    )
  )
}

function rowToCandidate(r: any): IgdbCandidate {
  return {
    igdbId: r.id,
    title: r.name || "(無題)",
    coverUrl: coverUrlFromImageId(r.cover && r.cover.image_id),
    platforms: Array.isArray(r.platforms)
      ? r.platforms.map((p: any) => p.name).filter(Boolean)
      : [],
    genres: genreNames(r),
    companies: companyNames(r),
    releaseYear: r.first_release_date
      ? new Date(r.first_release_date * 1000).getFullYear()
      : undefined,
  }
}

export type GameMeta = {
  genres: string[]
  companies: string[]
  name?: string // IGDB primary (English) title, for HLTB matching
  releaseYear?: number
}

// Genre + company names for already-registered games (v0.4.0/v0.4.1
// backfill, one query for both). Returns a map for every requested id:
// empty arrays when IGDB has no genre/company (or no such game), so
// callers can mark those as done. Throws on network/auth failure,
// leaving the games untouched for a retry on next launch.
export async function fetchGameMetaForGames(
  igdbIds: number[]
): Promise<Map<number, GameMeta>> {
  const result = new Map<number, GameMeta>()
  const unique = Array.from(new Set(igdbIds))
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100)
    const rows = await igdbQuery(
      "games",
      "fields name, first_release_date, genres.name, " +
        "involved_companies.company.name, " +
        "involved_companies.developer, involved_companies.publisher; " +
        `where id = (${chunk.join(",")}); limit 100;`
    )
    const byId = new Map<number, any>()
    for (const r of rows) {
      if (r && typeof r.id === "number") byId.set(r.id, r)
    }
    for (const id of chunk) {
      const row = byId.get(id)
      result.set(id, {
        genres: row ? genreNames(row) : [],
        companies: row ? companyNames(row) : [],
        name: row && typeof row.name === "string" ? row.name : undefined,
        releaseYear:
          row && row.first_release_date
            ? new Date(row.first_release_date * 1000).getFullYear()
            : undefined,
      })
    }
  }
  return result
}

// Estimated main-story clear time (game_time_to_beats.hastily, in
// seconds) for the given games. Since v0.22.0 this is the fallback
// behind HowLongToBeat (see hltb.ts); entries are tagged
// source: "igdb" so the HLTB backfill knows they can be replaced.
// Returns a map for every requested id: null when IGDB has no data
// (or no usable hastily value), so callers can mark those as done.
// Throws on network/auth failure, leaving games untouched for a
// retry on next launch.
export async function fetchTimeToBeatForGames(
  igdbIds: number[]
): Promise<Map<number, TimeToBeat | null>> {
  const result = new Map<number, TimeToBeat | null>()
  const unique = Array.from(new Set(igdbIds))
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100)
    const rows = await igdbQuery(
      "game_time_to_beats",
      "fields game_id, hastily, count; " +
        `where game_id = (${chunk.join(",")}); limit 100;`
    )
    const byGame = new Map<number, TimeToBeat>()
    for (const r of rows) {
      if (!r || typeof r.game_id !== "number") continue
      if (typeof r.hastily !== "number" || !(r.hastily > 0)) continue
      const entry: TimeToBeat = { hastily: r.hastily, source: "igdb" }
      if (typeof r.count === "number" && r.count >= 0) {
        entry.count = Math.round(r.count)
      }
      // One row per game is expected; if duplicated keep the one
      // backed by more submissions.
      const existing = byGame.get(r.game_id)
      if (!existing || (entry.count || 0) > (existing.count || 0)) {
        byGame.set(r.game_id, entry)
      }
    }
    for (const id of chunk) result.set(id, byGame.get(id) ?? null)
  }
  return result
}

function hasJapaneseScript(value: string): boolean {
  return /[぀-ヿ一-鿿]/.test(value)
}

// Letters that NFD decomposition does not split into base + accent.
const SPECIAL_LETTER_MAP: Record<string, string> = {
  ß: "ss",
  æ: "ae",
  Æ: "Ae",
  œ: "oe",
  Œ: "Oe",
  ø: "o",
  Ø: "O",
  đ: "d",
  Đ: "D",
  ł: "l",
  Ł: "L",
  þ: "th",
  Þ: "Th",
  ð: "d",
  Ð: "D",
}

// Strip accents/diacritics: "Öoo" -> "Ooo", "Pokémon" -> "Pokemon".
export function stripDiacritics(value: string): string {
  return value
    .split("")
    .map((ch) => SPECIAL_LETTER_MAP[ch] || ch)
    .join("")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .normalize("NFC")
}

// Search terms to try for a user query, original first. IGDB's `search`
// tokenizes away diacritics and punctuation, so a short accented title
// like "Öoo" can miss entirely; searching the accent-stripped variant
// ("Ooo") as well finds it. Extra variants are only produced when they
// actually differ from the original, so plain Japanese/English queries
// still cost a single search.
export function searchTermVariants(term: string): string[] {
  const original = term.trim()
  const variants: string[] = [original]
  const add = (v: string) => {
    const t = v.replace(/\s+/g, " ").trim()
    if (
      t &&
      !variants.some((x) => x.toLowerCase() === t.toLowerCase())
    ) {
      variants.push(t)
    }
  }
  const stripped = stripDiacritics(original)
  add(stripped)
  // Punctuation removed (apostrophes, colons, etc. can also break
  // IGDB's tokenizer), based on the accent-stripped form.
  add(stripped.replace(/[^\w\s぀-ヿ一-鿿]/g, " "))
  return variants
}

// Loose comparison key for ranking: accents, case, punctuation and
// spacing ignored, so "Öoo" and "Ooo" compare equal.
function normalizedTitleKey(value: string): string {
  return stripDiacritics(value)
    .toLowerCase()
    .replace(/[^\w぀-ヿ一-鿿]/g, "")
}

export async function searchGames(term: string): Promise<IgdbCandidate[]> {
  const trimmed = term.trim()
  const variants = searchTermVariants(trimmed)
  const rows = await igdbQuery(
    "games",
    GAME_FIELDS + `search "${escapeApicalypse(trimmed)}"; limit 20;`
  )
  let candidates: IgdbCandidate[] = rows.map(rowToCandidate)
  const seen = new Set(candidates.map((c) => c.igdbId))
  const mergeRows = (extraRows: any[]) => {
    for (const r of extraRows) {
      if (r && typeof r.id === "number" && !seen.has(r.id)) {
        candidates.push(rowToCandidate(r))
        seen.add(r.id)
      }
    }
  }

  // Accented / punctuated / very short titles are where IGDB's `search`
  // fails: it tokenizes diacritics away and a 3-letter term like "Öoo"
  // (or even plain "Ooo") drowns in unrelated relevance results within
  // the limit of 20, even though the game exists on IGDB. There is no
  // where-filter in the primary query excluding it. So for those terms
  // only, also try: the accent-stripped variant search, a name
  // substring match on the original and stripped forms, an exact slug
  // match ("Öoo" -> slug "ooo", which also lets plain "Ooo" find it),
  // and alternative_names substring match. Plain longer queries keep
  // costing a single search.
  const needsFallback =
    variants.length > 1 || normalizedTitleKey(trimmed).length <= 5
  if (needsFallback && trimmed) {
    const stripped = stripDiacritics(trimmed)
    const slug = stripped
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
    const likeOriginal = `*"${escapeApicalypse(trimmed)}"*`
    const queries: Promise<any[]>[] = []
    for (const variant of variants.slice(1)) {
      queries.push(
        igdbQuery(
          "games",
          GAME_FIELDS + `search "${escapeApicalypse(variant)}"; limit 20;`
        ).catch(() => [] as any[])
      )
    }
    queries.push(
      igdbQuery(
        "games",
        GAME_FIELDS + `where name ~ ${likeOriginal}; limit 20;`
      ).catch(() => [] as any[])
    )
    if (stripped.toLowerCase() !== trimmed.toLowerCase()) {
      queries.push(
        igdbQuery(
          "games",
          GAME_FIELDS +
            `where name ~ *"${escapeApicalypse(stripped)}"*; limit 20;`
        ).catch(() => [] as any[])
      )
    }
    if (slug) {
      queries.push(
        igdbQuery(
          "games",
          GAME_FIELDS + `where slug = "${escapeApicalypse(slug)}"; limit 5;`
        ).catch(() => [] as any[])
      )
    }
    queries.push(
      igdbQuery(
        "alternative_names",
        `fields game; where name ~ ${likeOriginal}; limit 20;`
      ).catch(() => [] as any[])
    )
    const results = await Promise.all(queries)
    const altRows = results[results.length - 1]
    for (const extraRows of results.slice(0, -1)) mergeRows(extraRows)
    const altIds = Array.from(
      new Set(
        altRows
          .map((r: any) => r && r.game)
          .filter((id: any) => typeof id === "number" && !seen.has(id))
      )
    )
    if (altIds.length) {
      try {
        mergeRows(
          await igdbQuery(
            "games",
            GAME_FIELDS + `where id = (${altIds.join(",")}); limit 20;`
          )
        )
      } catch (e) {
        // keep whatever we already merged
      }
    }
    // Exact (accent-insensitive) title matches first, then prefix,
    // then substring; stable within each tier. This puts "Öoo" at the
    // top instead of buried under generic "ooo" relevance hits.
    const termKey = normalizedTitleKey(trimmed)
    const rank = (c: IgdbCandidate) => {
      const key = normalizedTitleKey(c.title)
      if (key === termKey) return 0
      if (key.startsWith(termKey)) return 1
      if (key.includes(termKey)) return 2
      return 3
    }
    candidates = candidates
      .map((c, i) => ({ c, i }))
      .sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i)
      .map((x) => x.c)
      .slice(0, 30)
  }

  // Searching in Japanese often misses the English primary title, so
  // also look the term up in Japan localizations / Japanese alternative
  // names and merge those games in.
  if (hasJapaneseScript(trimmed)) {
    try {
      const like = `*"${escapeApicalypse(trimmed)}"*`
      const [locs, alts] = await Promise.all([
        igdbQuery(
          "game_localizations",
          `fields game; where region = 3 & name ~ ${like}; limit 20;`
        ).catch(() => [] as any[]),
        igdbQuery(
          "alternative_names",
          `fields game; where comment = "Japanese title" & name ~ ${like}; limit 20;`
        ).catch(() => [] as any[]),
      ])
      const extraIds = Array.from(
        new Set(
          [...locs, ...alts]
            .map((r: any) => r && r.game)
            .filter((id: any) => typeof id === "number" && !seen.has(id))
        )
      )
      if (extraIds.length) {
        const extraRows = await igdbQuery(
          "games",
          GAME_FIELDS + `where id = (${extraIds.join(",")}); limit 20;`
        )
        for (const r of extraRows) {
          if (!seen.has(r.id)) {
            candidates.push(rowToCandidate(r))
            seen.add(r.id)
          }
        }
      }
    } catch (e) {
      // keep the primary search results
    }
  }

  // Prefer Japanese title/cover when IGDB has a Japan localization.
  // Best-effort: any failure keeps the default name/cover.
  if (candidates.length) {
    const ids = candidates.map((c) => c.igdbId).join(",")
    try {
      const locs = await igdbQuery(
        "game_localizations",
        "fields name, region, game, cover.image_id; " +
          `where game = (${ids}) & region = 3; limit 50;`
      )
      const byGame = new Map<number, any>()
      for (const loc of locs) {
        if (loc && typeof loc.game === "number") byGame.set(loc.game, loc)
      }
      for (const c of candidates) {
        const loc = byGame.get(c.igdbId)
        if (!loc) continue
        if (loc.name && loc.name !== c.title) {
          c.originalTitle = c.title
          c.title = loc.name
        }
        const jpCover = coverUrlFromImageId(loc.cover && loc.cover.image_id)
        if (jpCover) c.coverUrl = jpCover
      }
    } catch (e) {
      // fall back to alternative names below
    }

    // Fallback: alternative_names tagged "Japanese title". Prefer a
    // name written in Japanese script over a romanization.
    try {
      const alts = await igdbQuery(
        "alternative_names",
        "fields name, comment, game; " +
          `where game = (${ids}) & comment = "Japanese title"; limit 100;`
      )
      const bestByGame = new Map<number, string>()
      for (const alt of alts) {
        if (!alt || typeof alt.game !== "number" || !alt.name) continue
        const current = bestByGame.get(alt.game)
        if (
          !current ||
          (hasJapaneseScript(alt.name) && !hasJapaneseScript(current))
        ) {
          bestByGame.set(alt.game, alt.name)
        }
      }
      for (const c of candidates) {
        if (hasJapaneseScript(c.title)) continue
        const jpName = bestByGame.get(c.igdbId)
        if (jpName && jpName !== c.title) {
          c.originalTitle = c.originalTitle || c.title
          c.title = jpName
        }
      }
    } catch (e) {
      // keep whatever title we already have
    }
  }

  // Estimated clear time, best-effort: on failure timeToBeat stays
  // undefined and the launch backfill retries after registration.
  if (candidates.length) {
    try {
      const fetched = await fetchTimeToBeatForGames(
        candidates.map((c) => c.igdbId)
      )
      for (const c of candidates) {
        if (fetched.has(c.igdbId)) c.timeToBeat = fetched.get(c.igdbId)
      }
    } catch (e) {
      // keep candidates without estimates
    }
  }
  return candidates
}

export type CoverCandidate = {
  imageId: string
  url: string // t_cover_big_2x (528x704), used when applying
  thumbUrl: string // t_cover_big (264x374), light enough for the grid
  label: string // 日本版 / 通常版 / ヨーロッパ版 / アートワーク など
  width?: number
  height?: number
}

// game_localizations region numbers confirmed so far: 2 = Korea,
// 3 = Japan, 4 = Europe. Anything else gets a neutral label instead of
// guessing a country name.
function regionLabel(region: number): string {
  if (region === 2) return "韓国版"
  if (region === 3) return "日本版"
  if (region === 4) return "ヨーロッパ版"
  return `リージョン${region}版`
}

// All cover choices for a game: localized covers (Japan first), the
// default cover, then artworks. Deduplicated by image_id, keeping the
// highest-priority label.
export async function fetchCoverCandidates(
  igdbId: number
): Promise<CoverCandidate[]> {
  const [gameRows, locs] = await Promise.all([
    igdbQuery(
      "games",
      "fields cover.image_id, cover.width, cover.height, " +
        "artworks.image_id, artworks.width, artworks.height; " +
        `where id = ${igdbId}; limit 1;`
    ),
    igdbQuery(
      "game_localizations",
      "fields region, cover.image_id, cover.width, cover.height; " +
        `where game = ${igdbId}; limit 50;`
    ).catch(() => [] as any[]),
  ])
  const game = gameRows[0] || {}
  const candidates: CoverCandidate[] = []
  const seen = new Set<string>()
  const add = (image: any, label: string): boolean => {
    const imageId = image && image.image_id
    const url = coverUrlFromImageId(imageId)
    if (!imageId || !url || seen.has(imageId)) return false
    seen.add(imageId)
    candidates.push({
      imageId,
      url,
      thumbUrl: `https://images.igdb.com/igdb/image/upload/t_cover_big/${imageId}.jpg`,
      label,
      width: typeof image.width === "number" ? image.width : undefined,
      height: typeof image.height === "number" ? image.height : undefined,
    })
    return true
  }
  const sortedLocs = [...locs]
    .filter((loc: any) => loc && typeof loc.region === "number")
    .sort((a: any, b: any) =>
      a.region === 3 ? -1 : b.region === 3 ? 1 : a.region - b.region
    )
  for (const loc of sortedLocs) add(loc.cover, regionLabel(loc.region))
  add(game.cover, "通常版")
  const artworks = Array.isArray(game.artworks) ? game.artworks : []
  let artworkCount = 0
  for (const art of artworks) {
    // Number by position among added artworks so dedupe leaves no gaps;
    // a lone artwork candidate gets the plain label below.
    if (add(art, `アートワーク${artworkCount + 1}`)) artworkCount++
  }
  if (artworkCount === 1) {
    const only = candidates[candidates.length - 1]
    if (only) only.label = "アートワーク"
  }
  return candidates
}

// Downloads a cover image into Documents/PlayLog/covers/ and returns the
// file name. Returns undefined when there is no URL or download fails;
// the game still registers and can show the remote URL.
export async function downloadCover(
  url: string | undefined,
  gameId: string
): Promise<string | undefined> {
  if (!url) return undefined
  try {
    const res = await withTimeout(fetch(url))
    if (!res.ok) return undefined
    const buffer = await withTimeout(res.arrayBuffer())
    const data = Data.fromArrayBuffer(buffer)
    if (!data) return undefined
    await FileManager.createDirectory(coversDir(), true)
    const fileName = `${gameId}.jpg`
    await FileManager.writeAsData(Path.join(coversDir(), fileName), data)
    return fileName
  } catch (e) {
    return undefined
  }
}
