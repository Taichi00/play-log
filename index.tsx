// PlayLog - ゲームのプレイ時間記録アプリ (Scripting)
//
// Tabs: フィード / ゲーム / 統計 / 設定
// - IGDB検索でカバー付き登録（機種ごとに別ゲーム）
// - タイマー（1本だけ・一時停止あり・Live Activity）＋手入力記録
// - プレイ中にテキスト投稿（経過タイムスタンプ付き）
// - 統計はプレイ時間集計中心
// データは Documents/PlayLog/ に保存。認証情報はKeychainのみ。

import {
  AreaPlot,
  Button,
  Chart,
  Form,
  Group,
  HStack,
  Image,
  LabeledContent,
  LazyVGrid,
  LinePlot,
  List,
  Menu,
  Navigation,
  NamespaceReader,
  NavigationDestination,
  NavigationStack,
  Picker,
  ProgressView,
  RectAreaChart,
  Rectangle,
  RoundedRectangle,
  Script,
  ScrollView,
  Section,
  SecureField,
  Spacer,
  Tab,
  TabView,
  Text,
  TextField,
  Toggle,
  Toolbar,
  ToolbarItem,
  ToolbarSpacer,
  VStack,
  ZStack,
  DatePicker,
  useColorScheme,
  useEffect,
  useObservable,
  useRef,
  useState,
} from "scripting"
import {
  ActiveTimer,
  DormantEvent,
  Game,
  GameClearFilter,
  GameSort,
  PLATFORM_PRESETS,
  Period,
  PlayLogData,
  PlayLogSettings,
  Post,
  Session,
  INTENT_DIAG_KEY,
  TIMER_CHANGED_KEY,
  TIMER_TOGGLE_REQUEST_KEY,
  activeElapsedSec,
  computeStats,
  coverColorFromRgb,
  coverColorRef,
  coverPath,
  emptyData,
  fmtClock,
  fmtDate,
  fmtDateTime,
  fmtDuration,
  fmtTime,
  fmtTimeToBeat,
  gameClearedTotalSec,
  gameLastPlayedAt,
  getLiveActivityCoverDiag,
  gameTotalSec,
  genreLabel,
  isCleared,
  isDormant,
  isPaused,
  loadData,
  makeBackup,
  prepareLiveActivityCover,
  parseBackup,
  platformDisplayName,
  readLiveTimerMirror,
  saveData,
  sortGames,
  toggledActive,
  uid,
  validCoverColor,
  writeLiveTimerMirror,
} from "./core"
import {
  CoverCandidate,
  IgdbCandidate,
  clearCredentials,
  downloadCover,
  fetchCoverCandidates,
  fetchGameMetaForGames,
  fetchTimeToBeatForGames,
  getCredentials,
  hasCredentials,
  hiResCoverUrl,
  saveCredentials,
  searchGames,
} from "./igdb"
import { fetchHltbTimeToBeat } from "./hltb"
import { PlayLiveActivity, PlayState } from "./live_activity"
import { MEDAL_OUTLINE_PNG_BASE64 } from "./medal"

declare const Device: any
declare const FileManager: any
declare const DocumentPicker: any
declare const ShareSheet: any
declare const Pasteboard: any
declare const Dialog: any
declare const Data: any
declare const UIImage: any
declare const Animation: any
declare const Transition: any
declare const withAnimation: any
declare const Storage: any
declare const HapticFeedback: any

// ---------- haptics (v0.20.0) ----------
// アプリ全体の操作に触覚フィードバックを入れる。強さの使い分け:
// selection=選択の変化（タブ・メニュー・ピッカー・チェック）
// light=通常のボタン・行タップ、soft=一時停止・シートを閉じる
// rigid=再開、medium=開始・ルーレット・休眠切り替え
// success=保存・投稿・終了などの完了、warning=削除・破棄・注意
// error=失敗。重なった呼び出し（ボタン＋シート開閉など）で二重に
// 鳴らないよう、90ms以内の連続呼び出しは間引く。シート開閉は
// 直前の操作で既に鳴っている場合は鳴らさない（ドラッグで閉じた
// ときだけ soft が鳴る）。
type HapticKind =
  | "selection"
  | "light"
  | "soft"
  | "rigid"
  | "medium"
  | "success"
  | "warning"
  | "error"
let lastHapticAt = 0
function haptic(kind: HapticKind) {
  const now = Date.now()
  if (now - lastHapticAt < 90) return
  lastHapticAt = now
  try {
    if (kind === "selection") HapticFeedback.selection()
    else if (kind === "light") HapticFeedback.lightImpact()
    else if (kind === "soft") HapticFeedback.softImpact()
    else if (kind === "rigid") HapticFeedback.rigidImpact()
    else if (kind === "medium") HapticFeedback.mediumImpact()
    else if (kind === "success") HapticFeedback.notificationSuccess()
    else if (kind === "warning") HapticFeedback.notificationWarning()
    else HapticFeedback.notificationError()
  } catch (e) {
    // Haptics unavailable; the action itself is unaffected.
  }
}
// シートの開閉。開く操作・保存・キャンセル等で直前に鳴っている
// 場合は重ねない。
function sheetHaptic(presented: boolean) {
  if (Date.now() - lastHapticAt < 500) return
  haptic(presented ? "light" : "soft")
}
// 既存ハンドラに触覚を足すラッパー。ハンドラ側で強いフィード
// バックが鳴った場合は、後段の light が間引きで消える。
function tapHaptic<T extends (...args: any[]) => any>(
  fn: T,
  kind: HapticKind = "light"
): T {
  return ((...args: any[]) => {
    const result = fn(...args)
    haptic(kind)
    return result
  }) as T
}

// ---------- 起動・最小化診断（v0.20.2） ----------
// scripting://run/... で既存インスタンスに戻った場合は onResume が
// 呼ばれるため、リスナーは画面表示前から登録し、直近イベントを
// アプリ全体で保持する。診断画面を開いたままでも更新されるよう、
// 購読者へ通知する。通知本文そのものは保持せず、有無だけ記録する。
type ResumeDiagnostic = {
  receivedAt: number
  count: number
  resumeFromMinimized: unknown
  widgetParameter: unknown
  controlWidgetParameter: unknown
  queryParameters: unknown
  hasNotificationInfo: boolean
  invocationSource: unknown
  invocationCallerName: unknown
  invocationCallerEnv: unknown
}

let latestResumeDiagnostic: ResumeDiagnostic | null = null
let resumeDiagnosticCount = 0
let resumeListenerRegistered = false
let resumeListenerError = ""
const resumeDiagnosticListeners = new Set<() => void>()

// Live Activityの一時停止ボタンで最小化される件の切り分け用
// （v0.22.1）。onMinimizeの発生時刻を共有ストレージに残し、
// Intent側の実行記録（INTENT_DIAG_KEY、先頭がISO時刻）と
// 突き合わせられるようにする。
const MINIMIZE_DIAG_KEY = "playlogMinimizeDiag"
let minimizeListenerRegistered = false
let minimizeListenerError = ""

function readMinimizeDiagnostic(): { count: number; lastAt: number } {
  try {
    const raw = Storage.get(MINIMIZE_DIAG_KEY, { shared: true })
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw
    if (parsed && typeof parsed.count === "number") {
      return { count: parsed.count, lastAt: parsed.lastAt || 0 }
    }
  } catch (e) {
    // 診断は本体を壊さない。
  }
  return { count: 0, lastAt: 0 }
}

// 本体側ブレッドクラム（v0.22.4）: Live Activityボタン押下時に
// 本体インスタンスが落ちる件の切り分け用。Intent適用経路の各段階を
// 共有ストレージに残し、落ちた直前にどこまで進んでいたかを
// 次回起動後の診断画面で確認できるようにする。直近10件。
const BREADCRUMB_KEY = "playlogMainBreadcrumb"
type Breadcrumb = { at: number; event: string }
function readBreadcrumbs(): Breadcrumb[] {
  try {
    const raw = Storage.get(BREADCRUMB_KEY, { shared: true })
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (b) => b && typeof b.at === "number" && typeof b.event === "string"
      )
    }
  } catch (e) {
    // 診断は本体を壊さない。
  }
  return []
}
// 詳細シートのタップスルーガード状態（v0.22.7）。コンポーネント
// のrefだと保存時の再マウントで初期化されるため、モジュール
// レベルに置く。
const detailSheetGuard = { open: false, closedAt: 0 }

function breadcrumb(event: string) {
  try {
    const next = [...readBreadcrumbs(), { at: Date.now(), event }].slice(-10)
    Storage.set(BREADCRUMB_KEY, JSON.stringify(next), { shared: true })
  } catch (e) {
    // 診断は本体を壊さない。
  }
}

function registerResumeDiagnostics() {
  if (resumeListenerRegistered) return
  try {
    const scriptApi = Script as any
    if (typeof scriptApi.onResume !== "function") {
      resumeListenerError = "Script.onResume がありません"
      return
    }
    scriptApi.onResume((details: any) => {
      resumeDiagnosticCount += 1
      latestResumeDiagnostic = {
        receivedAt: Date.now(),
        count: resumeDiagnosticCount,
        resumeFromMinimized: details?.resumeFromMinimized,
        widgetParameter: details?.widgetParameter,
        controlWidgetParameter: details?.controlWidgetParameter,
        queryParameters: details?.queryParameters,
        hasNotificationInfo: !!details?.notificationInfo,
        invocationSource: details?.invocation?.source,
        invocationCallerName: details?.invocation?.caller?.name,
        invocationCallerEnv: details?.invocation?.caller?.env,
      }
      resumeDiagnosticListeners.forEach((listener) => listener())
    })
    resumeListenerRegistered = true
  } catch (e) {
    resumeListenerError = e instanceof Error ? e.message : String(e)
  }
  try {
    const scriptApi = Script as any
    if (typeof scriptApi.onMinimize !== "function") {
      minimizeListenerError = "Script.onMinimize がありません"
      return
    }
    scriptApi.onMinimize(() => {
      try {
        const prev = readMinimizeDiagnostic()
        Storage.set(
          MINIMIZE_DIAG_KEY,
          JSON.stringify({ count: prev.count + 1, lastAt: Date.now() }),
          { shared: true }
        )
      } catch (e) {
        // 診断は本体を壊さない。
      }
      resumeDiagnosticListeners.forEach((listener) => listener())
    })
    minimizeListenerRegistered = true
  } catch (e) {
    minimizeListenerError = e instanceof Error ? e.message : String(e)
  }
}

registerResumeDiagnostics()

function diagnosticValue(value: unknown): string {
  if (value === undefined) return "未取得"
  if (value === null) return "null"
  if (typeof value === "boolean") return value ? "true" : "false"
  if (typeof value === "string") return value || "（空文字）"
  try {
    const text = JSON.stringify(value)
    if (!text) return String(value)
    return text.length > 300 ? `${text.slice(0, 300)}...` : text
  } catch (e) {
    return String(value)
  }
}

function scriptDiagnosticValue(read: () => unknown): string {
  try {
    return diagnosticValue(read())
  } catch (e) {
    return `取得不可（${e instanceof Error ? e.message : String(e)}）`
  }
}

function diagnosticDateTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

const ACCENT = "#6C5CE7"

// 実効カラースキーム（設定のテーマ上書き込み）。Appが描画のたびに
// 更新し、CoverImage等の小さな部品がctx経由なしで参照する。
// useColorScheme()はシステム外観を購読するので、システム切替でも
// Appが再描画され、この値も追従する。
let effectiveScheme: "light" | "dark" = "light"
// 設定のテーマ指定そのもの（systemはundefined=システム追従）。
// シートは独立したpresentation境界のため、各NavigationStackに
// preferredColorSchemeとして渡して強制テーマを伝播させる。
let appearancePreference: "light" | "dark" | undefined = undefined
function appearancePref() {
  return appearancePreference
}

// カバー枠線: ライトでは黒・透明度80%、ダークでは白・透明度80%。
// ゲーム詳細の大カバーだけは背景がカバー色テーマのため白固定。
function coverOutlineColor(whiteFixed = false): string {
  if (whiteFixed || effectiveScheme === "dark") {
    return "rgba(255,255,255,0.2)"
  }
  return "rgba(0,0,0,0.2)"
}

// リスト行カバーの共通サイズ（ゲームタブ／フィードで統一）
const LIST_COVER = { width: 44, height: 58, cornerRadius: 8 }

// リスト末尾がミニプレイヤーに隠れないための下部余白。
// ミニプレイヤー高さ約68pt＋間隔16pt。
function miniPlayerInset(active: boolean) {
  return active
    ? {
        bottom: {
          spacing: 0,
          content: <Spacer frame={{ height: 84 }} />,
        },
      }
    : undefined
}

// ゲームタブのリスト末尾スペーサー。追加ボタンはタブレベルの
// 固定オーバーレイ（v0.15.2）で、計測中はミニプレイヤーの上に
// 浮く（v0.16.4）ため、末尾が隠れない高さを空ける。
// fab=trueのページ（入口・一覧）は追加ボタン分を常に空け、
// 詳細画面（fab=false）は計測中のみミニプレイヤー分を空ける。
// 選択モード中は下ToolBarが安全領域を取るためスペーサー不要。
function gamesBottomInset(active: boolean, selecting = false, fab = false) {
  if (selecting) return undefined
  const height = active ? (fab ? 126 : 84) : fab ? 76 : 0
  return height
    ? {
        bottom: {
          spacing: 0,
          content: <Spacer frame={{ height }} />,
        },
      }
    : undefined
}

// ---------- cover artwork theme (game detail) ----------

type CoverTheme = { bg: string; fg: string; fg2: string; dark: boolean }

const coverColorCache = new Map<string, CoverTheme>()

// カバー画像のパレットから代表色を1色選ぶ（鮮やかさと占有率で採点）。
// 詳細背景テーマと統計のゲーム色で共用する。
function pickPaletteColor(
  palette: any[]
): { red: number; green: number; blue: number } | null {
  let best: any = null
  let bestScore = -1
  for (const entry of palette || []) {
    const c = entry?.color
    if (!c || (c.alpha ?? 1) < 0.9) continue
    const sat =
      Math.max(c.red, c.green, c.blue) - Math.min(c.red, c.green, c.blue)
    const lum = 0.2126 * c.red + 0.7152 * c.green + 0.0722 * c.blue
    let score = (entry.fraction || 0) * (0.3 + sat * 1.4)
    if (lum > 0.93) score *= 0.25
    if (lum < 0.04) score *= 0.4
    if (score > bestScore) {
      bestScore = score
      best = c
    }
  }
  return best
}

// 背景色は代表色を少し濃くし、文字色はコントラスト比で黒/白を自動選択。
function pickArtworkTheme(palette: any[]): CoverTheme | null {
  const best = pickPaletteColor(palette)
  if (!best) return null
  const r = best.red * 0.85
  const g = best.green * 0.85
  const b = best.blue * 0.85
  const toHex = (v: number) =>
    Math.round(Math.max(0, Math.min(1, v)) * 255)
      .toString(16)
      .padStart(2, "0")
  const bg = `#${toHex(r)}${toHex(g)}${toHex(b)}`
  const lin = (v: number) =>
    v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
  const relLum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
  const contrastWhite = 1.05 / (relLum + 0.05)
  const contrastBlack = (relLum + 0.05) / 0.05
  const white = contrastWhite >= contrastBlack
  return {
    bg,
    fg: white ? "#ffffff" : "#000000",
    fg2: white ? "rgba(255,255,255,0.72)" : "rgba(0,0,0,0.6)",
    dark: white,
  }
}

function ThemeBackground({ bg }: { bg: string }) {
  return (
    <Rectangle
      fill={bg}
      frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
      ignoresSafeArea
    />
  )
}

// 統計のバー／ドット用のカバー代表色を抽出する（v0.14.6）。
// 結果はGame.coverColorに永続化されるので、抽出はカバーごとに
// 一度だけ。解析前に108x144へ縮小してコストを抑える（代表色の
// 判定には十分な解像度）。ローカルファイル優先、無ければURL。
// 失敗したらnull（呼び出し側は割り当てパレット色にフォールバック）。
async function extractCoverColor(game: Game): Promise<string | null> {
  try {
    const file = coverPath(game)
    let image = file ? await UIImage.fromFile(file) : null
    if (!image && game.coverUrl) {
      image = await UIImage.fromURL(game.coverUrl)
    }
    if (!image) return null
    const thumb = image.preparingThumbnail?.({ width: 108, height: 144 })
    const palette =
      (thumb ?? image)?.dominantColors?.(8) ??
      image?.dominantColors?.(8) ??
      []
    const best = pickPaletteColor(palette)
    if (!best) return null
    return coverColorFromRgb(best.red, best.green, best.blue)
  } catch (e) {
    return null
  }
}

// 当たり判定がボタン自体の範囲だけになるピル型ボタン
function PillButton({
  title,
  systemImage,
  action,
  bg,
  fg,
  compact = false,
  minWidth,
  disabled = false,
}: {
  title: string
  systemImage?: string
  action: () => void
  bg: string
  fg: string
  compact?: boolean
  minWidth?: number
  disabled?: boolean
}) {
  return (
    <Button
      buttonStyle="plain"
      disabled={disabled}
      action={() => {
        action()
        haptic("light")
      }}
    >
      <HStack
        spacing={6}
        frame={minWidth ? { minWidth } : undefined}
        padding={
          compact
            ? { horizontal: 16, vertical: 8 }
            : { horizontal: 20, vertical: 11 }
        }
        background={bg}
        clipShape={{ type: "rect", cornerRadius: 999 }}
        contentShape={{ type: "rect", cornerRadius: 999 }}
      >
        {systemImage ? (
          <Image
            systemName={systemImage}
            font={compact ? 13 : 15}
            foregroundStyle={fg}
          />
        ) : null}
        <Text
          font={compact ? 14 : 16}
          fontWeight="semibold"
          foregroundStyle={fg}
        >
          {title}
        </Text>
      </HStack>
    </Button>
  )
}

// 背景ありの丸アイコンボタン（開始・投稿用）。
// Button自体がタップを受けるので、行のonTapGestureと競合しない。
function CircleIconButton({
  systemImage,
  action,
  disabled = false,
  size = 40,
}: {
  systemImage: string
  action: () => void
  disabled?: boolean
  size?: number
}) {
  return (
    <Button
      buttonStyle="plain"
      disabled={disabled}
      action={() => {
        action()
        haptic("light")
      }}
    >
      <ZStack
        frame={{ width: size, height: size }}
        background={disabled ? "rgba(120,120,128,0.25)" : ACCENT}
        clipShape={{ type: "rect", cornerRadius: 999 }}
        contentShape={{ type: "rect", cornerRadius: 999 }}
      >
        <Image
          systemName={systemImage}
          font={16}
          fontWeight="semibold"
          foregroundStyle={disabled ? "secondaryLabel" : "white"}
          offset={systemImage === "play.fill" ? { x: 1.5, y: 0 } : undefined}
        />
      </ZStack>
    </Button>
  )
}

type Ctx = {
  data: PlayLogData
  // 実効カラースキーム（設定のシステム/ライト/ダークを解決済み）
  scheme: "light" | "dark"
  // Live view of the same data. Pushed destination pages are not
  // recreated when App re-renders, and reading dataObs.value in a
  // component body does not subscribe it (Scripting tracks reads
  // inside JSX); pages use the useData hook, which subscribes
  // explicitly and forces a re-render on every update.
  dataObs: { value: PlayLogData; setValue: (next: PlayLogData) => void }
  update: (next: PlayLogData) => void
  // Settings-only update based on the latest data (never a stale ctx).
  updateSettings: (patch: Partial<PlayLogSettings>) => void
  startTimer: (gameId: string) => void
  pauseTimer: () => void
  resumeTimer: () => void
  finishTimer: () => void
  discardTimer: () => void
  // 投稿できたらtrue（空文字・未計測時はfalseで何もしない）。
  addPost: (text: string) => boolean
  openPlaying: () => void
  // 確認ダイアログ付きゲーム削除（詳細/長押しメニュー共通）。
  // タイマー計測中は理由を表示して削除しない。
  requestDeleteGame: (game: Game) => void
  // ゲーム一覧の選択モード中はミニプレイヤーを隠すための通知
  // （下ToolBarのアクションと重ならないように、v0.15.0）。
  setSelecting: (selecting: boolean) => void
  // ルーレット対象（今表示されてるゲーム一覧）の報告。一覧ページが
  // 絞り込み・検索・クリアフィルター適用後の表示中ゲームidを、
  // 自分のpathキーと一緒にAppへ渡す（v0.19.0）。
  reportVisibleGames: (pageKey: string, gameIds: string[]) => void
  // 推定クリア時間のHowLongToBeat補完を今すぐ回す（登録・編集直後）。
  // 実行中なら何もしない。未チェックのゲームだけが対象（v0.22.0）。
  refreshHltb: () => void
}

