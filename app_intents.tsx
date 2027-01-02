// PlayLog App Intents: pause/resume button on the Live Activity.
//
// IMPORTANT: this file is deliberately self-contained (no local
// imports), mirroring KaraokeRecorder's app_intents.tsx whose stop
// button works on device. v0.7.0 imported ./core and wrote
// Documents/playlog.json directly; on device the button did nothing
// (the intent environment cannot be assumed to resolve local modules
// the same way, nor to reach the app Documents directory).
//
// Instead, the app mirrors the active timer into the App Group
// container (playlog-live-timer.json, see core.ts).
//
// The button passes a snapshot of the state it was rendered with
// as intent params. The toggle is "set to target state" rather
// than a blind flip: a rapid second tap on a not-yet-refreshed
// snapshot carries the same params and therefore targets the same
// state, and the mirror write is skipped if the mirror already is
// in the target state, so stale params cannot corrupt the timer.
//
// v0.22.4: perform no longer tries to update the Live Activity
// itself. On device that path never worked (diagnostics showed
// "update is not a function", then "即時LA更新0件" after the
// builder-registration workaround), yet it forced this environment
// to load live_activity.tsx (a circular import) and enumerate
// activities through the host on every tap, while the main app
// instance intermittently died. The intent now only toggles the
// mirror and notifies the app; the app's 1s poll applies it and
// syncs the Live Activity. If the app is closed, the activity
// catches up on next launch, exactly as it already did.
//
// If params are missing (an activity snapshot built before v0.7.2)
// or the mirror is missing/unreadable, it falls back to the v0.7.1
// flow: toggle the mirror, or leave a toggle request in shared
// Storage that the app applies at the tap timestamp.

import { AppIntentManager, AppIntentProtocol, Path } from "scripting"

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

// Register the intent only once per context and reuse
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
      const mirror = await readMirror()
      if (!mirror) {
        diag("ミラーなし→依頼フラグ")
        Storage.set(TIMER_TOGGLE_REQUEST_KEY, now, { shared: true })
        return
      }
      const active = mirror.active
      const mirrorPaused = active.runningSince == null
      // Params carry the rendered state; target is its opposite.
      // Without params (old snapshot), toggle the mirror as-is.
      const targetPaused =
        params && typeof params.paused === "boolean"
          ? !params.paused
          : !mirrorPaused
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
