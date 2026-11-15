import { SourceEntityType, type SourceEntityRef } from "@/sources/musicSource";

const MAX_DEEP_LINK_LENGTH = 8_192;
const MAX_REF_LENGTH = 4_096;

export type AppCommand =
  | { kind: "playSong"; ref: SourceEntityRef }
  | { kind: "openPlaylist"; ref: SourceEntityRef }
  | { kind: "openShare"; shareId: string }
  | { kind: "joinRoom"; roomId: string; token?: string };

export type DeepLinkParseResult =
  | { ok: true; command: AppCommand }
  | { ok: false; reason: string };

export function createDeepLink(command: AppCommand) {
  switch (command.kind) {
    case "playSong":
      return createRefDeepLink("play", command.ref);
    case "openPlaylist":
      return createRefDeepLink("playlist", command.ref);
    case "openShare": {
      const url = new URL("yumuzk://v1/share");
      url.searchParams.set("id", command.shareId);
      return url.toString();
    }
    case "joinRoom": {
      const url = new URL("yumuzk://v1/join");
      url.searchParams.set("id", command.roomId);
      if (command.token) url.searchParams.set("token", command.token);
      return url.toString();
    }
  }
}

export function parseDeepLink(rawUrl: string): DeepLinkParseResult {
  if (!rawUrl || rawUrl.length > MAX_DEEP_LINK_LENGTH) {
    return { ok: false, reason: "链接为空或过长" };
  }

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "链接格式无效" };
  }

  if (url.protocol !== "yumuzk:") return { ok: false, reason: "协议不是 yumuzk" };
  if (url.hostname !== "v1") return { ok: false, reason: `不支持的协议版本: ${url.hostname || "未知"}` };

  const action = url.pathname.replace(/^\/+|\/+$/g, "");
  if (action === "play" || action === "playlist") {
    const refResult = parseRef(url.searchParams.get("ref"));
    if (!refResult.ok) return refResult;
    const expectedType = action === "play" ? SourceEntityType.Song : SourceEntityType.Playlist;
    if (refResult.ref.type !== expectedType) {
      return { ok: false, reason: action === "play" ? "目标不是歌曲" : "目标不是歌单" };
    }
    return {
      ok: true,
      command: action === "play"
        ? { kind: "playSong", ref: refResult.ref }
        : { kind: "openPlaylist", ref: refResult.ref },
    };
  }

  if (action === "share") {
    const shareId = url.searchParams.get("id")?.trim();
    if (!shareId || shareId.length > 128) return { ok: false, reason: "分享 ID 无效" };
    return { ok: true, command: { kind: "openShare", shareId } };
  }

  if (action === "join") {
    const roomId = url.searchParams.get("id")?.trim();
    const token = url.searchParams.get("token")?.trim() || undefined;
    if (!roomId || roomId.length > 128) return { ok: false, reason: "房间 ID 无效" };
    if (token && token.length > 512) return { ok: false, reason: "房间令牌过长" };
    return { ok: true, command: { kind: "joinRoom", roomId, token } };
  }

  return { ok: false, reason: `未知命令: ${action || "空"}` };
}

export function encodeSourceEntityRef(ref: SourceEntityRef) {
  const bytes = new TextEncoder().encode(JSON.stringify(ref));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function createRefDeepLink(action: "play" | "playlist", ref: SourceEntityRef) {
  const url = new URL(`yumuzk://v1/${action}`);
  url.searchParams.set("ref", encodeSourceEntityRef(ref));
  return url.toString();
}

function parseRef(value: string | null): { ok: true; ref: SourceEntityRef } | { ok: false; reason: string } {
  if (!value || value.length > MAX_REF_LENGTH) return { ok: false, reason: "引用为空或过长" };

  try {
    const base64 = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0));
    const input = JSON.parse(new TextDecoder().decode(bytes));
    if (!isSourceEntityRef(input)) return { ok: false, reason: "引用字段无效" };
    JSON.stringify(input.extra);
    return { ok: true, ref: input };
  } catch {
    return { ok: false, reason: "引用无法解码" };
  }
}

function isSourceEntityRef(input: unknown): input is SourceEntityRef {
  if (!input || typeof input !== "object") return false;
  const ref = input as Record<string, unknown>;
  return typeof ref.sourceType === "string"
    && ref.sourceType.length > 0
    && ref.sourceType.length <= 128
    && typeof ref.symbol === "string"
    && ref.symbol.length > 0
    && ref.symbol.length <= 2_048
    && typeof ref.type === "number"
    && [
      SourceEntityType.Song,
      SourceEntityType.Playlist,
      SourceEntityType.Album,
      SourceEntityType.Artist,
      SourceEntityType.Lyric,
    ].includes(ref.type as SourceEntityType);
}