function App() {
  const systemScheme = useColorScheme()
  const selection = useObservable<string>("games")
  // ゲームタブのナビゲーションpath（初期表示は「すべてのゲーム」）。
  const gamesPath = useObservable<string[]>(["all"])
  const [data, setData] = useState<PlayLogData>(emptyData())
  const dataObs = useObservable<PlayLogData>(emptyData())
  const [loaded, setLoaded] = useState(false)
  const [showPlaying, setShowPlaying] = useState(false)
  // 開くたびに増やし、PlayingSheetをkeyで再マウントさせて
  // フェードインを毎回最初から実行させる。
  const [playingOpenCount, setPlayingOpenCount] = useState(0)
  // プレイヤーシートの投稿下書き。シートを閉じても残るよう
  // App側で保持し、終了・破棄時にクリアする。
  const [postDraft, setPostDraft] = useState("")
  // ゲーム一覧の選択モード（v0.15.0）。選択中はミニプレイヤーを
  // 隠して下ToolBarのアクションと重ならないようにする。
  const [selectingGames, setSelectingGames] = useState(false)
  // ゲーム追加シート。追加ボタンはナビゲーションに追従しない
  // タブレベルの固定オーバーレイ（v0.15.2）なので、状態もAppで持つ。
  const [showAddGame, setShowAddGame] = useState(false)
  // ルーレット（v0.19.0）。対象は一覧ページから報告された表示中
  // ゲーム。シートは開くたびkeyで再マウントして回し直す
  // （PlayingSheetと同じ方式。閉じている間はsheet contentへの
  // prop更新が届かないことがあるため）。
  const [rouletteReport, setRouletteReport] = useState<{
    pageKey: string
    gameIds: string[]
  } | null>(null)
  const [roulettePool, setRoulettePool] = useState<Game[]>([])
  const [showRoulette, setShowRoulette] = useState(false)
  const [rouletteOpenCount, setRouletteOpenCount] = useState(0)
  const dataRef = useRef<PlayLogData>(emptyData())
  const activityRef = useRef<any>(null)
  // Live Activity pause/resume button coordination (app_intents.tsx):
  // last shared-Storage timestamps we have already applied.
  const intentReadyRef = useRef(false)
  const lastTimerChangedRef = useRef(0)
  const lastToggleRequestRef = useRef(0)
  const lastMirrorUpdatedRef = useRef(0)
  // Intent適用中フラグ: ポーリングの再入と、HLTB補完との同時実行を防ぐ。
  const intentApplyingRef = useRef(false)

  // タブ切り替えの触覚（選択の変化なので selection）
  useEffect(() => {
    const cb = (value: string, oldValue: string) => {
      if (value !== oldValue) haptic("selection")
    }
    selection.subscribe(cb)
    return () => selection.unsubscribe(cb)
  }, [])

  useEffect(() => {
    breadcrumb("本体起動")
    void (async () => {
      const loadedData = await loadData()
      dataRef.current = loadedData
      dataObs.setValue(loadedData)
      setData(loadedData)
      setLoaded(true)
      // Apply a pause/resume tap that happened while the app was
      // closed and the intent could not write the data file itself.
      // The stored timestamp is the tap time, so elapsed stays exact.
      try {
        lastTimerChangedRef.current =
          Storage.get(TIMER_CHANGED_KEY, { shared: true }) || 0
        const requestedAt =
          Storage.get(TIMER_TOGGLE_REQUEST_KEY, { shared: true }) || 0
        lastToggleRequestRef.current = requestedAt
        // Reconcile a pause/resume tap the intent applied to the
        // App Group mirror while the app was closed.
        const mirror = await readLiveTimerMirror()
        if (mirror) lastMirrorUpdatedRef.current = mirror.updatedAt
        if (
          mirror &&
          mirror.source === "intent" &&
          mirror.active &&
          loadedData.active &&
          mirror.active.id === loadedData.active.id &&
          (mirror.active.runningSince !== loadedData.active.runningSince ||
            mirror.active.accumulatedSec !==
              loadedData.active.accumulatedSec)
        ) {
          const next: PlayLogData = { ...loadedData, active: mirror.active }
          update(next)
          void syncLiveActivity(next, true)
        } else if (
          requestedAt > 0 &&
          loadedData.active &&
          requestedAt > loadedData.active.startedAt
        ) {
          const next: PlayLogData = {
            ...loadedData,
            active: toggledActive(loadedData.active, requestedAt),
          }
          update(next)
          void syncLiveActivity(next, true)
        } else if (loadedData.active) {
          void syncLiveActivity(loadedData, true)
        }
      } catch (e) {
        if (loadedData.active) void syncLiveActivity(loadedData, true)
      }
      intentReadyRef.current = true
      void migrateCoversToHiRes()
      // IGDB補完（ジャンル等＋推定時間フォールバック）の後に
      // HowLongToBeat補完を回し、推定時間をHLTB値へ差し替える。
      void (async () => {
        await backfillGameMeta()
        await backfillHltb()
      })()
    })()
  }, [])

  // While the app is open, watch for Live Activity button taps:
  // - CHANGED: intent already updated playlog.json -> reload so we
  //   never overwrite it with stale in-memory state.
  // - REQUEST: intent could not write the file -> toggle here, at
  //   the tap timestamp.
  useEffect(() => {
    const timer = setInterval(() => {
      if (!intentReadyRef.current || intentApplyingRef.current) return
      try {
        const requestedAt =
          Storage.get(TIMER_TOGGLE_REQUEST_KEY, { shared: true }) || 0
        if (requestedAt > lastToggleRequestRef.current) {
          lastToggleRequestRef.current = requestedAt
          const current = dataRef.current
          if (current.active && requestedAt > current.active.startedAt) {
            breadcrumb("依頼フラグ検知・適用")
            const next: PlayLogData = {
              ...current,
              active: toggledActive(current.active, requestedAt),
            }
            update(next)
            void syncLiveActivity(next, true)
            breadcrumb("依頼フラグ適用完了")
            return
          }
        }
        const changedAt =
          Storage.get(TIMER_CHANGED_KEY, { shared: true }) || 0
        if (changedAt > lastTimerChangedRef.current) {
          lastTimerChangedRef.current = changedAt
          intentApplyingRef.current = true
          breadcrumb("Intent変更検知")
          void (async () => {
            try {
              // The intent toggled the App Group mirror; apply it to
              // the real data. (v0.7.0 intents wrote playlog.json
              // directly, so fall back to reloading the file.)
              const mirror = await readLiveTimerMirror()
              breadcrumb("ミラー読込完了")
              const current = dataRef.current
              if (
                mirror &&
                mirror.source === "intent" &&
                mirror.updatedAt > lastMirrorUpdatedRef.current &&
                mirror.active &&
                current.active &&
                mirror.active.id === current.active.id
              ) {
                lastMirrorUpdatedRef.current = mirror.updatedAt
                const next: PlayLogData = { ...current, active: mirror.active }
                update(next)
                breadcrumb("ミラー適用完了・LA同期開始")
                await syncLiveActivity(next, true)
                breadcrumb("LA同期完了")
                return
              }
              breadcrumb("ミラー不一致・ファイル再読込")
              const fresh = await loadData()
              dataRef.current = fresh
              dataObs.setValue(fresh)
              setData(fresh)
              await syncLiveActivity(fresh, true)
              breadcrumb("再読込・LA同期完了")
            } catch (e) {
              breadcrumb(
                `Intent適用例外: ${e instanceof Error ? e.message : String(e)}`
              )
            } finally {
              intentApplyingRef.current = false
            }
          })()
        }
      } catch (e) {
        // Storage unavailable; timer data itself is unaffected.
      }
    }, 1000)
    return () => clearInterval(timer)
  }, [])

  function update(next: PlayLogData) {
    dataRef.current = next
    dataObs.setValue(next)
    setData(next)
    // 保存失敗を未処理rejectionにしない（ホストがインスタンスを
    // 終了させる要因になりうるため、必ず捕捉して記録する）。
    saveData(next).catch((e) => {
      breadcrumb(`保存例外: ${e instanceof Error ? e.message : String(e)}`)
    })
  }

  function updateSettings(patch: Partial<PlayLogSettings>) {
    haptic("selection")
    const current = dataRef.current
    update({
      ...current,
      settings: { ...current.settings, ...patch },
    })
  }

  // One-time migration (v0.1.4): games registered with the low-res
  // t_cover_big URL get the t_cover_big_2x URL and a fresh local cover.
  // Only games whose download succeeds are updated, so failures keep the
  // old URL and are retried on the next launch; upgraded games no longer
  // match, so this naturally runs once per game.
  async function migrateCoversToHiRes() {
    const targets = dataRef.current.games.filter((g) => hiResCoverUrl(g.coverUrl))
    if (!targets.length) return
    const upgraded = new Map<string, { coverUrl: string; coverFile: string }>()
    for (const game of targets) {
      const url = hiResCoverUrl(game.coverUrl)!
      const file = await downloadCover(url, game.id)
      if (file) upgraded.set(game.id, { coverUrl: url, coverFile: file })
    }
    if (!upgraded.size) return
    // Local cover files were overwritten in place; drop cached artwork
    // colors so they are re-extracted from the hi-res image.
    coverColorCache.clear()
    const current = dataRef.current
    update({
      ...current,
      games: current.games.map((g) => {
        const up = upgraded.get(g.id)
        if (!up) return g
        // 同じ絵柄の高解像度化なので抽出済み代表色はそのまま使える。
        // キーだけ新しいカバー参照に付け替える。
        return {
          ...g,
          ...up,
          coverColorKey: g.coverColor
            ? `${up.coverFile}|${up.coverUrl}`
            : g.coverColorKey,
        }
      }),
    })
  }

  // One-time backfill (v0.4.0 genres, v0.4.1 companies, v0.5.0
  // time-to-beat): games registered before each feature have that
  // field === undefined. Genres+companies come from one IGDB query;
  // time-to-beat is a separate endpoint, fetched independently so a
  // failure in one doesn't block the other. A successful fetch always
  // writes a value (possibly [] / null) for whichever field was
  // missing, so each game is only fetched once per field. Failures
  // leave the fields undefined and are retried on the next launch.
  // Manual games (no igdbId) are skipped.
  async function backfillGameMeta() {
    if (!hasCredentials()) return
    const metaTargets = dataRef.current.games.filter(
      (g) =>
        g.igdbId != null &&
        (g.genres === undefined || g.companies === undefined)
    )
    const ttbTargets = dataRef.current.games.filter(
      (g) => g.igdbId != null && g.timeToBeat === undefined
    )
    if (!metaTargets.length && !ttbTargets.length) return
    const [meta, ttb] = await Promise.all([
      metaTargets.length
        ? fetchGameMetaForGames(metaTargets.map((g) => g.igdbId!)).catch(
            () => null
          )
        : Promise.resolve(null),
      ttbTargets.length
        ? fetchTimeToBeatForGames(ttbTargets.map((g) => g.igdbId!)).catch(
            () => null
          )
        : Promise.resolve(null),
    ])
    if (!meta && !ttb) return
    const current = dataRef.current
    update({
      ...current,
      games: current.games.map((g) => {
        if (g.igdbId == null) return g
        let next = g
        if (
          meta &&
          meta.has(g.igdbId) &&
          (g.genres === undefined || g.companies === undefined)
        ) {
          const m = meta.get(g.igdbId)!
          next = {
            ...next,
            genres: g.genres === undefined ? m.genres : g.genres,
            companies: g.companies === undefined ? m.companies : g.companies,
          }
        }
        if (ttb && ttb.has(g.igdbId) && g.timeToBeat === undefined) {
          next = { ...next, timeToBeat: ttb.get(g.igdbId) }
        }
        return next
      }),
    })
  }

  // HowLongToBeat backfill (v0.22.0): replace the IGDB estimate
  // with HLTB's Main Story for every game not checked yet, newest
  // first, one search at a time with a pause between requests so
  // HLTB is not hammered (cap per run; the rest continue on the
  // next launch or after the next registration). A confident HLTB
  // match replaces timeToBeat; a miss keeps the IGDB fallback (or
  // null) and marks hltbChecked so it is not searched again.
  // Network failure stops the batch without marking anything, so
  // the next launch retries. Manual games are included; games
  // whose only title is Japanese get their English name from IGDB
  // first when credentials are available.
  const hltbRunningRef = useRef(false)
  async function backfillHltb() {
    if (hltbRunningRef.current) return
    hltbRunningRef.current = true
    try {
      const hasJapanese = (v: string) => /[぀-ヿ一-鿿]/.test(v)
      let targets = dataRef.current.games
        .filter(
          (g) => g.timeToBeat?.source !== "hltb" && !g.hltbChecked
        )
        .sort((a, b) => b.createdAt - a.createdAt)
      if (!targets.length) return

      // Fill in English titles / release years from IGDB for the
      // targets that need them for matching.
      const nameTargets = targets.filter(
        (g) =>
          g.igdbId != null &&
          ((!g.originalTitle && hasJapanese(g.title)) ||
            g.releaseYear === undefined)
      )
      if (nameTargets.length && hasCredentials()) {
        try {
          const meta = await fetchGameMetaForGames(
            nameTargets.map((g) => g.igdbId!)
          )
          const current = dataRef.current
          update({
            ...current,
            games: current.games.map((g) => {
              if (g.igdbId == null || !meta.has(g.igdbId)) return g
              const m = meta.get(g.igdbId)!
              return {
                ...g,
                originalTitle:
                  g.originalTitle ||
                  (m.name && m.name !== g.title ? m.name : undefined),
                releaseYear: g.releaseYear ?? m.releaseYear,
                genres: g.genres === undefined ? m.genres : g.genres,
                companies:
                  g.companies === undefined ? m.companies : g.companies,
              }
            }),
          })
          const byId = new Map(
            dataRef.current.games.map((g) => [g.id, g])
          )
          targets = targets.map((g) => byId.get(g.id) ?? g)
        } catch (e) {
          // Proceed with whatever titles we already have.
        }
      }

      const sleep = (ms: number) =>
        new Promise<void>((resolve) => setTimeout(resolve, ms))
      let processed = 0
      for (const target of targets) {
        if (processed >= 40) break
        // Intent適用中は重い更新を重ねない（競合回避）。
        while (intentApplyingRef.current) await sleep(300)
        const searchTitle = target.originalTitle || target.title
        if (hasJapanese(searchTitle) && target.igdbId != null) {
          // No English title yet (IGDB lookup failed or no
          // credentials): leave unchecked for a later retry.
          continue
        }
        let match
        try {
          match = await fetchHltbTimeToBeat(
            searchTitle,
            target.releaseYear
          )
        } catch (e) {
          // Endpoint/network failure: stop here, retry next launch.
          break
        }
        processed++
        const current = dataRef.current
        update({
          ...current,
          games: current.games.map((g) => {
            if (g.id !== target.id) return g
            if (g.timeToBeat?.source === "hltb") return g
            return {
              ...g,
              hltbChecked: true,
              timeToBeat: match ?? g.timeToBeat ?? null,
            }
          }),
        })
        await sleep(400)
      }
    } finally {
      hltbRunningRef.current = false
    }
  }

  function playState(
    d: PlayLogData,
    coverPath: string | null = null
  ): PlayState | null {
    if (!d.active) return null
    const game = d.games.find((g) => g.id === d.active!.gameId)
    if (!game) return null
    const elapsed = activeElapsedSec(d.active, Date.now())
    const fromMs = Date.now() - elapsed * 1000
    return {
      title: game.title,
      platform: platformDisplayName(game.platform),
      paused: isPaused(d.active),
      elapsedText: fmtClock(elapsed),
      fromMs,
      // 24h cap: a longer interval makes TimerIntervalLabel reserve
      // width for e.g. "167:59:59", leaving a blank gap after the
      // actual elapsed time in the Dynamic Island.
      toMs: fromMs + 24 * 3600 * 1000,
      coverPath,
    }
  }

  // Live Activity同期は直列化し、実行中の追加要求は最新だけに
  // まとめる。並行実行すると activityRef がまだ無い状態で
  // start() が二重に走ったり、ミラー書き込みが競合したりする。
  const syncChainRef = useRef<Promise<void>>(Promise.resolve())
  const syncPendingRef = useRef<{
    d: PlayLogData
    startIfNeeded: boolean
  } | null>(null)
  const syncRunningRef = useRef(false)
  function syncLiveActivity(
    d: PlayLogData,
    startIfNeeded = false
  ): Promise<void> {
    if (syncRunningRef.current) {
      syncPendingRef.current = {
        d,
        startIfNeeded:
          startIfNeeded || (syncPendingRef.current?.startIfNeeded ?? false),
      }
      return syncChainRef.current
    }
    syncRunningRef.current = true
    syncChainRef.current = (async () => {
      try {
        let current: { d: PlayLogData; startIfNeeded: boolean } | null = {
          d,
          startIfNeeded,
        }
        while (current) {
          await syncLiveActivityNow(current.d, current.startIfNeeded)
          current = syncPendingRef.current
          syncPendingRef.current = null
        }
      } catch (e) {
        breadcrumb(
          `LA同期例外: ${e instanceof Error ? e.message : String(e)}`
        )
      } finally {
        syncRunningRef.current = false
      }
    })()
    return syncChainRef.current
  }

  async function syncLiveActivityNow(d: PlayLogData, startIfNeeded = false) {
    // Copy the cover into the App Group container first; the Live
    // Activity UI cannot read app Documents. Every start/update path
    // (start, pause, resume, app relaunch) goes through here, so the
    // cover reference is always fresh, including after a cover change.
    const activeGame = d.active
      ? d.games.find((g) => g.id === d.active!.gameId)
      : undefined
    const cover = activeGame
      ? await prepareLiveActivityCover(activeGame)
      : null
    const state = playState(d, cover)
    // Mirror the timer into the App Group container so the Live
    // Activity pause/resume intent can toggle it without reaching
    // app Documents (see core.ts / app_intents.tsx).
    try {
      await writeLiveTimerMirror({
        active: d.active,
        title: state ? state.title : "",
        platform: state ? state.platform : "",
        coverPath: cover,
        updatedAt: Date.now(),
        source: "app",
      })
    } catch (e) {
      // Mirror is best-effort; the intent falls back to a request.
    }
    try {
      if (!state) {
        if (activityRef.current) {
          await activityRef.current.end(
            {
              title: "",
              platform: "",
              paused: true,
              elapsedText: "0:00",
              fromMs: Date.now(),
              toMs: Date.now(),
              coverPath: null,
            },
            { dismissTimeInterval: 0 }
          )
          activityRef.current = null
        }
        return
      }
      if (!activityRef.current) {
        if (!startIfNeeded) return
        const activity = PlayLiveActivity()
        if (await activity.start(state)) activityRef.current = activity
      } else {
        await activityRef.current.update(state)
      }
    } catch (e) {
      // Live Activity is best-effort; the timer itself is in the data file.
    }
  }

  function startTimer(gameId: string) {
    const current = dataRef.current
    if (current.active) return
    const next: PlayLogData = {
      ...current,
      active: {
        id: uid(),
        gameId,
        startedAt: Date.now(),
        accumulatedSec: 0,
        runningSince: Date.now(),
      },
    }
    update(next)
    haptic("medium")
    void syncLiveActivity(next, true)
    // 開始時はシートを開かず、統合バー表示だけにする
  }

  function pauseTimer() {
    const current = dataRef.current
    if (!current.active || isPaused(current.active)) return
    const next: PlayLogData = {
      ...current,
      active: {
        ...current.active,
        accumulatedSec: activeElapsedSec(current.active, Date.now()),
        runningSince: null,
      },
    }
    update(next)
    haptic("soft")
    void syncLiveActivity(next)
  }

  function resumeTimer() {
    const current = dataRef.current
    if (!current.active || !isPaused(current.active)) return
    const next: PlayLogData = {
      ...current,
      active: { ...current.active, runningSince: Date.now() },
    }
    update(next)
    haptic("rigid")
    void syncLiveActivity(next, true)
  }

  function finishTimer() {
    const current = dataRef.current
    if (!current.active) return
    const durationSec = Math.round(
      activeElapsedSec(current.active, Date.now())
    )
    const session: Session = {
      id: current.active.id,
      gameId: current.active.gameId,
      startedAt: current.active.startedAt,
      endedAt: Date.now(),
      durationSec,
      source: "timer",
    }
    const next: PlayLogData = {
      ...current,
      sessions: [session, ...current.sessions],
      active: null,
    }
    update(next)
    haptic("success")
    void syncLiveActivity(next)
    setShowPlaying(false)
    setPostDraft("")
  }

  function discardTimer() {
    const current = dataRef.current
    if (!current.active) return
    // Posts made during a discarded session are removed with it.
    const next: PlayLogData = {
      ...current,
      posts: current.posts.filter((p) => p.sessionId !== current.active!.id),
      active: null,
    }
    update(next)
    haptic("warning")
    void syncLiveActivity(next)
    setShowPlaying(false)
    setPostDraft("")
  }

  function addPost(text: string) {
    const current = dataRef.current
    if (!current.active || !text.trim()) return false
    const post: Post = {
      id: uid(),
      gameId: current.active.gameId,
      sessionId: current.active.id,
      text: text.trim(),
      createdAt: Date.now(),
      elapsedSec: Math.round(activeElapsedSec(current.active, Date.now())),
    }
    update({ ...current, posts: [post, ...current.posts] })
    haptic("success")
    return true
  }

  // ゲーム削除の共通処理。詳細画面・長押しメニューすべてここを
  // 通るので、ガードと確認文言がずれない。
  async function requestDeleteGame(game: Game) {
    const showActiveAlert = async () => {
      await Dialog.alert({
        title: "計測中です",
        message:
          "このゲームのタイマーが動いています。終了または破棄してから削除してください。",
      }).catch(() => {})
    }
    if (dataRef.current.active?.gameId === game.id) {
      haptic("warning")
      await showActiveAlert()
      return
    }
    haptic("light")
    if (
      !(await confirmDelete(
        `「${game.title}」と、そのセッション・投稿をすべて削除します。`
      ))
    ) {
      return
    }
    // 確認ダイアログ表示中に計測が始まっていた場合に備えて再チェックし、
    // 削除対象も最新のデータから引く。
    const current = dataRef.current
    if (current.active?.gameId === game.id) {
      haptic("warning")
      await showActiveAlert()
      return
    }
    update({
      ...current,
      games: current.games.filter((g) => g.id !== game.id),
      sessions: current.sessions.filter((s) => s.gameId !== game.id),
      dormantEvents: (current.dormantEvents ?? []).filter(
        (e) => e.gameId !== game.id
      ),
      posts: current.posts.filter((p) => p.gameId !== game.id),
    })
    haptic("warning")
  }

  const appearance = data.settings?.appearance ?? "system"
  const scheme: "light" | "dark" =
    appearance === "system" ? systemScheme : appearance
  effectiveScheme = scheme
  appearancePreference = appearance === "system" ? undefined : appearance

  const ctx: Ctx = {
    scheme,
    // Getter, not a snapshot: a ctx captured by a pushed page or sheet
    // still reads the latest data instead of reverting newer changes
    // when it spreads ctx.data into an update.
    get data() {
      return dataRef.current
    },
    dataObs,
    update,
    updateSettings,
    startTimer,
    pauseTimer,
    resumeTimer,
    finishTimer,
    discardTimer,
    addPost,
    openPlaying: () => {
      haptic("light")
      setPlayingOpenCount((count) => count + 1)
      setShowPlaying(true)
    },
    requestDeleteGame: (game) => {
      void requestDeleteGame(game)
    },
    setSelecting: setSelectingGames,
    refreshHltb: () => {
      void backfillHltb()
    },
    reportVisibleGames: (pageKey, gameIds) => {
      setRouletteReport((prev) =>
        prev &&
        prev.pageKey === pageKey &&
        prev.gameIds.join("\n") === gameIds.join("\n")
          ? prev
          : { pageKey, gameIds }
      )
    },
  }

  // ルーレットを開く。対象は今表示されてるゲーム一覧（一覧ページ
  // からの報告が現在のページと一致するとき）。入口リストや値一覧
  // など一覧でない画面では、全ゲーム（クリア絞り込み適用後）を
  // 対象にする。開いた時点の対象をスナップショットして渡すので、
  // 回転中にデータが変わっても対象はぶれない。
  function openRoulette() {
    const current = dataRef.current
    const top = gamesPath.value[gamesPath.value.length - 1] ?? ""
    let pool: Game[]
    if (rouletteReport && rouletteReport.pageKey === top) {
      const byId = new Map(current.games.map((g) => [g.id, g]))
      pool = rouletteReport.gameIds
        .map((id) => byId.get(id))
        .filter((g): g is Game => !!g)
    } else {
      pool = current.games.filter((g) =>
        gameMatchesClearFilter(g, gameClearFilterOf(current))
      )
    }
    if (pool.length < 2) {
      haptic("warning")
      void Dialog.alert({
        title: "ルーレットできません",
        message:
          "対象のゲームが2本未満です。絞り込みや検索を変えてみてください。",
      }).catch(() => {})
      return
    }
    haptic("medium")
    setRoulettePool(pool)
    setRouletteOpenCount((count) => count + 1)
    setShowRoulette(true)
  }

  if (!loaded) {
    return (
      <VStack spacing={12} padding>
        <ProgressView />
        <Text foregroundStyle="secondaryLabel">読み込み中…</Text>
      </VStack>
    )
  }

  const activeGame = data.active
    ? data.games.find((g) => g.id === data.active!.gameId)
    : undefined
  return (
    <NamespaceReader>
      {(namespace: any) => (
        <ZStack
          alignment="bottom"
          tint={ACCENT}
          sheet={addGameSheet(ctx, showAddGame, setShowAddGame)}
          preferredColorScheme={
            appearance === "system" ? undefined : appearance
          }
        >
          <Group
            sheet={{
              isPresented: showRoulette,
              onChanged: (presented: boolean) => {
                sheetHaptic(presented)
                if (!presented) setShowRoulette(false)
              },
              content: (
                <RouletteSheet
                  key={rouletteOpenCount}
                  ctx={ctx}
                  pool={roulettePool}
                  onClose={() => setShowRoulette(false)}
                  onOpenDetail={(gameId) => {
                    setShowRoulette(false)
                    // シートが閉じてから詳細へpushする（同時にやると
                    // 遷移が競合するため少し待つ）。
                    setTimeout(() => {
                      gamesPath.setValue([...gamesPath.value, `game:${gameId}`])
                    }, 380)
                  }}
                />
              ),
            }}
          >
          <Group
            sheet={{
              isPresented: showPlaying && !!data.active,
              onChanged: (presented: boolean) => {
                sheetHaptic(presented)
                if (!presented) setShowPlaying(false)
              },
              content: data.active ? (
                <PlayingSheet
                  key={playingOpenCount}
                  ctx={ctx}
                  namespace={namespace}
                  draft={postDraft}
                  setDraft={setPostDraft}
                  onClose={() => setShowPlaying(false)}
                />
              ) : (
                <Text> </Text>
              ),
            }}
          >
            {/* tintでタブバー・ナビバー・ボタン等のデフォルト青を
                テーマカラーの紫に統一する（環境値として配下へ伝播）。
                ゲーム詳細のカバー色テーマはtoolbarColorScheme側で
                別途制御されるため競合しない。 */}
            <TabView selection={selection} tint={ACCENT}>
              <Tab title="フィード" systemImage="text.bubble" value="feed">
                <FeedTab ctx={ctx} />
              </Tab>
              <Tab title="ゲーム" systemImage="gamecontroller" value="games">
                <GamesTab ctx={ctx} path={gamesPath} />
              </Tab>
              <Tab title="統計" systemImage="chart.bar" value="stats">
                <StatsTab ctx={ctx} />
              </Tab>
              <Tab title="設定" systemImage="gearshape" value="settings">
                <SettingsTab ctx={ctx} />
              </Tab>
            </TabView>
          </Group>
          </Group>
          <VStack
            // ミニプレイヤーは全タブ共通の通常位置（v0.16.4）。
            // ゲームタブの追加ボタンは計測中この上に浮く。
            padding={{
              bottom: 60,
              horizontal: 12,
            }}
            animation={{
              animation: Animation.smooth({ duration: 0.35 }),
              value: data.active
                ? `${data.active.id}-${isPaused(data.active)}-${selectingGames}`
                : "",
            }}
          >
            {data.active && activeGame && !selectingGames ? (
              <Group
                transition={Transition.move("bottom")
                  .combined(Transition.opacity())
                  .animation(Animation.smooth({ duration: 0.35 }))}
              >
                <MiniPlayer
                  ctx={ctx}
                  game={activeGame}
                  namespace={namespace}
                />
              </Group>
            ) : null}
          </VStack>
          {/* ルーレット＋ゲーム追加ボタン（v0.15.2、ルーレットは
              v0.19.0で追加ボタンの左隣に）。各ページのsafeAreaInsetではなく
              ミニプレイヤーと同じタブレベルのオーバーレイとして固定し、
              ページ遷移のアニメーションに追従させない。
              ゲームタブ表示中のみ・選択モード中とゲーム詳細では非表示。
              計測中はミニプレイヤー（bottom 60・高さ約68）の上に
              12pt空けて表示する（v0.16.4）。
              selection/gamesPathのvalueはJSX内で読むことで追従する。 */}
          {selection.value === "games" &&
          !selectingGames &&
          !(gamesPath.value[gamesPath.value.length - 1] ?? "").startsWith(
            "game:"
          ) ? (
            <HStack
              spacing={12}
              padding={{
                bottom: data.active ? 140 : 76,
                leading: 16,
                trailing: 22,
              }}
              frame={{ maxWidth: "infinity" }}
              animation={{
                animation: Animation.smooth({ duration: 0.35 }),
                value: data.active ? "active" : "idle",
              }}
            >
              <Spacer />
              <ZStack
                frame={{ width: 44, height: 44 }}
                glassEffect={{
                  glass: UIGlass.regular().interactive(),
                  shape: { type: "rect", cornerRadius: 22 },
                }}
                contentShape={{ type: "rect", cornerRadius: 22 }}
                onTapGesture={openRoulette}
              >
                <Image
                  systemName="dice.fill"
                  font={18}
                  fontWeight="semibold"
                  foregroundStyle="label"
                />
              </ZStack>
              <ZStack
                frame={{ width: 44, height: 44 }}
                glassEffect={{
                  glass: UIGlass.regular().interactive(),
                  shape: { type: "rect", cornerRadius: 22 },
                }}
                contentShape={{ type: "rect", cornerRadius: 22 }}
                onTapGesture={() => {
                    haptic("light")
                    setShowAddGame(true)
                  }}
              >
                <Image
                  systemName="plus"
                  font={18}
                  fontWeight="semibold"
                  foregroundStyle="label"
                />
              </ZStack>
            </HStack>
          ) : null}
        </ZStack>
      )}
    </NamespaceReader>
  )
}

// 経過時間だけを毎秒更新する最小コンポーネント。
// 以前はApp全体で毎秒nowを更新していたため、開いているメニュー等の
// スクロールがリセットされていた。tickをこのTextだけに局所化し、
// 一時停止中はinterval自体を回さない。
function ElapsedText({
  active,
  font,
  fontWeight,
  foregroundStyle,
  lineLimit,
}: {
  active: ActiveTimer
  font?: number
  fontWeight?: string
  foregroundStyle?: string
  lineLimit?: number
}) {
  const [now, setNow] = useState(Date.now())
  const running = !isPaused(active)
  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running, active.runningSince])
  return (
    <Text
      font={font}
      fontWeight={fontWeight}
      monospaced
      lineLimit={lineLimit}
      foregroundStyle={foregroundStyle}
    >
      {fmtClock(activeElapsedSec(active, now))}
    </Text>
  )
}

// タブバーの上に浮くミニプレイヤー（計測中のみ・全タブ共通表示）。
// カバー小サムネ・ゲーム名・機種/一時停止中・経過時間・一時停止/再開ボタン。
// タップでプレイヤーシート（投稿フォーム＋終了・破棄）が開く。
// ピル全体をズーム遷移の起点にして、シートへ形状変化させる。
function MiniPlayer({
  ctx,
  game,
  namespace,
}: {
  ctx: Ctx
  game: Game
  namespace?: any
}) {
  const active = ctx.data.active
  if (!active) return null
  const paused = isPaused(active)
  return (
    <HStack
      spacing={12}
      padding={{ horizontal: 14, vertical: 10 }}
      frame={{ maxWidth: "infinity" }}
      glassEffect={{
        glass: UIGlass.regular().interactive(),
        shape: { type: "rect", cornerRadius: 32 },
      }}
      contentShape={{ type: "rect", cornerRadius: 32 }}
      matchedTransitionSource={
        namespace ? { id: "playing", namespace } : undefined
      }
      onTapGesture={ctx.openPlaying}
    >
      <CoverImage game={game} width={36} height={48} cornerRadius={6} />
      <VStack
        alignment="leading"
        spacing={2}
        frame={{ maxWidth: "infinity", alignment: "leading" }}
      >
        <Text fontWeight="bold" lineLimit={1} truncationMode="tail">
          {game.title}
        </Text>
        <Text
          font="footnote"
          foregroundStyle={paused ? "systemOrange" : "secondaryLabel"}
          lineLimit={1}
        >
          {paused ? "一時停止中" : game.platform}
        </Text>
      </VStack>
      <ElapsedText
        active={active}
        font={17}
        fontWeight="semibold"
        foregroundStyle={paused ? "secondaryLabel" : undefined}
      />
      <Button
        title=""
        buttonStyle="borderless"
        systemImage={paused ? "play.fill" : "pause.fill"}
        font={26}
        foregroundStyle="label"
        action={paused ? ctx.resumeTimer : ctx.pauseTimer}
      />
    </HStack>
  )
}

// ---------- shared UI pieces ----------

function CoverImage({
  game,
  width,
  height,
  cornerRadius = 8,
  shadow = false,
  whiteOutline = false,
}: {
  game: Game
  width: number
  height: number
  cornerRadius?: number
  shadow?: boolean
  // ゲーム詳細の大カバー用: ライト/ダークに関わらず白枠線固定
  whiteOutline?: boolean
}) {
  // FeedDividerと同じ理由でシステム外観を直接購読し、keyで作り直す
  const systemScheme = useColorScheme()
  const scheme = appearancePreference ?? systemScheme
  const path = coverPath(game)
  const placeholder = (
    <RoundedRectangle
      fill="systemGray5"
      frame={{ width, height }}
      cornerRadius={cornerRadius}
    />
  )
  const shadowProp = shadow
    ? { color: "rgba(0,0,0,0.3)", radius: 16, y: 8 }
    : undefined
  // ライト黒/ダーク白・透明度80%（不透明度20%）の枠線。
  // ゲーム詳細の大カバーだけ白固定。角丸に沿わせる。
  const outline = (
    <RoundedRectangle
      key={whiteOutline ? "white" : scheme}
      fill="clear"
      stroke={{
        shapeStyle:
          whiteOutline || scheme === "dark"
            ? "rgba(255,255,255,0.2)"
            : "rgba(0,0,0,0.2)",
        strokeStyle: { lineWidth: 1 },
      }}
      frame={{ width, height }}
      cornerRadius={cornerRadius}
    />
  )
  if (path) {
    return (
      <ZStack>
        <Image
          filePath={path}
          resizable
          scaleToFill
          frame={{ width, height }}
          clipShape={{ type: "rect", cornerRadius }}
          shadow={shadowProp}
        />
        {outline}
      </ZStack>
    )
  }
  if (game.coverUrl) {
    return (
      <ZStack>
        <Image
          imageUrl={game.coverUrl}
          resizable
          scaleToFill
          frame={{ width, height }}
          clipShape={{ type: "rect", cornerRadius }}
          shadow={shadowProp}
          placeholder={placeholder}
        />
        {outline}
      </ZStack>
    )
  }
  return (
    <ZStack>
      {placeholder}
      {outline}
    </ZStack>
  )
}

// プラットフォームごとのテーマカラー。プリセット外の自由入力名にも
// 部分一致で色が付くよう、キーワードで判定する。
function platformTheme(platform: string): { tint: string; fg: string } {
  const p = platform.toLowerCase()
  // 全機種を色で判別できるよう、本体色・ブランドイメージに沿いつつ、
  // 同じ系統（Switch系・DS系・PS系・Xbox系・GB系等）は同系色で
  // 明度・彩度差を付けて割り当てる。
  // 判定は具体的な機種を先に置く（Switch 2→Switch、Wii U→Wii、
  // 3DS→DS、GBA/GBC→GB、SFC→ファミコン、PS5→PS一般、Steam→PC等）。
  // --- Nintendo ---
  if (/switch\s*2/.test(p)) {
    return { tint: "#7A0C1A", fg: "white" } // Switch 2: 黒基調＋Switchと同系の深いクリムゾン
  }
  if (p.includes("switch")) {
    return { tint: "#E60012", fg: "white" } // Switch: 任天堂レッド
  }
  if (p.includes("wii u") || p.includes("wiiu")) {
    return { tint: "#0090C8", fg: "white" } // Wii U: ロゴの水色（PS4の青より明るいシアン寄り）
  }
  if (p.includes("wii")) {
    return { tint: "#A8D8E8", fg: "black" } // Wii: Wii Uと同系の淡い水色グレー（黒文字）
  }
  if (p.includes("3ds")) {
    return { tint: "#006B7A", fg: "white" } // 3DS: DSと同系の濃いティール
  }
  if (p.includes("nintendo ds") || /\bnds\b/.test(p) || /\bds\b/.test(p)) {
    return { tint: "#5FA8A0", fg: "white" } // DS: 3DSと同系の明るいティールグレー
  }
  if (p.includes("gamecube") || p.includes("game cube")) {
    return { tint: "#5B2D90", fg: "white" } // GameCube: 本体のインディゴパープル
  }
  if (p.includes("nintendo 64") || /\bn64\b/.test(p)) {
    return { tint: "#2F3542", fg: "white" } // Nintendo 64: 本体のダークスレート
  }
  if (p.includes("game boy advance") || /\bgba\b/.test(p)) {
    return { tint: "#1F7A6D", fg: "white" } // GBA: GB系と同系の濃い青緑
  }
  if (p.includes("game boy color") || /\bgbc\b/.test(p)) {
    return { tint: "#2E9E6B", fg: "white" } // GBC: GB系と同系の中間の緑
  }
  if (p.includes("game boy") || /\bgb\b/.test(p)) {
    return { tint: "#8BAC0F", fg: "black" } // Game Boy: 液晶の黄緑（明るいので黒文字）
  }
  if (
    p.includes("super famicom") ||
    p.includes("super nintendo") ||
    /\bsnes\b/.test(p) ||
    /\bsfc\b/.test(p)
  ) {
    return { tint: "#9B7EB8", fg: "black" } // スーパーファミコン: 本体のラベンダーグレー
  }
  if (
    p.includes("famicom") ||
    p.includes("nintendo entertainment") ||
    /\bnes\b/.test(p)
  ) {
    return { tint: "#9C3B2E", fg: "white" } // ファミコン/NES: 本体の赤茶（Switch 2のクリムゾンより茶寄り）
  }
  if (p.includes("nintendo")) {
    return { tint: "#E60012", fg: "white" } // その他Nintendo系: 任天堂レッド
  }
  // --- PlayStation ---
  if (p.includes("playstation 5") || /\bps\s?5\b/.test(p)) {
    return { tint: "#E8E8ED", fg: "black" } // PS5: 本体の白基調（黒文字）
  }
  if (p.includes("playstation 4") || /\bps\s?4\b/.test(p)) {
    return { tint: "#0070CC", fg: "white" } // PS4: PSブルー
  }
  if (p.includes("playstation 3") || /\bps\s?3\b/.test(p)) {
    return { tint: "#1F2A44", fg: "white" } // PS3: PS系の青系統で最も暗いネイビー
  }
  if (p.includes("playstation 2") || /\bps\s?2\b/.test(p)) {
    return { tint: "#0A2A6B", fg: "white" } // PS2: ロゴの濃い青
  }
  if (p.includes("vita")) {
    return { tint: "#3B2E7A", fg: "white" } // PS Vita: 濃い青紫
  }
  if (p.includes("playstation portable") || /\bpsp\b/.test(p)) {
    return { tint: "#8FB4D9", fg: "black" } // PSP: PS系の青系統の明るい青灰（黒文字）
  }
  if (p.includes("playstation") || /\bpsx?\b/.test(p)) {
    return { tint: "#C4CFDE", fg: "black" } // 初代PS等: PS系の青系統の淡い青灰（黒文字）
  }
  // --- Xbox ---
  if (p.includes("xbox series")) {
    return { tint: "#107C10", fg: "white" } // Xbox Series X|S: Xboxグリーン
  }
  if (p.includes("xbox one")) {
    return { tint: "#0B4F0B", fg: "white" } // Xbox One: 濃い緑
  }
  if (p.includes("xbox 360")) {
    return { tint: "#84C447", fg: "black" } // Xbox 360: 明るいライムグリーン（黒文字）
  }
  if (p.includes("xbox")) {
    return { tint: "#14532D", fg: "white" } // 初代Xbox等: 深緑
  }
  // --- Sega ---
  if (p.includes("dreamcast")) {
    return { tint: "#E86A17", fg: "white" } // Dreamcast: うずまきロゴのオレンジ
  }
  if (p.includes("saturn")) {
    return { tint: "#35477D", fg: "white" } // Sega Saturn: ネイビー
  }
  if (
    p.includes("mega drive") ||
    p.includes("genesis") ||
    p.includes("game gear")
  ) {
    return { tint: "#4A1F24", fg: "white" } // メガドライブ等: 黒本体＋赤アクセントの黒に近い赤茶
  }
  if (p.includes("sega")) {
    return { tint: "#0060A9", fg: "white" } // その他Sega系: セガブルー
  }
  // --- その他 ---
  if (p.includes("arcade")) {
    return { tint: "#C2187A", fg: "white" } // Arcade: ネオンピンク
  }
  if (p.includes("steam")) {
    return { tint: "#2E5F8F", fg: "white" } // Steam: 青みを強めたスチールブルー（PC判定より先）
  }
  if (p.includes("android")) {
    return { tint: "#3DDC84", fg: "black" } // Androidグリーン（明るいので黒文字、Xboxと明るさで区別）
  }
  if (p.includes("ios") || p.includes("iphone") || p.includes("ipad")) {
    return { tint: "#AEAEB2", fg: "black" } // iOS: シルバーグレー（黒文字）
  }
  if (
    /\bpc\b/.test(p) ||
    p.includes("windows") ||
    p.includes("mac") ||
    p.includes("linux")
  ) {
    return { tint: "#636366", fg: "white" } // PC: グレー
  }
  return { tint: "#8D6E63", fg: "white" } // その他・未知: ウォームブラウン（他機種と被らない中立色）
}

