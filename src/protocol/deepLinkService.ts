import { PlayerCommandOrigin, playerController } from "@/player/controller";
import { parseDeepLink, type AppCommand } from "@/protocol/deepLink";
import { sourceRegistry } from "@/sources/registry";
import type { RuntimePlaylist } from "@/sources/playlist";
import { showMessage } from "@/utils/message";
import { navigateToPlaylistDetail } from "@/utils/v2/playlist";

let stopListening: (() => void) | null = null;
let commandQueue = Promise.resolve();

export function startDeepLinkService() {
  stopListening?.();
  stopListening = window.ymkAPI.onDeepLink(rawUrl => {
    commandQueue = commandQueue.then(() => handleDeepLink(rawUrl));
  });
  window.ymkAPI.markDeepLinkReady();
}

export function stopDeepLinkService() {
  stopListening?.();
  stopListening = null;
}

async function handleDeepLink(rawUrl: string) {
  const result = parseDeepLink(rawUrl);
  if (!result.ok) {
    showMessage(`无法打开链接：${result.reason}`);
    return;
  }

  try {
    await executeCommand(result.command);
  } catch (error) {
    showMessage(`执行链接失败：${error instanceof Error ? error.message : String(error)}`);
  }
}

async function executeCommand(command: AppCommand) {
  switch (command.kind) {
    case "playSong":
      await playerController.playRef(command.ref, { origin: PlayerCommandOrigin.DeepLink });
      return;
    case "openPlaylist":
      await openPlaylist(command.ref);
      return;
    case "openShare":
      showMessage(`分享功能尚未实现：${command.shareId}`);
      return;
    case "joinRoom":
      showMessage(`一起听功能尚未实现：${command.roomId}`);
  }
}

async function openPlaylist(ref: Extract<AppCommand, { kind: "openPlaylist" }>["ref"]) {
  const source = sourceRegistry.sources.get(ref.sourceType);
  if (!source) throw new Error(`未安装来源：${ref.sourceType}`);

  let title = "外部歌单";
  let pic = "";
  const infoAbility = source.getAvailability("getPlaylistInfo");
  if (infoAbility.available) {
    try {
      const info = await infoAbility.invoke(ref);
      title = info.title ?? title;
      pic = info.pic ?? pic;
    } catch (error) {
      console.warn("[DeepLink] getPlaylistInfo failed, using fallback", error);
    }
  }

  const playlist: RuntimePlaylist = {
    document: {
      SchemaVersion: 2,
      title,
      pic,
      entries: [{ kind: "playlistRef", ref }],
    },
    metadata: {
      origin: ref,
      status: { loading: false },
    },
  };
  await navigateToPlaylistDetail(playlist);
}
