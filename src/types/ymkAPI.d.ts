import type * as NeteaseAPI from 'NeteaseCloudMusicApi';

// IPC 传输音质字符串，SDK 的 const enum 没有对应的运行时对象。
type NeteasePlaybackParams = Omit<Parameters<typeof NeteaseAPI.song_url_v1>[0], 'level'> & {
  level: `${NeteaseAPI.SoundQualityType}`;
  // eapi 被风控时切到明文 api 通道（interface.music.163.com）兜底。
  crypto?: 'api';
};

declare global {
  interface Window {
    ymkAPI: ymkInterface;
    NeteaseAPI: {
      call: (funcName: string, ...args: any[]) => Promise<unknown>;
    };
    NeteaseAPIProxy: {
      [K in keyof typeof NeteaseAPI]: typeof NeteaseAPI[K] extends (...args: infer P) => any
          ? (...args: K extends 'song_url_v1' ? [NeteasePlaybackParams] : P) => Promise<any>
          : never;
    };
  }
}

export interface ymkInterface {
  onTrayControl_PlayPause: (callback: (event: any, ...args: any) => void) => void;
  onTrayControl_PlaySong: (callback: (event: any, ...args: any) => void) => void;
  playPauseStatusUpdate: (playing: boolean) => void;
  getLocalPlaylists: () => Promise<any>;
  showAskDialog: (options: any) => Promise<any>;
  showChoosePlaylistDialog: (options: any) => Promise<any>;
  deletePlaylistFile: (fn: string) => Promise<any>;
  renamePlaylistFile: (fn: string, newName: string) => Promise<any>;
  appendToPlaylistFile: (fn: string, song: any) => Promise<any>;
  writePlaylistFile: (fn: string, t: Record<string, any>) => Promise<any>;
  readClipboard: () => Promise<any>;
  writeConfig: (t: string) => Promise<any>;
  minimize: () => void;
  exit: (arg?: any) => void;
  getConfig: () => Promise<any>;
  isMinimized: () => Promise<boolean>;
  onRestore: (callback: (value: any) => void) => void;
  onRefreshPlaylists: (callback: () => void) => void;
  onShowMessage: (callback: (m: any) => void) => void;
  offRestore: (callback: (value: any) => void) => void;
  offRefreshPlaylists: (callback: () => void) => void;
  offShowMessage: (callback: (m: any) => void) => void;
  onDeepLink: (callback: (rawUrl: string) => void) => () => void;
  markDeepLinkReady: () => void;
  showImportPlaylistDialog: () => Promise<any>;
  getCursorPos: () => Promise<{left: number; top: number}>;
  getSpecificConfig: (fn: string) => Promise<any>;
  writeSpecificConfig: (fn: string, t: string) => Promise<any>;
  openUrl: (url: string) => Promise<any>;
  createLyricWindow: () => Promise<any>;
  closeLyricWindow: () => Promise<any>;
  toggleLyricWindow: () => Promise<any>;
  sendLyric: (lyric: any) => Promise<any>;
  readSourceStorage: () => Promise<any>;
  saveSourceStorage: (data: any) => void;
  loadPlugins: () => Promise<{ name: string; url: string }[]>;
}