// largeはゲーム詳細ヘッダー専用。クリア済み表示（メダル高さ18pt・
// 文字14pt semibold）と大きさを揃えるため、文字14pt・padding拡大。
// リスト・グリッド等の通常バッジ（11pt）は変更しない（v0.13.4）。
function PlatformBadge({
  platform,
  large = false,
}: {
  platform: string
  large?: boolean
}) {
  const theme = platformTheme(platform)
  return (
    <Text
      font={large ? 14 : 11}
      fontWeight="semibold"
      foregroundStyle={theme.fg}
      lineLimit={1}
      fixedSize={
        large ? { horizontal: true, vertical: true } : undefined
      }
      padding={
        large
          ? { horizontal: 10, vertical: 3 }
          : { horizontal: 7, vertical: 3 }
      }
      glassEffect={{
        glass: UIGlass.regular().tint(theme.tint),
        shape: { type: "rect", cornerRadius: 999 },
      }}
    >
      {platformDisplayName(platform)}
    </Text>
  )
}

// クリア済みメダルバッジ（カバー右下に重ねる）
// ユーザー提供の金メダルイラスト（透過PNG）を表示する。
// GitHub snapshot pushがUTF-8テキスト専用のため、画像ファイルは
// 同梱せず medal.ts にbase64テキストとして埋め込み、
// UIImage.fromBase64String で復元して Image image prop で描画する
// （公式ドキュメント ui_image/en.md の方式）。
// 配置にoffsetは使わない（glassEffect絡みの二重ずれ対策として
// v0.12.5で確立した方式を維持）。カバーを子に含む
// ZStack alignment="bottomTrailing" で右下に寄せ、インセットは
// ラッパーのpadding（trailing/bottom）で付ける。
// 全メダル共通。画像の形に沿った黒の枠線（透明度80%）を
// シルエット膨張で焼き込んだ別画像（121x160、周囲8pxの余白込み）。
// カバー画像の上でも輪郭が埋もれないようにする（v0.12.22、
// v0.12.28で全使用箇所に適用）。
const MEDAL_OUTLINE_IMAGE = (() => {
  try {
    return UIImage.fromBase64String(MEDAL_OUTLINE_PNG_BASE64)
  } catch {
    return null
  }
})()

// メダル画像（実体105x144、幅:高さ=0.729）。height指定で
// 幅は比率から正確に決める（丸めると小さい表示で比率がずれる）。
// scaleToFitはビュー自体を親コンテナに合わせて縮める修飾子で、
// テキスト行の中では縦だけ圧縮されて潰れて見えたため使わず、
// aspectRatio（contentMode:"fit"）で画像自体の比率を保つ（v0.12.16）。
// 復元に失敗した環境では従来のトロフィーアイコンにフォールバック。
// inline指定時はタイトル文字のベースラインに揃うよう
// firstTextBaselineガイドを下端の少し上（リボン下部が
// ベースラインより下に垂れる位置）に置く。Text内への画像
// 埋め込みはScriptingのTextが文字列のみ対応のため不可で、
// HStack alignment="firstTextBaseline" と組み合わせて
// インライン表示らしく見せる（v0.12.15）。
function MedalImage({
  height,
  inline = false,
}: {
  // メダル本体（105x144部分）の高さ。枠線入り画像は周囲余白込みで
  // 121x160のため、表示高さは160/144倍にして本体サイズを合わせる
  height: number
  inline?: boolean
}) {
  const ratio = 121 / 160
  const displayHeight = (height * 160) / 144
  const width = displayHeight * ratio
  const image = MEDAL_OUTLINE_IMAGE
  // ベースラインは本体下端の3pt上。本体上端は余白分（表示高さの
  // 8/160）だけ下がるため、その分を足す
  const alignmentGuide = inline
    ? {
        alignment: "firstTextBaseline" as const,
        value: (displayHeight * 8) / 160 + height - 3,
      }
    : undefined
  if (!image) {
    return (
      <Image
        systemName="trophy.fill"
        font={Math.round(height * 0.7)}
        foregroundStyle="#e6a817"
        frame={{ width, height: displayHeight }}
        alignmentGuide={alignmentGuide}
      />
    )
  }
  return (
    <Image
      image={image}
      resizable
      aspectRatio={{ value: ratio, contentMode: "fit" }}
      frame={{ width, height: displayHeight }}
      fixedSize={{ horizontal: true, vertical: true }}
      alignmentGuide={alignmentGuide}
    />
  )
}

function TrophyBadge({
  size = 28,
  inset = 3,
}: {
  // メダル本体の高さ（枠線・余白込みの表示高さはMedalImage側で換算）
  size?: number
  inset?: number
}) {
  return (
    <ZStack padding={{ trailing: inset, bottom: inset }}>
      <MedalImage height={size} />
    </ZStack>
  )
}

// ゲーム詳細内の投稿行（カバー色テーマ追従）。フィード側は
// セッション単位タイムライン用のTimelinePostRowを使う。
function PostRow({
  post,
  onEdit,
  onDelete,
  onSwipeDelete,
  fg,
  fg2,
  separatorTint,
  editTint,
}: {
  post: Post
  onEdit: () => void
  onDelete: () => void
  // 左スワイプ削除は確認なしで即削除
  onSwipeDelete: () => void
  fg?: string
  fg2?: string
  // リスト標準分割線の色（カバー色背景に合わせる）
  separatorTint?: string
  // 編集スワイプボタンの色（白か黒の半透明）
  editTint?: string
}) {
  const subMeta = [
    post.elapsedSec != null ? `開始から${fmtClock(post.elapsedSec)}` : null,
    fmtDateTime(post.createdAt),
  ]
    .filter(Boolean)
    .join(" ・ ")
  return (
    <VStack
      alignment="leading"
      spacing={2}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      padding={{ vertical: 4 }}
      listRowSeparator="visible"
      listRowSeparatorTint={separatorTint ?? "rgba(120,120,128,0.35)"}
      listRowBackground={<Rectangle fill="clear" />}
      leadingSwipeActions={{
        allowsFullSwipe: true,
        actions: [
          <Button
            title="編集"
            systemImage="pencil"
            tint={editTint ?? "rgba(120,120,128,0.35)"}
            action={tapHaptic(onEdit)}
          />,
        ],
      }}
      trailingSwipeActions={{
        allowsFullSwipe: true,
        actions: [
          <Button
            title="削除"
            systemImage="trash"
            role="destructive"
            tint="#FF3B30"
            action={tapHaptic(onSwipeDelete, "warning")}
          />,
        ],
      }}
      contextMenu={{
        menuItems: (
          <Group>
            <Button title="編集" systemImage="pencil" action={tapHaptic(onEdit)} />
            <Button
              title="削除"
              systemImage="trash"
              role="destructive"
              action={tapHaptic(onDelete)}
            />
          </Group>
        ),
      }}
    >
      <Text font={17} foregroundStyle={fg}>
        {post.text}
      </Text>
      {subMeta ? (
        <Text font={13} foregroundStyle={fg2 ?? "secondaryLabel"}>
          {subMeta}
        </Text>
      ) : null}
    </VStack>
  )
}

// ---------- session timeline (feed) ----------

type TimelineEntry = {
  key: string
  game: Game
  startedAt: number
  // 終了済みセッションの終了時刻（手入力は開始＋プレイ時間で代用）
  endedAt?: number
  durationSec?: number
  // 計測中セッション（最上部に表示）
  active?: boolean
  paused?: boolean
  activeTimer?: ActiveTimer
  // クリアイベント行（セッション見出しとは別行）
  cleared?: boolean
  // 終了済みセッションのid（長押しメニューの削除対象。計測中・
  // クリア行・単独投稿エントリではundefined）
  sessionId?: string
  posts: Post[]
}

function buildTimeline(data: PlayLogData): TimelineEntry[] {
  const gameById = new Map(data.games.map((g) => [g.id, g]))
  const postsBySession = new Map<string, Post[]>()
  for (const post of data.posts) {
    if (!post.sessionId) continue
    const list = postsBySession.get(post.sessionId) ?? []
    list.push(post)
    postsBySession.set(post.sessionId, list)
  }
  const sessionPosts = (sessionId: string) =>
    [...(postsBySession.get(sessionId) ?? [])].sort(
      (a, b) => b.createdAt - a.createdAt
    )

  const entries: TimelineEntry[] = []
  const knownSessionIds = new Set<string>()
  if (data.active) {
    const game = gameById.get(data.active.gameId)
    if (game) {
      knownSessionIds.add(data.active.id)
      entries.push({
        key: `active:${data.active.id}`,
        game,
        startedAt: data.active.startedAt,
        active: true,
        paused: isPaused(data.active),
        activeTimer: data.active,
        posts: sessionPosts(data.active.id),
      })
    }
  }
  for (const session of data.sessions) {
    const game = gameById.get(session.gameId)
    if (!game) continue
    knownSessionIds.add(session.id)
    // 調整セッションはフィードに出さない（セッション履歴のみ）
    if (session.source === "adjustment") continue
    entries.push({
      key: `session:${session.id}`,
      game,
      startedAt: session.startedAt,
      endedAt:
        session.endedAt ?? session.startedAt + session.durationSec * 1000,
      durationSec: session.durationSec,
      sessionId: session.id,
      posts: sessionPosts(session.id),
    })
  }
  // クリアイベント行（その日の日付グループ内に時刻順で混ざる）。
  // 日時不明のクリアは置き場所がないのでフィードに出さない。
  for (const game of data.games) {
    if (!game.clearedAt) continue
    entries.push({
      key: `clear:${game.id}`,
      game,
      startedAt: game.clearedAt,
      cleared: true,
      posts: [],
    })
  }
  // セッションに紐づかない投稿（古いデータ等）は単独エントリとして残す
  for (const post of data.posts) {
    if (post.sessionId && knownSessionIds.has(post.sessionId)) continue
    const game = gameById.get(post.gameId)
    if (!game) continue
    entries.push({
      key: `post:${post.id}`,
      game,
      startedAt: post.createdAt,
      posts: [post],
    })
  }
  // 計測中を最上部に、それ以外は開始時刻の新しい順
  return entries.sort((a, b) => {
    if (!!a.active !== !!b.active) return a.active ? -1 : 1
    return b.startedAt - a.startedAt
  })
}

