// PlayLog core: data model, local storage, formatting, statistics.
// All user data lives on-device in Documents/PlayLog/:
//   playlog.json   games / sessions / posts / active timer
//   covers/*.jpg   downloaded cover images (offline display)
// IGDB credentials are NOT stored here; see igdb.ts (Keychain).

import { Path } from "scripting"

declare const FileManager: any
declare const UIImage: any

// Estimated main-story clear time, in seconds. Since v0.22.0 the
// preferred source is HowLongToBeat's Main Story (comp_main); the
// IGDB game_time_to_beats.hastily value is kept as a fallback when
// HLTB has no confident match. The field name `hastily` predates
// HLTB and is kept so old data/backups read unchanged; it simply
// holds the estimate in seconds whichever source it came from.
export type TimeToBeat = {
  hastily: number
  count?: number // number of user submissions behind the estimate
  source?: "hltb" | "igdb" // undefined = pre-v0.22.0 IGDB value
  hltbId?: number // HowLongToBeat game id, when source is "hltb"
  hltbName?: string // matched HLTB entry name, for display/debugging
}

export type Game = {
  id: string
  title: string
  originalTitle?: string
  platform: string
  igdbId?: number
  // IGDB genre names in English (e.g. "Role-playing (RPG)"), shown via
  // genreLabel(). undefined = not fetched yet (pre-v0.4.0 registrations
  // and manual entries); [] = fetched, IGDB has no genre for it.
  genres?: string[]
  // IGDB company names (developers/publishers only) as-is, e.g.
  // "Nintendo". undefined = not fetched yet (pre-v0.4.1 registrations
  // and manual entries); [] = fetched, IGDB has no such company.
  companies?: string[]
  // Estimated main-story clear time. undefined = not fetched yet
  // (pre-v0.5.0 registrations and manual entries); null = fetched,
  // no estimate available. Since v0.22.0 HowLongToBeat is preferred
  // and IGDB is the fallback (see TimeToBeat.source).
  timeToBeat?: TimeToBeat | null
  // True once HowLongToBeat has been checked for this game (hit or
  // miss), so the launch backfill does not re-search games HLTB has
  // no match for on every launch. A game whose timeToBeat.source is
  // "hltb" is done regardless. Cleared when the game is replaced via
  // IGDB re-search in the edit sheet.
  hltbChecked?: boolean
  // IGDB first release year, kept for HLTB matching (same-name
  // reboots) and possible future display. undefined = unknown.
  releaseYear?: number
  coverFile?: string // file name under covers/
  coverUrl?: string // remote URL kept for re-download / backup restore
  // Dominant cover color (#rrggbb, saturation/lightness adjusted for
  // chart bars and dots), extracted once and persisted so statistics
  // never re-analyzes the image on every render (v0.14.6).
  // coverColorKey records which cover it was extracted from
  // ("<coverFile>|<coverUrl>"); a mismatch means the cover changed
  // and the color must be re-extracted. Both undefined = not yet
  // extracted (statistics falls back to an assigned palette color).
  coverColor?: string
  coverColorKey?: string
  // Clear record (v0.11.0): one per game. No status management
  // beyond this. `cleared` is the flag itself; `clearedAt` (epoch ms)
  // is optional so a game cleared long ago can be recorded without a
  // date (v0.12.0: cleared=true and no clearedAt = date unknown).
  // Pre-v0.12.0 data has clearedAt only, which also means cleared;
  // sanitize() normalizes it to cleared=true. Use isCleared().
  cleared?: boolean
  clearedAt?: number
  // Games with no notion of clearing (endless / live-service etc.)
  // can be excluded from the clear-rate gauge denominator by hand
  // in the edit sheet (v0.14.0). undefined/false = counted.
  excludeFromClearRate?: boolean
  createdAt: number
}

export type Session = {
  id: string
  gameId: string
  startedAt: number // epoch ms
  endedAt?: number
  // Adjustment sessions (source "adjustment") are bookkeeping entries
  // and overwrite baselines: durationSec is the cumulative total at
  // that moment, everything recorded before is ignored, and later
  // sessions add on top. Since v0.12.24 this also applies to legacy
  // adjustments recorded before the overwrite model existed; a
  // negative legacy value is treated as a zero baseline. Deleting
  // the latest adjustment falls back to the previous one (or to the
  // plain sum when none remain).
  durationSec: number
  source: "timer" | "manual" | "adjustment"
}

// Dormant (休眠) toggle history (v0.15.0). Kept as its own event
// list instead of a Session source so play-time aggregation, the
// feed and last-played logic never have to filter bookkeeping
// entries out. `dormant: true` = 休眠開始, `false` = 休眠解除.
// Whether a game is dormant at a moment is decided by the latest
// event at or before that moment, so editing an event's date or
// deleting it (undo) simply re-derives the state. Dormant games
// are excluded from the backlog (積みゲー) count in statistics.
export type DormantEvent = {
  id: string
  gameId: string
  at: number // epoch ms
  dormant: boolean
}

export type Post = {
  id: string
  gameId: string
  sessionId?: string
  text: string
  createdAt: number
  elapsedSec?: number // elapsed play time within the session when posted
}

// A running/paused timer. Persisted so closing the app keeps it going:
// elapsed is always recomputed from timestamps.
export type ActiveTimer = {
  id: string // becomes the Session id on finish, so posts stay attached
  gameId: string
  startedAt: number
  accumulatedSec: number // completed running segments
  runningSince: number | null // epoch ms when the current segment started; null = paused
}

export type GameSort = "recent" | "playtime" | "title" | "registered"
export type GameViewMode = "list" | "grid"
// 未クリア／クリア済み絞り込み（v0.18.0）。一覧ページ共通で保持する。
export type GameClearFilter = "all" | "uncleared" | "cleared"

export type Appearance = "system" | "light" | "dark"

export type PlayLogSettings = {
  gameSort?: GameSort
  gameViewMode?: GameViewMode
  gameClearFilter?: GameClearFilter
  appearance?: Appearance
}

