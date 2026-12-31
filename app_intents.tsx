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
// container (playlog-live-timer.json, see core.ts). This intent:
//   1. records a diagnostic in shared Storage immediately, so
//      Settings can show whether perform even ran;
//   2. toggles the mirrored timer and writes it back;
//   3. updates the Live Activity UI right away;
//   4. notifies the main app via shared Storage so it reconciles
//      playlog.json from the mirror on launch / poll.
// If the mirror is missing/unreadable (e.g. an activity started
// before v0.7.1), it falls back to a toggle request in shared
// Storage, applied by the app at the tap timestamp.

import { AppIntentManager, AppIntentProtocol, LiveActivity, Path } from "scripting"

declare const FileManager: any
declare const Storage: any

// Duplicated from core.ts on purpose (self-contained file, see above).
const TIMER_CHANGED_KEY = "playlogTimerChangedAt"
const TIMER_TOGGLE_REQUEST_KEY = "playlogTimerToggleRequestedAt"
const INTENT_DIAG_KEY = "playlogIntentDiag"
const LIVE_TIMER_FILE = "playlog-live-timer.json"

function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = s % 60
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m)
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(ss).padStart(2, "0")}`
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

export const TogglePlayPauseIntent = AppIntentManager.register({
  name: "TogglePlayPauseIntent",
  protocol: AppIntentProtocol.LiveActivityIntent,
  perform: async () => {
    const now = Date.now()
    diag("実行開始")
    const trail: string[] = []
    let mirrorWritten = false
    try {
      const dir = FileManager.appGroupDocumentsDirectory
      if (!dir) throw new Error("appGroupDocumentsDirectoryが空")
      const file = Path.join(dir, LIVE_TIMER_FILE)
      const raw = await FileManager.readAsString(file)
      const mirror = JSON.parse(raw)
      if (!mirror || !mirror.active) {
        diag("ミラーに計測中タイマーなし→依頼フラグ")
        Storage.set(TIMER_TOGGLE_REQUEST_KEY, now, { shared: true })
        return
      }
      trail.push("ミラー読込OK")
      const active = mirror.active
      if (active.runningSince == null) {
        active.runningSince = now
      } else {
        active.accumulatedSec =
          active.accumulatedSec +
          Math.max(0, (now - active.runningSince) / 1000)
        active.runningSince = null
      }
      mirror.updatedAt = now
      mirror.source = "intent"
      await FileManager.writeAsString(file, JSON.stringify(mirror))
      mirrorWritten = true
      trail.push("ミラー書込OK")
      Storage.set(TIMER_CHANGED_KEY, now, { shared: true })

      const paused = active.runningSince == null
      const elapsed =
        active.accumulatedSec +
        (paused ? 0 : Math.max(0, (now - active.runningSince) / 1000))
      const fromMs = now - elapsed * 1000
      const state = {
        title: mirror.title || "",
        platform: mirror.platform || "",
        paused,
        elapsedText: fmtClock(elapsed),
        fromMs,
        toMs: fromMs + 24 * 3600 * 1000,
        coverPath: mirror.coverPath ?? null,
      }
      const LA: any = LiveActivity as any
      let updated = 0
      if (LA && LA.getAllActivities && LA.from) {
        const activities = await LA.getAllActivities()
        trail.push(`activities=${(activities || []).length}`)
        for (const act of activities || []) {
          if (!act || !act.id) continue
          if (act.state && act.state !== "active" && act.state !== "stale") {
            continue
          }
          if (act.name && act.name !== "PlayLiveActivity") continue
          await LA.from(act.id, "PlayLiveActivity").update(state)
          updated++
        }
      } else {
        trail.push("LiveActivity.from不可")
      }
      diag(
        `成功: ${paused ? "一時停止" : "再開"} / LA更新${updated}件 [${trail.join(" / ")}]`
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
