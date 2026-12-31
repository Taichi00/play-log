// PlayLog Live Activity: shows the game being played, its platform, and
// a live-updating elapsed timer on the Lock Screen / Dynamic Island.
//
// The state carries timestamps (not a pre-rendered string) so the timer
// keeps counting even while the main script is not running:
//   fromMs   = effective start (now - elapsed) while running
//   paused   = show the frozen elapsedText instead

import {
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
  type LiveActivityUIBuilder,
} from "scripting"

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
      <Text monospaced font={font} fontWeight="semibold">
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

function ContentView(state: PlayState) {
  return (
    <HStack spacing={12} padding={{ horizontal: 16, vertical: 12 }}>
      <CoverThumb state={state} width={36} height={48} cornerRadius={6} />
      <VStack alignment="leading" spacing={2}>
        <Text fontWeight="semibold" lineLimit={1}>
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
      <Elapsed state={state} font={20} />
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