export type PlayLogData = {
  games: Game[]
  sessions: Session[]
  dormantEvents: DormantEvent[]
  posts: Post[]
  active: ActiveTimer | null
  settings?: PlayLogSettings
}

export const PLATFORM_PRESETS = [
  "Nintendo Switch 2",
  "Nintendo Switch",
  "PlayStation 5",
  "PlayStation 4",
  "Xbox Series X|S",
  "Xbox One",
  "PC (Steam)",
  "PC",
  "iOS",
  "Android",
  "その他",
]

export function uid(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function dataDir(): string {
  return Path.join(FileManager.documentsDirectory, "PlayLog")
}
export function coversDir(): string {
  return Path.join(dataDir(), "covers")
}
export function dataFile(): string {
  return Path.join(dataDir(), "playlog.json")
}
export function coverPath(game: Game): string | null {
  return game.coverFile ? Path.join(coversDir(), game.coverFile) : null
}

// Identity of the current cover image. Changing the cover overwrites
// the same local file, so the URL is part of the identity.
export function coverColorRef(game: Game): string {
  return `${game.coverFile ?? ""}|${game.coverUrl ?? ""}`
}

// The persisted cover color, only if it was extracted from the cover
// the game currently has. Stale colors (cover changed since) and
// malformed values count as not extracted yet.
export function validCoverColor(game: Game): string | null {
  if (
    typeof game.coverColor === "string" &&
    /^#[0-9a-fA-F]{6}$/.test(game.coverColor) &&
    game.coverColorKey === coverColorRef(game) &&
    (game.coverFile || game.coverUrl)
  ) {
    return game.coverColor
  }
  return null
}

// Adjust an extracted RGB color (components 0..1) so it stays visible
// as a chart bar / dot on both light and dark backgrounds: saturation
// is boosted a little and clamped, lightness is clamped away from
// near-white and near-black. Near-gray covers stay gray (only the
// lightness is clamped) instead of gaining a random hue.
export function coverColorFromRgb(r: number, g: number, b: number): string {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  let h = 0
  let s = 0
  if (d > 0) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
    else if (max === g) h = ((b - r) / d + 2) / 6
    else h = ((r - g) / d + 4) / 6
  }
  const clamp = (v: number, lo: number, hi: number) =>
    Math.max(lo, Math.min(hi, v))
  if (s >= 0.08) {
    s = clamp(s * 1.15, 0.35, 0.85)
  }
  const l2 = clamp(l, 0.34, 0.6)
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t
    if (tt < 0) tt += 1
    if (tt > 1) tt -= 1
    if (tt < 1 / 6) return p + (q - p) * 6 * tt
    if (tt < 1 / 2) return q
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6
    return p
  }
  let r2 = l2
  let g2 = l2
  let b2 = l2
  if (s > 0) {
    const q = l2 < 0.5 ? l2 * (1 + s) : l2 + s - l2 * s
    const p = 2 * l2 - q
    r2 = hue2rgb(p, q, h + 1 / 3)
    g2 = hue2rgb(p, q, h)
    b2 = hue2rgb(p, q, h - 1 / 3)
  }
  const toHex = (v: number) =>
    Math.round(clamp(v, 0, 1) * 255)
      .toString(16)
      .padStart(2, "0")
  return `#${toHex(r2)}${toHex(g2)}${toHex(b2)}`
}

// Live Activity UI cannot read the app Documents directory; images must
// live in the shared App Group container (official Scripting docs), then
// be rendered with <Image filePath={...} />. Hand the path to the
// activity state.
//
// v0.6.2 copied the full-size cover (528x704) and the Lock Screen showed
// a gray placeholder: the widget extension archives Live Activity views
// under a tight memory/size budget and large images fail to render. So
// write a small thumbnail instead (108x144 = 3x the 36x48 display size),
// re-encoded as JPEG so the extension and the actual format always match.
//
// The file name carries a format version ("v3") plus a hash of the cover
// reference, so stale copies from earlier versions are never reused and
// changing the cover produces a new path (no stale image cache).
//
// v0.6.3's thumbnail path silently returned null on device (fallback icon
// shown), so every stage now records its outcome in a diagnostic string
// surfaced in Settings, and preparation falls back in stages:
// thumbnail -> plain copy of the original -> null (fallback icon).
// A gray placeholder box is never handed to the activity.
let liveActivityCoverDiag = "未実行（プレイ開始か設定のテストで実行）"