function dayKey(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

function fmtDayHeading(ts: number, now: number): string {
  const key = dayKey(ts)
  if (key === dayKey(now)) return "今日"
  if (key === dayKey(now - 24 * 60 * 60 * 1000)) return "昨日"
  const d = new Date(ts)
  const base = `${d.getMonth() + 1}月${d.getDate()}日`
  return d.getFullYear() === new Date(now).getFullYear()
    ? base
    : `${d.getFullYear()}年${base}`
}

// フィード見出しの長押しメニュー。プレイ開始／プレイ中画面を開くに
// 加え、終了済みセッションの見出しではセッション削除も出す。フィード
// 経由の削除は確認ダイアログありで、セッション中の投稿も一緒に消す
// （ゲーム詳細側のセッション削除は従来どおり投稿が残る）。他ゲーム
// 計測中でも削除だけは出せるよう、項目が1つも無いときだけundefinedを返す。
function timelineHeaderContextMenu(ctx: Ctx, entry: TimelineEntry) {
  const game = entry.game
  const data = ctx.dataObs.value
  const isActive = data.active?.gameId === game.id
  const canStart = isActive || !data.active
  const sessionId = entry.sessionId
  if (!canStart && !sessionId) return undefined
  return {
    menuItems: (
      <Group>
        {canStart ? (
          isActive ? (
            <Button
              title="プレイ中画面を開く"
              systemImage="play.circle"
              action={ctx.openPlaying}
            />
          ) : (
            <Button
              title="プレイ開始"
              systemImage="play.fill"
              action={() => ctx.startTimer(game.id)}
            />
          )
        ) : null}
        {sessionId ? (
          <Button
            title="セッションを削除"
            systemImage="trash"
            role="destructive"
            action={() => {
              haptic("light")
              void (async () => {
                const postCount = ctx.data.posts.filter(
                  (p) => p.sessionId === sessionId
                ).length
                if (
                  await confirmDelete(
                    postCount > 0
                      ? `このセッション記録を削除します。セッション中の投稿${postCount}件も一緒に削除されます。`
                      : "このセッション記録を削除します。"
                  )
                ) {
                  ctx.update({
                    ...ctx.data,
                    sessions: ctx.data.sessions.filter(
                      (s) => s.id !== sessionId
                    ),
                    posts: ctx.data.posts.filter(
                      (p) => p.sessionId !== sessionId
                    ),
                  })
                  haptic("warning")
                }
              })()
            }}
          />
        ) : null}
      </Group>
    ),
  }
}

// フィード用の全幅分割線。ネイティブのlistRowSeparatorは
// デフォルトインセットで左端まで伸びず、Scriptingにインセット制御APIも
// 無いため、行内に自前で細線を描いて確実に幅いっぱいにする。
function FeedDivider() {
  // システム外観を直接購読する（モジュール変数だけだと、テーマ切替時に
  // List行のネイティブビューが再描画されず色が古いまま残ることがあった）。
  // 設定で強制テーマの場合はそちらを優先し、keyでビューを作り直させる。
  const systemScheme = useColorScheme()
  const scheme = appearancePreference ?? systemScheme
  return (
    <Rectangle
      key={scheme}
      fill={
        scheme === "dark" ? "rgba(255,255,255,0.18)" : "rgba(0,0,0,0.16)"
      }
      frame={{ maxWidth: "infinity", height: 0.5 }}
    />
  )
}

// フィードの背景色分け（v0.14.1）。セッション見出し行だけ薄いグレー
// （secondarySystemBackground）にし、投稿行・日付見出し・クリア行は
// 通常背景（systemBackground）。システムカラーなのでダーク追従する。
function timelineRowBackground(gray: boolean) {
  return (
    <Rectangle
      fill={gray ? "secondarySystemBackground" : "systemBackground"}
    />
  )
}

// セッション見出し行。タップでフィードタブ内に詳細をズーム遷移表示、
// 長押しでプレイ開始。遷移元idはエントリ単位（feed:<entry.key>）にして、
// 同じゲームのセッションが複数あってもnamespace内で重複しないようにする。
function TimelineSessionHeader({
  ctx,
  entry,
  namespace,
  onTap,
}: {
  ctx: Ctx
  entry: TimelineEntry
  namespace?: any
  onTap: () => void
}) {
  // プラットフォームはPlatformBadgeで出すので、metaには含めない
  const meta = entry.active
    ? null
    : [
        entry.endedAt
          ? `${fmtTime(entry.startedAt)}〜${fmtTime(entry.endedAt)}`
          : fmtTime(entry.startedAt),
        entry.durationSec != null ? fmtDuration(entry.durationSec) : null,
      ]
        .filter(Boolean)
        .join(" ・ ")
  return (
    <VStack
      spacing={0}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      listRowInsets={0}
      // 分割線はFeedDividerで自前描画するのでネイティブは常に消す
      listRowSeparator="hidden"
      listRowBackground={timelineRowBackground(true)}
      contentShape={{ type: "rect", cornerRadius: 0 }}
      onTapGesture={onTap}
      contextMenu={timelineHeaderContextMenu(ctx, entry)}
    >
    <HStack
      alignment="center"
      spacing={12}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      padding={{
        top: 14,
        bottom: 12,
        horizontal: 20,
      }}
    >
      <ZStack
        matchedTransitionSource={
          namespace ? { id: `feed:${entry.key}`, namespace } : undefined
        }
      >
        <CoverImage
          game={entry.game}
          width={LIST_COVER.width}
          height={LIST_COVER.height}
          cornerRadius={LIST_COVER.cornerRadius}
        />
      </ZStack>
      <VStack alignment="leading" spacing={4}>
        <Text font={17} fontWeight="semibold" lineLimit={1}>
          {entry.game.title}
        </Text>
        <HStack spacing={6}>
          <PlatformBadge platform={entry.game.platform} />
          {entry.active && entry.activeTimer ? (
            <HStack spacing={0}>
              <Text
                font={14}
                lineLimit={1}
                foregroundStyle={
                  entry.paused ? "systemOrange" : "secondaryLabel"
                }
              >
                {entry.paused ? "一時停止中" : "プレイ中"}
                {" ・ "}
              </Text>
              <ElapsedText
                active={entry.activeTimer}
                font={14}
                lineLimit={1}
                foregroundStyle={
                  entry.paused ? "systemOrange" : "secondaryLabel"
                }
              />
            </HStack>
          ) : (
            <Text font={14} lineLimit={1} foregroundStyle="secondaryLabel">
              {meta}
            </Text>
          )}
        </HStack>
      </VStack>
      <Spacer />
      {entry.active ? (
        <RoundedRectangle
          fill={entry.paused ? "systemOrange" : "systemGreen"}
          frame={{ width: 8, height: 8 }}
          cornerRadius={4}
        />
      ) : null}
      {/* タップでゲーム詳細へ飛べる手がかり */}
      <Image
        systemName="chevron.right"
        font={13}
        fontWeight="semibold"
        foregroundStyle="tertiaryLabel"
      />
    </HStack>
    <FeedDivider />
    </VStack>
  )
}

// クリアイベント行。通常背景で、タップで詳細へ、長押しでプレイ開始
// （見出しと同じ操作）。
function TimelineClearRow({
  ctx,
  entry,
  namespace,
  onTap,
}: {
  ctx: Ctx
  entry: TimelineEntry
  namespace?: any
  onTap: () => void
}) {
  return (
    <VStack
      spacing={0}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      listRowInsets={0}
      listRowSeparator="hidden"
      listRowBackground={timelineRowBackground(false)}
      contentShape={{ type: "rect", cornerRadius: 0 }}
      onTapGesture={onTap}
      contextMenu={timelineHeaderContextMenu(ctx, entry)}
    >
      <HStack
        alignment="center"
        spacing={12}
        frame={{ maxWidth: "infinity", alignment: "leading" }}
        padding={{ top: 14, bottom: 12, horizontal: 20 }}
      >
        <ZStack
          alignment="bottomTrailing"
          matchedTransitionSource={
            namespace ? { id: `feed:${entry.key}`, namespace } : undefined
          }
        >
          <CoverImage
            game={entry.game}
            width={LIST_COVER.width}
            height={LIST_COVER.height}
            cornerRadius={LIST_COVER.cornerRadius}
          />
          <TrophyBadge />
        </ZStack>
        <VStack alignment="leading" spacing={4}>
          <Text font={17} fontWeight="semibold" lineLimit={1}>
            {entry.game.title}
          </Text>
          <HStack spacing={6}>
            <PlatformBadge platform={entry.game.platform} />
            <HStack spacing={4}>
              <MedalImage height={18} />
              <Text font={14} fontWeight="semibold" lineLimit={1}>
                クリア！ {fmtTime(entry.startedAt)}
              </Text>
            </HStack>
          </HStack>
        </VStack>
        <Spacer />
        <Image
          systemName="chevron.right"
          font={13}
          fontWeight="semibold"
          foregroundStyle="tertiaryLabel"
        />
      </HStack>
      <FeedDivider />
    </VStack>
  )
}

// セッション見出しの下にぶら下がる投稿行。
// 削除は長押しメニューから（スワイプ削除はなし）。
function TimelinePostRow({
  post,
  isLast,
  onEdit,
  onDelete,
}: {
  post: Post
  isLast: boolean
  onEdit: () => void
  onDelete: () => void
}) {
  const subMeta = [
    post.elapsedSec != null ? `開始から${fmtClock(post.elapsedSec)}` : null,
    fmtTime(post.createdAt),
  ]
    .filter(Boolean)
    .join(" ・ ")
  return (
    <VStack
      spacing={0}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      listRowInsets={0}
      // 投稿ごとに全幅の分割線（FeedDivider）を出す
      listRowSeparator="hidden"
      listRowBackground={timelineRowBackground(false)}
      contextMenu={{
        menuItems: (
          <Group>
            <Button title="編集" systemImage="pencil" action={tapHaptic(onEdit)} />
            <Button
              title="削除"
              systemImage="trash"
              role="destructive"
              action={tapHaptic(onDelete)}
            />
          </Group>
        ),
      }}
    >
      <VStack
        alignment="leading"
        spacing={4}
        frame={{ maxWidth: "infinity", alignment: "leading" }}
        padding={{
          top: 16,
          bottom: isLast ? 14 : 12,
          horizontal: 20,
        }}
      >
        <Text font={17}>{post.text}</Text>
        <Text font={13} foregroundStyle="secondaryLabel">
          {subMeta}
        </Text>
      </VStack>
      <FeedDivider />
    </VStack>
  )
}

async function confirmDelete(message: string): Promise<boolean> {
  try {
    return await Dialog.confirm({
      title: "削除しますか？",
      message,
      cancelLabel: "キャンセル",
      confirmLabel: "削除",
    })
  } catch (e) {
    return false
  }
}

// ---------- feed tab ----------

function FeedTab({ ctx }: { ctx: Ctx }) {
  const data = ctx.dataObs.value
  // フィードタブ内のナビゲーションpath。見出しタップで詳細をこのタブ内に
  // pushし、カバーからのズーム遷移で表示する（タブ移動はしない）。
  // ページ形式: "game:<entryKey>:<gameId>"（どちらもURLエンコード）。
  // entryKeyを遷移元idに含めることで、同じゲームのセッションが複数
  // あっても遷移元が一意になり、タップした見出しからズームする。
  const path = useObservable<string[]>([])
  const openDetail = (entry: TimelineEntry) => {
    haptic("light")
    path.setValue([
      ...path.value,
      `game:${encodeURIComponent(entry.key)}:${encodeURIComponent(entry.game.id)}`,
    ])
  }
  const [editingPost, setEditingPost] = useState<Post | null>(null)
  // セッション単位タイムライン（投稿なしセッションも記録として表示）。
  // 日付ごとにセクションへ分けて振り返りやすくする。
  const timeline = buildTimeline(data)
  const daySections: { key: string; title: string; entries: TimelineEntry[] }[] =
    []
  for (const entry of timeline) {
    const key = dayKey(entry.startedAt)
    const last = daySections[daySections.length - 1]
    if (last && last.key === key) {
      last.entries.push(entry)
    } else {
      daySections.push({
        key,
        title: fmtDayHeading(entry.startedAt, Date.now()),
        entries: [entry],
      })
    }
  }
  const deletePost = (post: Post) => {
    void (async () => {
      if (await confirmDelete("この投稿を削除します。")) {
        ctx.update({
          ...ctx.data,
          posts: ctx.data.posts.filter((p) => p.id !== post.id),
        })
        haptic("warning")
      }
    })()
  }

  return (
    <NamespaceReader>
      {(namespace: any) => (
    <NavigationStack path={path} preferredColorScheme={appearancePref()}>
      <List
        listStyle="plain"
        navigationTitle="フィード"
        navigationBarTitleDisplayMode="inline"
        safeAreaInset={miniPlayerInset(!!data.active)}
        navigationDestination={
          <NavigationDestination>
            {(page: string) => {
              const rest = page.slice("game:".length)
              const sep = rest.indexOf(":")
              const entryKey = decodeURIComponent(rest.slice(0, sep))
              const gameId = decodeURIComponent(rest.slice(sep + 1))
              return (
                <GameDetail
                  ctx={ctx}
                  gameId={gameId}
                  namespace={namespace}
                  transitionSourceID={`feed:${entryKey}`}
                />
              )
            }}
          </NavigationDestination>
        }
        sheet={{
          isPresented: editingPost !== null,
          onChanged: (presented: boolean) => {
            sheetHaptic(presented)
            if (!presented) setEditingPost(null)
          },
          content: editingPost ? (
            <EditPostSheet
              key={editingPost.id}
              post={editingPost}
              onSave={(text) => {
                ctx.update({
                  ...data,
                  posts: data.posts.map((p) =>
                    p.id === editingPost.id ? { ...p, text } : p
                  ),
                })
                haptic("success")
                setEditingPost(null)
              }}
              onClose={() => setEditingPost(null)}
            />
          ) : (
            <Text> </Text>
          ),
        }}
      >
        {daySections.length ? (
          daySections.map((section) => {
            return (
            <Section key={section.key}>
              {/* Section headerはデフォルトインセットで右に寄るため、
                  日付見出しは通常行として左端（他行と同じ20pt）に揃える */}
              <Text
                font={15}
                fontWeight="semibold"
                foregroundStyle="secondaryLabel"
                frame={{ maxWidth: "infinity", alignment: "leading" }}
                padding={{ top: 14, bottom: 2, horizontal: 20 }}
                listRowInsets={0}
                listRowSeparator="hidden"
                listRowBackground={timelineRowBackground(false)}
              >
                {section.title}
              </Text>
              {section.entries.flatMap((entry) => {
                if (entry.cleared) {
                  return [
                    <TimelineClearRow
                      key={entry.key}
                      ctx={ctx}
                      entry={entry}
                      namespace={namespace}
                      onTap={() => openDetail(entry)}
                    />,
                  ]
                }
                return [
                  <TimelineSessionHeader
                    key={entry.key}
                    ctx={ctx}
                    entry={entry}
                    namespace={namespace}
                    onTap={() => openDetail(entry)}
                  />,
                  ...entry.posts.map((post, i) => (
                    <TimelinePostRow
                      key={post.id}
                      post={post}
                      isLast={i === entry.posts.length - 1}
                      onEdit={() => setEditingPost(post)}
                      onDelete={() => deletePost(post)}
                    />
                  )),
                ]
              })}
            </Section>
            )
          })
        ) : (
          <Section>
            <Text
              font={16}
              foregroundStyle="secondaryLabel"
              padding={{ vertical: 16, horizontal: 20 }}
              listRowInsets={0}
            >
              まだ記録がありません。ゲームを始めて、思ったことを残してみよう。
            </Text>
          </Section>
        )}
      </List>
    </NavigationStack>
      )}
    </NamespaceReader>
  )
}

function EditPostSheet({
  post,
  onSave,
  onClose,
}: {
  post: Post
  onSave: (text: string) => void
  onClose: () => void
}) {
  const [text, setText] = useState(post.text)
  return (
    <NavigationStack preferredColorScheme={appearancePref()}>
      <Form
        navigationTitle="投稿を編集"
        navigationBarTitleDisplayMode="inline"
        presentationDetents={[0.5]}
        presentationDragIndicator="visible"
        toolbar={{
          cancellationAction: (
            <Button title="キャンセル" action={tapHaptic(onClose)} />
          ),
          confirmationAction: (
            <Button
              title="保存"
              disabled={!text.trim()}
              action={() => onSave(text.trim())}
            />
          ),
        }}
      >
        <Section>
          <TextField
            title=""
            value={text}
            onChanged={setText}
            prompt="思ったこと"
            axis="vertical"
            lineLimit={{ min: 3, max: 8 }}
            autofocus={true}
          />
        </Section>
      </Form>
    </NavigationStack>
  )
}

// ---------- playing sheet (player + post form, from mini player) ----------

// ズーム遷移中の一瞬のレイアウト崩れを隠すため、本体は遷移が落ち着いてから
// フェードインさせる。遅延/フェード時間はここで調整する。
const PLAYING_SHEET_FADE_DELAY_MS = 400
const PLAYING_SHEET_FADE_DURATION = 0.35

// ミニプレイヤーをタップしたプレイヤー状態。
// ToolBar（左バツ=破棄確認、右チェック=終了して保存）は従来どおり。
// 上部はミニプレイヤーと同様の表示（カバー・タイトル・機種バッジ・
// 経過時間・一時停止/再開ボタン）、下部に投稿フォームを足した形。
// 投稿はプレイ中ゲームに自動紐づけ。下書きはApp側保持のため
// シートを閉じても残り、終了・破棄でクリアされる。
function PlayingSheet({
  ctx,
  namespace,
  draft,
  setDraft,
  onClose,
}: {
  ctx: Ctx
  namespace?: any
  draft: string
  setDraft: (text: string) => void
  onClose: () => void
}) {
  const data = ctx.dataObs.value
  const [confirmingDiscard, setConfirmingDiscard] = useState(false)
  const [contentOpacity, setContentOpacity] = useState(0)
  // 投稿入力欄はフェード開始と同時にマウントしてautofocusさせる。
  // 開いた瞬間にフォーカスするとズーム遷移中にキーボードが競合するため、
  // 遷移が落ち着くフェード開始タイミングに合わせる。
  const [fieldReady, setFieldReady] = useState(false)
  // 開くたびにkeyが変わって再マウントされるため、マウント時を起点に
  // 遅延後フェードインすれば毎回フェードが入る。
  // (閉じている間はsheet contentへのprop更新が届かず、presented方式では
  // 2回目以降の表示を検知できなかった)
  useEffect(() => {
    const fadeTimer = setTimeout(() => {
      setContentOpacity(1)
      setFieldReady(true)
    }, PLAYING_SHEET_FADE_DELAY_MS)
    return () => clearTimeout(fadeTimer)
  }, [])
  const active = data.active
  if (!active) return <Text> </Text>
  const game = data.games.find((g) => g.id === active.gameId)
  const paused = isPaused(active)
  const fadeAnimation = {
    animation: Animation.smooth({
      duration: PLAYING_SHEET_FADE_DURATION,
    }),
    value: contentOpacity,
  }

  return (
    <NavigationStack
      preferredColorScheme={appearancePref()}
      navigationTransition={
        namespace
          ? { type: "zoom", namespace, sourceID: "playing" }
          : undefined
      }
    >
      {/* 本体はListではなくVStack。投稿フォームをシート下端まで広げるため
          frame maxHeight infinityで残り高さを埋める(List行は伸びない)。 */}
      <VStack
        spacing={0}
        frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        navigationTitle={paused ? "一時停止中" : "プレイ中"}
        navigationBarTitleDisplayMode="inline"
        presentationDetents={[0.5]}
        presentationDragIndicator="visible"
        toolbar={{
          cancellationAction: (
            <Button
              title=""
              systemImage="xmark"
              action={() => {
                haptic("light")
                setConfirmingDiscard(true)
              }}
            />
          ),
          confirmationAction: (
            <Button
              title=""
              systemImage="checkmark"
              action={ctx.finishTimer}
            />
          ),
        }}
        confirmationDialog={{
          isPresented: confirmingDiscard,
          onChanged: setConfirmingDiscard,
          title: "この記録を破棄しますか？投稿も一緒に削除されます。",
          actions: (
            <Group>
              <Button
                title="破棄する"
                role="destructive"
                action={ctx.discardTimer}
              />
              <Button
                title="キャンセル"
                role="cancel"
                action={() => haptic("light")}
              />
            </Group>
          ),
        }}
      >
          {/* 上部: ミニプレイヤーと同様の表示 */}
          <HStack
            spacing={12}
            frame={{ maxWidth: "infinity" }}
            padding={{ horizontal: 20, top: 20, bottom: 16 }}
            opacity={contentOpacity}
            animation={fadeAnimation}
          >
            {game ? (
              <CoverImage
                game={game}
                width={LIST_COVER.width}
                height={LIST_COVER.height}
                cornerRadius={LIST_COVER.cornerRadius}
              />
            ) : null}
            <VStack
              alignment="leading"
              spacing={4}
              frame={{ maxWidth: "infinity", alignment: "leading" }}
            >
              <Text
                font={17}
                fontWeight="bold"
                lineLimit={2}
                truncationMode="tail"
              >
                {game ? game.title : ""}
              </Text>
              {game ? <PlatformBadge platform={game.platform} /> : null}
            </VStack>
            {/* 一時停止中はタイマーをグレーにして状態を示す */}
            <ElapsedText
              active={active}
              font={20}
              fontWeight="semibold"
              lineLimit={1}
              foregroundStyle={paused ? "secondaryLabel" : "label"}
            />
            {/* 再生/一時停止は丸アイコンボタンのみ。
                当たり判定は44pt四方全体(contentShape+onTapGesture) */}
            <ZStack
              frame={{ width: 44, height: 44 }}
              background="rgba(120,120,128,0.16)"
              clipShape={{ type: "rect", cornerRadius: 999 }}
              contentShape={{ type: "rect", cornerRadius: 999 }}
              onTapGesture={paused ? ctx.resumeTimer : ctx.pauseTimer}
            >
              <Image
                systemName={paused ? "play.fill" : "pause.fill"}
                font={18}
                foregroundStyle="label"
                offset={paused ? { x: 2, y: 0 } : undefined}
              />
            </ZStack>
          </HStack>
          {/* 下部: 投稿フォーム。半透明背景で入力範囲を示す。
              入力欄自体を投稿ボタン行の直前まで広げ、箱のどこを
              タップしても入力できるようにする(frame maxHeight infinity)。
              送信ボタンはフォーム下部の専用行に右寄せで置く。 */}
          <VStack
            frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
            padding={{ horizontal: 20, top: 8, bottom: 20 }}
            opacity={contentOpacity}
            animation={fadeAnimation}
          >
            <VStack
              alignment="leading"
              spacing={10}
              frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
              padding={{ horizontal: 14, vertical: 12 }}
              background="rgba(120,120,128,0.12)"
              clipShape={{ type: "rect", cornerRadius: 20 }}
            >
              {fieldReady ? (
                <TextField
                  title=""
                  value={draft}
                  onChanged={setDraft}
                  prompt="今思ったことをそのまま…"
                  font={17}
                  axis="vertical"
                  // 行数上限は箱の高さが決めるので実質無制限にし、
                  // frameで投稿ボタン行の直前まで広げる。長文は
                  // その範囲内でスクロールする(axis="vertical")。
                  lineLimit={{ min: 1, max: 100 }}
                  frame={{
                    maxWidth: "infinity",
                    maxHeight: "infinity",
                    alignment: "topLeading",
                  }}
                  autofocus={true}
                />
              ) : (
                // フェード開始まで入力欄と同じ範囲を確保しておく
                <Text
                  font={17}
                  frame={{
                    maxWidth: "infinity",
                    maxHeight: "infinity",
                    alignment: "topLeading",
                  }}
                >
                  {" "}
                </Text>
              )}
              {/* 投稿ボタン専用行（右寄せ）。アイコン＋「投稿」、
                  文字サイズは入力欄に合わせて17pt。 */}
              <HStack frame={{ maxWidth: "infinity" }}>
                <Spacer />
                <HStack
                  spacing={6}
                  padding={{ horizontal: 16, vertical: 8 }}
                  opacity={draft.trim() ? 1 : 0.55}
                  glassEffect={{
                    glass: draft.trim()
                      ? UIGlass.regular().interactive().tint(ACCENT)
                      : UIGlass.regular().tint("rgba(120,120,128,0.35)"),
                    shape: { type: "rect", cornerRadius: 999 },
                  }}
                  contentShape={{ type: "rect", cornerRadius: 999 }}
                  onTapGesture={() => {
                    // 投稿できたら下書きを消してシートを自動で閉じる
                    // （キーボードも一緒に閉じる）。空文字等の失敗時は
                    // そのまま開いたままにする。
                    if (!ctx.addPost(draft)) {
                      haptic("warning")
                      return
                    }
                    setDraft("")
                    onClose()
                  }}
                >
                  <Image
                    systemName="arrow.up"
                    font={17}
                    fontWeight="semibold"
                    foregroundStyle={
                      draft.trim() ? "white" : "secondaryLabel"
                    }
                  />
                  <Text
                    font={17}
                    fontWeight="semibold"
                    foregroundStyle={
                      draft.trim() ? "white" : "secondaryLabel"
                    }
                    lineLimit={1}
                  >
                    投稿
                  </Text>
                </HStack>
              </HStack>
            </VStack>
          </VStack>
      </VStack>
    </NavigationStack>
  )
}

// ---------- games tab ----------

function GamesTab({
  ctx,
  path,
}: {
  ctx: Ctx
  path: { value: string[]; setValue: (next: string[]) => void }
}) {
  // Path-based navigation (KaraokeRecorder style). The path observable
  // lives in App (initial ["all"]); the tab opens on the all-games list
  // and going back reveals the entry list (すべてのゲーム / ...).
  // With a bound path, pushes must go through path.setValue, so rows
  // use onTapGesture + push() instead of NavigationLink destinations.
  return (
    <NamespaceReader>
      {(namespace: any) => (
        <GamesRoot ctx={ctx} namespace={namespace} path={path} />
      )}
    </NamespaceReader>
  )
}

// Subscribe the calling page to data changes and return the latest
// data. Reading dataObs.value in the component body does NOT create
// a subscription (Scripting tracks reads inside JSX), and pushed
// destination pages are not recreated when App re-renders, so pages
// that only read dataObs.value in the body never re-rendered when
// settings changed from their own toolbar (the filtered-page
// list/grid toggle bug). An explicit subscribe + tick state forces
// a re-render on every data update.
function useData(ctx: Ctx): PlayLogData {
  const [, setTick] = useState(0)
  useEffect(() => {
    const cb = () => setTick((t) => t + 1)
    ctx.dataObs.subscribe(cb)
    return () => ctx.dataObs.unsubscribe(cb)
  }, [])
  return ctx.dataObs.value
}

// ---------- game filtering / sorting / grid ----------

type FilterKind = "platform" | "genre" | "company"

const FILTER_META: Record<
  FilterKind,
  { title: string; icon: string; color: string; noneLabel: string }
> = {
  platform: {
    title: "プラットフォーム",
    icon: "gamecontroller.fill",
    color: ACCENT,
    noneLabel: "",
  },
  genre: {
    title: "ジャンル",
    icon: "tag.fill",
    color: "systemOrange",
    noneLabel: "ジャンルなし",
  },
  company: {
    title: "メーカー",
    icon: "building.2.fill",
    color: "systemBlue",
    noneLabel: "メーカーなし",
  },
}

const GAME_SORT_OPTIONS: { value: GameSort; title: string }[] = [
  { value: "recent", title: "最近遊んだ順" },
  { value: "playtime", title: "プレイ時間順" },
  { value: "title", title: "タイトル順" },
  { value: "registered", title: "登録順" },
]

function gameSortOf(data: PlayLogData): GameSort {
  return data.settings?.gameSort ?? "recent"
}

const GAME_CLEAR_FILTER_OPTIONS: { value: GameClearFilter; title: string }[] =
  [
    { value: "all", title: "すべて" },
    { value: "uncleared", title: "未クリア" },
    { value: "cleared", title: "クリア済み" },
  ]

function gameClearFilterOf(data: PlayLogData): GameClearFilter {
  return data.settings?.gameClearFilter ?? "all"
}

function gameMatchesClearFilter(
  game: Game,
  filter: GameClearFilter
): boolean {
  if (filter === "uncleared") return !isCleared(game)
  if (filter === "cleared") return isCleared(game)
  return true
}

function gameViewModeOf(data: PlayLogData): "list" | "grid" {
  return data.settings?.gameViewMode ?? "list"
}

// Both go through updateSettings (latest data) instead of spreading
// ctx.data: in a pushed page ctx.data is the snapshot from when the
// page was created, so toggling from it wrote the same value back and
// could revert newer changes.
// Rows/cells carry stable keys (game.id), so wrapping the settings
// update in withAnimation lets them glide to their new positions.
function setGameSort(ctx: Ctx, sort: GameSort) {
  withAnimation(Animation.smooth({ duration: 0.35 }), () => {
    ctx.updateSettings({ gameSort: sort })
  })
}

function setGameClearFilter(ctx: Ctx, filter: GameClearFilter) {
  withAnimation(Animation.smooth({ duration: 0.35 }), () => {
    ctx.updateSettings({ gameClearFilter: filter })
  })
}

function toggleGameViewMode(ctx: Ctx) {
  withAnimation(Animation.smooth({ duration: 0.35 }), () => {
    ctx.updateSettings({
      gameViewMode:
        gameViewModeOf(ctx.dataObs.value) === "grid" ? "list" : "grid",
    })
  })
}

// ---------- game selection mode (v0.15.0) ----------

// ゲーム一覧（すべてのゲーム／絞り込み一覧）の複数選択モード。
// ページごとに状態を持ち、選択中はAppへ通知してミニプレイヤーを
// 隠す。ページが消えたら（戻る等）通知も必ず戻す。
function useGameSelection(ctx: Ctx) {
  const [selecting, setSelectingState] = useState(false)
  const [selected, setSelected] = useState<string[]>([])
  useEffect(() => {
    return () => ctx.setSelecting(false)
    // ctx.setSelectingはAppのsetStateそのもので安定している
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const start = () => {
    haptic("light")
    setSelected([])
    setSelectingState(true)
    ctx.setSelecting(true)
  }
  const exit = () => {
    haptic("light")
    setSelectingState(false)
    setSelected([])
    ctx.setSelecting(false)
  }
  const toggle = (gameId: string) => {
    haptic("selection")
    setSelected((prev) =>
      prev.includes(gameId)
        ? prev.filter((id) => id !== gameId)
        : [...prev, gameId]
    )
  }
  const selectAll = (gameIds: string[]) => {
    haptic("selection")
    setSelected((prev) => Array.from(new Set([...prev, ...gameIds])))
  }
  const deselectAll = (gameIds: string[]) => {
    haptic("selection")
    const drop = new Set(gameIds)
    setSelected((prev) => prev.filter((id) => !drop.has(id)))
  }
  return { selecting, selected, start, exit, toggle, selectAll, deselectAll }
}

type GameSelection = ReturnType<typeof useGameSelection>

// 選択したゲームをまとめて休眠開始／解除する。すでにその状態の
// ゲームにはイベントを積まない（履歴が無駄に増えないように）。
// 切り替え日時は全件同じ時刻で記録する。
function bulkSetDormant(ctx: Ctx, gameIds: string[], dormant: boolean) {
  const data = ctx.data
  const now = Date.now()
  const events: DormantEvent[] = gameIds
    .filter(
      (id) =>
        data.games.some((g) => g.id === id) &&
        isDormant(data, id, now) !== dormant
    )
    .map((id) => ({ id: uid(), gameId: id, at: now, dormant }))
  if (!events.length) return
  ctx.update({
    ...data,
    dormantEvents: [...events, ...(data.dormantEvents ?? [])],
  })
  haptic("medium")
}

// 選択したゲームをまとめて削除する（確認あり）。計測中のゲームは
// 単体削除と同じく消せないので、対象から外してその旨を伝える。
// 削除したらtrue（選択モードを終了してよい）。
async function bulkDeleteGames(
  ctx: Ctx,
  gameIds: string[]
): Promise<boolean> {
  const data = ctx.data
  const targets = data.games.filter((g) => gameIds.includes(g.id))
  const activeId = data.active?.gameId
  const deletable = targets.filter((g) => g.id !== activeId)
  if (!deletable.length) {
    haptic("warning")
    await Dialog.alert({
      title: "削除できません",
      message:
        "選択したゲームは計測中です。終了または破棄してから削除してください。",
    }).catch(() => {})
    return false
  }
  const activeNote =
    deletable.length < targets.length
      ? "計測中の1本は削除されずに残ります。"
      : ""
  if (
    !(await confirmDelete(
      `選択した${deletable.length}本のゲームと、そのセッション・投稿をすべて削除します。${activeNote}`
    ))
  ) {
    return false
  }
  // 確認ダイアログ表示中の変化に備えて最新データで引き直す
  const current = ctx.data
  const currentActiveId = current.active?.gameId
  const deleteIds = new Set(
    deletable.map((g) => g.id).filter((id) => id !== currentActiveId)
  )
  if (!deleteIds.size) return false
  ctx.update({
    ...current,
    games: current.games.filter((g) => !deleteIds.has(g.id)),
    sessions: current.sessions.filter((s) => !deleteIds.has(s.gameId)),
    dormantEvents: (current.dormantEvents ?? []).filter(
      (e) => !deleteIds.has(e.gameId)
    ),
    posts: current.posts.filter((p) => !deleteIds.has(p.gameId)),
  })
  haptic("warning")
  return true
}

// ゲーム追加シート。ボタンはAppのタブレベル固定オーバーレイ
// （v0.15.2）から開くため、シートもApp側で提示する。
function addGameSheet(
  ctx: Ctx,
  showAdd: boolean,
  setShowAdd: (show: boolean) => void
) {
  return {
    isPresented: showAdd,
    onChanged: (presented: boolean) => {
      sheetHaptic(presented)
      setShowAdd(presented)
    },
    content: <AddGameSheet ctx={ctx} onClose={() => setShowAdd(false)} />,
  }
}

// ---------- ルーレット（v0.19.0、v0.19.1でシンプル化） ----------
//
// 対象は今表示されてるゲーム一覧（Appがスナップショットして渡す）。
// 演出はなしで、開いたら結果（当選カバー＋タイトル＋機種バッジ）を
// そのまま表示する。「もう一回」で別のゲームを引き直す
// （直前と同じゲームは避ける）。詳細はToolBarのアイコンボタンから。

function pickRouletteWinner(pool: Game[], excludeId?: string): Game {
  const candidates =
    pool.length > 1 && excludeId
      ? pool.filter((g) => g.id !== excludeId)
      : pool
  return candidates[Math.floor(Math.random() * candidates.length)]
}

function RouletteSheet({
  ctx,
  pool,
  onClose,
  onOpenDetail,
}: {
  ctx: Ctx
  pool: Game[]
  onClose: () => void
  onOpenDetail: (gameId: string) => void
}) {
  const data = useData(ctx)
  const [winner, setWinner] = useState<Game | null>(() =>
    pool.length >= 2 ? pickRouletteWinner(pool) : null
  )

  if (!winner) return <Text> </Text>
  const secondaryBg =
    ctx.scheme === "dark"
      ? "rgba(120,120,128,0.32)"
      : "rgba(120,120,128,0.16)"

  return (
    <NavigationStack preferredColorScheme={appearancePref()}>
      <VStack
        spacing={0}
        frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        navigationTitle="ルーレット"
        navigationBarTitleDisplayMode="inline"
        presentationDetents={[0.5]}
        presentationDragIndicator="visible"
        toolbar={{
          cancellationAction: (
            <Button title="" systemImage="xmark" action={tapHaptic(onClose)} />
          ),
          topBarTrailing: (
            <Button
              title=""
              systemImage="info.circle"
              action={() => {
                haptic("light")
                onOpenDetail(winner.id)
              }}
            />
          ),
        }}
      >
        <VStack
          spacing={14}
          frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
          padding={{ horizontal: 20, top: 20, bottom: 20 }}
        >
          <CoverImage
            game={winner}
            width={120}
            height={160}
            cornerRadius={12}
          />
          <VStack spacing={8}>
            <Text
              font={20}
              fontWeight="bold"
              lineLimit={2}
              multilineTextAlignment="center"
            >
              {winner.title}
            </Text>
            <PlatformBadge platform={winner.platform} />
          </VStack>
          <HStack spacing={12}>
            <PillButton
              title="プレイ開始"
              systemImage="play.fill"
              bg={data.active ? secondaryBg : ACCENT}
              fg={data.active ? "secondaryLabel" : "white"}
              disabled={!!data.active}
              action={() => {
                onClose()
                ctx.startTimer(winner.id)
              }}
            />
            <PillButton
              title="もう一回"
              systemImage="arrow.clockwise"
              bg={secondaryBg}
              fg="label"
              action={() => {
                haptic("medium")
                setWinner(pickRouletteWinner(pool, winner.id))
              }}
            />
          </HStack>
          <Text
            font={12}
            foregroundStyle="secondaryLabel"
            frame={{ height: 18 }}
          >
            {data.active ? "計測中のためプレイ開始できません" : " "}
          </Text>
        </VStack>
      </VStack>
    </NavigationStack>
  )
}

// Filter menu（未クリア／クリア済み絞り込み＋並び替え、v0.18.0）
// + list/grid toggle + 選択モード入口（上部）。
// 選択モード中は上部が「すべて選択／キャンセル」になり、
// 削除／休眠／解除のアクションは下ToolBar（bottomBar）に出る
// （v0.15.0の形。大きなガラス円で浮く見た目はユーザーが了承）。
// ゲーム追加ボタンはAppの固定オーバーレイ（v0.15.2）。
function gamesToolbar(
  ctx: Ctx,
  selection: GameSelection,
  visibleGames: Game[]
) {
  // The calling page re-renders on data changes via useData, so the
  // sort checkmark and toggle icon follow changes even in pushed pages.
  const data = ctx.dataObs.value
  const sort = gameSortOf(data)
  const clearFilter = gameClearFilterOf(data)
  const grid = gameViewModeOf(data) === "grid"
  const visibleIds = visibleGames.map((g) => g.id)
  const allVisibleSelected =
    visibleIds.length > 0 &&
    visibleIds.every((id) => selection.selected.includes(id))
  if (selection.selecting) {
    const validSelected = selection.selected.filter((id) =>
      data.games.some((g) => g.id === id)
    )
    const toDormantCount = validSelected.filter(
      (id) => !isDormant(data, id)
    ).length
    const toWakeCount = validSelected.length - toDormantCount
    return (
      <Toolbar>
        <ToolbarItem placement="topBarTrailing">
          <Button
            title={allVisibleSelected ? "選択解除" : "すべて選択"}
            disabled={!visibleIds.length}
            action={() =>
              allVisibleSelected
                ? selection.deselectAll(visibleIds)
                : selection.selectAll(visibleIds)
            }
          />
        </ToolbarItem>
        <ToolbarSpacer sizing="fixed" placement="topBarTrailing" />
        <ToolbarItem placement="topBarTrailing">
          <Button title="キャンセル" action={selection.exit} />
        </ToolbarItem>
        <ToolbarItem placement="bottomBar">
          <Button
            title="削除"
            systemImage="trash"
            role="destructive"
            disabled={!validSelected.length}
            action={() => {
              haptic("light")
              void (async () => {
                if (await bulkDeleteGames(ctx, validSelected)) {
                  selection.exit()
                }
              })()
            }}
          />
        </ToolbarItem>
        <ToolbarSpacer sizing="flexible" placement="bottomBar" />
        <ToolbarItem placement="bottomBar">
          <Button
            title="休眠する"
            systemImage="moon.zzz"
            disabled={!toDormantCount}
            action={() => {
              bulkSetDormant(ctx, validSelected, true)
              selection.exit()
            }}
          />
        </ToolbarItem>
        <ToolbarSpacer sizing="fixed" placement="bottomBar" />
        <ToolbarItem placement="bottomBar">
          <Button
            title="休眠を解除"
            systemImage="sun.max"
            disabled={!toWakeCount}
            action={() => {
              bulkSetDormant(ctx, validSelected, false)
              selection.exit()
            }}
          />
        </ToolbarItem>
      </Toolbar>
    )
  }
  return (
    <Toolbar>
      <ToolbarItem placement="topBarTrailing">
        <Menu
          title=""
          systemImage={
            clearFilter === "all"
              ? "line.3.horizontal.decrease.circle"
              : "line.3.horizontal.decrease.circle.fill"
          }
        >
          <Section>
            {GAME_CLEAR_FILTER_OPTIONS.map((option) => (
              <Button
                key={option.value}
                title={option.title}
                systemImage={
                  clearFilter === option.value ? "checkmark" : undefined
                }
                action={() => setGameClearFilter(ctx, option.value)}
              />
            ))}
          </Section>
          <Section>
            {GAME_SORT_OPTIONS.map((option) => (
              <Button
                key={option.value}
                title={option.title}
                systemImage={sort === option.value ? "checkmark" : undefined}
                action={() => setGameSort(ctx, option.value)}
              />
            ))}
          </Section>
        </Menu>
      </ToolbarItem>
      <ToolbarSpacer sizing="fixed" placement="topBarTrailing" />
      <ToolbarItem placement="topBarTrailing">
        <Button
          title=""
          systemImage={grid ? "list.bullet" : "square.grid.2x2"}
          action={() => toggleGameViewMode(ctx)}
        />
      </ToolbarItem>
      <ToolbarSpacer sizing="fixed" placement="topBarTrailing" />
      <ToolbarItem placement="topBarTrailing">
        <Button
          title="選択"
          systemImage="checkmark.circle"
          disabled={!data.games.length}
          action={selection.start}
        />
      </ToolbarItem>
    </Toolbar>
  )
}

// 長押しメニュー（リスト行・グリッドセル共通）。削除は確認ダイアログ
// 付きの共通処理を通る。計測中ゲームでもメニュー自体は出し、削除を
// 選んだ時点で理由を表示する（詳細画面と同じ挙動）。
function gameContextMenu(ctx: Ctx, game: Game) {
  const data = ctx.dataObs.value
  const isActive = data.active?.gameId === game.id
  return {
    menuItems: (
      <Group>
        {isActive ? (
          <Button
            title="プレイ中画面を開く"
            systemImage="play.circle"
            action={ctx.openPlaying}
          />
        ) : !data.active ? (
          <Button
            title="プレイ開始"
            systemImage="play.fill"
            action={() => ctx.startTimer(game.id)}
          />
        ) : null}
        <Button
          title={isDormant(data, game.id) ? "休眠を解除" : "休眠する"}
          systemImage={isDormant(data, game.id) ? "sun.max" : "moon.zzz"}
          action={() => bulkSetDormant(ctx, [game.id], !isDormant(ctx.data, game.id))}
        />
        <Button
          title="削除"
          systemImage="trash"
          role="destructive"
          action={() => ctx.requestDeleteGame(game)}
        />
      </Group>
    ),
  }
}

function GameRow({
  ctx,
  game,
  namespace,
  push,
  selection,
}: {
  ctx: Ctx
  game: Game
  namespace?: any
  push: (page: string) => void
  // 選択モード（v0.15.0）: タップで詳細遷移ではなく選択トグルになり、
  // 左端にチェック円、選択中は行背景が薄く色付く。
  selection?: { selected: boolean; onToggle: () => void }
}) {
  const data = ctx.dataObs.value
  // 休眠中はカバーと文字を薄くして一目で分かるようにする（v0.15.0）
  const dormant = isDormant(data, game.id)
  return (
    <HStack
      spacing={12}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      contentShape={{ type: "rect", cornerRadius: 0 }}
      listRowBackground={
        <Rectangle
          fill={selection?.selected ? "rgba(108,92,231,0.14)" : "clear"}
        />
      }
      contextMenu={selection ? undefined : gameContextMenu(ctx, game)}
      onTapGesture={() => {
        if (selection) selection.onToggle()
        else {
          haptic("light")
          push(`game:${game.id}`)
        }
      }}
    >
        {selection ? (
          <Image
            systemName={
              selection.selected ? "checkmark.circle.fill" : "circle"
            }
            font={22}
            foregroundStyle={selection.selected ? ACCENT : "secondaryLabel"}
          />
        ) : null}
        <ZStack
          alignment="bottomTrailing"
          opacity={dormant ? 0.45 : 1}
          matchedTransitionSource={
            namespace
              ? { id: game.id, namespace }
              : undefined
          }
        >
          <CoverImage
            game={game}
            width={LIST_COVER.width}
            height={LIST_COVER.height}
            cornerRadius={LIST_COVER.cornerRadius}
          />
        </ZStack>
        <VStack alignment="leading" spacing={4} opacity={dormant ? 0.55 : 1}>
          <HStack alignment="firstTextBaseline" spacing={5}>
            {isCleared(game) ? <MedalImage height={19} inline /> : null}
            <Text fontWeight="semibold" lineLimit={2}>
              {game.title}
            </Text>
          </HStack>
          <HStack spacing={6}>
            <PlatformBadge platform={game.platform} />
            <Text font={12} foregroundStyle="secondaryLabel">
              累計{fmtDuration(gameTotalSec(data, game.id))}
            </Text>
            {dormant ? (
              <HStack spacing={3}>
                <Image
                  systemName="moon.zzz.fill"
                  font={11}
                  foregroundStyle="secondaryLabel"
                />
                <Text font={12} foregroundStyle="secondaryLabel">
                  休眠中
                </Text>
              </HStack>
            ) : null}
          </HStack>
        </VStack>
        <Spacer />
        {data.active && data.active.gameId === game.id ? (
          <Text font={13} foregroundStyle="systemGreen">
            プレイ中
          </Text>
        ) : null}
        {selection ? null : (
          <Image
            systemName="chevron.right"
            font={13}
            fontWeight="semibold"
            foregroundStyle="secondaryLabel"
          />
        )}
    </HStack>
  )
}

function GameGrid({
  ctx,
  games,
  namespace,
  push,
  selection,
}: {
  ctx: Ctx
  games: Game[]
  namespace?: any
  push: (page: string) => void
  // 選択モード（v0.15.0）: タップで選択トグル、カバー左上に
  // チェック円、選択中はカバーにアクセント色の枠が付く。
  selection?: GameSelection
}) {
  const data = ctx.dataObs.value
  // Fixed 3-column grid. Cell width from the screen width: outer
  // margins stay 16pt on both sides and column spacing stays 8pt.
  const columns = 3
  const screenWidth =
    typeof Device !== "undefined" && Device?.screen?.width
      ? Device.screen.width
      : 402
  const cellWidth = Math.floor((screenWidth - 16 * 2 - 8 * (columns - 1)) / columns)
  const coverHeight = Math.round((cellWidth * 157) / 118)
  const titleFont = 13
  const titleHeight = 34
  const medalSize = 28
  return (
    <LazyVGrid
      spacing={14}
      columns={Array.from({ length: columns }, (_, i) => ({
        size: { type: "flexible" },
        spacing: i < columns - 1 ? 8 : undefined,
      }))}
    >
      {games.map((game) => (
          <VStack
            key={game.id}
            alignment="leading"
            spacing={6}
            frame={{ width: cellWidth }}
            contentShape={{ type: "rect", cornerRadius: 10 }}
            contextMenu={
              selection?.selecting ? undefined : gameContextMenu(ctx, game)
            }
            onTapGesture={() => {
              if (selection?.selecting) selection.toggle(game.id)
              else {
                haptic("light")
                push(`game:${game.id}`)
              }
            }}
          >
            <ZStack
              alignment="topTrailing"
              matchedTransitionSource={
                namespace
                  ? { id: game.id, namespace }
                  : undefined
              }
            >
              <ZStack
                alignment="bottomTrailing"
                opacity={isDormant(data, game.id) ? 0.45 : 1}
              >
                <CoverImage
                  game={game}
                  width={cellWidth}
                  height={coverHeight}
                  cornerRadius={10}
                />
                {isCleared(game) ? (
                  <TrophyBadge size={medalSize} inset={3} />
                ) : null}
              </ZStack>
              {data.active && data.active.gameId === game.id ? (
                <ZStack padding={{ top: 6, trailing: 6 }}>
                  <Text
                    font={9}
                    fontWeight="bold"
                    foregroundStyle="white"
                    padding={{ horizontal: 6, vertical: 2 }}
                    background="systemGreen"
                    clipShape="capsule"
                  >
                    プレイ中
                  </Text>
                </ZStack>
              ) : null}
              {selection?.selecting ? (
                <ZStack
                  alignment="topLeading"
                  // frameにalignmentを付けないと、未選択時（枠線なし）は
                  // 小さいチェック円の箱自体がframe中央に置かれてしまう
                  // （v0.15.1で修正）。
                  frame={{
                    width: cellWidth,
                    height: coverHeight,
                    alignment: "topLeading",
                  }}
                >
                  {selection.selected.includes(game.id) ? (
                    <RoundedRectangle
                      fill="clear"
                      stroke={{
                        shapeStyle: ACCENT,
                        strokeStyle: { lineWidth: 3 },
                      }}
                      frame={{ width: cellWidth, height: coverHeight }}
                      cornerRadius={10}
                    />
                  ) : null}
                  <ZStack padding={{ top: 6, leading: 6 }}>
                    <Image
                      systemName={
                        selection.selected.includes(game.id)
                          ? "checkmark.circle.fill"
                          : "circle"
                      }
                      font={24}
                      foregroundStyle={
                        selection.selected.includes(game.id)
                          ? ACCENT
                          : "rgba(255,255,255,0.9)"
                      }
                      background={
                        selection.selected.includes(game.id)
                          ? "white"
                          : "rgba(0,0,0,0.25)"
                      }
                      clipShape="circle"
                    />
                  </ZStack>
                </ZStack>
              ) : null}
            </ZStack>
            <Text
              font={titleFont}
              fontWeight="semibold"
              foregroundStyle="label"
              lineLimit={2}
              multilineTextAlignment="leading"
              opacity={isDormant(data, game.id) ? 0.55 : 1}
              frame={{ width: cellWidth, height: titleHeight, alignment: "topLeading" }}
            >
              {game.title}
            </Text>
            <HStack spacing={6}>
              <PlatformBadge platform={game.platform} />
              {isDormant(data, game.id) ? (
                <HStack spacing={3}>
                  <Image
                    systemName="moon.zzz.fill"
                    font={11}
                    foregroundStyle="secondaryLabel"
                  />
                  <Text font={12} foregroundStyle="secondaryLabel">
                    休眠中
                  </Text>
                </HStack>
              ) : null}
            </HStack>
          </VStack>
      ))}
    </LazyVGrid>
  )
}

// value === null means "none" (manual entries / not yet fetched /
// IGDB has none) for genre and company. Platforms always have a value.
type FilterValue = { value: string | null; label: string; count: number }

function gameFilterValues(game: Game, kind: FilterKind): string[] {
  if (kind === "platform") return [game.platform]
  if (kind === "genre") return game.genres || []
  return game.companies || []
}

function filterValues(data: PlayLogData, kind: FilterKind): FilterValue[] {
  const counts = new Map<string, number>()
  let noneCount = 0
  for (const game of data.games) {
    const names = gameFilterValues(game, kind)
    if (names.length) {
      for (const name of names) {
        counts.set(name, (counts.get(name) || 0) + 1)
      }
    } else {
      noneCount++
    }
  }
  const values: FilterValue[] = Array.from(counts.entries()).map(
    ([value, count]) => ({
      value,
      label: kind === "genre" ? genreLabel(value) : value,
      count,
    })
  )
  if (kind === "platform") {
    const presetIndex = (name: string) => {
      const i = PLATFORM_PRESETS.indexOf(name)
      return i === -1 ? PLATFORM_PRESETS.length : i
    }
    values.sort(
      (a, b) =>
        presetIndex(a.value!) - presetIndex(b.value!) ||
        a.label.localeCompare(b.label, "ja")
    )
  } else {
    values.sort(
      (a, b) => b.count - a.count || a.label.localeCompare(b.label, "ja")
    )
    if (noneCount) {
      values.push({
        value: null,
        label: FILTER_META[kind].noneLabel,
        count: noneCount,
      })
    }
  }
  return values
}

function gameMatchesFilter(
  game: Game,
  kind: FilterKind,
  value: string | null
): boolean {
  const names = gameFilterValues(game, kind)
  if (value === null) return !names.length
  return names.includes(value)
}

// Entry row on the games-tab root list (すべてのゲーム /
// プラットフォーム / ジャンル / メーカー), KaraokeRecorder
// artist-row style. Path-based navigation means no system chevron,
// so it is drawn by hand like KaraokeRecorder's entry rows.
function GamesEntryRow({
  icon,
  color,
  title,
  count,
  onTap,
}: {
  icon: string
  color: string
  title: string
  count: string
  onTap: () => void
}) {
  return (
    <HStack
      spacing={12}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      contentShape={{ type: "rect", cornerRadius: 0 }}
      onTapGesture={tapHaptic(onTap)}
    >
      <Image
        systemName={icon}
        font={20}
        foregroundStyle={color}
        frame={{ width: 28 }}
      />
      <Text foregroundStyle="label">{title}</Text>
      <Spacer />
      <Text foregroundStyle="secondaryLabel">{count}</Text>
      <Image
        systemName="chevron.right"
        font={13}
        fontWeight="semibold"
        foregroundStyle="secondaryLabel"
      />
    </HStack>
  )
}

function gameMatchesQuery(game: Game, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return (
    game.title.toLowerCase().includes(q) ||
    game.platform.toLowerCase().includes(q) ||
    (game.genres || []).some(
      (name) =>
        name.toLowerCase().includes(q) ||
        genreLabel(name).includes(query.trim())
    ) ||
    (game.companies || []).some((name) => name.toLowerCase().includes(q))
  )
}

const gamesSearchable = (query: string, setQuery: (q: string) => void) => ({
  value: query,
  onChanged: setQuery,
  placement: "navigationBarDrawerAlwaysDisplay",
  prompt: "タイトル・機種・ジャンル・メーカーで検索",
})

function FilterValuesPage({
  ctx,
  kind,
  push,
}: {
  ctx: Ctx
  kind: FilterKind
  push: (page: string) => void
}) {
  const data = useData(ctx)
  const values = filterValues(data, kind)
  return (
    <List
      listStyle="plain"
      navigationTitle={FILTER_META[kind].title}
      navigationBarTitleDisplayMode="inline"
      safeAreaInset={gamesBottomInset(!!data.active, false, true)}
    >
      {values.length ? (
        values.map((entry) => (
          <HStack
            key={entry.value ?? "__none__"}
            spacing={12}
            frame={{ maxWidth: "infinity", alignment: "leading" }}
            contentShape={{ type: "rect", cornerRadius: 0 }}
            onTapGesture={() => {
              haptic("light")
              push(
                `filtered:${kind}:${encodeURIComponent(entry.value ?? "__none__")}`
              )
            }}
          >
            <Text>{entry.label}</Text>
            <Spacer />
            <Text foregroundStyle="secondaryLabel">{`${entry.count}本`}</Text>
            <Image
              systemName="chevron.right"
              font={13}
              fontWeight="semibold"
              foregroundStyle="secondaryLabel"
            />
          </HStack>
        ))
      ) : (
        <Section>
          <Text foregroundStyle="secondaryLabel">
            {kind === "platform"
              ? "まだゲームが登録されていません。"
              : `${FILTER_META[kind].title}情報がまだありません。IGDB検索で登録すると自動で付きます。`}
          </Text>
        </Section>
      )}
    </List>
  )
}

function FilteredGamesPage({
  ctx,
  namespace,
  kind,
  value,
  label,
  push,
}: {
  ctx: Ctx
  namespace?: any
  kind: FilterKind
  value: string | null
  label: string
  push: (page: string) => void
}) {
  const data = useData(ctx)
  const [query, setQuery] = useState("")
  const selection = useGameSelection(ctx)
  const clearFilter = gameClearFilterOf(data)
  const games = sortGames(
    data,
    data.games.filter(
      (g) =>
        gameMatchesFilter(g, kind, value) &&
        gameMatchesClearFilter(g, clearFilter) &&
        gameMatchesQuery(g, query)
    ),
    gameSortOf(data)
  )
  // ルーレット対象として表示中ゲームをAppへ報告する（v0.19.0）。
  // キーはこのページのpathエントリと一致させる。
  const rouletteIdsKey = games.map((g) => g.id).join("\n")
  useEffect(() => {
    ctx.reportVisibleGames(
      `filtered:${kind}:${encodeURIComponent(value ?? "__none__")}`,
      rouletteIdsKey ? rouletteIdsKey.split("\n") : []
    )
    // ctxは毎描画作り直されるため依存はid列だけにする
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rouletteIdsKey])
  const grid = gameViewModeOf(data) === "grid"
  const selectedCount = selection.selected.filter((id) =>
    data.games.some((g) => g.id === id)
  ).length
  const title = selection.selecting
    ? selectedCount
      ? `${selectedCount}件選択中`
      : "項目を選択"
    : label
  if (grid && games.length) {
    return (
      <ScrollView
        navigationTitle={title}
        navigationBarTitleDisplayMode="inline"
        tabBarVisibility={selection.selecting ? "hidden" : "automatic"}
        safeAreaInset={gamesBottomInset(
          !!data.active,
          selection.selecting,
          true
        )}
        searchable={gamesSearchable(query, setQuery)}
        toolbar={gamesToolbar(ctx, selection, games)}
      >
        <VStack
          spacing={0}
          padding={{ top: 16, bottom: 16, leading: 16, trailing: 16 }}
          frame={{ maxWidth: "infinity" }}
        >
          <GameGrid
            ctx={ctx}
            games={games}
            namespace={namespace}
            push={push}
            selection={selection}
          />
        </VStack>
      </ScrollView>
    )
  }
  return (
    <List
      listStyle="plain"
      navigationTitle={title}
      navigationBarTitleDisplayMode="inline"
      tabBarVisibility={selection.selecting ? "hidden" : "automatic"}
      safeAreaInset={gamesBottomInset(
        !!data.active,
        selection.selecting,
        true
      )}
      searchable={gamesSearchable(query, setQuery)}
      toolbar={gamesToolbar(ctx, selection, games)}
    >
      {games.length ? (
        games.map((game) => (
          <GameRow
            key={game.id}
            ctx={ctx}
            game={game}
            namespace={namespace}
            push={push}
            selection={
              selection.selecting
                ? {
                    selected: selection.selected.includes(game.id),
                    onToggle: () => selection.toggle(game.id),
                  }
                : undefined
            }
          />
        ))
      ) : (
        <Section>
          <Text foregroundStyle="secondaryLabel">
            {query.trim()
              ? "結果がありません"
              : clearFilter === "uncleared"
                ? "未クリアのゲームがありません"
                : clearFilter === "cleared"
                  ? "クリア済みのゲームがありません"
                  : "ゲームがありません"}
          </Text>
        </Section>
      )}
    </List>
  )
}

// All-games list page (the games tab's initial view). Search, sort,
// list/grid toggle, long-press menu and zoom transition live here;
// the root entry list stays minimal.
function AllGamesPage({
  ctx,
  namespace,
  push,
}: {
  ctx: Ctx
  namespace?: any
  push: (page: string) => void
}) {
  const data = useData(ctx)
  const [query, setQuery] = useState("")
  const selection = useGameSelection(ctx)
  const searching = !!query.trim()
  const clearFilter = gameClearFilterOf(data)
  const games = sortGames(
    data,
    data.games.filter(
      (g) =>
        gameMatchesClearFilter(g, clearFilter) && gameMatchesQuery(g, query)
    ),
    gameSortOf(data)
  )
  // ルーレット対象として表示中ゲームをAppへ報告する（v0.19.0）
  const rouletteIdsKey = games.map((g) => g.id).join("\n")
  useEffect(() => {
    ctx.reportVisibleGames(
      "all",
      rouletteIdsKey ? rouletteIdsKey.split("\n") : []
    )
    // ctxは毎描画作り直されるため依存はid列だけにする
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rouletteIdsKey])
  const emptyMessage = searching
    ? "結果がありません"
    : clearFilter === "uncleared" && data.games.length
      ? "未クリアのゲームがありません"
      : clearFilter === "cleared" && data.games.length
        ? "クリア済みのゲームがありません"
        : "まだゲームが登録されていません。下の＋から追加しよう。"
  const selectedCount = selection.selected.filter((id) =>
    data.games.some((g) => g.id === id)
  ).length
  const title = selection.selecting
    ? selectedCount
      ? `${selectedCount}件選択中`
      : "項目を選択"
    : "すべてのゲーム"
  // Grid mode is a ScrollView, not a List: NavigationLinks nested in
  // a List row made the system attach disclosure chevrons and shift
  // the grid (v0.5.6). The ScrollView layout is the proven one.
  const grid = gameViewModeOf(data) === "grid"
  if (grid) {
    return (
      <ScrollView
        navigationTitle={title}
        navigationBarTitleDisplayMode="inline"
        tabBarVisibility={selection.selecting ? "hidden" : "automatic"}
        safeAreaInset={gamesBottomInset(
          !!data.active,
          selection.selecting,
          true
        )}
        searchable={gamesSearchable(query, setQuery)}
        toolbar={gamesToolbar(ctx, selection, games)}
      >
        <VStack
          spacing={0}
          padding={{ top: 16, bottom: 16, leading: 16, trailing: 16 }}
          frame={{ maxWidth: "infinity" }}
        >
          {games.length ? (
            <VStack spacing={8} frame={{ maxWidth: "infinity" }}>
              {searching ? (
                <HStack>
                  <Text font={13} foregroundStyle="secondaryLabel">
                    検索結果
                  </Text>
                  <Spacer />
                  <Text font={13} foregroundStyle="secondaryLabel">
                    {`${games.length}本`}
                  </Text>
                </HStack>
              ) : null}
              <GameGrid
                ctx={ctx}
                games={games}
                namespace={namespace}
                push={push}
                selection={selection}
              />
            </VStack>
          ) : (
            <Text
              foregroundStyle="secondaryLabel"
              frame={{ maxWidth: "infinity", alignment: "leading" }}
            >
              {emptyMessage}
            </Text>
          )}
        </VStack>
      </ScrollView>
    )
  }
  return (
    <List
      listStyle="plain"
      navigationTitle={title}
      navigationBarTitleDisplayMode="inline"
      tabBarVisibility={selection.selecting ? "hidden" : "automatic"}
      safeAreaInset={gamesBottomInset(
        !!data.active,
        selection.selecting,
        true
      )}
      searchable={gamesSearchable(query, setQuery)}
      toolbar={gamesToolbar(ctx, selection, games)}
    >
      {games.length ? (
        <Section
          header={
            <HStack>
              <Text>{searching ? "検索結果" : "ゲーム"}</Text>
              <Spacer />
              <Text>{`${games.length}本`}</Text>
            </HStack>
          }
        >
          {games.map((game) => (
            <GameRow
              key={game.id}
              ctx={ctx}
              game={game}
              namespace={namespace}
              push={push}
              selection={
                selection.selecting
                  ? {
                      selected: selection.selected.includes(game.id),
                      onToggle: () => selection.toggle(game.id),
                    }
                  : undefined
              }
            />
          ))}
        </Section>
      ) : (
        <Section>
          <Text foregroundStyle="secondaryLabel">{emptyMessage}</Text>
        </Section>
      )}
    </List>
  )
}

// Games-tab root: entry list + path-based destination routing.
// Pages: "all", "values:<kind>", "filtered:<kind>:<value>", "game:<id>".
// The add-game button is a fixed tab-level overlay in App (v0.15.2),
// so it does not follow page transitions.
function GamesRoot({
  ctx,
  namespace,
  path,
}: {
  ctx: Ctx
  namespace?: any
  path: { value: string[]; setValue: (next: string[]) => void }
}) {
  const data = useData(ctx)
  const push = (page: string) => path.setValue([...path.value, page])
  return (
    <NavigationStack path={path} preferredColorScheme={appearancePref()}>
      <List
        listStyle="plain"
        navigationTitle="ゲーム"
        navigationBarTitleDisplayMode="inline"
        safeAreaInset={gamesBottomInset(!!data.active, false, true)}
        navigationDestination={
          <NavigationDestination>
            {(page: string) => {
              if (page === "all") {
                return <AllGamesPage ctx={ctx} namespace={namespace} push={push} />
              }
              if (page.startsWith("values:")) {
                return (
                  <FilterValuesPage
                    ctx={ctx}
                    kind={page.slice("values:".length) as FilterKind}
                    push={push}
                  />
                )
              }
              if (page.startsWith("filtered:")) {
                const rest = page.slice("filtered:".length)
                const sep = rest.indexOf(":")
                const kind = rest.slice(0, sep) as FilterKind
                const raw = decodeURIComponent(rest.slice(sep + 1))
                const value = raw === "__none__" ? null : raw
                const label =
                  value === null
                    ? FILTER_META[kind].noneLabel
                    : kind === "genre"
                      ? genreLabel(value)
                      : value
                return (
                  <FilteredGamesPage
                    ctx={ctx}
                    namespace={namespace}
                    kind={kind}
                    value={value}
                    label={label}
                    push={push}
                  />
                )
              }
              return (
                <GameDetail
                  ctx={ctx}
                  gameId={page.slice("game:".length)}
                  namespace={namespace}
                />
              )
            }}
          </NavigationDestination>
        }
      >
        <GamesEntryRow
          icon="books.vertical.fill"
          color="systemIndigo"
          title="すべてのゲーム"
          count={`${data.games.length}本`}
          onTap={() => push("all")}
        />
        {(["platform", "genre", "company"] as FilterKind[]).map((kind) => (
          <GamesEntryRow
            key={kind}
            icon={FILTER_META[kind].icon}
            color={FILTER_META[kind].color}
            title={FILTER_META[kind].title}
            count={String(filterValues(data, kind).length)}
            onTap={() => push(`values:${kind}`)}
          />
        ))}
      </List>
    </NavigationStack>
  )
}

function GameDetail({
  ctx,
  gameId,
  namespace,
  transitionSourceID,
}: {
  ctx: Ctx
  gameId: string
  namespace?: any
  // ズーム遷移元のid。ゲームタブではgameId、フィードではエントリ単位の
  // "feed:<entry.key>"（同じゲームの見出しが複数あっても重複しない）。
  transitionSourceID?: string
}) {
  const data = useData(ctx)
  const game = data.games.find((g) => g.id === gameId)
  // シート状態は単一のunionに一本化する（v0.22.5）。複数のbooleanを
  // 束ねると、シートを閉じるアニメーション中に次のシートを開いた
  // ときなどにフラグが競合し、優先順位の高い別シートが表示される
  // 余地があった。unionなら同時に開くシートは常に1つだけになる。
  type DetailSheet =
    | { kind: "manual" }
    | { kind: "session"; session: Session }
    | { kind: "post"; post: Post }
    | { kind: "dormant"; event: DormantEvent }
    | { kind: "edit" }
    | { kind: "clear" }
    | { kind: "adjust" }
  const [detailSheet, setDetailSheetState] =
    useState<DetailSheet | null>(null)
  // シート表示中・閉じた直後のツールバー／メニューアクションを
  // 無視するガード（v0.22.6、v0.22.7で強化）。ellipsisメニュー
  // から開いた50%シートの保存ボタンは画面中央右にあり、背面に
  // 残ったメニューの最下段項目（クリア記録後は「クリア記録を
  // 取り消す」）と位置が重なるため、保存タップがメニュー項目へ
  // 抜けて確認ダイアログが出ることがあった。
  // v0.22.6の「閉じてから700ms」ガードは実機で効かなかった。
  // 閉じた時刻をコンポーネントのrefに持っていたため、保存時の
  // データ更新で詳細画面が再マウントされるとrefが初期化されて
  // しまうのが原因とみられる。そこで状態をモジュールレベル
  // （detailSheetGuard）に移し、再マウントでも残るようにした。
  // あわせて、シートが開いている間はメニューアクション自体を
  // 正規の操作とみなさない（開いている間に背面メニューが
  // 発火したらタップスルー）。閉じてからは1500msブロックする。
  // メニューを開き直して項目を選ぶ通常操作は、シートを閉じて
  // からメニューを開く動作が挟まるため通常は影響しない。
  const setDetailSheet = (sheet: DetailSheet | null) => {
    if (sheet) {
      detailSheetGuard.open = true
    } else if (detailSheetGuard.open) {
      detailSheetGuard.open = false
      detailSheetGuard.closedAt = Date.now()
      breadcrumb("詳細シートを閉じた")
    }
    setDetailSheetState(sheet)
  }
  const closeSheet = () => setDetailSheet(null)
  const tapThroughBlocked = (actionName: string) => {
    const sinceClose = Date.now() - detailSheetGuard.closedAt
    const blocked = detailSheetGuard.open || sinceClose < 1500
    if (blocked) {
      breadcrumb(
        `タップスルー遮断: ${actionName}（シート${
          detailSheetGuard.open ? "表示中" : `閉じて${sinceClose}ms`
        }）`
      )
    } else if (actionName === "クリア記録を取り消す") {
      breadcrumb(`メニュー受付: ${actionName}（閉じて${sinceClose}ms）`)
    }
    return blocked
  }
  const coverFile = game ? coverPath(game) : undefined
  const coverUrl = game?.coverUrl
  // Include coverUrl in the key: changing the cover overwrites the same
  // local file, so the path alone would not retrigger theme extraction.
  const coverKey =
    coverFile || coverUrl ? `${coverFile || ""}|${coverUrl || ""}` : undefined
  const [theme, setTheme] = useState<CoverTheme | null>(() =>
    coverKey ? coverColorCache.get(coverKey) ?? null : null
  )
  useEffect(() => {
    if (!coverKey) return
    const cached = coverColorCache.get(coverKey)
    if (cached) {
      setTheme(cached)
      return
    }
    setTheme(null)
    let alive = true
    const startRef = game ? coverColorRef(game) : ""
    void (async () => {
      try {
        const image = coverFile
          ? await UIImage.fromFile(coverFile)
          : await UIImage.fromURL(coverUrl)
        const palette = image?.dominantColors?.(8) ?? []
        const picked = pickArtworkTheme(palette)
        if (picked) {
          coverColorCache.set(coverKey, picked)
          if (alive) setTheme(picked)
        }
        // 統計用の代表色もついでに永続化する（v0.14.6）。すでに
        // 現在のカバーで抽出済みなら何もしない。
        const best = pickPaletteColor(palette)
        const current = ctx.data.games.find((g) => g.id === gameId)
        // coverKeyはフルパス入りでテーマキャッシュ用。永続化する
        // キーはcoverColorRef（ファイル名＋URL）で統一する。
        const ref = current ? coverColorRef(current) : ""
        if (
          best &&
          current &&
          ref === startRef &&
          (current.coverFile || current.coverUrl) &&
          !validCoverColor(current)
        ) {
          ctx.update({
            ...ctx.data,
            games: ctx.data.games.map((g) =>
              g.id === gameId
                ? {
                    ...g,
                    coverColor: coverColorFromRgb(
                      best.red,
                      best.green,
                      best.blue
                    ),
                    coverColorKey: ref,
                  }
                : g
            ),
          })
        }
      } catch (e) {
        // テーマが取れなければ従来表示のまま
      }
    })()
    return () => {
      alive = false
    }
  }, [coverKey])
  if (!game) {
    return (
      <List navigationTitle="ゲーム" navigationBarTitleDisplayMode="inline">
        <Text foregroundStyle="secondaryLabel">このゲームは削除されました。</Text>
      </List>
    )
  }
  const sessions = data.sessions
    .filter((s) => s.gameId === gameId)
    .sort((a, b) => b.startedAt - a.startedAt)
  const posts = data.posts
    .filter((p) => p.gameId === gameId)
    .sort((a, b) => b.createdAt - a.createdAt)
  // 休眠イベント（v0.15.0）はセッション履歴に混ぜて表示する。
  // フィードには出さない（buildTimelineはsessionsしか見ない）。
  const dormantEvents = (data.dormantEvents ?? [])
    .filter((e) => e.gameId === gameId)
    .sort((a, b) => b.at - a.at)
  const dormantNow = isDormant(data, gameId)
  type HistoryEntry =
    | { kind: "session"; at: number; session: Session }
    | { kind: "dormant"; at: number; event: DormantEvent }
  const history: HistoryEntry[] = [
    ...sessions.map(
      (session): HistoryEntry => ({
        kind: "session",
        at: session.startedAt,
        session,
      })
    ),
    ...dormantEvents.map(
      (event): HistoryEntry => ({ kind: "dormant", at: event.at, event })
    ),
  ].sort((a, b) => b.at - a.at)
  const isActive = data.active && data.active.gameId === gameId
  const last = gameLastPlayedAt(data, gameId)
  const fg = theme?.fg
  const fg2 = theme?.fg2 ?? "secondaryLabel"
  // リスト標準分割線の色（カバー色背景に合わせる）
  const separatorTint = theme
    ? theme.dark
      ? "rgba(255,255,255,0.28)"
      : "rgba(0,0,0,0.16)"
    : ctx.scheme === "dark"
      ? "rgba(255,255,255,0.28)"
      : "rgba(0,0,0,0.16)"
  // 編集スワイプボタンは背景に合わせて白か黒の半透明
  const editTint = theme
    ? theme.dark
      ? "rgba(255,255,255,0.35)"
      : "rgba(0,0,0,0.35)"
    : ctx.scheme === "dark"
      ? "rgba(255,255,255,0.35)"
      : "rgba(0,0,0,0.35)"
  const primaryBg = theme ? (theme.dark ? "#ffffff" : "#000000") : ACCENT
  const primaryFg = theme ? (theme.dark ? "#000000" : "#ffffff") : "#ffffff"
  // Estimated main-story clear time (HowLongToBeat preferred,
  // IGDB fallback) vs. own play time.
  const ttb = game.timeToBeat
  const playedSec = gameTotalSec(data, gameId)
  const ttbRatio = ttb ? playedSec / ttb.hastily : 0

  return (
    <ZStack
      navigationTransition={
        namespace
          ? {
              type: "zoom",
              namespace,
              sourceID: transitionSourceID ?? gameId,
            }
          : undefined
      }
    >
      <Rectangle
        fill="systemBackground"
        frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        ignoresSafeArea
      />
      {theme ? <ThemeBackground bg={theme.bg} /> : null}
      <List
      listStyle="plain"
      navigationTitle={game.title}
      navigationBarTitleDisplayMode="inline"
      scrollContentBackground="hidden"
      safeAreaInset={gamesBottomInset(!!data.active)}
      toolbarColorScheme={
        theme
          ? {
              colorScheme: theme.dark ? "dark" : "light",
              bars: ["navigationBar", "tabBar"],
            }
          : undefined
      }
      toolbar={
        <Toolbar>
          <ToolbarItem placement="topBarTrailing">
            <Button
              title=""
              systemImage="pencil"
              action={() => {
                if (tapThroughBlocked("ゲーム情報編集")) return
                haptic("light")
                setDetailSheet({ kind: "edit" })
              }}
            />
          </ToolbarItem>
          <ToolbarSpacer sizing="fixed" placement="topBarTrailing" />
          <ToolbarItem placement="topBarTrailing">
            {/* クリア記録の有無で上書き・休眠の位置がずれないよう、
                取り消し項目は一番下に置く（v0.22.5）。以前はクリア後に
                取り消しが挿入されて下の項目が1つずれ、誤タップで
                休眠イベントを作る余地があった。 */}
            <Menu title="" systemImage="ellipsis">
              <Button
                title={isCleared(game) ? "クリア記録を変更" : "クリアを記録"}
                systemImage="trophy"
                action={() => {
                  if (tapThroughBlocked("クリア記録")) return
                  haptic("light")
                  setDetailSheet({ kind: "clear" })
                }}
              />
              <Button
                title="プレイ時間を上書き"
                systemImage="slider.horizontal.3"
                action={() => {
                  if (tapThroughBlocked("プレイ時間を上書き")) return
                  haptic("light")
                  setDetailSheet({ kind: "adjust" })
                }}
              />
              <Button
                title={dormantNow ? "休眠を解除" : "休眠する"}
                systemImage={dormantNow ? "sun.max" : "moon.zzz"}
                action={() => {
                  if (tapThroughBlocked("休眠切り替え")) return
                  // 切り替え日時をイベントとして記録する（v0.15.0）。
                  // 履歴から日時編集・取り消しができる。
                  const event: DormantEvent = {
                    id: uid(),
                    gameId,
                    at: Date.now(),
                    dormant: !isDormant(ctx.data, gameId),
                  }
                  ctx.update({
                    ...ctx.data,
                    dormantEvents: [
                      event,
                      ...(ctx.data.dormantEvents ?? []),
                    ],
                  })
                  haptic("medium")
                }}
              />
              {isCleared(game) ? (
                <Button
                  title="クリア記録を取り消す"
                  systemImage="trophy.fill"
                  role="destructive"
                  action={() => {
                    if (tapThroughBlocked("クリア記録を取り消す")) return
                    haptic("light")
                    void (async () => {
                      const ok = await Dialog.confirm({
                        title: "クリア記録を取り消しますか？",
                        message: `「${game.title}」のクリア記録を削除します。`,
                        cancelLabel: "キャンセル",
                        confirmLabel: "取り消す",
                      }).catch(() => false)
                      if (!ok) return
                      ctx.update({
                        ...ctx.data,
                        games: ctx.data.games.map((g) => {
                          if (g.id !== gameId) return g
                          const { cleared, clearedAt, ...rest } = g
                          return rest
                        }),
                      })
                      haptic("warning")
                    })()
                  }}
                />
              ) : null}
            </Menu>
          </ToolbarItem>
        </Toolbar>
      }
      sheet={{
        isPresented: detailSheet !== null,
        onChanged: (presented: boolean) => {
          sheetHaptic(presented)
          if (!presented) {
            setDetailSheet(null)
          }
        },
        content: detailSheet?.kind === "clear" ? (
          <ClearRecordSheet
            key={`clear:${game.id}:${game.clearedAt ?? 0}:${
              isCleared(game) ? 1 : 0
            }`}
            game={game}
            onSave={(clearedAt) => {
              ctx.update({
                ...ctx.data,
                games: ctx.data.games.map((g) => {
                  if (g.id !== gameId) return g
                  if (clearedAt != null) {
                    return { ...g, cleared: true, clearedAt }
                  }
                  // 日時なし: 日時だけ外してクリア済みフラグは残す
                  const { clearedAt: _dropped, ...rest } = g
                  return { ...rest, cleared: true }
                }),
              })
              haptic("success")
              closeSheet()
            }}
            onClose={() => closeSheet()}
          />
        ) : detailSheet?.kind === "adjust" ? (
          <AdjustPlayTimeSheet
            key={`adjust:${game.id}`}
            currentSec={gameTotalSec(data, gameId)}
            isActive={!!isActive}
            onSave={(targetSec) => {
              const session: Session = {
                id: uid(),
                gameId,
                startedAt: Date.now(),
                endedAt: Date.now(),
                durationSec: targetSec,
                source: "adjustment",
              }
              ctx.update({
                ...ctx.data,
                sessions: [session, ...ctx.data.sessions],
              })
              haptic("success")
              closeSheet()
            }}
            onClose={() => closeSheet()}
          />
        ) : detailSheet?.kind === "edit" ? (
          <EditGameSheet
            key={game.id}
            ctx={ctx}
            game={game}
            onClose={() => closeSheet()}
          />
        ) : detailSheet?.kind === "dormant" ? (
          <DormantEditSheet
            key={detailSheet.event.id}
            event={detailSheet.event}
            onSave={(at) => {
              ctx.update({
                ...ctx.data,
                dormantEvents: (ctx.data.dormantEvents ?? []).map((e) =>
                  e.id === detailSheet.event.id ? { ...e, at } : e
                ),
              })
              haptic("success")
              closeSheet()
            }}
            onClose={() => closeSheet()}
          />
        ) : detailSheet?.kind === "post" ? (
          <EditPostSheet
            key={detailSheet.post.id}
            post={detailSheet.post}
            onSave={(text) => {
              ctx.update({
                ...ctx.data,
                posts: ctx.data.posts.map((p) =>
                  p.id === detailSheet.post.id ? { ...p, text } : p
                ),
              })
              haptic("success")
              closeSheet()
            }}
            onClose={() => closeSheet()}
          />
        ) : (
          <SessionEditSheet
            key={detailSheet?.kind === "session" ? detailSheet.session.id : "new"}
            session={detailSheet?.kind === "session" ? detailSheet.session : null}
            onSave={(startedAt, durationSec) => {
              if (detailSheet?.kind === "session") {
                const editingSession = detailSheet.session
                ctx.update({
                  ...ctx.data,
                  sessions: ctx.data.sessions.map((s) =>
                    s.id === editingSession.id
                      ? { ...s, startedAt, durationSec }
                      : s
                  ),
                })
              } else {
                const session: Session = {
                  id: uid(),
                  gameId,
                  startedAt,
                  durationSec,
                  source: "manual",
                }
                ctx.update({
                  ...ctx.data,
                  sessions: [session, ...ctx.data.sessions],
                })
              }
              haptic("success")
              closeSheet()
            }}
            onClose={closeSheet}
          />
        ),
      }}
    >
      <Section>
        <VStack
          spacing={9}
          frame={{ maxWidth: "infinity" }}
          padding={{ top: 24, bottom: 8 }}
          listRowSeparator="hidden"
          listRowBackground={<Rectangle fill="clear" />}
        >
          <CoverImage
            key={game.coverUrl || "no-cover"}
            game={game}
            width={200}
            height={266}
            cornerRadius={12}
            shadow
            whiteOutline
          />
          <Text
            font={22}
            fontWeight="bold"
            foregroundStyle={fg}
            padding={{ top: 5 }}
          >
            {game.title}
          </Text>
          {/* 詳細ヘッダー圧縮（v0.13.4）: 機種バッジとクリア済みを
              同じ行に統合（バッジはクリア済みに合わせた大きめ表示、
              クリア済みの大きさは現行維持）。ジャンルは最大2つ・1行、
              メーカーは先頭1社・1行に絞る。 */}
          <VStack spacing={6}>
            <HStack spacing={8}>
              <PlatformBadge platform={game.platform} large />
              {isCleared(game) ? (
                <HStack spacing={5}>
                  <MedalImage height={18} />
                  <Text
                    font={14}
                    fontWeight="semibold"
                    foregroundStyle={fg}
                    multilineTextAlignment="center"
                  >
                    {game.clearedAt
                      ? `クリア済み（${fmtDate(game.clearedAt)}）・クリアまで${fmtDuration(
                          gameClearedTotalSec(data, game, Date.now())
                        )}`
                      : "クリア済み"}
                  </Text>
                </HStack>
              ) : null}
              {dormantNow ? (
                <HStack spacing={4}>
                  <Image
                    systemName="moon.zzz.fill"
                    font={13}
                    foregroundStyle={fg2}
                  />
                  <Text font={14} fontWeight="semibold" foregroundStyle={fg2}>
                    休眠中
                  </Text>
                </HStack>
              ) : null}
            </HStack>
            {game.genres && game.genres.length > 0 ? (
              <Text font={13} foregroundStyle={fg2} lineLimit={1}>
                {game.genres.slice(0, 2).map(genreLabel).join("・")}
              </Text>
            ) : null}
            {game.companies && game.companies.length > 0 ? (
              <Text font={13} foregroundStyle={fg2} lineLimit={1}>
                {game.companies[0]}
              </Text>
            ) : null}
          </VStack>
          <HStack spacing={24}>
            <VStack spacing={2}>
              <Text fontWeight="semibold" foregroundStyle={fg}>
                {fmtDuration(gameTotalSec(data, gameId))}
              </Text>
              <Text font={12} foregroundStyle={fg2}>
                累計
              </Text>
            </VStack>
            <VStack spacing={2}>
              <Text fontWeight="semibold" foregroundStyle={fg}>
                {sessions.filter((s) => s.source !== "adjustment").length}回
              </Text>
              <Text font={12} foregroundStyle={fg2}>
                セッション
              </Text>
            </VStack>
            <VStack spacing={2}>
              <Text fontWeight="semibold" foregroundStyle={fg}>
                {last ? fmtDate(last) : "-"}
              </Text>
              <Text font={12} foregroundStyle={fg2}>
                最終プレイ
              </Text>
            </VStack>
          </HStack>
          {isActive ? (
            <PillButton
              title="プレイ中画面を開く"
              systemImage="timer"
              action={ctx.openPlaying}
              bg={primaryBg}
              fg={primaryFg}
            />
          ) : data.active ? (
            <Text font={13} foregroundStyle={fg2}>
              別のゲームを計測中です
            </Text>
          ) : (
            <PillButton
              title="プレイ開始"
              systemImage="play.fill"
              action={() => ctx.startTimer(gameId)}
              bg={primaryBg}
              fg={primaryFg}
            />
          )}
        </VStack>
      </Section>

      {ttb ? (
        <Section>
          <VStack
            alignment="leading"
            spacing={8}
            padding={{ vertical: 4 }}
            listRowSeparator="hidden"
            listRowBackground={<Rectangle fill="clear" />}
          >
            <HStack>
              <Text foregroundStyle={fg}>推定クリア時間</Text>
              <Spacer />
              <Text fontWeight="semibold" foregroundStyle={fg}>
                {fmtTimeToBeat(ttb.hastily)}
              </Text>
            </HStack>
            <ZStack
              alignment="leading"
              frame={{ maxWidth: "infinity", alignment: "center" }}
            >
              <RoundedRectangle
                fill={
                  theme
                    ? theme.dark
                      ? "rgba(255,255,255,0.25)"
                      : "rgba(0,0,0,0.12)"
                    : "systemGray5"
                }
                frame={{ width: 320, height: 8 }}
                cornerRadius={4}
              />
              <RoundedRectangle
                fill={primaryBg}
                frame={{
                  width:
                    ttbRatio <= 0
                      ? 0
                      : Math.max(8, Math.min(1, ttbRatio) * 320),
                  height: 8,
                }}
                cornerRadius={4}
              />
            </ZStack>
            <HStack>
              <Text font={13} foregroundStyle={fg2}>
                プレイ済み {fmtDuration(playedSec)}（約
                {Math.round(ttbRatio * 100)}%）
              </Text>
              <Spacer />
              <Text font={11} foregroundStyle={fg2}>
                {ttb.source === "hltb"
                  ? "HowLongToBeatより"
                  : "IGDBの投稿データより"}
                {ttb.count ? `・${ttb.count}件の投稿` : ""}
              </Text>
            </HStack>
          </VStack>
        </Section>
      ) : null}

      <Section
        header={
          <HStack>
            <Text foregroundStyle={fg2}>セッション履歴</Text>
            <Spacer />
            <ZStack
              frame={{ width: 48, height: 32 }}
              background={
                theme
                  ? theme.dark
                    ? "rgba(255,255,255,0.18)"
                    : "rgba(0,0,0,0.08)"
                  : "rgba(120,120,128,0.16)"
              }
              clipShape={{ type: "rect", cornerRadius: 999 }}
              contentShape={{ type: "rect", cornerRadius: 999 }}
              onTapGesture={() => {
                haptic("light")
                setDetailSheet({ kind: "manual" })
              }}
            >
              <Image systemName="square.and.pencil" foregroundStyle={fg ?? fg2} />
            </ZStack>
          </HStack>
        }
      >
        {history.length ? (
          history.map((entry) =>
            entry.kind === "dormant" ? (
              <VStack
                key={entry.event.id}
                spacing={0}
                padding={{ vertical: 4 }}
                listRowSeparator="visible"
                listRowSeparatorTint={separatorTint}
                listRowBackground={<Rectangle fill="clear" />}
                leadingSwipeActions={{
                  allowsFullSwipe: true,
                  actions: [
                    <Button
                      title="編集"
                      systemImage="pencil"
                      tint={editTint}
                      action={() => {
                        haptic("light")
                        setDetailSheet({ kind: "dormant", event: entry.event })
                      }}
                    />,
                  ],
                }}
                trailingSwipeActions={{
                  allowsFullSwipe: true,
                  actions: [
                    <Button
                      title="取り消す"
                      systemImage="trash"
                      role="destructive"
                      tint="#FF3B30"
                      action={() => {
                        ctx.update({
                          ...ctx.data,
                          dormantEvents: (
                            ctx.data.dormantEvents ?? []
                          ).filter((e) => e.id !== entry.event.id),
                        })
                        haptic("warning")
                      }}
                    />,
                  ],
                }}
                contextMenu={{
                  menuItems: (
                    <Group>
                      <Button
                        title="編集"
                        systemImage="pencil"
                        action={() => {
                        haptic("light")
                        setDetailSheet({ kind: "dormant", event: entry.event })
                      }}
                      />
                      <Button
                        title="取り消す"
                        systemImage="trash"
                        role="destructive"
                        action={() => {
                          haptic("light")
                          void (async () => {
                            if (
                              await confirmDelete(
                                entry.event.dormant
                                  ? "この休眠開始を取り消します。休眠状態は前後の記録から再計算されます。"
                                  : "この休眠解除を取り消します。休眠状態は前後の記録から再計算されます。"
                              )
                            ) {
                              ctx.update({
                                ...ctx.data,
                                dormantEvents: (
                                  ctx.data.dormantEvents ?? []
                                ).filter((e) => e.id !== entry.event.id),
                              })
                              haptic("warning")
                            }
                          })()
                        }}
                      />
                    </Group>
                  ),
                }}
              >
                <HStack spacing={10}>
                  <Image
                    systemName={
                      entry.event.dormant ? "moon.zzz.fill" : "sun.max.fill"
                    }
                    foregroundStyle={fg2}
                  />
                  <VStack alignment="leading" spacing={2}>
                    <Text foregroundStyle={fg}>
                      {fmtDateTime(entry.event.at)}
                    </Text>
                    <Text font={12} foregroundStyle={fg2}>
                      {entry.event.dormant ? "休眠開始" : "休眠解除"}
                    </Text>
                  </VStack>
                  <Spacer />
                </HStack>
              </VStack>
            ) : (
              <VStack
                key={entry.session.id}
              spacing={0}
              padding={{ vertical: 4 }}
              listRowSeparator="visible"
              listRowSeparatorTint={separatorTint}
              listRowBackground={<Rectangle fill="clear" />}
              leadingSwipeActions={
                entry.session.source !== "adjustment"
                  ? {
                      allowsFullSwipe: true,
                      actions: [
                        <Button
                          title="編集"
                          systemImage="pencil"
                          tint={editTint}
                          action={() => {
                          haptic("light")
                          setDetailSheet({ kind: "session", session: entry.session })
                        }}
                        />,
                      ],
                    }
                  : undefined
              }
              trailingSwipeActions={{
                allowsFullSwipe: true,
                actions: [
                  <Button
                    title={
                      entry.session.source === "adjustment" ? "取り消す" : "削除"
                    }
                    systemImage="trash"
                    role="destructive"
                    tint="#FF3B30"
                    action={() => {
                      ctx.update({
                        ...ctx.data,
                        sessions: ctx.data.sessions.filter(
                          (s) => s.id !== entry.session.id
                        ),
                      })
                      haptic("warning")
                    }}
                  />,
                ],
              }}
              contextMenu={{
                menuItems: (
                  <Group>
                    {entry.session.source !== "adjustment" ? (
                      <Button
                        title="編集"
                        systemImage="pencil"
                        action={() => {
                          haptic("light")
                          setDetailSheet({ kind: "session", session: entry.session })
                        }}
                      />
                    ) : null}
                    <Button
                      title={
                        entry.session.source === "adjustment"
                          ? "上書きを取り消す"
                          : "削除"
                      }
                      systemImage="trash"
                      role="destructive"
                      action={() => {
                        haptic("light")
                        void (async () => {
                          if (
                            await confirmDelete(
                              entry.session.source === "adjustment"
                                ? "この上書きを取り消します。累計プレイ時間は上書き前の計算に戻ります。"
                                : "このセッション記録を削除します。投稿は残ります。"
                            )
                          ) {
                            ctx.update({
                              ...ctx.data,
                              sessions: ctx.data.sessions.filter(
                                (s) => s.id !== entry.session.id
                              ),
                            })
                            haptic("warning")
                          }
                        })()
                      }}
                    />
                  </Group>
                ),
              }}
            >
              <HStack spacing={10}>
              <Image
                systemName={
                  entry.session.source === "timer"
                    ? "timer"
                    : entry.session.source === "adjustment"
                      ? "slider.horizontal.3"
                      : "square.and.pencil"
                }
                foregroundStyle={fg2}
              />
              <VStack alignment="leading" spacing={2}>
                <Text foregroundStyle={fg}>
                  {fmtDateTime(entry.session.startedAt)}
                </Text>
                <Text font={12} foregroundStyle={fg2}>
                  {entry.session.source === "timer"
                    ? "タイマー"
                    : entry.session.source === "adjustment"
                      ? "上書き"
                      : "手入力"}
                </Text>
              </VStack>
              <Spacer />
              <Text fontWeight="semibold" foregroundStyle={fg}>
                {entry.session.source === "adjustment"
                  ? `=${fmtDuration(entry.session.durationSec)}`
                  : fmtDuration(entry.session.durationSec)}
              </Text>
              </HStack>
            </VStack>
          ))
        ) : (
          <Text
            foregroundStyle={fg2}
            listRowSeparator="hidden"
            listRowBackground={<Rectangle fill="clear" />}
          >
            まだ記録がありません。
          </Text>
        )}
      </Section>

      <Section header={<Text foregroundStyle={fg2}>投稿</Text>}>
        {posts.length ? (
          posts.map((post) => (
            <PostRow
              key={post.id}
              post={post}
              fg={fg}
              fg2={fg2}
              separatorTint={separatorTint}
              editTint={editTint}
              onSwipeDelete={() =>
                ctx.update({
                  ...ctx.data,
                  posts: ctx.data.posts.filter((p) => p.id !== post.id),
                })
              }
              onEdit={() => setDetailSheet({ kind: "post", post })}
              onDelete={() => {
                void (async () => {
                  if (await confirmDelete("この投稿を削除します。")) {
                    ctx.update({
                      ...ctx.data,
                      posts: ctx.data.posts.filter((p) => p.id !== post.id),
                    })
                    haptic("warning")
                  }
                })()
              }}
            />
          ))
        ) : (
          <Text
            foregroundStyle={fg2}
            listRowSeparator="hidden"
            listRowBackground={<Rectangle fill="clear" />}
          >
            プレイ中のひとことがここに集まります。
          </Text>
        )}
      </Section>

      <Section>
        <HStack
          frame={{ maxWidth: "infinity", alignment: "center" }}
          listRowSeparator="hidden"
          listRowBackground={<Rectangle fill="clear" />}
        >
          <PillButton
            title="このゲームを削除"
            systemImage="trash"
            bg={
              theme
                ? theme.dark
                  ? "rgba(255,69,58,0.22)"
                  : "rgba(255,59,48,0.12)"
                : "rgba(255,59,48,0.12)"
            }
            fg="#ff453a"
            action={() => ctx.requestDeleteGame(game)}
          />
        </HStack>
      </Section>
      </List>
    </ZStack>
  )
}

// ---------- edit game (detail toolbar pencil) ----------

// ゲーム情報の編集画面。タイトル・プラットフォームの局所変更、
// IGDB再検索による情報の差し替え、カバー画像の変更をここに集約する。
// 保存で反映、キャンセルで破棄。ただしカバー候補の適用だけは
// 既存のCoverPickerSheetが即時反映する（候補を選んだ時点で確定）。
function EditGameSheet({
  ctx,
  game,
  onClose,
}: {
  ctx: Ctx
  game: Game
  onClose: () => void
}) {
  const [title, setTitle] = useState(game.title)
  const [platform, setPlatform] = useState(game.platform)
  const [customPlatform, setCustomPlatform] = useState("")
  const [term, setTerm] = useState("")
  const [searching, setSearching] = useState(false)
  const [results, setResults] = useState<IgdbCandidate[]>([])
  const [selected, setSelected] = useState<IgdbCandidate | null>(null)
  const [message, setMessage] = useState(
    hasCredentials()
      ? ""
      : "IGDB検索には設定画面でClient IDとClient Secretの入力が必要です。"
  )
  const [showCoverPicker, setShowCoverPicker] = useState(false)
  const [excludeFromClearRate, setExcludeFromClearRate] = useState(
    game.excludeFromClearRate === true
  )
  const [saving, setSaving] = useState(false)
  // 編集開始時点のカバー。編集中にカバー候補を適用した場合は
  // coverUrlが変わるので、保存時のIGDB差し替えで上書きしない。
  const initialCoverUrl = useRef(game.coverUrl)

  const platformOptions = Array.from(
    new Set([
      game.platform,
      ...(selected ? selected.platforms : []),
      ...PLATFORM_PRESETS,
    ])
  )
  const chosenPlatform =
    platform === "その他" && customPlatform.trim()
      ? customPlatform.trim()
      : platform

  async function runSearch() {
    if (!term.trim() || searching) return
    haptic("light")
    setSearching(true)
    setMessage("")
    try {
      const found = await searchGames(term)
      setResults(found)
      if (!found.length) {
        haptic("warning")
        setMessage("見つかりませんでした。")
      }
    } catch (e) {
      haptic("error")
      setMessage(String(e instanceof Error ? e.message : e))
    } finally {
      setSearching(false)
    }
  }

  async function save() {
    if (saving || !title.trim()) return
    const nextTitle = title.trim()
    const duplicate = ctx.data.games.some(
      (g) =>
        g.id !== game.id &&
        g.platform === chosenPlatform &&
        ((selected && g.igdbId === selected.igdbId) ||
          g.title.toLowerCase() === nextTitle.toLowerCase())
    )
    if (duplicate) {
      haptic("warning")
      const ok = await Dialog.confirm({
        title: "すでに登録されています",
        message: `「${nextTitle}」(${chosenPlatform}) は登録済みです。それでも変更しますか？`,
        cancelLabel: "キャンセル",
        confirmLabel: "変更する",
      }).catch(() => false)
      if (!ok) return
    }
    setSaving(true)
    try {
      let next: Game = {
        ...game,
        title: nextTitle,
        platform: chosenPlatform,
        excludeFromClearRate: excludeFromClearRate ? true : undefined,
      }
      if (selected) {
        next = {
          ...next,
          igdbId: selected.igdbId,
          originalTitle: selected.originalTitle,
          genres: selected.genres,
          companies: selected.companies,
          timeToBeat: selected.timeToBeat,
          releaseYear: selected.releaseYear,
          // 差し替えたゲームでHLTBを取り直せるよう未チェックに戻す。
          hltbChecked: undefined,
        }
        // 別ゲームへ差し替えた場合だけカバーも差し替える。
        // 同じゲームの再選択や、編集中に候補適用済みの場合は
        // 現在のカバーを維持する。
        if (
          selected.igdbId !== game.igdbId &&
          game.coverUrl === initialCoverUrl.current
        ) {
          next.coverUrl = selected.coverUrl
          next.coverFile = await downloadCover(selected.coverUrl, game.id)
          // カバーが変わったので抽出済み代表色は無効化（再抽出される）
          next.coverColor = undefined
          next.coverColorKey = undefined
          coverColorCache.clear()
        }
      }
      ctx.update({
        ...ctx.data,
        games: ctx.data.games.map((g) => (g.id === game.id ? next : g)),
      })
      if (selected) ctx.refreshHltb()
      haptic("success")
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return (
    <NavigationStack preferredColorScheme={appearancePref()}>
      <Form
        navigationTitle="ゲーム情報を編集"
        navigationBarTitleDisplayMode="inline"
        presentationDetents={[0.5, 1.0]}
        presentationDragIndicator="visible"
        toolbar={{
          cancellationAction: (
            <Button title="キャンセル" action={tapHaptic(onClose)} />
          ),
          confirmationAction: (
            <Button
              title={saving ? "保存中…" : "保存"}
              disabled={saving || !title.trim()}
              action={() => void save()}
            />
          ),
        }}
        sheet={{
          isPresented: showCoverPicker,
          onChanged: (presented: boolean) => {
            sheetHaptic(presented)
            if (!presented) setShowCoverPicker(false)
          },
          content: (
            <CoverPickerSheet
              key={selected ? selected.igdbId : game.id}
              ctx={ctx}
              game={
                selected ? { ...game, igdbId: selected.igdbId } : game
              }
              onClose={() => setShowCoverPicker(false)}
            />
          ),
        }}
      >
        <Section header={<Text>タイトル情報</Text>}>
          <TextField
            title="タイトル"
            value={title}
            onChanged={setTitle}
            prompt="ゲーム名"
          />
          <Picker
            value={platform}
            onChanged={(v: any) => {
              haptic("selection")
              setPlatform(String(v))
            }}
            label={<Text>機種</Text>}
          >
            {platformOptions.map((p) => (
              <Text key={p} tag={p}>
                {p}
              </Text>
            ))}
          </Picker>
          {platform === "その他" ? (
            <TextField
              title="機種名"
              value={customPlatform}
              onChanged={setCustomPlatform}
              prompt="例: Nintendo 3DS"
            />
          ) : null}
        </Section>

        <Section
          header={<Text>IGDBから再検索</Text>}
          footer={
            <Text>
              候補を選んで保存すると、タイトル・カバー・ジャンル・メーカー・推定クリア時間がそのゲームの情報に差し替わります。プレイ記録と投稿はそのまま残ります。
            </Text>
          }
        >
          <HStack spacing={8}>
            <TextField
              title=""
              value={term}
              onChanged={setTerm}
              prompt="ゲーム名"
              submitLabel="search"
              onSubmit={() => void runSearch()}
            />
            <Button
              title={searching ? "検索中…" : "検索"}
              disabled={searching || !term.trim()}
              action={() => {
                haptic("light")
                void runSearch()
              }}
            />
          </HStack>
          {message ? (
            <Text font={13} foregroundStyle="secondaryLabel">
              {message}
            </Text>
          ) : null}
          {results.map((c) => (
            <Button
              key={c.igdbId}
              action={() => {
                haptic("selection")
                setSelected(c)
                setTitle(c.title)
                if (c.platforms.length && !c.platforms.includes(platform)) {
                  setPlatform(c.platforms[0])
                }
              }}
            >
              <HStack spacing={12}>
                <ZStack>
                  {c.coverUrl ? (
                    <Image
                      imageUrl={c.coverUrl}
                      resizable
                      scaleToFill
                      frame={{ width: 40, height: 53 }}
                      clipShape={{ type: "rect", cornerRadius: 6 }}
                    />
                  ) : (
                    <RoundedRectangle
                      fill="systemGray5"
                      frame={{ width: 40, height: 53 }}
                      cornerRadius={6}
                    />
                  )}
                  <RoundedRectangle
                    key={effectiveScheme}
                    fill="clear"
                    stroke={{
                      shapeStyle: coverOutlineColor(),
                      strokeStyle: { lineWidth: 1 },
                    }}
                    frame={{ width: 40, height: 53 }}
                    cornerRadius={6}
                  />
                </ZStack>
                <VStack alignment="leading" spacing={3}>
                  <Text fontWeight="semibold" lineLimit={2}>
                    {c.title}
                  </Text>
                  <Text font={12} foregroundStyle="secondaryLabel" lineLimit={1}>
                    {[c.releaseYear, c.platforms.slice(0, 3).join(" / ")]
                      .filter(Boolean)
                      .join(" ・ ")}
                  </Text>
                </VStack>
                <Spacer />
                {selected && selected.igdbId === c.igdbId ? (
                  <Image
                    systemName="checkmark.circle.fill"
                    foregroundStyle={ACCENT}
                  />
                ) : null}
              </HStack>
            </Button>
          ))}
        </Section>

        <Section header={<Text>カバー画像</Text>}>
          <HStack spacing={12}>
            <CoverImage
              key={game.coverUrl || "no-cover"}
              game={game}
              width={LIST_COVER.width}
              height={LIST_COVER.height}
              cornerRadius={LIST_COVER.cornerRadius}
            />
            <Button
              title="カバー画像を変更"
              systemImage="photo"
              action={() => {
                haptic("light")
                setShowCoverPicker(true)
              }}
            />
          </HStack>
        </Section>

        <Section
          header={<Text>積みゲー</Text>}
          footer={
            <Text>
              オンにすると積みゲー本数に数えません。クリア記録そのものは消えません。
            </Text>
          }
        >
          <Toggle
            title="クリアの概念がない"
            value={excludeFromClearRate}
            onChanged={(v: boolean) => {
              haptic("selection")
              setExcludeFromClearRate(v)
            }}
          />
        </Section>
      </Form>
    </NavigationStack>
  )
}

// ---------- cover picker (from edit game sheet) ----------

function CoverPickerSheet({
  ctx,
  game,
  onClose,
}: {
  ctx: Ctx
  game: Game
  onClose: () => void
}) {
  const [candidates, setCandidates] = useState<CoverCandidate[] | null>(null)
  const [message, setMessage] = useState("")
  const [canRetry, setCanRetry] = useState(false)
  const [applying, setApplying] = useState<string | null>(null)
  const currentUrl = hiResCoverUrl(game.coverUrl) || game.coverUrl

  const load = () => {
    let alive = true
    setCandidates(null)
    setMessage("")
    setCanRetry(false)
    void (async () => {
      if (!game.igdbId) {
        setMessage(
          "手入力で登録したゲームのため、カバー候補を取得できません。IGDB検索から登録したゲームで使えます。"
        )
        setCandidates([])
        return
      }
      if (!hasCredentials()) {
        setMessage(
          "カバー候補の取得には設定画面でIGDBのClient IDとClient Secretの入力が必要です。"
        )
        setCandidates([])
        return
      }
      try {
        const found = await fetchCoverCandidates(game.igdbId)
        if (!alive) return
        setCandidates(found)
        if (!found.length) {
          haptic("warning")
          setMessage("このゲームのカバー候補が見つかりませんでした。")
        }
      } catch (e) {
        if (!alive) return
        haptic("error")
        setCandidates([])
        setCanRetry(true)
        setMessage(String(e instanceof Error ? e.message : e))
      }
    })()
    return () => {
      alive = false
    }
  }

  useEffect(load, [game.id])

  async function apply(candidate: CoverCandidate) {
    if (applying) return
    if (candidate.url === currentUrl) {
      haptic("light")
      onClose()
      return
    }
    setApplying(candidate.url)
    setMessage("")
    try {
      const file = await downloadCover(candidate.url, game.id)
      if (!file) {
        haptic("error")
        setMessage("画像のダウンロードに失敗しました。もう一度試してください。")
        return
      }
      // Local cover file was overwritten in place; drop cached artwork
      // colors so the detail background is re-extracted from the new cover.
      coverColorCache.clear()
      ctx.update({
        ...ctx.data,
        games: ctx.data.games.map((g) =>
          g.id === game.id
            ? {
                ...g,
                coverUrl: candidate.url,
                coverFile: file,
                // カバーが変わったので抽出済み代表色は無効化
                coverColor: undefined,
                coverColorKey: undefined,
              }
            : g
        ),
      })
      haptic("success")
      onClose()
    } catch (e) {
      haptic("error")
      setMessage("画像のダウンロードに失敗しました。もう一度試してください。")
    } finally {
      // Always release the applying lock, even on timeout/failure, so
      // the grid never stays unresponsive.
      setApplying(null)
    }
  }

  return (
    <NavigationStack preferredColorScheme={appearancePref()}>
      <ScrollView
        navigationTitle="カバー画像を変更"
        navigationBarTitleDisplayMode="inline"
        presentationDetents={[0.5]}
        presentationDragIndicator="visible"
        toolbar={{
          cancellationAction: (
            <Button title="閉じる" action={tapHaptic(onClose)} />
          ),
        }}
      >
        <VStack spacing={12} padding={16} frame={{ maxWidth: "infinity" }}>
          {candidates === null ? (
            <VStack spacing={10} padding={{ top: 40, bottom: 40 }}>
              <ProgressView />
              <Text font={13} foregroundStyle="secondaryLabel">
                候補を取得中…
              </Text>
            </VStack>
          ) : candidates.length ? (
            <LazyVGrid
              spacing={14}
              columns={[
                { size: { type: "flexible" } },
                { size: { type: "flexible" } },
                { size: { type: "flexible" } },
              ]}
            >
              {candidates.map((candidate) => {
                const isCurrent = candidate.url === currentUrl
                const isApplying = applying === candidate.url
                return (
                  // Not a Button: an image label inside a plain Button
                  // gets no hit area in Scripting. contentShape +
                  // onTapGesture is the pattern proven in KaraokeRecorder.
                  <VStack
                    key={candidate.imageId}
                    spacing={6}
                    contentShape={{ type: "rect", cornerRadius: 8 }}
                    onTapGesture={() => {
                      if (!applying) {
                        haptic("light")
                        void apply(candidate)
                      }
                    }}
                  >
                      <ZStack>
                        <Image
                          imageUrl={candidate.thumbUrl}
                          resizable
                          scaleToFill
                          frame={{ width: 104, height: 139 }}
                          clipShape={{ type: "rect", cornerRadius: 8 }}
                          placeholder={
                            <RoundedRectangle
                              fill="systemGray5"
                              frame={{ width: 104, height: 139 }}
                              cornerRadius={8}
                            />
                          }
                        />
                        <RoundedRectangle
                          key={effectiveScheme}
                          fill="clear"
                          stroke={{
                            shapeStyle: coverOutlineColor(),
                            strokeStyle: { lineWidth: 1 },
                          }}
                          frame={{ width: 104, height: 139 }}
                          cornerRadius={8}
                        />
                        {isCurrent ? (
                          <RoundedRectangle
                            fill="clear"
                            stroke={{
                              shapeStyle: ACCENT,
                              strokeStyle: { lineWidth: 3 },
                            }}
                            frame={{ width: 104, height: 139 }}
                            cornerRadius={8}
                          />
                        ) : null}
                        {isApplying ? <ProgressView /> : null}
                      </ZStack>
                      {isCurrent ? (
                        <HStack spacing={3}>
                          <Image
                            systemName="checkmark"
                            font={11}
                            fontWeight="bold"
                            foregroundStyle={ACCENT}
                          />
                          <Text
                            font={12}
                            fontWeight="bold"
                            foregroundStyle={ACCENT}
                          >
                            {candidate.label} 使用中
                          </Text>
                        </HStack>
                      ) : (
                        <Text
                          font={12}
                          foregroundStyle="secondaryLabel"
                        >
                          {candidate.label}
                        </Text>
                      )}
                  </VStack>
                )
              })}
            </LazyVGrid>
          ) : null}
          {message ? (
            <Text font={13} foregroundStyle="secondaryLabel">
              {message}
            </Text>
          ) : null}
          {canRetry ? (
            <Button
              title="再試行"
              systemImage="arrow.clockwise"
              action={tapHaptic(load)}
            />
          ) : null}
        </VStack>
      </ScrollView>
    </NavigationStack>
  )
}

// クリア記録シート（詳細メニューからだけ開く）。「日時を指定する」は
// デフォルトオフで、オフのまま保存すると日時なしでクリア済みとして
// 記録する（onSave(null)）。オンにすると日時を指定でき（デフォルト今、
// 過去日時への後付けも可、未来日時は保存不可）、フィードに表示される。
// 日時なしはフィードに出ず、統計のクリア本数は全期間にだけ数える。
// 既存記録の変更時は、記録の状態に合わせてトグルの初期値を決める。
function ClearRecordSheet({
  game,
  onSave,
  onClose,
}: {
  game: Game
  onSave: (clearedAt: number | null) => void
  onClose: () => void
}) {
  const [date, setDate] = useState(game.clearedAt ?? Date.now())
  // 既存記録に日時がある場合だけオンで開く。新規・日時なしはオフ。
  const [specifyDate, setSpecifyDate] = useState(
    isCleared(game) && !!game.clearedAt
  )
  const valid = !specifyDate || date <= Date.now()
  return (
    <NavigationStack preferredColorScheme={appearancePref()}>
      <Form
        navigationTitle={isCleared(game) ? "クリア記録を変更" : "クリアを記録"}
        navigationBarTitleDisplayMode="inline"
        presentationDetents={[0.5]}
        presentationDragIndicator="visible"
        toolbar={{
          cancellationAction: (
            <Button title="キャンセル" action={tapHaptic(onClose)} />
          ),
          confirmationAction: (
            <Button
              title="保存"
              disabled={!valid}
              action={() => onSave(specifyDate ? date : null)}
            />
          ),
        }}
      >
        <Section
          footer={
            <Text>
              {!specifyDate
                ? "日時なしでクリア済みとして記録します。フィードには表示されません。"
                : valid
                  ? "フィードに「クリア！」として表示されます。"
                  : "未来の日時は指定できません。"}
            </Text>
          }
        >
          <Toggle
            title="日時を指定する"
            value={specifyDate}
            onChanged={(v: boolean) => {
              haptic("selection")
              setSpecifyDate(v)
            }}
          />
          {!specifyDate ? null : (
            <DatePicker
              title="クリア日時"
              value={date}
              onChanged={setDate}
              displayedComponents={["date", "hourAndMinute"]}
            />
          )}
        </Section>
      </Form>
    </NavigationStack>
  )
}

// プレイ時間上書きシート。入力した時間で累計を上書きする基準点を
// 履歴に残す。それ以前のセッションは累計計算から
// 無視され、新しいセッションは上書き値に足されていく。削除で
// 取り消し可能。計測中は累計が動き続けるため上書き不可。
function AdjustPlayTimeSheet({
  currentSec,
  isActive,
  onSave,
  onClose,
}: {
  currentSec: number
  isActive: boolean
  onSave: (targetSec: number) => void
  onClose: () => void
}) {
  const currentMinutes = Math.max(0, Math.round(currentSec / 60))
  const [hours, setHours] = useState(String(Math.floor(currentMinutes / 60)))
  const [minutes, setMinutes] = useState(String(currentMinutes % 60))
  const parsedHours = hours.trim() === "" ? 0 : Number(hours)
  const parsedMinutes = minutes.trim() === "" ? 0 : Number(minutes)
  const valid =
    !isActive &&
    Number.isFinite(parsedHours) &&
    Number.isFinite(parsedMinutes) &&
    parsedHours >= 0 &&
    parsedMinutes >= 0 &&
    (hours.trim() !== "" || minutes.trim() !== "")
  const targetSec = valid
    ? Math.round((parsedHours * 60 + parsedMinutes) * 60)
    : 0
  return (
    <NavigationStack preferredColorScheme={appearancePref()}>
      <Form
        navigationTitle="プレイ時間を上書き"
        navigationBarTitleDisplayMode="inline"
        presentationDetents={[0.5]}
        presentationDragIndicator="visible"
        toolbar={{
          cancellationAction: (
            <Button title="キャンセル" action={tapHaptic(onClose)} />
          ),
          confirmationAction: (
            <Button
              title="保存"
              disabled={!valid}
              action={() => onSave(targetSec)}
            />
          ),
        }}
      >
        <Section
          footer={
            <Text>
              {isActive
                ? "計測中は上書きできません。プレイを終了してから上書きしてください。"
                : "入力した時間で累計を上書きします。それ以前のセッションは累計に数えられなくなり、新しいセッションは上書きした時間に足されていきます。履歴には「=○時間○分」の形で残り、削除すれば取り消せます。フィードには表示されません。"}
            </Text>
          }
        >
          <LabeledContent title="現在の累計">
            <Text>{fmtDuration(currentSec)}</Text>
          </LabeledContent>
          <TextField
            title="上書きする累計（時間）"
            value={hours}
            onChanged={setHours}
            prompt="例: 25"
            keyboardType="numberPad"
          />
          <TextField
            title="上書きする累計（分）"
            value={minutes}
            onChanged={setMinutes}
            prompt="例: 30"
            keyboardType="numberPad"
          />
          {valid ? (
            <LabeledContent title="上書き後の累計">
              <Text fontWeight="semibold">
                {`=${fmtDuration(targetSec)}`}
              </Text>
            </LabeledContent>
          ) : null}
        </Section>
      </Form>
    </NavigationStack>
  )
}

// 休眠イベントの日時編集（セッション履歴の右スワイプ／長押しから）。
// 日時を変えると休眠状態と積みゲー推移がその日付で再計算される。
// 未来日時は保存不可（クリア記録シートと同じ扱い）。
function DormantEditSheet({
  event,
  onSave,
  onClose,
}: {
  event: DormantEvent
  onSave: (at: number) => void
  onClose: () => void
}) {
  const [date, setDate] = useState(event.at)
  const valid = date <= Date.now()
  return (
    <NavigationStack preferredColorScheme={appearancePref()}>
      <Form
        navigationTitle={event.dormant ? "休眠開始を編集" : "休眠解除を編集"}
        navigationBarTitleDisplayMode="inline"
        presentationDetents={[0.5]}
        presentationDragIndicator="visible"
        toolbar={{
          cancellationAction: (
            <Button title="キャンセル" action={tapHaptic(onClose)} />
          ),
          confirmationAction: (
            <Button
              title="保存"
              disabled={!valid}
              action={() => onSave(date)}
            />
          ),
        }}
      >
        <Section
          footer={
            <Text>
              {valid
                ? "この日時に切り替えたものとして、休眠状態と積みゲー本数の推移が再計算されます。"
                : "未来の日時は指定できません。"}
            </Text>
          }
        >
          <DatePicker
            title="日時"
            value={date}
            onChanged={setDate}
            displayedComponents={["date", "hourAndMinute"]}
          />
        </Section>
      </Form>
    </NavigationStack>
  )
}

function SessionEditSheet({
  session,
  onSave,
  onClose,
}: {
  session: Session | null
  onSave: (startedAt: number, durationSec: number) => void
  onClose: () => void
}) {
  const [date, setDate] = useState(
    session ? session.startedAt : Date.now()
  )
  const [minutes, setMinutes] = useState(
    session ? String(Math.max(1, Math.round(session.durationSec / 60))) : "60"
  )
  const parsed = Number(minutes)
  const valid = Number.isFinite(parsed) && parsed > 0
  return (
    <NavigationStack preferredColorScheme={appearancePref()}>
      <Form
        navigationTitle={session ? "記録を編集" : "手入力で記録"}
        navigationBarTitleDisplayMode="inline"
        presentationDetents={[0.5]}
        presentationDragIndicator="visible"
        toolbar={{
          cancellationAction: (
            <Button title="キャンセル" action={tapHaptic(onClose)} />
          ),
          confirmationAction: (
            <Button
              title="保存"
              disabled={!valid}
              action={() => onSave(date, Math.round(parsed * 60))}
            />
          ),
        }}
      >
        <Section>
          <DatePicker
            title="日時"
            value={date}
            onChanged={setDate}
            displayedComponents={["date", "hourAndMinute"]}
          />
          <TextField
            title="プレイ時間（分）"
            value={minutes}
            onChanged={setMinutes}
            prompt="例: 90"
            keyboardType="numberPad"
          />
          <HStack spacing={8}>
            {[15, 30, 60, 120, 180].map((m) => (
              <Button
                key={m}
                title={`${m}分`}
                action={() => {
                  haptic("selection")
                  setMinutes(String(m))
                }}
              />
            ))}
          </HStack>
        </Section>
      </Form>
    </NavigationStack>
  )
}

// ---------- add game (IGDB search + manual) ----------

function AddGameSheet({ ctx, onClose }: { ctx: Ctx; onClose: () => void }) {
  const [term, setTerm] = useState("")
  const [searching, setSearching] = useState(false)
  const [results, setResults] = useState<IgdbCandidate[]>([])
  const [message, setMessage] = useState(
    hasCredentials()
      ? ""
      : "IGDB検索には設定画面でClient IDとClient Secretの入力が必要です。手入力でも登録できます。"
  )
  const [selected, setSelected] = useState<IgdbCandidate | null>(null)
  const [manualTitle, setManualTitle] = useState("")
  const [platform, setPlatform] = useState(PLATFORM_PRESETS[0])
  const [customPlatform, setCustomPlatform] = useState("")
  const [saving, setSaving] = useState(false)

  const platformOptions = selected && selected.platforms.length
    ? Array.from(new Set([...selected.platforms, ...PLATFORM_PRESETS]))
    : PLATFORM_PRESETS
  const chosenPlatform =
    platform === "その他" && customPlatform.trim()
      ? customPlatform.trim()
      : platform

  async function runSearch() {
    if (!term.trim() || searching) return
    haptic("light")
    setSearching(true)
    setMessage("")
    try {
      const found = await searchGames(term)
      setResults(found)
      if (!found.length) {
        haptic("warning")
        setMessage("見つかりませんでした。手入力で登録できます。")
      }
    } catch (e) {
      haptic("error")
      setMessage(String(e instanceof Error ? e.message : e))
    } finally {
      setSearching(false)
    }
  }

  async function register() {
    if (saving) return
    const title = selected ? selected.title : manualTitle.trim()
    if (!title) return
    const duplicate = ctx.data.games.some(
      (g) =>
        g.platform === chosenPlatform &&
        ((selected && g.igdbId === selected.igdbId) ||
          g.title.toLowerCase() === title.toLowerCase())
    )
    if (duplicate) {
      haptic("warning")
      const ok = await Dialog.confirm({
        title: "すでに登録されています",
        message: `「${title}」(${chosenPlatform}) は登録済みです。それでも追加しますか？`,
        cancelLabel: "キャンセル",
        confirmLabel: "追加する",
      }).catch(() => false)
      if (!ok) return
    }
    setSaving(true)
    try {
      const game: Game = {
        id: uid(),
        title,
        originalTitle: selected ? selected.originalTitle : undefined,
        platform: chosenPlatform,
        igdbId: selected ? selected.igdbId : undefined,
        genres: selected ? selected.genres : undefined,
        companies: selected ? selected.companies : undefined,
        timeToBeat: selected ? selected.timeToBeat : undefined,
        releaseYear: selected ? selected.releaseYear : undefined,
        coverUrl: selected ? selected.coverUrl : undefined,
        createdAt: Date.now(),
      }
      game.coverFile = await downloadCover(game.coverUrl, game.id)
      ctx.update({ ...ctx.data, games: [game, ...ctx.data.games] })
      // 推定クリア時間をHowLongToBeat値へ差し替える（裏で取得）。
      ctx.refreshHltb()
      haptic("success")
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return (
    <NavigationStack preferredColorScheme={appearancePref()}>
      <Form
        navigationTitle="ゲームを追加"
        navigationBarTitleDisplayMode="inline"
        toolbar={{
          cancellationAction: (
            <Button title="キャンセル" action={tapHaptic(onClose)} />
          ),
          confirmationAction: (
            <Button
              title={saving ? "保存中…" : "登録"}
              disabled={saving || (!selected && !manualTitle.trim())}
              action={() => void register()}
            />
          ),
        }}
      >
        <Section header={<Text>IGDBで検索</Text>}>
          <HStack spacing={8}>
            <TextField
              title=""
              value={term}
              onChanged={setTerm}
              prompt="ゲーム名"
              submitLabel="search"
              onSubmit={() => void runSearch()}
            />
            <Button
              title={searching ? "検索中…" : "検索"}
              disabled={searching || !term.trim()}
              action={() => {
                haptic("light")
                void runSearch()
              }}
            />
          </HStack>
          {message ? (
            <Text font={13} foregroundStyle="secondaryLabel">
              {message}
            </Text>
          ) : null}
          {results.map((c) => (
            <Button
              key={c.igdbId}
              action={() => {
                haptic("selection")
                setSelected(c)
                if (c.platforms.length) setPlatform(c.platforms[0])
              }}
            >
              <HStack spacing={12}>
                <ZStack>
                  {c.coverUrl ? (
                    <Image
                      imageUrl={c.coverUrl}
                      resizable
                      scaleToFill
                      frame={{ width: 40, height: 53 }}
                      clipShape={{ type: "rect", cornerRadius: 6 }}
                    />
                  ) : (
                    <RoundedRectangle
                      fill="systemGray5"
                      frame={{ width: 40, height: 53 }}
                      cornerRadius={6}
                    />
                  )}
                  <RoundedRectangle
                    key={effectiveScheme}
                    fill="clear"
                    stroke={{
                      shapeStyle: coverOutlineColor(),
                      strokeStyle: { lineWidth: 1 },
                    }}
                    frame={{ width: 40, height: 53 }}
                    cornerRadius={6}
                  />
                </ZStack>
                <VStack alignment="leading" spacing={3}>
                  <Text fontWeight="semibold" lineLimit={2}>
                    {c.title}
                  </Text>
                  <Text font={12} foregroundStyle="secondaryLabel" lineLimit={1}>
                    {[c.releaseYear, c.platforms.slice(0, 3).join(" / ")]
                      .filter(Boolean)
                      .join(" ・ ")}
                  </Text>
                </VStack>
                <Spacer />
                {selected && selected.igdbId === c.igdbId ? (
                  <Image systemName="checkmark.circle.fill" foregroundStyle={ACCENT} />
                ) : null}
              </HStack>
            </Button>
          ))}
        </Section>

        <Section
          header={<Text>手入力で登録</Text>}
          footer={
            <Text>
              検索結果を選んだ場合はそちらが優先されます。同じタイトルでも機種が違えば別ゲームとして登録できます。
            </Text>
          }
        >
          <TextField
            title="タイトル"
            value={manualTitle}
            onChanged={(v: string) => {
              setManualTitle(v)
              if (v.trim()) setSelected(null)
            }}
            prompt="ゲーム名"
          />
        </Section>

        <Section header={<Text>プラットフォーム</Text>}>
          <Picker
            value={platform}
            onChanged={(v: any) => {
              haptic("selection")
              setPlatform(String(v))
            }}
            label={<Text>機種</Text>}
          >
            {platformOptions.map((p) => (
              <Text key={p} tag={p}>
                {p}
              </Text>
            ))}
          </Picker>
          {platform === "その他" ? (
            <TextField
              title="機種名"
              value={customPlatform}
              onChanged={setCustomPlatform}
              prompt="例: Nintendo 3DS"
            />
          ) : null}
        </Section>
      </Form>
    </NavigationStack>
  )
}

// ---------- stats tab ----------

// 統計グラフ用のゲームごとの色（v0.14.6でカバー抽出色に変更）。
// 抽出済み（Game.coverColorに永続化）ならその色を使い、未抽出・
// カバーなし・抽出失敗の間はゲームIDハッシュの割り当て色で表示
// して、抽出が終わり次第カバー色に切り替わる。ランキング行の
// 色ドットも同じ関数を使うので常に対応する。
const GAME_COLORS = [
  "#6C5CE7", // 紫（テーマカラー）
  "#00B8A9", // ティール
  "#FF8A3D", // オレンジ
  "#E84393", // ピンク
  "#0984E3", // 青
  "#00B894", // 緑
  "#D63031", // 赤
  "#E1A100", // アンバー
  "#3B2E7A", // 濃い青紫
  "#00A8CC", // シアン
  "#7CB518", // ライム
  "#B5179E", // マゼンタ
]

function gameColor(game: Game): string {
  const extracted = validCoverColor(game)
  if (extracted) return extracted
  let hash = 0
  const key = `${game.id}:${game.title}`
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0
  }
  return GAME_COLORS[hash % GAME_COLORS.length]
}

// このセッションで抽出を試したカバー（失敗しても統計を開くたびに
// 再試行して重くならないよう、キー単位で一度だけ試す）。
const coverColorAttempted = new Set<string>()

// 積みゲー推移の線形補間（折れ線）。バケットのインデックス
// x=0..n-1 に対する本数を返し、点と点を直線でつなぐ。
// LinePlot/AreaPlotのfnから呼ばれるので本体は軽く保つ。
function linearInterpolator(values: number[]): (x: number) => number {
  const n = values.length
  if (n === 0) return () => 0
  if (n === 1) return () => values[0]
  return (x: number) => {
    if (!Number.isFinite(x)) return 0
    const clamped = Math.min(n - 1, Math.max(0, x))
    const i = Math.min(n - 2, Math.floor(clamped))
    const t = clamped - i
    return Math.max(0, values[i] + (values[i + 1] - values[i]) * t)
  }
}

function StatsTab({ ctx }: { ctx: Ctx }) {
  const [period, setPeriod] = useState<Period>("week")
  // ランキング行タップでグラフをそのゲームだけに絞る（v0.14.0）。
  // 同じゲームを再度タップ、または期間を変えるとリセット。
  const [selectedGameId, setSelectedGameId] = useState<string | null>(null)
  const stats = computeStats(ctx.data, period, Date.now())
  const gameById = new Map(ctx.data.games.map((g) => [g.id, g]))
  const selectedGame = selectedGameId
    ? gameById.get(selectedGameId)
    : undefined
  // カバー代表色の抽出（v0.14.6）: 統計に表示されるゲーム
  // （ランキング＋グラフ内訳）だけを対象に、未抽出分を1本ずつ
  // 順次抽出して永続化する。全ゲーム一括では走らせないので、
  // 登録数が多くても統計を開いた瞬間に重くならない。抽出中は
  // 割り当て色で表示され、数本ごとにまとめて反映される。
  const visibleGameIds: string[] = []
  const seenVisible = new Set<string>()
  const pushVisible = (id: string) => {
    if (!seenVisible.has(id)) {
      seenVisible.add(id)
      visibleGameIds.push(id)
    }
  }
  if (selectedGame) pushVisible(selectedGame.id)
  for (const r of stats.ranking) pushVisible(r.game.id)
  const bucketTotals = new Map<string, number>()
  for (const d of stats.daily) {
    for (const [id, sec] of Object.entries(d.byGame)) {
      bucketTotals.set(id, (bucketTotals.get(id) ?? 0) + sec)
    }
  }
  for (const [id] of Array.from(bucketTotals.entries()).sort(
    (a, b) => b[1] - a[1]
  )) {
    pushVisible(id)
  }
  const missingColorGames = visibleGameIds
    .map((id) => gameById.get(id))
    .filter(
      (g): g is Game =>
        !!g &&
        !!(g.coverFile || g.coverUrl) &&
        !validCoverColor(g) &&
        !coverColorAttempted.has(`${g.id}|${coverColorRef(g)}`)
    )
  const missingColorKey = missingColorGames
    .map((g) => `${g.id}|${coverColorRef(g)}`)
    .join(",")
  const colorExtractRunning = useRef(false)
  const colorExtractRerun = useRef(false)
  const [colorExtractTick, setColorExtractTick] = useState(0)
  useEffect(() => {
    if (!missingColorKey) return
    if (colorExtractRunning.current) {
      // 実行中に新しい対象が増えたら、終わってからもう一周する
      colorExtractRerun.current = true
      return
    }
    const targets = missingColorGames
    colorExtractRunning.current = true
    void (async () => {
      const patches = new Map<
        string,
        { coverColor: string; coverColorKey: string }
      >()
      const flush = () => {
        if (!patches.size) return
        const batch = new Map(patches)
        patches.clear()
        ctx.update({
          ...ctx.data,
          games: ctx.data.games.map((g) => {
            const patch = batch.get(g.id)
            // 抽出中にカバーが変わっていたら古い色は捨てる
            return patch && coverColorRef(g) === patch.coverColorKey
              ? { ...g, ...patch }
              : g
          }),
        })
      }
      try {
        for (const game of targets) {
          const ref = coverColorRef(game)
          coverColorAttempted.add(`${game.id}|${ref}`)
          const color = await extractCoverColor(game)
          if (color) {
            patches.set(game.id, { coverColor: color, coverColorKey: ref })
            if (patches.size >= 6) flush()
          }
          // UIスレッドを塞がないよう1本ごとに譲る
          await new Promise((resolve) => setTimeout(resolve, 0))
        }
        flush()
      } finally {
        colorExtractRunning.current = false
        if (colorExtractRerun.current) {
          colorExtractRerun.current = false
          setColorExtractTick((t) => t + 1)
        }
      }
    })()
    // missingColorGamesはmissingColorKeyから一意に決まる
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missingColorKey, colorExtractTick])
  // グラフはゲームごとに色分けしたスタックバー（v0.14.2）。
  // v0.15.11で積みゲーグラフと同じ数値ドメイン方式の自前
  // プロットに変更: バケットのインデックスを中心に、数値範囲
  // マーク（RectAreaChart、xStart/xEnd/yStart/yEnd）でバーの
  // 位置と幅を決める。カテゴリ軸の半バケット余白がなくなり、
  // 左右の端の揃い方が積みゲーグラフと統一される。
  // segment色はforegroundStyleで直接指定するので、ランキングの
  // 色ドット（カバー抽出色）と確実に同じ色になる。
  // 選択中はそのゲーム単色のバーになるが、縦軸スケールは
  // 全ゲーム合計の最大値で固定し、切り替えで変わらない
  // （v0.15.11）。角丸は付けない（スタックの繋ぎ目が丸く
  // なってしまうため、v0.14.5）。
  const hours = (sec: number) => Math.round((sec / 3600) * 10000) / 10000
  const barHalfWidth = 0.31
  const chartMarks: {
    xStart: number
    xEnd: number
    yStart: number
    yEnd: number
    foregroundStyle: string
  }[] = []
  stats.daily.forEach((d, i) => {
    if (selectedGame) {
      const sec = d.byGame[selectedGame.id] || 0
      if (sec > 0) {
        chartMarks.push({
          xStart: i - barHalfWidth,
          xEnd: i + barHalfWidth,
          yStart: 0,
          yEnd: hours(sec),
          foregroundStyle: gameColor(selectedGame),
        })
      }
      return
    }
    // 積み順がバケットごとに変わらないようゲームID順で安定させる
    const entries = Object.entries(d.byGame)
      .filter(([, sec]) => sec > 0)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    let stackedSec = 0
    for (const [gameId, sec] of entries) {
      const game = gameById.get(gameId)
      chartMarks.push({
        xStart: i - barHalfWidth,
        xEnd: i + barHalfWidth,
        yStart: hours(stackedSec),
        yEnd: hours(stackedSec + sec),
        foregroundStyle: game ? gameColor(game) : ACCENT,
      })
      stackedSec += sec
    }
  })
  const chartHasData = stats.daily.some((d) =>
    selectedGame ? (d.byGame[selectedGame.id] || 0) > 0 : d.sec > 0
  )
  // 選択中ゲームに期間内の記録がなくても、テキストではなく
  // 軸・ラベル・固定スケールを維持した空グラフを出す（v0.15.12）。
  // marksが空だと軸自体が描かれない可能性があるため、
  // 高さ0の透明markを1つ入れて軸だけ残す。
  if (selectedGame && !chartMarks.length) {
    chartMarks.push({
      xStart: -barHalfWidth,
      xEnd: barHalfWidth,
      yStart: 0,
      yEnd: 0,
      foregroundStyle: "clear",
    })
  }
  const chartLastIndex = Math.max(1, stats.daily.length - 1)
  // 縦軸の上限は全ゲーム合計の最大値をきりのいい数に切り上げる。
  // ゲーム別表示に切り替えても同じ上限を使うのでスケールが
  // 変わらない。
  const chartMaxHours = Math.max(
    0,
    ...stats.daily.map((d) => hours(d.sec))
  )
  const chartYMax = (() => {
    if (chartMaxHours <= 0) return 1
    const magnitude = Math.pow(10, Math.floor(Math.log10(chartMaxHours)))
    const normalized = chartMaxHours / magnitude
    const nice =
      [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((v) => normalized <= v) ??
      10
    return nice * magnitude
  })()
  // X軸ラベル間引き（積みゲーグラフと同じ基準）。
  const chartLabelStep =
    stats.daily.length <= 7 ? 1 : stats.daily.length <= 12 ? 2 : 6
  const chartLabels = stats.daily
    .map((d, i) => ({ label: d.label, index: i }))
    .filter(
      ({ index }) =>
        index % chartLabelStep === 0 ||
        index === stats.daily.length - 1
    )
  // 積みゲー推移。v0.15.5の日付軸（label: Date＋Dateドメイン＋
  // 軸ラベルformat）は統計タブでクラッシュし、v0.15.7のカテゴリ軸
  // では左右に半バケット余白が残って線が端に届かなかった。
  // v0.15.9では数値軸にする: バケットのインデックス0..n-1を
  // Xドメインに固定し、公式ドキュメントにある数値ドメインの
  // LinePlot/AreaPlot（iOS 18+）で描く。Dateは使わない。
  // 折れ線（線形補間）＋グラデーション塗り（v0.15.10）。
  // X軸ラベルは数値→日付文字列の対応付けが
  // 軸設定ではできないため、軸を隠して自前のラベル行を下に置く。
  const backlogValues = stats.backlogTrend.map((d) => d.count)
  const backlogFn = linearInterpolator(backlogValues)
  const backlogLastIndex = Math.max(1, backlogValues.length - 1)
  // ラベル間引き: 週7点は全部、年12点は2つおき、月30点は
  // 6つおき＋最終点。最初と最後は必ず表示する。
  const backlogLabelStep =
    backlogValues.length <= 7 ? 1 : backlogValues.length <= 12 ? 2 : 6
  const backlogLabels = stats.backlogTrend
    .map((d, i) => ({ label: d.label, index: i }))
    .filter(
      ({ index }) =>
        index % backlogLabelStep === 0 ||
        index === backlogValues.length - 1
    )

  const periodBar = (
    <VStack
      padding={{ horizontal: 12, vertical: 8 }}
      frame={{ maxWidth: "infinity" }}
      glassEffect={{
        glass: UIGlass.regular().interactive(),
        shape: { type: "rect", cornerRadius: 999 },
      }}
    >
      <Picker
        value={period}
        onChanged={(v: any) => {
          haptic("selection")
          setPeriod(v as Period)
          setSelectedGameId(null)
        }}
        pickerStyle="segmented"
        label={<Text>期間</Text>}
      >
        <Text tag="week">週</Text>
        <Text tag="month">月</Text>
        <Text tag="year">年</Text>
        <Text tag="all">全期間</Text>
      </Picker>
    </VStack>
  )

  return (
    <NavigationStack preferredColorScheme={appearancePref()}>
      <List
        listStyle="plain"
        navigationTitle="統計"
        navigationBarTitleDisplayMode="inline"
        safeAreaInset={{
          // 期間選択バーを上部に浮かせて常時表示する（v0.14.0）。
          // safeAreaInsetのtopに置くので、スクロールしても張り付き、
          // ナビバーやミニプレイヤー（bottom側）とは干渉しない。
          top: {
            alignment: "center",
            spacing: 4,
            content: (
              <VStack
                padding={{ horizontal: 16, top: 4, bottom: 8 }}
                frame={{ maxWidth: "infinity" }}
              >
                {periodBar}
              </VStack>
            ),
          },
          ...(miniPlayerInset(!!ctx.data.active) ?? {}),
        }}
      >
        <Section>
          <VStack
            spacing={4}
            frame={{ maxWidth: "infinity" }}
            listRowSeparator="hidden"
          >
            <Text font={36} fontWeight="bold">
              {fmtDuration(stats.totalSec)}
            </Text>
            <Text font={13} foregroundStyle="secondaryLabel">
              合計プレイ時間
            </Text>
          </VStack>
          <HStack
            spacing={14}
            frame={{ maxWidth: "infinity" }}
            listRowSeparator="hidden"
          >
            <VStack spacing={2}>
              <Text fontWeight="semibold">{stats.playDays}日</Text>
              <Text font={12} foregroundStyle="secondaryLabel">
                プレイ日数
              </Text>
            </VStack>
            <VStack spacing={2}>
              <Text fontWeight="semibold">{stats.sessionCount}回</Text>
              <Text font={12} foregroundStyle="secondaryLabel">
                セッション
              </Text>
            </VStack>
            <VStack spacing={2}>
              <Text fontWeight="semibold">
                {fmtDuration(stats.avgSessionSec)}
              </Text>
              <Text font={12} foregroundStyle="secondaryLabel">
                平均
              </Text>
            </VStack>
            <VStack spacing={2}>
              <Text fontWeight="semibold">
                {fmtDuration(stats.longestSessionSec)}
              </Text>
              <Text font={12} foregroundStyle="secondaryLabel">
                最長
              </Text>
            </VStack>
            <VStack spacing={2}>
              <HStack spacing={4}>
                <MedalImage height={18} />
                <Text fontWeight="semibold">{stats.clearedCount}本</Text>
              </HStack>
              <Text font={12} foregroundStyle="secondaryLabel">
                クリア
              </Text>
            </VStack>
          </HStack>
        </Section>

        <Section
          header={
            <Text>
              {period === "week"
                ? "直近7日"
                : period === "month"
                  ? "直近30日"
                  : period === "year"
                    ? "直近1年"
                    : "月別"}
            </Text>
          }
        >
          {chartHasData || selectedGame ? (
            <VStack spacing={4} listRowSeparator="hidden">
              <Chart
                frame={{ height: 180 }}
                chartLegend="hidden"
                chartXAxis="hidden"
                chartXScale={{
                  domain: {
                    from: -barHalfWidth,
                    to: chartLastIndex + barHalfWidth,
                  },
                  type: "linear",
                }}
                chartYScale={{
                  domain: { from: 0, to: chartYMax },
                  type: "linear",
                }}
              >
                <RectAreaChart marks={chartMarks} />
              </Chart>
              {/* X軸ラベル行（積みゲーグラフと同じ自前配置）。
                  右側はY軸ラベルの幅ぶん空けてプロット端に寄せる。 */}
              <HStack
                spacing={0}
                frame={{ maxWidth: "infinity" }}
                padding={{ trailing: 28 }}
              >
                {chartLabels.map(({ label, index }, i) => (
                  <Group key={index}>
                    {i > 0 ? <Spacer /> : null}
                    <Text font={11} foregroundStyle="secondaryLabel">
                      {label}
                    </Text>
                  </Group>
                ))}
              </HStack>
            </VStack>
          ) : (
            <Text foregroundStyle="secondaryLabel">
              この期間の記録はまだありません。
            </Text>
          )}
        </Section>

        <Section header={<Text>ゲーム別ランキング</Text>}>
          {stats.ranking.length ? (
            stats.ranking.slice(0, 10).map((r, i) => {
              const selected = selectedGameId === r.game.id
              return (
                <HStack
                  key={r.game.id}
                  spacing={12}
                  frame={{ maxWidth: "infinity", alignment: "leading" }}
                  listRowBackground={
                    <Rectangle
                      fill={
                        selected ? "rgba(108,92,231,0.16)" : "clear"
                      }
                    />
                  }
                  contentShape={{ type: "rect", cornerRadius: 0 }}
                  onTapGesture={() => {
                    haptic("selection")
                    setSelectedGameId(selected ? null : r.game.id)
                  }}
                >
                  <Text
                    fontWeight="bold"
                    foregroundStyle={i < 3 ? ACCENT : "secondaryLabel"}
                    frame={{ width: 24 }}
                  >
                    {i + 1}
                  </Text>
                  <CoverImage game={r.game} width={36} height={48} />
                  <VStack alignment="leading" spacing={3}>
                    <HStack spacing={6}>
                      <RoundedRectangle
                        fill={gameColor(r.game)}
                        frame={{ width: 10, height: 10 }}
                        cornerRadius={5}
                      />
                      <Text fontWeight="semibold" lineLimit={1}>
                        {r.game.title}
                      </Text>
                    </HStack>
                    <Text font={12} foregroundStyle="secondaryLabel">
                      {r.game.platform}
                    </Text>
                  </VStack>
                  <Spacer />
                  {selected ? (
                    <Image
                      systemName="chart.bar.fill"
                      font={15}
                      foregroundStyle={ACCENT}
                    />
                  ) : null}
                  <Text fontWeight="semibold">{fmtDuration(r.sec)}</Text>
                </HStack>
              )
            })
          ) : (
            <Text foregroundStyle="secondaryLabel">記録がありません。</Text>
          )}
        </Section>

        <Section header={<Text>機種別</Text>}>
          {stats.platforms.length ? (
            stats.platforms.map((p) => (
              <VStack key={p.platform} alignment="leading" spacing={5}>
                <HStack>
                  <Text fontWeight="semibold">{p.platform}</Text>
                  <Spacer />
                  <Text foregroundStyle="secondaryLabel">
                    {fmtDuration(p.sec)}（{Math.round(p.ratio * 100)}%）
                  </Text>
                </HStack>
                <RoundedRectangle
                  fill={platformTheme(p.platform).tint}
                  frame={{
                    width: Math.max(4, p.ratio * 260),
                    height: 8,
                  }}
                  cornerRadius={4}
                />
              </VStack>
            ))
          ) : (
            <Text foregroundStyle="secondaryLabel">記録がありません。</Text>
          )}
        </Section>

        <Section>
          {/* 積みゲー本数と推移（v0.15.0、クリア率ゲージと
              クリア率推移はv0.15.5でオミット）。未クリア・
              休眠してない・対象外でないゲームの数。登録で増え、
              クリアと休眠開始で減り、休眠解除で戻る。推移は
              半透明グラデーションで塗りつぶした折れ線
              （AreaPlot＋LinePlotの
              重ね描き）で期間切替に追従し、月・年は未来分も
              含めて全体を表示する（未来は現在値のまま横ばい）。
              本数は期間に追従しない現在値。 */}
          {ctx.data.games.length > 0 ? (
            <VStack
              alignment="leading"
              spacing={8}
              frame={{ maxWidth: "infinity", alignment: "leading" }}
              padding={{ top: 8, bottom: 4 }}
              listRowSeparator="hidden"
            >
              <HStack spacing={8}>
                <Image
                  systemName="books.vertical.fill"
                  font={17}
                  foregroundStyle={ACCENT}
                />
                <Text fontWeight="semibold">積みゲー本数</Text>
                <Spacer />
                <Text font={28} fontWeight="bold">
                  {stats.backlogCount}本
                </Text>
              </HStack>
              <Chart
                frame={{ height: 140 }}
                chartLegend="hidden"
                chartXAxis="hidden"
                chartXScale={{
                  domain: { from: 0, to: backlogLastIndex },
                  type: "linear",
                }}
                chartYScale={{
                  domain: {
                    from: 0,
                    to: Math.max(1, ...backlogValues),
                  },
                  type: "linear",
                }}
              >
                <AreaPlot
                  x="index"
                  yStart="zero"
                  yEnd="count"
                  domain={[0, backlogLastIndex]}
                  fn={(x: number) => ({
                    yStart: 0,
                    yEnd: backlogFn(x),
                  })}
                  foregroundStyle={["rgba(108,92,231,0.35)", "rgba(108,92,231,0.04)"]}
                />
                <LinePlot
                  x="index"
                  y="count"
                  domain={[0, backlogLastIndex]}
                  fn={backlogFn}
                  foregroundStyle={ACCENT}
                  lineStyle={{ lineWidth: 2.5 }}
                />
              </Chart>
              {/* X軸ラベル行（インデックス→日付ラベル）。
                  右側はY軸ラベルの幅ぶん空けてプロット端に寄せる。 */}
              <HStack
                spacing={0}
                frame={{ maxWidth: "infinity" }}
                padding={{ trailing: 28 }}
              >
                {backlogLabels.map(({ label, index }, i) => (
                  <Group key={index}>
                    {i > 0 ? <Spacer /> : null}
                    <Text font={11} foregroundStyle="secondaryLabel">
                      {label}
                    </Text>
                  </Group>
                ))}
              </HStack>
            </VStack>
          ) : null}
        </Section>
      </List>
    </NavigationStack>
  )
}

// ---------- settings tab ----------

// 設定タブ（v0.17.0で階層化）。
// ルートは「表示（テーマ）」とアイコン付き入口行だけに絞り、
// IGDB連携・バックアップ・PlayLogについて・診断はサブ画面へpushする。
// よく触るテーマと終了ボタンはルートに残し、診断は一番奥に置く。

// iOS標準の設定アプリ風アイコンタイル（色付き角丸＋白アイコン）。
function SettingsIconTile({ icon, color }: { icon: string; color: string }) {
  return (
    <ZStack frame={{ width: 28, height: 28 }}>
      <RoundedRectangle fill={color} frame={{ width: 28, height: 28 }} cornerRadius={7} />
      <Image systemName={icon} font={15} foregroundStyle="white" />
    </ZStack>
  )
}

// ルートの入口行。右側に現在値（任意）とシェブロンを出す。
function SettingsNavRow({
  icon,
  color,
  title,
  value,
  onTap,
}: {
  icon: string
  color: string
  title: string
  value?: string
  onTap: () => void
}) {
  return (
    <HStack
      spacing={12}
      frame={{ maxWidth: "infinity", alignment: "leading" }}
      contentShape={{ type: "rect", cornerRadius: 0 }}
      onTapGesture={tapHaptic(onTap)}
    >
      <SettingsIconTile icon={icon} color={color} />
      <Text foregroundStyle="label">{title}</Text>
      <Spacer />
      {value ? <Text foregroundStyle="secondaryLabel">{value}</Text> : null}
      <Image
        systemName="chevron.right"
        font={13}
        fontWeight="semibold"
        foregroundStyle="tertiaryLabel"
      />
    </HStack>
  )
}

function SettingsTab({ ctx }: { ctx: Ctx }) {
  const path = useObservable<string[]>([])
  // サブ画面から戻ったときにIGDB連携の「設定済み/未設定」表示を
  // 更新するため、pathの変化で再描画させる。
  const [, setPathTick] = useState(0)
  useEffect(() => {
    const cb = () => setPathTick((t) => t + 1)
    path.subscribe(cb)
    return () => path.unsubscribe(cb)
  }, [])
  const push = (page: string) => path.setValue([...path.value, page])
  const credentials = getCredentials()
  const igdbConfigured = !!(credentials.clientId && credentials.clientSecret)

  const subPage = (page: string) => {
    switch (page) {
      case "igdb":
        return <SettingsIgdbPage ctx={ctx} />
      case "backup":
        return <SettingsBackupPage ctx={ctx} />
      case "about":
        return <SettingsAboutPage ctx={ctx} />
      case "diag":
        return <SettingsDiagPage ctx={ctx} />
      default:
        return <Text> </Text>
    }
  }

  return (
    <NavigationStack path={path} preferredColorScheme={appearancePref()}>
      <List
        listStyle="plain"
        navigationTitle="設定"
        navigationBarTitleDisplayMode="inline"
        safeAreaInset={miniPlayerInset(!!ctx.data.active)}
        navigationDestination={
          <NavigationDestination>
            {(page: string) => subPage(page)}
          </NavigationDestination>
        }
      >
        <Section>
          {/* テーマはコンボボックス（メニュー形式Picker）。
              行の右側に現在値とシェブロンが出て、タップで選ぶ。 */}
          <Picker
            value={ctx.data.settings?.appearance ?? "system"}
            onChanged={(v: any) => {
              ctx.updateSettings({ appearance: v })
            }}
            pickerStyle="menu"
            label={
              <HStack spacing={12}>
                <SettingsIconTile icon="circle.lefthalf.filled" color="#2F3542" />
                <Text foregroundStyle="label">テーマ</Text>
              </HStack>
            }
          >
            <Text tag="system">システム</Text>
            <Text tag="light">ライト</Text>
            <Text tag="dark">ダーク</Text>
          </Picker>
          <SettingsNavRow
            icon="key.fill"
            color="#6C5CE7"
            title="IGDB連携"
            value={igdbConfigured ? "設定済み" : "未設定"}
            onTap={() => push("igdb")}
          />
          <SettingsNavRow
            icon="externaldrive.fill"
            color="#00B894"
            title="バックアップと復元"
            onTap={() => push("backup")}
          />
          <SettingsNavRow
            icon="info.circle.fill"
            color="#0984E3"
            title="PlayLogについて"
            value="0.22.7"
            onTap={() => push("about")}
          />
          <SettingsNavRow
            icon="stethoscope"
            color="#FF8A3D"
            title="診断"
            onTap={() => push("diag")}
          />
        </Section>

        <Section>
          <Button
            title="アプリを終了"
            systemImage="power"
            role="destructive"
            action={() => {
              haptic("light")
              void (async () => {
                try {
                  const ok = await Dialog.confirm({
                    title: "アプリを終了しますか？",
                    message: ctx.data.active
                      ? "計測中のタイマーはそのまま継続し、次回起動時に続きから表示されます。"
                      : "記録は保存済みです。",
                    cancelLabel: "キャンセル",
                    confirmLabel: "終了する",
                  })
                  if (ok) {
                    releaseInstance()
                    Script.exit()
                  }
                } catch (e) {
                  // ダイアログを出せない場合は何もしない。
                }
              })()
            }}
          />
        </Section>
      </List>
    </NavigationStack>
  )
}

function SettingsIgdbPage({ ctx }: { ctx: Ctx }) {
  const initial = getCredentials()
  const [clientId, setClientId] = useState(initial.clientId)
  const [clientSecret, setClientSecret] = useState(initial.clientSecret)
  const [status, setStatus] = useState("")

  return (
    <List
      listStyle="plain"
      navigationTitle="IGDB連携"
      navigationBarTitleDisplayMode="inline"
      safeAreaInset={miniPlayerInset(!!ctx.data.active)}
    >
      <Section
        header={<Text>認証情報</Text>}
        footer={
          <Text>
            Twitch Developer Consoleで登録したアプリのClient IDとClient
            Secretを入力してください。どちらもこのiPhoneのKeychainにだけ保存され、バックアップには含まれません。
          </Text>
        }
      >
        <TextField
          title="Client ID"
          value={clientId}
          onChanged={setClientId}
          prompt="Client ID"
        />
        <SecureField
          title="Client Secret"
          value={clientSecret}
          onChanged={setClientSecret}
          prompt="Client Secret"
        />
        <Button
          title="認証情報を保存"
          disabled={!clientId.trim() || !clientSecret.trim()}
          action={() => {
            saveCredentials(clientId, clientSecret)
            haptic("success")
            setStatus("認証情報を保存しました。ゲーム追加から検索できます。")
          }}
        />
        <Button
          title="認証情報を削除"
          role="destructive"
          action={() => {
            clearCredentials()
            haptic("warning")
            setClientId("")
            setClientSecret("")
            setStatus("認証情報を削除しました。")
          }}
        />
        {status ? (
          <Text font={13} foregroundStyle="secondaryLabel">
            {status}
          </Text>
        ) : null}
      </Section>
    </List>
  )
}

function SettingsBackupPage({ ctx }: { ctx: Ctx }) {
  const [status, setStatus] = useState("")
  const [busy, setBusy] = useState(false)

  async function exportBackup() {
    if (busy) return
    setBusy(true)
    try {
      const text = JSON.stringify(makeBackup(ctx.data), null, 2)
      const stamp = new Date()
      const name = `playlog-backup-${stamp.getFullYear()}${String(
        stamp.getMonth() + 1
      ).padStart(2, "0")}${String(stamp.getDate()).padStart(2, "0")}.json`
      const result: string[] = await DocumentPicker.exportFiles({
        files: [{ data: Data.fromString(text), name }],
      })
      if (result && result.length) haptic("success")
      setStatus(
        result && result.length
          ? "バックアップを書き出しました。"
          : "書き出しをキャンセルしました。"
      )
    } catch (e) {
      haptic("error")
      setStatus(`書き出しに失敗しました: ${String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  async function shareBackup() {
    if (busy) return
    setBusy(true)
    try {
      const text = JSON.stringify(makeBackup(ctx.data), null, 2)
      await ShareSheet.present([text])
      haptic("success")
    } catch (e) {
      haptic("error")
      setStatus(`共有に失敗しました: ${String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  async function copyBackup() {
    try {
      await Pasteboard.setString(
        JSON.stringify(makeBackup(ctx.data), null, 2)
      )
      haptic("success")
      setStatus("バックアップJSONをコピーしました。")
    } catch (e) {
      haptic("error")
      setStatus(`コピーに失敗しました: ${String(e)}`)
    }
  }

  async function importBackup() {
    if (busy) return
    setBusy(true)
    try {
      const paths: string[] = await DocumentPicker.pickFiles({
        types: ["public.json", "public.plain-text"],
        allowsMultipleSelection: false,
      })
      if (!paths || !paths.length) return
      const text = await FileManager.readAsString(paths[0])
      const restored = parseBackup(text)
      const ok = await Dialog.confirm({
        title: "復元しますか？",
        message: `ゲーム${restored.games.length}本、セッション${restored.sessions.length}件、投稿${restored.posts.length}件で現在のデータを置き換えます。計測中のタイマーは終了します。`,
        cancelLabel: "キャンセル",
        confirmLabel: "復元する",
      })
      if (!ok) return
      for (const g of restored.games) {
        // Backups from before v0.1.4 hold low-res cover URLs; upgrade
        // them here so the restored data is hi-res right away. On
        // download failure keep the old URL (retried at next launch).
        const hiRes = hiResCoverUrl(g.coverUrl)
        if (hiRes) {
          const file = await downloadCover(hiRes, g.id)
          if (file) {
            g.coverUrl = hiRes
            g.coverFile = file
            continue
          }
        }
        const path = coverPath(g)
        let exists = false
        if (path) {
          try {
            exists = await FileManager.exists(path)
          } catch (e) {}
        }
        if (!exists) {
          g.coverFile = await downloadCover(g.coverUrl, g.id)
        }
      }
      ctx.update(restored)
      haptic("success")
      setStatus("バックアップを復元しました。")
    } catch (e) {
      haptic("error")
      setStatus(
        `復元に失敗しました: ${e instanceof Error ? e.message : String(e)}`
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <List
      listStyle="plain"
      navigationTitle="バックアップと復元"
      navigationBarTitleDisplayMode="inline"
      safeAreaInset={miniPlayerInset(!!ctx.data.active)}
    >
      <Section
        header={<Text>書き出し</Text>}
        footer={
          <Text>
            ゲーム・セッション・投稿をJSONで書き出します。認証情報と計測中のタイマーは含まれません。データはこのiPhone内の
            Documents/PlayLog に保存されています。
          </Text>
        }
      >
        <Button
          title="ファイルに書き出す"
          systemImage="square.and.arrow.up"
          disabled={busy}
          action={() => {
            haptic("light")
            void exportBackup()
          }}
        />
        <Button
          title="共有シートで送る"
          systemImage="square.and.arrow.up.on.square"
          disabled={busy}
          action={() => {
            haptic("light")
            void shareBackup()
          }}
        />
        <Button
          title="JSONをコピー"
          systemImage="doc.on.doc"
          action={() => {
            haptic("light")
            void copyBackup()
          }}
        />
      </Section>

      <Section header={<Text>復元</Text>}>
        <Button
          title="バックアップから復元"
          systemImage="square.and.arrow.down"
          disabled={busy}
          action={() => {
            haptic("light")
            void importBackup()
          }}
        />
        {status ? (
          <Text font={13} foregroundStyle="secondaryLabel">
            {status}
          </Text>
        ) : null}
      </Section>
    </List>
  )
}

function SettingsAboutPage({ ctx }: { ctx: Ctx }) {
  return (
    <List
      listStyle="plain"
      navigationTitle="PlayLogについて"
      navigationBarTitleDisplayMode="inline"
      safeAreaInset={miniPlayerInset(!!ctx.data.active)}
    >
      <Section>
        <LabeledContent title="バージョン">
          <Text>0.22.7</Text>
        </LabeledContent>
        <LabeledContent title="登録ゲーム">
          <Text>{ctx.data.games.length}本</Text>
        </LabeledContent>
        <LabeledContent title="セッション">
          <Text>{ctx.data.sessions.length}件</Text>
        </LabeledContent>
        <LabeledContent title="投稿">
          <Text>{ctx.data.posts.length}件</Text>
        </LabeledContent>
      </Section>
    </List>
  )
}

function SettingsDiagPage({ ctx }: { ctx: Ctx }) {
  const [, setResumeDiagTick] = useState(0)
  useEffect(() => {
    const listener = () => setResumeDiagTick((tick) => tick + 1)
    resumeDiagnosticListeners.add(listener)
    return () => {
      resumeDiagnosticListeners.delete(listener)
    }
  }, [])
  const [coverDiag, setCoverDiag] = useState(getLiveActivityCoverDiag())
  const [intentDiag, setIntentDiag] = useState(() => {
    try {
      return (
        Storage.get(INTENT_DIAG_KEY, { shared: true }) ||
        "未実行（Live Activityのボタンを押すと記録）"
      )
    } catch (e) {
      return "取得不可"
    }
  })

  async function testLiveActivityCover() {
    const game =
      ctx.data.games.find((g) => g.id === ctx.data.active?.gameId) ??
      ctx.data.games.find((g) => g.coverFile)
    if (!game) {
      haptic("warning")
      setCoverDiag("テスト対象なし（カバー付きゲームが未登録）")
      return
    }
    await prepareLiveActivityCover(game)
    haptic("success")
    setCoverDiag(getLiveActivityCoverDiag())
    try {
      setIntentDiag(
        Storage.get(INTENT_DIAG_KEY, { shared: true }) ||
          "未実行（Live Activityのボタンを押すと記録）"
      )
    } catch (e) {
      // Keep the previous diagnostic.
    }
  }

  const scriptApi = Script as any
  const resumeDiag = latestResumeDiagnostic

  return (
    <List
      listStyle="plain"
      navigationTitle="診断"
      navigationBarTitleDisplayMode="inline"
      safeAreaInset={miniPlayerInset(!!ctx.data.active)}
    >
      <Section
        header={<Text>起動・最小化</Text>}
        footer={
          <Text>
            scripting://run/...で既存インスタンスに戻った場合は、直近のresumeイベントがここに記録されます。新規インスタンスが作られた場合は、この画面のイベント件数は増えません。
          </Text>
        }
      >
        <LabeledContent title="最小化対応">
          <Text>
            {scriptDiagnosticValue(() => scriptApi.supportsMinimization())}
          </Text>
        </LabeledContent>
        <LabeledContent title="最小化中">
          <Text>{scriptDiagnosticValue(() => scriptApi.isMinimized())}</Text>
        </LabeledContent>
        <LabeledContent title="Script.name">
          <Text>{scriptDiagnosticValue(() => scriptApi.name)}</Text>
        </LabeledContent>
        <LabeledContent title="Script.env">
          <Text>{scriptDiagnosticValue(() => scriptApi.env)}</Text>
        </LabeledContent>
        <LabeledContent title="onResume登録">
          <Text>
            {resumeListenerRegistered
              ? "登録済み"
              : `未登録${resumeListenerError ? `（${resumeListenerError}）` : ""}`}
          </Text>
        </LabeledContent>
        <LabeledContent title="resume件数">
          <Text>{resumeDiagnosticCount}件</Text>
        </LabeledContent>
        <LabeledContent title="onMinimize登録">
          <Text>
            {minimizeListenerRegistered
              ? "登録済み"
              : `未登録${minimizeListenerError ? `（${minimizeListenerError}）` : ""}`}
          </Text>
        </LabeledContent>
        <LabeledContent title="最小化件数">
          <Text>{readMinimizeDiagnostic().count}件</Text>
        </LabeledContent>
        <Text font={13}>
          直近の最小化:{" "}
          {readMinimizeDiagnostic().lastAt
            ? diagnosticDateTime(readMinimizeDiagnostic().lastAt)
            : "未記録"}
        </Text>
        {resumeDiag ? (
          <Group>
            <Text font={13}>
              直近の受信: {diagnosticDateTime(resumeDiag.receivedAt)}
            </Text>
            <Text font={13}>
              resumeFromMinimized:{" "}
              {diagnosticValue(resumeDiag.resumeFromMinimized)}
            </Text>
            <Text font={13}>
              widgetParameter: {diagnosticValue(resumeDiag.widgetParameter)}
            </Text>
            <Text font={13}>
              controlWidgetParameter:{" "}
              {diagnosticValue(resumeDiag.controlWidgetParameter)}
            </Text>
            <Text font={13}>
              queryParameters: {diagnosticValue(resumeDiag.queryParameters)}
            </Text>
            <Text font={13}>
              notificationInfo: {resumeDiag.hasNotificationInfo ? "あり" : "なし"}
            </Text>
            <Text font={13}>
              invocation.source: {diagnosticValue(resumeDiag.invocationSource)}
            </Text>
            <Text font={13}>
              invocation.caller.name:{" "}
              {diagnosticValue(resumeDiag.invocationCallerName)}
            </Text>
            <Text font={13}>
              invocation.caller.env:{" "}
              {diagnosticValue(resumeDiag.invocationCallerEnv)}
            </Text>
          </Group>
        ) : (
          <Text font={13} foregroundStyle="secondaryLabel">
            直近のresumeイベント: 未受信
          </Text>
        )}
        <Button
          title="表示を更新"
          systemImage="arrow.clockwise"
          action={() => {
            haptic("light")
            setResumeDiagTick((tick) => tick + 1)
            try {
              setIntentDiag(
                Storage.get(INTENT_DIAG_KEY, { shared: true }) ||
                  "未実行（Live Activityのボタンを押すと記録）"
              )
            } catch (e) {
              // Keep the previous diagnostic.
            }
          }}
        />
      </Section>

      <Section
        header={<Text>Live Activity</Text>}
        footer={
          <Text>
            Live Activityにカバー画像を出す準備の結果です。プレイ開始時か、下のテストで更新されます。
          </Text>
        }
      >
        <Text font={13}>Live Activityカバー: {coverDiag}</Text>
        <Text font={13}>一時停止ボタン: {intentDiag}</Text>
        <Text font={13} fontWeight="semibold">
          本体ブレッドクラム（直近）
        </Text>
        {readBreadcrumbs().length ? (
          readBreadcrumbs()
            .slice()
            .reverse()
            .map((b, i) => (
              <Text key={i} font={13}>
                {diagnosticDateTime(b.at)} {b.event}
              </Text>
            ))
        ) : (
          <Text font={13} foregroundStyle="secondaryLabel">
            未記録
          </Text>
        )}
        <Button
          title="カバー準備をテスト"
          systemImage="photo"
          action={() => {
            haptic("light")
            void testLiveActivityCover()
          }}
        />
      </Section>
    </List>
  )
}

// ---------- 同時起動防止（v0.20.1） ----------
// Scriptingに通常起動（スクリプト一覧等）向けの単一起動設定は無く、
// 公式の singleMode / run_single は Script.run やURL起動経由のときだけ
// 効く。そのため共有ストレージに「実行中マーカー＋ハートビート」を置き、
// 2個目は起動時に検知して案内を出して終了する。
// マーカーは3秒ごとに更新し、10秒以上古ければ死んだインスタンスの
// 残骸とみなして起動を許可する（クラッシュ後も最大10秒待てば開ける）。
const INSTANCE_KEY = "playlog-running-instance"
const INSTANCE_ID = uid()
const INSTANCE_HEARTBEAT_MS = 3000
const INSTANCE_FRESH_MS = 10000
let instanceHeartbeat: any = null

function readInstanceMarker(): { id: string; ts: number } | null {
  try {
    const raw = Storage.get(INSTANCE_KEY, { shared: true })
    if (!raw) return null
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw
    if (!parsed || typeof parsed.id !== "string") return null
    if (typeof parsed.ts !== "number" || !isFinite(parsed.ts)) return null
    return parsed
  } catch (e) {
    return null
  }
}

function writeInstanceMarker() {
  try {
    Storage.set(
      INSTANCE_KEY,
      JSON.stringify({ id: INSTANCE_ID, ts: Date.now() }),
      { shared: true }
    )
  } catch (e) {
    // 書けなくてもアプリ自体は動かす（防止が効かないだけ）。
  }
}

function releaseInstance() {
  if (instanceHeartbeat) {
    clearInterval(instanceHeartbeat)
    instanceHeartbeat = null
  }
  try {
    const marker = readInstanceMarker()
    // 自分のマーカーのときだけ消す（引き継いだ側を消さない）。
    if (marker && marker.id === INSTANCE_ID) {
      Storage.set(INSTANCE_KEY, "", { shared: true })
    }
  } catch (e) {
    // 消せなくても鮮度判定で10秒後に無効になる。
  }
}

async function claimInstance(): Promise<boolean> {
  const marker = readInstanceMarker()
  if (
    marker &&
    marker.id !== INSTANCE_ID &&
    Date.now() - marker.ts < INSTANCE_FRESH_MS
  ) {
    return false
  }
  writeInstanceMarker()
  // 同時起動の競合対策: 少し待って自分のマーカーが残っているか確認。
  await new Promise((resolve) => setTimeout(resolve, 250))
  const after = readInstanceMarker()
  return !!after && after.id === INSTANCE_ID
}

function startInstanceHeartbeat() {
  writeInstanceMarker()
  instanceHeartbeat = setInterval(() => {
    const marker = readInstanceMarker()
    if (marker && marker.id !== INSTANCE_ID) {
      // 別のインスタンスが引き継いだ（こちらが止まっている間に
      // 起動された等）。マーカーを取り合わず、更新を止める。
      clearInterval(instanceHeartbeat)
      instanceHeartbeat = null
      return
    }
    writeInstanceMarker()
  }, INSTANCE_HEARTBEAT_MS)
}

function AlreadyRunningView() {
  return (
    <VStack spacing={16} padding={{ horizontal: 32, vertical: 32 }} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
      <Spacer />
      <Image systemName="rectangle.on.rectangle.slash" font={44} />
      <Text font={20} fontWeight="bold">
        すでに起動しています
      </Text>
      <Text font={15} foregroundStyle="secondary">
        PlayLogは別の画面で起動中です。記録の競合を防ぐため、こちらは終了してください。起動中の画面が見当たらない場合は、10秒ほど待ってから開き直してください。
      </Text>
      <Button
        title="閉じる"
        action={() => {
          haptic("light")
          Script.exit()
        }}
      />
      <Spacer />
    </VStack>
  )
}

async function run() {
  const claimed = await claimInstance()
  if (!claimed) {
    haptic("warning")
    await Navigation.present({
      element: <AlreadyRunningView />,
      modalPresentationStyle: "fullScreen",
    })
    Script.exit()
    return
  }
  startInstanceHeartbeat()
  // フルスクリーン表示（v0.16.0）。デフォルトのpageSheetだと
  // 上部にシートの余白が残るため、アプリらしく全画面で出す。
  // 閉じるジェスチャーは付けず、終了は設定画面のボタンから行う。
  await Navigation.present({
    element: <App />,
    modalPresentationStyle: "fullScreen",
  })
  releaseInstance()
  Script.exit()
}

run()
