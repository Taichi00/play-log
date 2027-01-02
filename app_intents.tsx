// PlayLog App Intents: pause/resume button on the Live Activity.
//
// IMPORTANT: this file is deliberately self-contained (the only
// local import is the side-effect builder registration below),
// mirroring KaraokeRecorder's app_intents.tsx whose stop
// button works on device. v0.7.0 imported ./core and wrote
// Documents/playlog.json directly; on device the button did nothing
// (the intent environment cannot be assumed to resolve local modules
// the same way, nor to reach the app Documents directory).
//
// Instead, the app mirrors the active timer into the App Group
// container (playlog-live-timer.json, see core.ts).
//
// v0.7.2 (instant feedback): the button passes a snapshot of the
// state it was rendered with as intent params, so perform can build
// the toggled Live Activity state and push the UI update FIRST,
// before any file/Storage work. Diagnostics, the mirror write, and
// the app notification all happen after the update. The toggle is
// "set to target state" rather than a blind flip: a rapid second
// tap on a not-yet-refreshed snapshot carries the same params and
// therefore targets the same state, and the mirror write is skipped
// if the mirror already is in the target state, so stale params
// cannot corrupt the timer.
//
// If params are missing (an activity snapshot built before v0.7.2)
// or the mirror is missing/unreadable, it falls back to the v0.7.1
// flow: toggle the mirror, or leave a toggle request in shared
// Storage that the app applies at the tap timestamp.

import { AppIntentManager, AppIntentProtocol, LiveActivity, Path } from "scripting"
// Side-effect import: registers the PlayLiveActivity builder in the
// intent environment. LiveActivity.from() only returns an object
// with update() when the builder is registered in the current run
// (official docs, remote_updates/live_activities); without this the
// intent got a bare object and update was undefined (v0.22.1 diag).
// The circular import is safe: live_activity.tsx only references
// TogglePlayPauseIntent inside its builder render function, which
// runs after both modules have finished loading.
import "./live_activity"

declare const FileManager: any
declare const Storage: any

// Duplicated from core.ts on purpose (self-contained file, see above).
const TIMER_CHANGED_KEY = "playlogTimerChangedAt"
const TIMER_TOGGLE_REQUEST_KEY = "playlogTimerToggleRequestedAt"
const INTENT_DIAG_KEY = "playlogIntentDiag"
const LIVE_TIMER_FILE = "playlog-live-timer.json"

// Snapshot of the Live Activity state the button was rendered with.
// fromMs encodes the elapsed time while running (now - elapsed);
// elapsedText carries the frozen elapsed while paused.
export type TogglePlayPauseParams = {
  paused: boolean
  title: string
  platform: string
  coverPath: string | null
  fromMs: number
  elapsedText: string
}