export function getLiveActivityCoverDiag(): string {
  return liveActivityCoverDiag
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

// Prepared thumbnails are cached per cover reference so repeated
// Live Activity syncs (every pause/resume, every intent poll) do
// not re-stat and re-decode the image each time.
const liveActivityCoverCache = new Map<string, string>()

export async function prepareLiveActivityCover(
  game: Game
): Promise<string | null> {
  const cacheKey = `${game.id}|${game.coverFile ?? ""}|${game.coverUrl ?? ""}`
  const cached = liveActivityCoverCache.get(cacheKey)
  if (cached) return cached
  const prepared = await prepareLiveActivityCoverUncached(game)
  if (prepared) liveActivityCoverCache.set(cacheKey, prepared)
  return prepared
}

async function prepareLiveActivityCoverUncached(
  game: Game
): Promise<string | null> {
  const trail: string[] = []
  const fail = (stage: string): null => {
    liveActivityCoverDiag = `失敗: ${stage} [${trail.join(" / ")}]`
    return null
  }
  const src = coverPath(game)
  if (!src) return fail("coverFileなし")
  let groupDir = ""
  try {
    groupDir = FileManager.appGroupDocumentsDirectory
  } catch (e) {
    return fail(`appGroupDocumentsDirectory例外: ${errText(e)}`)
  }
  if (!groupDir) return fail("appGroupDocumentsDirectoryが空")
  trail.push(`groupDir=${groupDir}`)
  try {
    if (!(await FileManager.exists(src))) return fail(`元カバー不在: ${src}`)
    trail.push("元カバーあり")
  } catch (e) {
    return fail(`exists(src)例外: ${errText(e)}`)
  }
  const ref = `${game.coverFile}|${game.coverUrl ?? ""}`
  let hash = 0
  for (let i = 0; i < ref.length; i++) {
    hash = (hash * 31 + ref.charCodeAt(i)) >>> 0
  }
  const base = `playlog-live-cover-v3-${game.id}-${hash.toString(36)}`
  // Directly in the App Group root, matching the docs example path.
  const thumbDest = Path.join(groupDir, `${base}.jpg`)
  const copyDest = Path.join(groupDir, `${base}-orig.jpg`)

  // Verify a prepared file: must exist, be a non-empty file, and decode.
  // Returns a size description on success, or the failing stage name.
  async function verify(dest: string): Promise<string> {
    const stat = await FileManager.stat(dest)
    if (!stat) return "stat=null"
    // Docs say "file", but the runtime actually returns "NSFileTypeRegular".
    if (stat.type !== "file" && stat.type !== "NSFileTypeRegular")
      return `stat.type=${stat.type}`
    if (!(stat.size > 0)) return `stat.size=${stat.size}`
    if (!UIImage.fromFile(dest)) return "再デコード失敗"
    return `${stat.size} bytes`
  }

  // Stage 1: thumbnail re-encoded as JPEG.
  try {
    if (await FileManager.exists(thumbDest)) {
      trail.push("サムネイル既存")
    } else {
      const image = UIImage.fromFile(src)
      if (!image) throw new Error("UIImage.fromFile(src)=null")
      trail.push("fromFile(src) OK")
      const thumb = image.preparingThumbnail({ width: 108, height: 144 })
      trail.push(thumb ? "preparingThumbnail OK" : "preparingThumbnail=null(元画像で続行)")
      const data = (thumb ?? image).toJPEGData(0.8)
      if (!data) throw new Error("toJPEGData=null")
      trail.push("toJPEGData OK")
      await FileManager.writeAsData(thumbDest, data)
      trail.push("writeAsData OK")
    }
    const v = await verify(thumbDest)
    if (v.endsWith("bytes")) {
      liveActivityCoverDiag = `成功: サムネイル ${v} [${trail.join(" / ")}]`
      return thumbDest
    }
    trail.push(`サムネイル検証失敗: ${v}`)
  } catch (e) {
    trail.push(`サムネイル失敗: ${errText(e)}`)
  }

  // Stage 2: plain copy of the original cover file.
  try {
    if (!(await FileManager.exists(copyDest))) {
      await FileManager.copyFile(src, copyDest)
      trail.push("copyFile OK")
    } else {
      trail.push("コピー既存")
    }
    const v = await verify(copyDest)
    if (v.endsWith("bytes")) {
      liveActivityCoverDiag = `成功: 元画像コピー ${v} [${trail.join(" / ")}]`
      return copyDest
    }
    return fail(`コピー検証失敗: ${v}`)
  } catch (e) {
    return fail(`copyFile失敗: ${errText(e)}`)
  }
}

// Cleared = flag set, or a clearedAt from pre-v0.12.0 data.
export function isCleared(game: Game): boolean {
  return game.cleared === true || game.clearedAt != null
}

// Dormant state at a moment: the latest event at or before `at`
// wins. Events sharing the same timestamp resolve in array order
// (later entry wins), matching how toggles append. No event yet
// means not dormant. Future-dated events do not apply early.
export function isDormantAt(
  events: DormantEvent[],
  gameId: string,
  at: number
): boolean {
  let bestAt = Number.NEGATIVE_INFINITY
  let dormant = false
  for (const e of events) {
    // Defensive: sanitize already drops malformed events, but a
    // hand-edited file must not turn a truthy non-boolean into
    // a dormant state.
    if (
      e.gameId !== gameId ||
      typeof e.at !== "number" ||
      !Number.isFinite(e.at) ||
      typeof e.dormant !== "boolean" ||
      e.at > at
    ) {
      continue
    }
    if (e.at >= bestAt) {
      bestAt = e.at
      dormant = e.dormant
    }
  }
  return dormant
}

export function isDormant(
  data: PlayLogData,
  gameId: string,
  now: number = Date.now()
): boolean {
  return isDormantAt(data.dormantEvents ?? [], gameId, now)
}

export function emptyData(): PlayLogData {
  return {
    games: [],
    sessions: [],
    dormantEvents: [],
    posts: [],
    active: null,
  }
}

function sanitize(raw: any): PlayLogData {
  const data = emptyData()
  if (!raw || typeof raw !== "object") return data
  if (Array.isArray(raw.games)) {
    data.games = raw.games
      .filter((g: any) => g && g.id && g.title && g.platform)
      .map((g: any) => {
        // Validate the clear record: clearedAt only survives as a
        // positive finite epoch ms, and only `cleared: true` survives
        // as the flag. A valid clearedAt implies cleared (pre-v0.12.0
        // data has no flag); cleared=true with no clearedAt is the
        // date-unknown record and is kept as-is.
        const hasClearedAt =
          typeof g.clearedAt === "number" &&
          Number.isFinite(g.clearedAt) &&
          g.clearedAt > 0
        if (!hasClearedAt && g.clearedAt !== undefined) {
          const { clearedAt, ...rest } = g
          g = rest
        }
        if (hasClearedAt || g.cleared === true) {
          g = { ...g, cleared: true }
        } else if (g.cleared !== undefined) {
          const { cleared, ...rest } = g
          g = rest
        }
        // Only `excludeFromClearRate: true` survives; anything else
        // means the game counts toward the clear-rate gauge.
        if (
          g.excludeFromClearRate !== true &&
          g.excludeFromClearRate !== undefined
        ) {
          const { excludeFromClearRate, ...rest } = g
          g = rest
        }
        // Persisted cover color (v0.14.6): only a #rrggbb value with
        // a string key survives; anything else is dropped and the
        // color is simply re-extracted when statistics needs it.
        if (
          typeof g.coverColor !== "string" ||
          !/^#[0-9a-fA-F]{6}$/.test(g.coverColor)
        ) {
          if (g.coverColor !== undefined || g.coverColorKey !== undefined) {
            const { coverColor, coverColorKey, ...rest } = g
            g = rest
          }
        } else if (
          typeof g.coverColorKey !== "string" ||
          !g.coverColorKey
        ) {
          const { coverColor, coverColorKey, ...rest } = g
          g = rest
        }
        // Only `hltbChecked: true` survives; anything else means the
        // HLTB backfill still has to check this game.
        if (g.hltbChecked !== true && g.hltbChecked !== undefined) {
          const { hltbChecked, ...rest } = g
          g = rest
        }
        // releaseYear only survives as a plausible year number.
        if (
          g.releaseYear !== undefined &&
          !(
            typeof g.releaseYear === "number" &&
            Number.isInteger(g.releaseYear) &&
            g.releaseYear >= 1950 &&
            g.releaseYear <= 2100
          )
        ) {
          const { releaseYear, ...rest } = g
          g = rest
        }
        // Validate timeToBeat so a hand-edited / old backup can't put
        // junk into the detail screen. Invalid shapes become undefined
        // (= not fetched) so the backfill can fetch a clean value.
        if (g.timeToBeat === undefined || g.timeToBeat === null) return g
        const t = g.timeToBeat
        if (
          t &&
          typeof t === "object" &&
          typeof t.hastily === "number" &&
          Number.isFinite(t.hastily) &&
          t.hastily > 0
        ) {
          const clean: TimeToBeat = { hastily: t.hastily }
          if (
            typeof t.count === "number" &&
            Number.isFinite(t.count) &&
            t.count >= 0
          ) {
            clean.count = Math.round(t.count)
          }
          if (t.source === "hltb" || t.source === "igdb") {
            clean.source = t.source
          }
          if (clean.source === "hltb") {
            if (
              typeof t.hltbId === "number" &&
              Number.isInteger(t.hltbId) &&
              t.hltbId > 0
            ) {
              clean.hltbId = t.hltbId
            }
            if (typeof t.hltbName === "string" && t.hltbName) {
              clean.hltbName = t.hltbName
            }
          }
          return { ...g, timeToBeat: clean }
        }
        const { timeToBeat, ...rest } = g
        return rest
      })
  }
  if (Array.isArray(raw.sessions)) {
    data.sessions = raw.sessions
      .filter(
        (s: any) =>
          s &&
          s.id &&
          s.gameId &&
          typeof s.durationSec === "number" &&
          Number.isFinite(s.durationSec) &&
          typeof s.startedAt === "number" &&
          Number.isFinite(s.startedAt)
      )
      .map((s: any) => {
        // Unknown sources fall back to "manual". Adjustment sessions
        // keep their (possibly negative) duration as-is; aggregation
        // clamps a negative overwrite baseline to zero. The obsolete
        // overwrite flag from v0.12.23 backups is dropped because all
        // adjustments now use the overwrite model.
        const clean = ["timer", "manual", "adjustment"].includes(s.source)
          ? { ...s }
          : { ...s, source: "manual" }
        delete clean.overwrite
        return clean
      })
  }
  if (Array.isArray(raw.dormantEvents)) {
    // Only well-formed events survive: string ids, a positive
    // finite timestamp and a real boolean. Anything else is
    // dropped, which just means that toggle never happened.
    // Pre-v0.15.0 data has no dormantEvents at all and loads as [].
    data.dormantEvents = raw.dormantEvents
      .filter(
        (e: any) =>
          e &&
          typeof e.id === "string" &&
          e.id &&
          typeof e.gameId === "string" &&
          e.gameId &&
          typeof e.at === "number" &&
          Number.isFinite(e.at) &&
          e.at > 0 &&
          typeof e.dormant === "boolean"
      )
      .map((e: any) => ({
        id: e.id,
        gameId: e.gameId,
        at: e.at,
        dormant: e.dormant,
      }))
  }
  if (Array.isArray(raw.posts)) {
    data.posts = raw.posts.filter(
      (p: any) => p && p.id && p.gameId && typeof p.text === "string"
    )
  }
  if (raw.active && raw.active.id && raw.active.gameId) {
    data.active = raw.active
  }
  if (raw.settings && typeof raw.settings === "object") {
    const settings: PlayLogSettings = {}
    if (
      ["recent", "playtime", "title", "registered"].includes(
        raw.settings.gameSort
      )
    ) {
      settings.gameSort = raw.settings.gameSort
    }
    if (["list", "grid"].includes(raw.settings.gameViewMode)) {
      settings.gameViewMode = raw.settings.gameViewMode
    }
    if (["all", "uncleared", "cleared"].includes(raw.settings.gameClearFilter)) {
      settings.gameClearFilter = raw.settings.gameClearFilter
    }
    if (["system", "light", "dark"].includes(raw.settings.appearance)) {
      settings.appearance = raw.settings.appearance
    }
    data.settings = settings
  }
  return data
}

export async function loadData(): Promise<PlayLogData> {
  try {
    const raw = await FileManager.readAsString(dataFile())
    return sanitize(JSON.parse(raw))
  } catch (e) {
    return emptyData()
  }
}

// Saves are serialized and coalesced: update() fires from many
// places (timer actions, intent polling, HLTB backfill) and two
// concurrent writeAsString calls on the same file can interleave
// or fail in the host. Only the latest pending snapshot is kept,
// so a burst collapses into at most one extra write.
let saveInFlight: Promise<void> | null = null
let savePending: PlayLogData | null = null
export function saveData(data: PlayLogData): Promise<void> {
  savePending = data
  if (!saveInFlight) {
    saveInFlight = (async () => {
      let firstError: unknown = null
      while (savePending) {
        const snapshot = savePending
        savePending = null
        try {
          await FileManager.createDirectory(coversDir(), true)
          await FileManager.writeAsString(
            dataFile(),
            JSON.stringify(snapshot, null, 2)
          )
        } catch (e) {
          if (!firstError) firstError = e
        }
      }
      saveInFlight = null
      if (firstError) throw firstError
    })()
  }
  return saveInFlight
}

// ---------- timer math ----------

export function activeElapsedSec(active: ActiveTimer, now: number): number {
  const running =
    active.runningSince != null
      ? Math.max(0, (now - active.runningSince) / 1000)
      : 0
  return active.accumulatedSec + running
}

export function isPaused(active: ActiveTimer): boolean {
  return active.runningSince == null
}

// Toggle pause/resume on an active timer at a given timestamp.
// Shared by the app UI and the Live Activity App Intent so both
// compute accumulated time the same way.
export function toggledActive(active: ActiveTimer, now: number): ActiveTimer {
  if (active.runningSince == null) {
    return { ...active, runningSince: now }
  }
  return {
    ...active,
    accumulatedSec: activeElapsedSec(active, now),
    runningSince: null,
  }
}

// Shared-Storage keys used to coordinate the Live Activity pause/resume
// button (app_intents.tsx) with the main app:
// - CHANGED: intent updated playlog.json itself; app should reload.
// - REQUEST: intent could not touch the data file; app should toggle
//   at the stored timestamp when it next runs / polls.
export const TIMER_CHANGED_KEY = "playlogTimerChangedAt"
export const TIMER_TOGGLE_REQUEST_KEY = "playlogTimerToggleRequestedAt"
// Intent execution diagnostic (shared Storage): last run time + result,
// shown in Settings so a screenshot can pinpoint where it failed.
export const INTENT_DIAG_KEY = "playlogIntentDiag"

// Mirror of the active timer in the App Group container. The Live
// Activity intent environment cannot be assumed to reach the app
// Documents directory (v0.7.0 wrote playlog.json directly and the
// button did nothing on device), but the App Group container is the
// documented shared location (covers already live there). The app
// writes this mirror on every timer change; the intent toggles the
// mirror and updates the activity; the app reconciles from the
// mirror on launch / poll. app_intents.tsx duplicates these constants
// and the toggle math on purpose: it must stay self-contained like
// KaraokeRecorder's working app_intents.tsx (no local imports).
export const LIVE_TIMER_FILE = "playlog-live-timer.json"

export type LiveTimerMirror = {
  active: ActiveTimer | null
  title: string
  platform: string // display name (already shortened)
  coverPath: string | null
  updatedAt: number
  source: "app" | "intent"
}

// App-side mirror writes are serialized and skipped when nothing
// but the timestamp would change, so the app does not churn the
// shared file (or overwrite a just-written intent mirror) on every
// Live Activity sync.
let mirrorWriteChain: Promise<void> = Promise.resolve()
let lastMirrorSignature = ""
export function writeLiveTimerMirror(
  mirror: LiveTimerMirror
): Promise<void> {
  const signature = JSON.stringify({
    active: mirror.active,
    title: mirror.title,
    platform: mirror.platform,
    coverPath: mirror.coverPath,
    source: mirror.source,
  })
  if (signature === lastMirrorSignature) return mirrorWriteChain
  lastMirrorSignature = signature
  mirrorWriteChain = mirrorWriteChain.then(async () => {
    const dir = FileManager.appGroupDocumentsDirectory
    if (!dir) return
    await FileManager.writeAsString(
      Path.join(dir, LIVE_TIMER_FILE),
      JSON.stringify(mirror)
    )
  })
  return mirrorWriteChain
}

export async function readLiveTimerMirror(): Promise<LiveTimerMirror | null> {
  try {
    const dir = FileManager.appGroupDocumentsDirectory
    if (!dir) return null
    const raw = await FileManager.readAsString(
      Path.join(dir, LIVE_TIMER_FILE)
    )
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed.updatedAt !== "number") return null
    return parsed as LiveTimerMirror
  } catch (e) {
    return null
  }
}

