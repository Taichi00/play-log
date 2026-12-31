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
  HStack,
  Image,
  LiveActivity,
  LiveActivityUI,
  LiveActivityUIExpandedCenter,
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

function Elapsed({ state, font }: { state: PlayState; font?: number }) {
  if (state.paused) {
    return (
      <Text
        monospaced
        font={font}
        fontWeight="semibold"
        foregroundStyle="secondaryLabel"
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
    />
  )
}

function PauseResumeButton({ state }: { state: PlayState }) {
  return (
    <Button buttonStyle="plain" intent={TogglePlayPauseIntent(undefined)}>
      <ZStack frame={{ width: 44, height: 44 }}>
        <Circle
          fill="rgba(120,120,128,0.25)"
          frame={{ width: 44, height: 44 }}
        />
        <Image
          systemName={state.paused ? "play.fill" : "pause.fill"}
          foregroundStyle="label"
          font={17}
          fontWeight="semibold"
          offset={state.paused ? { x: 1.5, y: 0 } : undefined}
        />
      </ZStack>
    </Button>
  )
}

function ContentView(state: PlayState) {
  return (
    <HStack spacing={14} padding={{ horizontal: 16, vertical: 14 }}>
      <CoverThumb state={state} width={54} height={72} cornerRadius={8} />
      <VStack alignment="leading" spacing={4} layoutPriority={1}>
        <Text fontWeight="semibold" font={17} lineLimit={2}>
          {state.title}
        </Text>
        <HStack spacing={6}>
          <Circle
            fill={state.paused ? "systemGray" : "systemGreen"}
            frame={{ width: 8, height: 8 }}
          />
          <Text font={13} foregroundStyle="secondaryLabel" lineLimit={1}>
            {state.paused ? `一時停止中 ・ ${state.platform}` : state.platform}
          </Text>
        </HStack>
      </VStack>
      <Spacer />
      <VStack alignment="trailing" spacing={8}>
        <Elapsed state={state} font={22} />
        <PauseResumeButton state={state} />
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
    compactTrailing={<Elapsed state={state} />}
    minimal={
      <Circle
        fill={state.paused ? "systemGray" : "systemGreen"}
        frame={{ width: 12, height: 12 }}
      />
    }
  >
    <LiveActivityUIExpandedCenter>
      <ContentView {...state} />
    </LiveActivityUIExpandedCenter>
  </LiveActivityUI>
)

export const PlayLiveActivity = LiveActivity.register(
  "PlayLiveActivity",
  builder
)