function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = s % 60
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m)
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(ss).padStart(2, "0")}`
}

function parseClock(text: string): number {
  const parts = String(text || "")
    .split(":")
    .map((p) => parseInt(p, 10))
  if (parts.some((p) => Number.isNaN(p))) return 0
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2]
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  return 0
}

function diag(message: string) {
  try {
    Storage.set(INTENT_DIAG_KEY, `${new Date().toISOString()} ${message}`, {
      shared: true,
    })
  } catch (e) {
    // Diagnostics must never break the toggle itself.
  }
}

function buildState(
  base: { title: string; platform: string; coverPath: string | null },
  paused: boolean,
  elapsedSec: number,
  now: number
) {
  const fromMs = now - elapsedSec * 1000
  return {
    title: base.title || "",
    platform: base.platform || "",
    paused,
    elapsedText: fmtClock(elapsedSec),
    fromMs,
    toMs: fromMs + 24 * 3600 * 1000,
    coverPath: base.coverPath ?? null,
  }
}

async function updateLiveActivity(state: any): Promise<number> {
  const LA: any = LiveActivity as any
  if (!LA || !LA.getAllActivities || !LA.from) return 0
  const activities = await LA.getAllActivities()
  let updated = 0
  for (const act of activities || []) {
    if (!act || !act.id) continue
    if (act.state && act.state !== "active" && act.state !== "stale") {
      continue
    }
    if (act.name && act.name !== "PlayLiveActivity") continue
    const activity = LA.from(act.id, "PlayLiveActivity")
    // Guard: if the builder somehow is not registered in this
    // environment, from() returns an object without update().
    // Skip instead of throwing so the mirror write and the app
    // notification still happen; the app then syncs the Live
    // Activity itself via its polling path.
    if (!activity || typeof activity.update !== "function") continue
    await activity.update(state)
    updated++
  }
  return updated
}

async function readMirror(): Promise<any | null> {
  try {
    const dir = FileManager.appGroupDocumentsDirectory
    if (!dir) return null
    const raw = await FileManager.readAsString(
      Path.join(dir, LIVE_TIMER_FILE)
    )
    const mirror = JSON.parse(raw)
    return mirror && mirror.active ? mirror : null
  } catch (e) {
    return null
  }
}

// Same double-evaluation guard as the builder registration in
// live_activity.tsx: the circular import can evaluate this module
// twice in one context, so register the intent only once and reuse
// the cached handle. If registration throws because the native
// registry already has it, fall back to a callable that returns a
// plain params object so rendering the button never crashes.
const globalCache: any = globalThis as any
function registerTogglePlayPauseIntent(): any {
  if (globalCache.__playLogToggleIntent) {
    return globalCache.__playLogToggleIntent
  }
  try {
    const intent = AppIntentManager.register({
  name: "TogglePlayPauseIntent",
  protocol: AppIntentProtocol.LiveActivityIntent,
  perform: async (params?: TogglePlayPauseParams) => {
    const now = Date.now()
    const trail: string[] = []
    let mirrorWritten = false
    try {
      // Kick off the mirror read in parallel; it is only needed for
      // the bookkeeping after the UI update.
      const mirrorPromise = readMirror()

      let targetPaused: boolean
      let updated = 0
      if (params && typeof params.paused === "boolean") {
        // Fast path: params carry everything needed to render the
        // toggled state, so update the Live Activity before any
        // file or Storage access.
        targetPaused = !params.paused
        const elapsed = params.paused
          ? parseClock(params.elapsedText)
          : Math.max(0, (now - params.fromMs) / 1000)
        updated = await updateLiveActivity(
          buildState(params, targetPaused, elapsed, now)
        )
        trail.push(`即時LA更新${updated}件`)
      } else {
        // Old snapshot without params: derive the state from the
        // mirror, still updating the UI before writing anything.
        const mirror = await mirrorPromise
        if (!mirror) {
          diag("paramsなし・ミラーなし→依頼フラグ")
          Storage.set(TIMER_TOGGLE_REQUEST_KEY, now, { shared: true })
          return
        }
        const active = mirror.active
        targetPaused = active.runningSince != null
        const elapsed =
          active.accumulatedSec +
          (active.runningSince == null
            ? 0
            : Math.max(0, (now - active.runningSince) / 1000))
        updated = await updateLiveActivity(
          buildState(mirror, targetPaused, elapsed, now)
        )
        trail.push(`ミラー経由LA更新${updated}件`)
      }

      // Bookkeeping after the UI update: bring the mirror to the
      // target state (skipped if it already is there, which is how
      // a duplicate tap with stale params is absorbed), then notify
      // the app and record diagnostics.
      const mirror = await mirrorPromise
      if (mirror) {
        const active = mirror.active
        const mirrorPaused = active.runningSince == null
        if (mirrorPaused !== targetPaused) {
          if (targetPaused) {
            active.accumulatedSec =
              active.accumulatedSec +
              Math.max(0, (now - active.runningSince) / 1000)
            active.runningSince = null
          } else {
            active.runningSince = now
          }
          mirror.updatedAt = now
          mirror.source = "intent"
          const dir = FileManager.appGroupDocumentsDirectory
          await FileManager.writeAsString(
            Path.join(dir, LIVE_TIMER_FILE),
            JSON.stringify(mirror)
          )
          mirrorWritten = true
          trail.push("ミラー書込OK")
        } else {
          mirrorWritten = true
          trail.push("ミラーは既に目標状態（重複タップ吸収）")
        }
        Storage.set(TIMER_CHANGED_KEY, now, { shared: true })
      } else {
        trail.push("ミラーなし→依頼フラグ")
        Storage.set(TIMER_TOGGLE_REQUEST_KEY, now, { shared: true })
      }
      diag(
        `成功: ${targetPaused ? "一時停止" : "再開"} [${trail.join(" / ")}]`
      )
    } catch (e: any) {
      // Only fall back to a toggle request if the mirror was not
      // written; otherwise the app reconciles from the mirror and a
      // request would toggle a second time.
      diag(
        `失敗: ${e && e.message ? e.message : String(e)} [${trail.join(" / ")}]${mirrorWritten ? "" : "→依頼フラグ"}`
      )
      if (!mirrorWritten) {
        try {
          Storage.set(TIMER_TOGGLE_REQUEST_KEY, now, { shared: true })
        } catch (e2) {
          // Nothing else we can do.
        }
      }
    }
  },
    })
    globalCache.__playLogToggleIntent = intent
    return intent
  } catch (e) {
    if (globalCache.__playLogToggleIntent) {
      return globalCache.__playLogToggleIntent
    }
    const fallback = (params?: TogglePlayPauseParams) => params
    globalCache.__playLogToggleIntent = fallback
    return fallback
  }
}

export const TogglePlayPauseIntent = registerTogglePlayPauseIntent()
