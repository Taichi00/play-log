// IGDB integration for PlayLog.
//
// Auth: Twitch OAuth client_credentials. The user's Client ID / Client
// Secret are entered in the settings screen and stored only in the
// per-script Keychain. They are never written to code, data files, or
// backups. The access token is cached in memory only.
//
// Search: POST https://api.igdb.com/v4/games with an Apicalypse query.
// Japanese title / cover: a follow-up query to /v4/game_localizations
// (region 5 = Japan). If that query fails or has no match, we fall back
// to the default name/cover, so search keeps working either way.

import { Path } from "scripting"
import { coversDir } from "./core"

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
  const res = await fetch(url, { method: "POST" } as any)
  const text = await res.text()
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
  const res = await fetch(`https://api.igdb.com/v4/${endpoint}`, {
    method: "POST",
    headers: {
      "Client-ID": clientId,
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    },
    body: query,
  } as any)
  const text = await res.text()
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
  releaseYear?: number
}

function coverUrlFromImageId(imageId?: string): string | undefined {
  return imageId
    ? `https://images.igdb.com/igdb/image/upload/t_cover_big/${imageId}.jpg`
    : undefined
}

function escapeApicalypse(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
}

export async function searchGames(term: string): Promise<IgdbCandidate[]> {
  const query =
    "fields name, cover.image_id, platforms.name, platforms.abbreviation, " +
    "first_release_date; " +
    `search "${escapeApicalypse(term.trim())}"; limit 20;`
  const rows = await igdbQuery("games", query)

  const candidates: IgdbCandidate[] = rows.map((r: any) => ({
    igdbId: r.id,
    title: r.name || "(無題)",
    coverUrl: coverUrlFromImageId(r.cover && r.cover.image_id),
    platforms: Array.isArray(r.platforms)
      ? r.platforms.map((p: any) => p.name).filter(Boolean)
      : [],
    releaseYear: r.first_release_date
      ? new Date(r.first_release_date * 1000).getFullYear()
      : undefined,
  }))

  // Prefer Japanese title/cover when IGDB has a Japan localization.
  // Best-effort: any failure keeps the default name/cover.
  if (candidates.length) {
    try {
      const ids = candidates.map((c) => c.igdbId).join(",")
      const locs = await igdbQuery(
        "game_localizations",
        "fields name, region, game, cover.image_id; " +
          `where game = (${ids}) & region = 5; limit 50;`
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
      // fall back to default title/cover
    }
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
    const res = await fetch(url)
    if (!res.ok) return undefined
    const buffer = await res.arrayBuffer()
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