// Short display name for badges / Live Activity only; the stored
// platform value and theme-color detection keep the original name.
export function platformDisplayName(platform: string): string {
  return platform
    .replace(/PC\s*\(\s*Steam\s*\)/gi, "Steam")
    .replace(/Xbox Series [XS]\s*\|\s*[XS]/gi, "Xbox Series")
    .replace(/Nintendo Switch/gi, "Switch")
    .replace(/PlayStation Vita/gi, "PS Vita")
    .replace(/PlayStation Portable/gi, "PSP")
    .replace(/PlayStation\s*([0-9])/gi, "PS$1")
    .replace(/PlayStation/gi, "PS")
}

// ---------- formatting ----------

export function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = s % 60
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m)
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(ss).padStart(2, "0")}`
}

export function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  if (s < 60) return `${s}秒`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}分`
  const h = Math.floor(m / 60)
  const rm = m % 60
  return rm ? `${h}時間${rm}分` : `${h}時間`
}

// Estimated clear time, rounded coarsely since it is an estimate:
// 約45分 / 約2.5時間 / 約38時間
export function fmtTimeToBeat(sec: number): string {
  const s = Math.max(0, sec)
  if (s < 3600) return `約${Math.max(1, Math.round(s / 60))}分`
  const h = s / 3600
  if (h < 10) {
    const rounded = Math.round(h * 2) / 2
    return `約${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}時間`
  }
  return `約${Math.round(h)}時間`
}

