// PlayLog Live Activity: shows the game being played, its platform, and
// a live-updating elapsed timer on the Lock Screen / Dynamic Island.
//
// The state carries timestamps (not a pre-rendered string) so the timer
// keeps counting even while the main script is not running:
//   fromMs   = effective start (now - elapsed) while running
//   paused   = show the frozen elapsedText instead

import {
  Button,
  Circle,
  EmptyView,
  HStack,
  Image,
  LiveActivity,
  LiveActivityUI,
  LiveActivityUIExpandedBottom,
  LiveActivityUIExpandedCenter,
  LiveActivityUIExpandedLeading,
  LiveActivityUIExpandedTrailing,
  Spacer,
  Text,
  TimerIntervalLabel,
  VStack,
  ZStack,
  type LiveActivityUIBuilder,
} from "scripting"
import { TogglePlayPauseIntent } from "./app_intents"

export type PlayState = {
  title: string
  platform: string
  paused: boolean
  elapsedText: string
  fromMs: number
  toMs: number
  // Cover image inside the App Group container (Live Activity UI cannot
  // read app Documents). Null/absent = fallback gamecontroller icon.
  coverPath?: string | null
}

function CoverThumb({
  state,
  width,
  height,
  cornerRadius,
}: {
  state: PlayState
  width: number
  height: number
  cornerRadius: number
}) {
  if (state.coverPath) {
    return (
      <Image
        filePath={state.coverPath}
        resizable
        scaleToFill
        frame={{ width, height }}
        clipShape={{ type: "rect", cornerRadius }}
      />
    )
  }
  return (
    <Image
      systemName="gamecontroller.fill"
      foregroundStyle="#6C5CE7"
      font={26}
      frame={{ width, height }}
    />
  )
}

// TimerIntervalLabel reserves width for the longest value in its
// interval, which left a blank gap after short elapsed times
// ("0:19" + margin) in the Dynamic Island. Pin the frame to the
// current magnitude (plus one character of headroom for the next
// digit) and align the glyphs to the trailing edge so the right
// side is flush.
function Elapsed({
  state,
  font,
  charWidth,
}: {
  state: PlayState
  font?: number
  charWidth: number
}) {
  const width = (state.elapsedText.length + 1) * charWidth
  if (state.paused) {
    return (
      <Text
        monospaced
        font={font}
        fontWeight="semibold"
        foregroundStyle="secondaryLabel"
        multilineTextAlignment="trailing"
        frame={{ width, alignment: "trailing" }}
      >
        {state.elapsedText}
      </Text>
    )
  }
  return (
    <TimerIntervalLabel
      from={state.fromMs}
      to={state.toMs}
      countsDown={false}
      showsHours={true}
      monospaced
      font={font}
      fontWeight="semibold"
      multilineTextAlignment="trailing"
      frame={{ width, alignment: "trailing" }}
    />
  )
}

function PauseResumeButton({ state }: { state: PlayState }) {
  return (
    <Button
      buttonStyle="plain"
      intent={TogglePlayPauseIntent({
        // Snapshot of the rendered state so perform can push the
        // toggled UI immediately, without reading any file first.
        paused: state.paused,
        title: state.title,
        platform: state.platform,
        coverPath: state.coverPath ?? null,
        fromMs: state.fromMs,
        elapsedText: state.elapsedText,
      })}
    >
      <ZStack frame={{ width: 40, height: 40 }}>
        <Circle
          fill="rgba(120,120,128,0.25)"
          frame={{ width: 40, height: 40 }}
        />
        <Image
          systemName={state.paused ? "play.fill" : "pause.fill"}
          foregroundStyle="label"
          font={16}
          fontWeight="semibold"
          offset={state.paused ? { x: 1.5, y: 0 } : undefined}
        />
      </ZStack>
    </Button>
  )
}

