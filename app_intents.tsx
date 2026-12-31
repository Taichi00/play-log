// PlayLog App Intents: pause/resume button on the Live Activity.
//
// The intent runs in the "app_intents" environment (possibly while the
// main script is not running and the phone is locked), so it does the
// whole job itself:
//   1. Re-read playlog.json, toggle only the active timer, write back.
//      The parsed object is preserved as-is apart from `active`, so
//      unknown/future fields survive.
//   2. Tell the main app via shared Storage that the data changed, so
//      an open app reloads instead of overwriting with stale state.
//   3. Update the Live Activity UI immediately.
// If the data file cannot be read/written from this environment, it
// falls back to leaving a toggle request (with the tap timestamp) in
// shared Storage; the main app applies it when it next runs/polls,
// using the tap time so elapsed time stays correct.

import { AppIntentManager, AppIntentProtocol, LiveActivity } from "scripting"
import {
  TIMER_CHANGED_KEY,
  TIMER_TOGGLE_REQUEST_KEY,
  activeElapsedSec,
  dataFile,
  fmtClock,
  isPaused,
  platformDisplayName,
  prepareLiveActivityCover,
  toggledActive,
} from "./core"

declare const FileManager: any
declare const Storage: any

export const TogglePlayPauseIntent = AppIntentManager.register({
  name: "TogglePlayPauseIntent",
  // LiveActivityIntent: modifies a Live Activity; runs without
  // unlocking / opening the app (same family as KaraokeRecorder's
  // recording stop button, which uses its audio equivalent).
  protocol: AppIntentProtocol.LiveActivityIntent,
  perform: async () => {
    const now = Date.now()
    let data: any
    try {
      const raw = await FileManager.readAsString(dataFile())
      data = JSON.parse(raw)
      if (!data || !data.active) return // not playing: do nothing
      data.active = toggledActive(data.active, now)
      await FileManager.writeAsString(
        dataFile(),
        JSON.stringify(data, null, 2)
      )
    } catch (e) {
      // Could not touch the data file from here; ask the main app.
      try {
        Storage.set(TIMER_TOGGLE_REQUEST_KEY, now, { shared: true })
      } catch (e2) {
        // Nothing else we can do.
      }
      return
    }

    try {
      Storage.set(TIMER_CHANGED_KEY, now, { shared: true })
    } catch (e) {
      // Main app will still see fresh data on next launch.
    }

    // Refresh the Live Activity right away. Best-effort: if this
    // fails, the data is already correct and the main app re-syncs
    // the activity on its next poll/launch.
    try {
      const game = Array.isArray(data.games)
        ? data.games.find((g: any) => g && g.id === data.active.gameId)
        : undefined
      if (!game) return
      const elapsed = activeElapsedSec(data.active, now)
      const fromMs = now - elapsed * 1000
      const coverPath = await prepareLiveActivityCover(game)
      const state = {
        title: game.title,
        platform: platformDisplayName(game.platform),
        paused: isPaused(data.active),
        elapsedText: fmtClock(elapsed),
        fromMs,
        toMs: fromMs + 7 * 24 * 3600 * 1000,
        coverPath,
      }
      const LA: any = LiveActivity as any
      if (LA && LA.getAllActivities && LA.from) {
        const activities = await LA.getAllActivities()
        for (const act of activities || []) {
          if (!act || !act.id) continue
          if (act.state && act.state !== "active" && act.state !== "stale") {
            continue
          }
          // Skip other scripts' activities when the name is exposed.
          if (act.name && act.name !== "PlayLiveActivity") continue
          await LA.from(act.id, "PlayLiveActivity").update(state)
        }
      }
    } catch (e) {
      // Ignore; see above.
    }
  },
})