export function fmtDate(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}

export function fmtTime(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes()
  ).padStart(2, "0")}`
}

export function fmtDateTime(ts: number): string {
  const d = new Date(ts)
  const today = new Date()
  const sameDay =
    d.getFullYear() === today.getFullYear() &&
    d.getMonth() === today.getMonth() &&
    d.getDate() === today.getDate()
  return sameDay ? `今日 ${fmtTime(ts)}` : `${fmtDate(ts)} ${fmtTime(ts)}`
}

// ---------- aggregation ----------

// Adjustment sessions act as overwrite reset baselines: the latest
// one at or before `upto` sets the cumulative total to its
// durationSec, sessions recorded before it are ignored, and sessions
// recorded after it add on top. Since v0.12.24 legacy adjustments
// use the same model; a negative legacy value becomes a zero
// baseline rather than a negative cumulative total. With no
// adjustment this is the plain sum of all sessions.
function cumulativeSec(
  data: PlayLogData,
  gameId: string,
  upto: number
): number {
  let baseline: Session | null = null
  for (const s of data.sessions) {
    if (s.gameId !== gameId || s.source !== "adjustment") continue
    if (s.startedAt > upto) continue
    if (!baseline || s.startedAt >= baseline.startedAt) baseline = s
  }
  let total = baseline ? Math.max(0, baseline.durationSec) : 0
  for (const s of data.sessions) {
    if (s.gameId !== gameId || s.startedAt > upto) continue
    if (s.source === "adjustment") continue
    if (baseline && s.startedAt <= baseline.startedAt) continue
    total += s.durationSec
  }
  return total
}

export function gameTotalSec(data: PlayLogData, gameId: string): number {
  let total = cumulativeSec(data, gameId, Number.POSITIVE_INFINITY)
  if (data.active && data.active.gameId === gameId) {
    // A timer started before the latest overwrite baseline belongs to
    // the ignored past; normally impossible because adjusting is
    // blocked while that game is being timed.
    const baselineAt = latestAdjustmentAt(data, gameId)
    if (baselineAt == null || data.active.startedAt > baselineAt) {
      total += activeElapsedSec(data.active, Date.now())
    }
  }
  return total
}

function latestAdjustmentAt(
  data: PlayLogData,
  gameId: string
): number | null {
  let at: number | null = null
  for (const s of data.sessions) {
    if (s.gameId !== gameId || s.source !== "adjustment") continue
    if (at == null || s.startedAt >= at) at = s.startedAt
  }
  return at
}

export function gameLastPlayedAt(
  data: PlayLogData,
  gameId: string
): number | null {
  if (data.active && data.active.gameId === gameId) return Date.now()
  // Adjustment sessions are bookkeeping, not play: they must not count
  // as "last played".
  const list = data.sessions.filter(
    (s) => s.gameId === gameId && s.source !== "adjustment"
  )
  if (!list.length) return null
  return Math.max(...list.map((s) => s.startedAt))
}

// Cumulative play time up to the clear moment, following the same
// overwrite-baseline rules as gameTotalSec: sessions before the
// latest adjustment at or before clearedAt are ignored and the
// baseline value stands in for them. An adjustment entered after
// the clear (e.g. backfilling an old clear) still counts when no
// earlier baseline exists: its value is the total at entry time, so
// normal sessions between the clear and that entry are subtracted
// back out. A running timer counts only the part before clearedAt.
export function gameClearedTotalSec(
  data: PlayLogData,
  game: Game,
  now: number
): number {
  if (!game.clearedAt) return 0
  const clearedAt = game.clearedAt
  let total = cumulativeSec(data, game.id, clearedAt)
  const baselineAt = latestAdjustmentAt(data, game.id)
  const hasBaselineBeforeClear = data.sessions.some(
    (s) =>
      s.gameId === game.id &&
      s.source === "adjustment" &&
      s.startedAt <= clearedAt
  )
  if (!hasBaselineBeforeClear) {
    // First adjustment after the clear: its value includes any play
    // between the clear and the entry, so subtract that part. Only
    // applies when there is no baseline at or before the clear;
    // otherwise the baseline-based total above already stands.
    let firstAfter: Session | null = null
    for (const s of data.sessions) {
      if (s.gameId !== game.id || s.source !== "adjustment") continue
      if (s.startedAt <= clearedAt) continue
      if (!firstAfter || s.startedAt < firstAfter.startedAt) firstAfter = s
    }
    if (firstAfter) {
      let between = 0
      for (const s of data.sessions) {
        if (s.gameId !== game.id || s.source === "adjustment") continue
        if (s.startedAt > clearedAt && s.startedAt <= firstAfter.startedAt) {
          between += s.durationSec
        }
      }
      total = Math.max(0, firstAfter.durationSec) - between
    }
  }
  if (
    data.active &&
    data.active.gameId === game.id &&
    data.active.startedAt <= clearedAt &&
    (baselineAt == null || data.active.startedAt > baselineAt)
  ) {
    total += activeElapsedSec(data.active, Math.min(now, clearedAt))
  }
  return Math.max(0, total)
}

// ---------- genres ----------

// IGDB genre names are English; stored as-is so filtering identity is
// stable, translated only for display. Unknown names pass through.
const GENRE_LABELS: Record<string, string> = {
  "Point-and-click": "ポイント＆クリック",
  Fighting: "格闘",
  Shooter: "シューター",
  Music: "音楽",
  Platform: "プラットフォーム",
  Puzzle: "パズル",
  Racing: "レーシング",
  "Real Time Strategy (RTS)": "リアルタイムストラテジー",
  "Role-playing (RPG)": "RPG",
  Simulator: "シミュレーション",
  Sport: "スポーツ",
  Strategy: "ストラテジー",
  "Turn-based strategy (TBS)": "ターン制ストラテジー",
  Tactical: "タクティカル",
  "Quiz/Trivia": "クイズ",
  "Hack and slash/Beat 'em up": "ハック＆スラッシュ",
  Pinball: "ピンボール",
  Adventure: "アドベンチャー",
  Indie: "インディー",
  Arcade: "アーケード",
  "Visual Novel": "ビジュアルノベル",
  "Card & Board Game": "カード＆ボード",
  MOBA: "MOBA",
}

export function genreLabel(name: string): string {
  return GENRE_LABELS[name] || name
}

// ---------- game sorting ----------

export function sortGames(
  data: PlayLogData,
  games: Game[],
  sort: GameSort
): Game[] {
  const totalSec = new Map<string, number>()
  const lastPlayedAt = new Map<string, number>()
  // Totals follow the overwrite-baseline cumulative;
  // "last played" ignores adjustments.
  for (const g of games) {
    totalSec.set(g.id, gameTotalSec(data, g.id))
  }
  for (const s of data.sessions) {
    if (
      s.source !== "adjustment" &&
      s.startedAt > (lastPlayedAt.get(s.gameId) || 0)
    ) {
      lastPlayedAt.set(s.gameId, s.startedAt)
    }
  }
  if (data.active) {
    lastPlayedAt.set(data.active.gameId, Date.now())
  }
  const byTitle = (a: Game, b: Game) =>
    a.title.localeCompare(b.title, "ja") ||
    a.platform.localeCompare(b.platform, "ja")
  const sorted = [...games]
  switch (sort) {
    case "playtime":
      sorted.sort(
        (a, b) =>
          (totalSec.get(b.id) || 0) - (totalSec.get(a.id) || 0) ||
          (lastPlayedAt.get(b.id) || 0) - (lastPlayedAt.get(a.id) || 0) ||
          byTitle(a, b)
      )
      break
    case "title":
      sorted.sort(byTitle)
      break
    case "registered":
      sorted.sort((a, b) => b.createdAt - a.createdAt || byTitle(a, b))
      break
    case "recent":
    default:
      // Played games first by last session start; never-played games go
      // last, newest registration first among themselves.
      sorted.sort((a, b) => {
        const la = lastPlayedAt.get(a.id)
        const lb = lastPlayedAt.get(b.id)
        if (la != null && lb != null) return lb - la || byTitle(a, b)
        if (la != null) return -1
        if (lb != null) return 1
        return b.createdAt - a.createdAt || byTitle(a, b)
      })
      break
  }
  return sorted
}

export type Period = "week" | "month" | "year" | "all"

export function periodRange(
  period: Period,
  now: number
): { from: number; to: number } {
  const d = new Date(now)
  if (period === "week") {
    // Monday-start week
    const day = (d.getDay() + 6) % 7
    const from = new Date(d.getFullYear(), d.getMonth(), d.getDate() - day)
    return { from: from.getTime(), to: now }
  }
  if (period === "month") {
    // Last 30 days including today (v0.15.8), not calendar month.
    return {
      from: new Date(
        d.getFullYear(),
        d.getMonth(),
        d.getDate() - 29
      ).getTime(),
      to: now,
    }
  }
  if (period === "year") {
    // Last 12 months including the current month (v0.15.8),
    // not calendar year.
    return {
      from: new Date(d.getFullYear(), d.getMonth() - 11, 1).getTime(),
      to: now,
    }
  }
  return { from: 0, to: now }
}

export type Stats = {
  totalSec: number
  playDays: number
  sessionCount: number
  avgSessionSec: number
  longestSessionSec: number
  // Cleared games in the selected period. Date-unknown clears have
  // no date to place, so they count only in the all-time period
  // (same treatment as adjustment sessions, v0.12.0).
  clearedCount: number
  // Per-bucket play seconds, with the per-game breakdown so the
  // chart can stack segments per game and can be filtered down
  // to a single game (v0.14.0, stacked in v0.14.2).
  daily: { label: string; sec: number; byGame: Record<string, number> }[]
  // Backlog (積みゲー) count right now (v0.15.0): games that are
  // not cleared, not dormant and not excluded via
  // excludeFromClearRate. Independent of the selected period.
  backlogCount: number
  // Backlog count over the daily/monthly buckets. A game joins
  // on its registration date, leaves on its clear date or
  // 休眠開始, and rejoins on 休眠解除. Date-unknown clears count
  // as cleared from the start (never in the backlog), and
  // excludeFromClearRate games never count. Buckets follow the
  // selected period (v0.15.8: month = last 30 days, year = last
  // 12 months). startAt/endAt are kept for possible future use;
  // the UI plots on a category axis (date axis crashed, v0.15.7).
  backlogTrend: {
    label: string
    count: number
    startAt: number
    endAt: number
  }[]
  ranking: { game: Game; sec: number }[]
  platforms: { platform: string; sec: number; ratio: number }[]
}

export function computeStats(
  data: PlayLogData,
  period: Period,
  now: number
): Stats {
  const { from, to } = periodRange(period, now)
  // Adjustment sessions are bookkeeping. In the all-time ("all")
  // period the total, ranking and platform share use each game's
  // cumulative total with overwrite baselines applied, so
  // sessions ignored by an overwrite never double-count. In
  // week/month/year adjustments are excluded entirely, and they
  // never appear in the daily/monthly graph buckets, play days,
  // session count, average or longest.
  const sessions = data.sessions.filter(
    (s) =>
      s.source !== "adjustment" && s.startedAt >= from && s.startedAt <= to
  )
  const playTotalSec = sessions.reduce((a, s) => a + s.durationSec, 0)
  // All-time per-game cumulative totals (baseline-aware). Games with
  // no sessions at all contribute 0 and drop out of ranking/share.
  const cumulativeByGame =
    period === "all"
      ? new Map(
          data.games.map((g) => [g.id, cumulativeSec(data, g.id, to)])
        )
      : null
  const totalSec = cumulativeByGame
    ? Array.from(cumulativeByGame.values()).reduce((a, sec) => a + sec, 0)
    : playTotalSec
  const days = new Set(
    sessions.map((s) => {
      const d = new Date(s.startedAt)
      return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
    })
  )

  // Daily buckets: last 7 days for week, last 30 days for month,
  // last 12 months for year, last 12 months for all
  // (v0.15.8: month/year are trailing windows, not calendar spans).
  const daily: Stats["daily"] = []
  type BucketSpec = {
    key: string
    label: string
    startAt: number
    endAt: number
  }
  let bucketSpecs: BucketSpec[] = []
  const bucket = (key: (d: Date) => string, labels: BucketSpec[]) => {
    bucketSpecs = labels
    const map = new Map<string, { sec: number; byGame: Record<string, number> }>()
    for (const s of sessions) {
      const k = key(new Date(s.startedAt))
      const entry = map.get(k) || { sec: 0, byGame: {} }
      entry.sec += s.durationSec
      entry.byGame[s.gameId] = (entry.byGame[s.gameId] || 0) + s.durationSec
      map.set(k, entry)
    }
    for (const { key: k, label } of labels) {
      const entry = map.get(k)
      daily.push({
        label,
        sec: entry?.sec || 0,
        byGame: entry?.byGame || {},
      })
    }
  }
  const dayKey = (d: Date) =>
    `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
  if (period === "week") {
    const labels = []
    for (let i = 6; i >= 0; i--) {
      const d = new Date(now - i * 86400000)
      const start = new Date(d.getFullYear(), d.getMonth(), d.getDate())
      labels.push({
        key: dayKey(d),
        label: `${d.getMonth() + 1}/${d.getDate()}`,
        startAt: start.getTime(),
        endAt: start.getTime() + 86400000 - 1,
      })
    }
    bucket(dayKey, labels)
  } else if (period === "month") {
    const labels = []
    for (let i = 29; i >= 0; i--) {
      const d = new Date(now - i * 86400000)
      const start = new Date(d.getFullYear(), d.getMonth(), d.getDate())
      labels.push({
        key: dayKey(d),
        label: `${d.getMonth() + 1}/${d.getDate()}`,
        startAt: start.getTime(),
        endAt: start.getTime() + 86400000 - 1,
      })
    }
    bucket(dayKey, labels)
  } else if (period === "year") {
    const monthKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}`
    const labels = []
    const d0 = new Date(now)
    for (let i = 11; i >= 0; i--) {
      const d = new Date(d0.getFullYear(), d0.getMonth() - i, 1)
      labels.push({
        key: monthKey(d),
        label: `${d.getMonth() + 1}月`,
        startAt: d.getTime(),
        endAt:
          new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime() - 1,
      })
    }
    bucket(monthKey, labels)
  } else {
    const monthKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}`
    const labels = []
    const d0 = new Date(now)
    for (let i = 11; i >= 0; i--) {
      const d = new Date(d0.getFullYear(), d0.getMonth() - i, 1)
      labels.push({
        key: monthKey(d),
        label: `${d.getMonth() + 1}月`,
        startAt: d.getTime(),
        endAt:
          new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime() - 1,
      })
    }
    bucket(monthKey, labels)
  }

  // Games counted in the backlog: excludeFromClearRate games
  // (no clear concept; the edit-sheet toggle was renamed to
  // 積みゲーの対象から外す in v0.15.5) never count.
  const clearRateTargets = data.games.filter(
    (g) => g.excludeFromClearRate !== true
  )

  // Backlog (積みゲー) count and trend (v0.15.0, see Stats type).
  // Evaluated as a state at each moment rather than by applying
  // +1/-1 deltas, so backdated edits, undo (event deletion) and
  // odd orderings (cleared before registration, dormant before
  // registration) all land on the same answer as the live count.
  const dormantEvents = data.dormantEvents ?? []
  const backlogAt = (t: number): number => {
    let count = 0
    for (const g of clearRateTargets) {
      const createdAt =
        typeof g.createdAt === "number" && Number.isFinite(g.createdAt)
          ? g.createdAt
          : 0
      if (createdAt > t) continue
      // Cleared as of t: dated clears leave on their date,
      // date-unknown clears were never in the backlog.
      if (g.clearedAt != null ? g.clearedAt <= t : isCleared(g)) continue
      if (isDormantAt(dormantEvents, g.id, t)) continue
      count++
    }
    return count
  }
  const backlogCount = backlogAt(now)
  // Each bucket shows the backlog state at its end (clamped to
  // now for the current day/month).
  const backlogTrend = bucketSpecs.map((spec) => ({
    label: spec.label,
    count: backlogAt(Math.min(spec.endAt, now)),
    startAt: spec.startAt,
    endAt: spec.endAt,
  }))

  const byGame = new Map<string, number>()
  const byPlatform = new Map<string, number>()
  const gameById = new Map(data.games.map((g) => [g.id, g]))
  if (cumulativeByGame) {
    for (const [gameId, sec] of cumulativeByGame) {
      byGame.set(gameId, sec)
      const g = gameById.get(gameId)
      if (g) {
        byPlatform.set(g.platform, (byPlatform.get(g.platform) || 0) + sec)
      }
    }
  } else {
    for (const s of sessions) {
      byGame.set(s.gameId, (byGame.get(s.gameId) || 0) + s.durationSec)
      const g = gameById.get(s.gameId)
      if (g) {
        byPlatform.set(
          g.platform,
          (byPlatform.get(g.platform) || 0) + s.durationSec
        )
      }
    }
  }
  const ranking = Array.from(byGame.entries())
    .map(([gameId, sec]) => ({ game: gameById.get(gameId)!, sec }))
    .filter((r) => r.game && r.sec > 0)
    .sort((a, b) => b.sec - a.sec)
  const platforms = Array.from(byPlatform.entries())
    .map(([platform, sec]) => ({
      platform,
      sec,
      ratio: totalSec > 0 ? sec / totalSec : 0,
    }))
    .filter((p) => p.sec > 0)
    .sort((a, b) => b.sec - a.sec)

  return {
    totalSec,
    playDays: days.size,
    sessionCount: sessions.length,
    avgSessionSec: sessions.length
      ? playTotalSec / sessions.length
      : 0,
    longestSessionSec: sessions.length
      ? Math.max(...sessions.map((s) => s.durationSec))
      : 0,
    clearedCount: data.games.filter((g) =>
      period === "all"
        ? isCleared(g)
        : g.clearedAt != null && g.clearedAt >= from && g.clearedAt <= to
    ).length,
    daily,
    backlogCount,
    backlogTrend,
    ranking,
    platforms,
  }
}

// ---------- backup ----------

export type Backup = {
  app: "PlayLog"
  version: 1
  exportedAt: number
  games: Game[]
  sessions: Session[]
  // Optional so pre-v0.15.0 backups still parse; sanitize
  // defaults a missing list to [].
  dormantEvents?: DormantEvent[]
  posts: Post[]
  settings?: PlayLogSettings
}

// Credentials and the running timer are intentionally excluded.
export function makeBackup(data: PlayLogData): Backup {
  return {
    app: "PlayLog",
    version: 1,
    exportedAt: Date.now(),
    games: data.games,
    sessions: data.sessions,
    dormantEvents: data.dormantEvents ?? [],
    posts: data.posts,
    settings: data.settings,
  }
}

export function parseBackup(text: string): PlayLogData {
  const raw = JSON.parse(text)
  if (!raw || raw.app !== "PlayLog" || !Array.isArray(raw.games)) {
    throw new Error("PlayLogのバックアップファイルではありません")
  }
  const data = sanitize(raw)
  data.active = null
  return data
}