// Lock Screen / expanded layout: cover on the left; on the right,
// the title on its own full-width line with the platform tucked
// directly under it (one tight group), while the timer +
// pause/resume button share that row band pinned to the trailing
// edge. The band is top-aligned so the platform sits right below
// the title instead of floating at the band's vertical center.
// While paused the platform name is dropped: just 「一時停止中」.
function ContentView(state: PlayState) {
  return (
    <HStack spacing={14} padding={{ horizontal: 16, vertical: 14 }}>
      <CoverThumb state={state} width={54} height={72} cornerRadius={8} />
      <VStack
        alignment="leading"
        spacing={2}
        layoutPriority={1}
        frame={{ maxWidth: "infinity", alignment: "leading" }}
      >
        <Text
          fontWeight="semibold"
          font={17}
          lineLimit={1}
          frame={{ maxWidth: "infinity", alignment: "leading" }}
        >
          {state.title}
        </Text>
        <HStack spacing={12} alignment="top" frame={{ maxWidth: "infinity" }}>
          <HStack spacing={6} padding={{ top: 3 }}>
            <Circle
              fill={state.paused ? "systemOrange" : "systemGreen"}
              frame={{ width: 8, height: 8 }}
            />
            <Text font={13} foregroundStyle="secondaryLabel" lineLimit={1}>
              {state.paused ? "一時停止中" : state.platform}
            </Text>
          </HStack>
          <Spacer />
          <HStack spacing={12} alignment="center">
            <Elapsed state={state} font={20} charWidth={12} />
            <PauseResumeButton state={state} />
          </HStack>
        </HStack>
      </VStack>
    </HStack>
  )
}

const builder: LiveActivityUIBuilder<PlayState> = (state) => (
  <LiveActivityUI
    content={<ContentView {...state} />}
    compactLeading={
      state.coverPath ? (
        <CoverThumb state={state} width={16} height={21} cornerRadius={4} />
      ) : (
        <Image systemName="gamecontroller.fill" foregroundStyle="#6C5CE7" />
      )
    }
    compactTrailing={<Elapsed state={state} charWidth={9.5} />}
    minimal={
      <Circle
        fill={state.paused ? "systemGray" : "systemGreen"}
        frame={{ width: 12, height: 12 }}
      />
    }
  >
    {/* Expanded: keep leading/trailing/center empty and put the full
        row in the bottom region. Putting it in the center made the
        island stretch horizontally with dead space on the right. */}
    <LiveActivityUIExpandedLeading>
      <EmptyView />
    </LiveActivityUIExpandedLeading>
    <LiveActivityUIExpandedTrailing>
      <EmptyView />
    </LiveActivityUIExpandedTrailing>
    <LiveActivityUIExpandedCenter>
      <EmptyView />
    </LiveActivityUIExpandedCenter>
    <LiveActivityUIExpandedBottom>
      <ContentView {...state} />
    </LiveActivityUIExpandedBottom>
  </LiveActivityUI>
)

// Register exactly once per JS context. live_activity.tsx is both
// an entry point (Live Activity extension) and imported by
// app_intents.tsx (so the builder exists in the intent
// environment), and app_intents.tsx is imported back here for the
// button intent. That cycle can make the host evaluate this module
// twice in one context, and a second register() with the same name
// throws ("Registering the same builder name repeatedly is not
// allowed", seen on the Lock Screen in v0.22.2). Cache the factory
// on globalThis so re-evaluation reuses it; if the native registry
// already has the builder from another context, fall back to a
// no-op factory instead of crashing module load (starting is
// best-effort in index.tsx, and intent updates go through
// LiveActivity.from(), which only needs the builder registered).
const globalCache: any = globalThis as any
function registerPlayLiveActivity(): any {
  if (globalCache.__playLogLiveActivityFactory) {
    return globalCache.__playLogLiveActivityFactory
  }
  try {
    const factory = LiveActivity.register("PlayLiveActivity", builder)
    globalCache.__playLogLiveActivityFactory = factory
    return factory
  } catch (e) {
    if (globalCache.__playLogLiveActivityFactory) {
      return globalCache.__playLogLiveActivityFactory
    }
    const fallback = () => ({
      start: async () => false,
      update: async () => {},
      end: async () => {},
    })
    globalCache.__playLogLiveActivityFactory = fallback
    return fallback
  }
}

export const PlayLiveActivity = registerPlayLiveActivity()
