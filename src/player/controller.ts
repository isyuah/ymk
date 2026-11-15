import { sourceRegistry } from "@/sources/registry";
import { SourceEntityType, type SongBase, type SourceEntityRef } from "@/sources/musicSource";
import { ToSourceEntityRef } from "@/sources/song";
import { usePlayerStore } from "@/stores/modules/player";
import { Creator } from "@/utils/blankCreator";
import { showMessage } from "@/utils/message";
import { minmax, secondsToMmss, shuffleInPlace } from "@/utils/u";

export enum PlayerCommandOrigin {
  UI = "ui",
  Tray = "tray",
  MediaSession = "media-session",
  DeepLink = "deeplink",
  Room = "room",
  System = "system",
}

export enum UnplayableAction {
  Stay = "stay",
  Skip = "skip",
}

export interface PlayOptions {
  queueIndex?: number;
  origin?: PlayerCommandOrigin;
  onUnplayable?: UnplayableAction;
}

type InternalPlayOptions = PlayOptions & {
  resumeAt?: number;
  recovery?: boolean;
};

class PlayerController {
  private media: HTMLMediaElement | null = null;
  private playGeneration = 0;
  private mediaRecoveryCount = 0;
  private suppressMediaError = false;
  private pendingSeekPosition: number | null = null;
  private _lastCommandOrigin = PlayerCommandOrigin.UI;

  get lastCommandOrigin() {
    return this._lastCommandOrigin;
  }

  attachMedia(element: HTMLMediaElement) {
    if (this.media === element) return;
    if (this.media) this.detachMedia(this.media);

    this.media = element;
    element.volume = minmax(this.store.config.volume, 0, 1);
    element.addEventListener("loadedmetadata", this.handleLoadedMetadata);
    element.addEventListener("timeupdate", this.handleTimeUpdate);
    element.addEventListener("volumechange", this.handleVolumeChange);
    element.addEventListener("play", this.handlePlay);
    element.addEventListener("pause", this.handlePause);
    element.addEventListener("ended", this.handleEnded);
    element.addEventListener("error", this.handleError);

    const currentUrl = this.store.currentSong?.url;
    if (currentUrl && element.src !== currentUrl) element.src = currentUrl;
  }

  detachMedia(element: HTMLMediaElement) {
    if (this.media !== element) return;

    // 使该媒体生命周期内的播放地址和歌词请求全部失效。
    this.playGeneration++;
    this.pendingSeekPosition = null;
    this.mediaRecoveryCount = 0;
    element.removeEventListener("loadedmetadata", this.handleLoadedMetadata);
    element.removeEventListener("timeupdate", this.handleTimeUpdate);
    element.removeEventListener("volumechange", this.handleVolumeChange);
    element.removeEventListener("play", this.handlePlay);
    element.removeEventListener("pause", this.handlePause);
    element.removeEventListener("ended", this.handleEnded);
    element.removeEventListener("error", this.handleError);
    this.suppressMediaError = true;
    element.pause();
    element.removeAttribute("src");
    element.load();
    this.suppressMediaError = false;
    this.media = null;
  }

  async play(song: SongBase, options: PlayOptions = {}) {
    await this.playInternal(song, options, 0);
  }

  async playRef(ref: SourceEntityRef, options: PlayOptions = {}) {
    if (ref.type !== SourceEntityType.Song) {
      showMessage("深链目标不是歌曲");
      return;
    }
    await this.play({
      sourceType: ref.sourceType,
      symbol: ref.symbol,
      extra: ref.extra,
    }, options);
  }

  async resume(origin = PlayerCommandOrigin.UI) {
    this.recordOrigin(origin);
    if (!this.media || !this.store.currentSong) return;
    try {
      await this.media.play();
    } catch (error) {
      console.warn("[PlayerController] resume failed", error);
    }
  }

  pause(origin = PlayerCommandOrigin.UI) {
    this.recordOrigin(origin);
    this.media?.pause();
  }

  async toggle(origin = PlayerCommandOrigin.UI) {
    if (!this.media || !this.store.currentSong) return;
    if (this.media.paused) await this.resume(origin);
    else this.pause(origin);
  }

  seek(seconds: number, origin = PlayerCommandOrigin.UI) {
    this.recordOrigin(origin);
    if (!this.media || !Number.isFinite(seconds)) return;
    this.media.currentTime = minmax(seconds, 0, this.store.config.duration || 0);
  }

  setVolume(volume: number, origin = PlayerCommandOrigin.UI) {
    this.recordOrigin(origin);
    const normalized = minmax(volume, 0, 1);
    this.store.config.volume = normalized;
    if (this.media) this.media.volume = normalized;
  }

  setQueue(songs: SongBase[]) {
    this.store.playlist = songs;
    if (!songs.length) this.store.config.indexInPlaylist = -1;
  }

  shuffleQueue() {
    const currentOrigin = this.store.currentSong?.origin;
    this.store.playlist = shuffleInPlace([...this.store.playlist]);
    this.store.config.indexInPlaylist = currentOrigin
      ? this.resolveQueueIndex(currentOrigin)
      : -1;
  }

  async removeQueueItem(index: number, origin = PlayerCommandOrigin.UI) {
    const playlist = this.store.playlist;
    if (index < 0 || index >= playlist.length) return;

    const currentIndex = this.store.config.indexInPlaylist;
    const nextPlaylist = playlist.filter((_, itemIndex) => itemIndex !== index);
    this.store.playlist = nextPlaylist;

    if (!nextPlaylist.length) {
      this.store.config.indexInPlaylist = -1;
      return;
    }
    if (currentIndex === index) {
      const nextIndex = Math.min(index, nextPlaylist.length - 1);
      await this.play(nextPlaylist[nextIndex], {
        queueIndex: nextIndex,
        origin,
        onUnplayable: UnplayableAction.Stay,
      });
    } else if (index < currentIndex) {
      this.store.config.indexInPlaylist = currentIndex - 1;
    }
  }

  async previous(origin = PlayerCommandOrigin.UI) {
    this.recordOrigin(origin);
    const playlist = this.store.playlist;
    if (!playlist.length) return;

    const index = this.store.config.mode === "rand"
      ? Math.floor(Math.random() * playlist.length)
      : this.previousSequentialIndex();
    await this.play(playlist[index], {
      queueIndex: index,
      origin,
      onUnplayable: UnplayableAction.Skip,
    });
  }

  async next(origin = PlayerCommandOrigin.UI) {
    this.recordOrigin(origin);
    const playlist = this.store.playlist;
    if (!playlist.length) {
      this.seek(0, origin);
      await this.resume(origin);
      return;
    }

    const index = this.store.config.mode === "rand"
      ? Math.floor(Math.random() * playlist.length)
      : this.nextSequentialIndex();
    await this.play(playlist[index], {
      queueIndex: index,
      origin,
      onUnplayable: UnplayableAction.Skip,
    });
  }

  private get store() {
    return usePlayerStore();
  }

  private recordOrigin(origin: PlayerCommandOrigin) {
    this._lastCommandOrigin = origin;
  }

  private async playInternal(song: SongBase, options: InternalPlayOptions, skipped: number) {
    const origin = options.origin ?? PlayerCommandOrigin.UI;
    this.recordOrigin(origin);

    if (!this.media) {
      showMessage("播放器尚未准备好");
      return;
    }

    const generation = ++this.playGeneration;
    const queueIndex = this.resolveQueueIndex(song, options.queueIndex);
    const queueSong = queueIndex >= 0 ? this.store.playlist[queueIndex] : song;

    try {
      const ref = ToSourceEntityRef(queueSong);
      const playableAbility = sourceRegistry.getSourceAbility(queueSong.sourceType, "checkSongPlayable");
      if (playableAbility?.available) {
        const result = await playableAbility.invoke(ref);
        if (generation !== this.playGeneration) return;
        if (!result.playable) {
          await this.handleUnplayable(queueSong, result.reason, options, skipped);
          return;
        }
      }

      const playbackAbility = sourceRegistry.getSourceAbility(queueSong.sourceType, "resolvePlayback");
      if (!playbackAbility?.available) {
        await this.handleUnplayable(queueSong, "来源不支持播放", options, skipped);
        return;
      }

      const resolved = await playbackAbility.invoke(ref);
      if (generation !== this.playGeneration) return;

      const currentSong = Creator.currentSong(queueSong);
      Object.assign(currentSong, {
        url: resolved.url,
        pic: queueSong.pic || resolved.pic,
        singer: queueSong.singer || resolved.singer,
        title: queueSong.title || resolved.title,
      });
      this.store.config.indexInPlaylist = queueIndex;
      this.store.currentSong = currentSong;
      if (!options.recovery) this.mediaRecoveryCount = 0;

      this.media.src = resolved.url;
      this.pendingSeekPosition = typeof options.resumeAt === "number" ? options.resumeAt : null;
      this.media.load();
      await this.resume(origin);
      if (generation !== this.playGeneration) return;
      void this.resolveLyrics(queueSong, generation);
    } catch (error) {
      if (generation !== this.playGeneration) return;
      const reason = error instanceof Error ? error.message : String(error);
      await this.handleUnplayable(queueSong, reason, options, skipped);
    }
  }

  private async resolveLyrics(song: SongBase, generation: number) {
    const lyricRef = song.lyricOverride ?? ToSourceEntityRef(song);
    const lyricAbility = sourceRegistry.getSourceAbility(lyricRef.sourceType, "resolveLyric");
    if (!lyricAbility?.available) return;

    try {
      const lyrics = await lyricAbility.invoke(lyricRef);
      if (generation !== this.playGeneration) return;
      const activeSong = this.store.currentSong;
      if (!activeSong) return;
      activeSong.lyrics = lyrics;
      for (const language of this.store.config.langPreferences) {
        if (language in lyrics) {
          this.store.config.lang = language;
          break;
        }
      }
    } catch (error) {
      if (generation !== this.playGeneration) return;
      console.warn("[PlayerController] resolve lyrics failed", error);
      const reason = error instanceof Error ? error.message : String(error);
      showMessage(`歌词加载失败：${reason}`);
    }
  }

  private async handleUnplayable(song: SongBase, reason: string, options: InternalPlayOptions, skipped: number) {
    showMessage(`歌曲无法播放：${reason}`);
    if ((options.onUnplayable ?? UnplayableAction.Stay) !== UnplayableAction.Skip) return;

    const playlist = this.store.playlist;
    if (!playlist.length || skipped >= playlist.length - 1) {
      showMessage("播放列表中没有可播放的歌曲");
      return;
    }

    const currentIndex = this.resolveQueueIndex(song, options.queueIndex);
    const nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % playlist.length;
    await this.playInternal(playlist[nextIndex], {
      queueIndex: nextIndex,
      origin: options.origin,
      onUnplayable: UnplayableAction.Skip,
    }, skipped + 1);
  }

  private resolveQueueIndex(song: SongBase, queueIndex?: number) {
    if (
      typeof queueIndex === "number" &&
      Number.isInteger(queueIndex) &&
      queueIndex >= 0 &&
      queueIndex < this.store.playlist.length &&
      this.isSameSong(this.store.playlist[queueIndex], song)
    ) {
      return queueIndex;
    }
    return this.store.playlist.indexOf(song);
  }

  private isSameSong(left: SongBase | undefined, right: SongBase | undefined) {
    return !!left && !!right && left.sourceType === right.sourceType && left.symbol === right.symbol;
  }

  private nextSequentialIndex() {
    const current = this.store.config.indexInPlaylist;
    return current < 0 || current >= this.store.playlist.length - 1 ? 0 : current + 1;
  }

  private previousSequentialIndex() {
    const current = this.store.config.indexInPlaylist;
    return current <= 0 || current >= this.store.playlist.length
      ? this.store.playlist.length - 1
      : current - 1;
  }

  private handleLoadedMetadata = () => {
    if (!this.media) return;
    this.store.config.duration = Number.isFinite(this.media.duration) ? this.media.duration : 0;
    this.store.config.durationTime = secondsToMmss(this.store.config.duration);
    if (this.pendingSeekPosition !== null) {
      this.media.currentTime = minmax(this.pendingSeekPosition, 0, this.store.config.duration);
      this.pendingSeekPosition = null;
    }
  };

  private handleTimeUpdate = () => {
    if (!this.media) return;
    const currentTime = this.media.currentTime;
    this.store.config.curTimeNum = currentTime;
    this.store.config.curTime = secondsToMmss(currentTime);
    this.store.config.progress = this.store.config.duration
      ? minmax((currentTime / this.store.config.duration) * 100, 0, 100)
      : 0;
  };

  private handleVolumeChange = () => {
    if (this.media) this.store.config.volume = this.media.volume;
  };

  private handlePlay = () => {
    this.store.config.status = "play";
    window.ymkAPI.playPauseStatusUpdate(true);
  };

  private handlePause = () => {
    this.store.config.status = "pause";
    window.ymkAPI.playPauseStatusUpdate(false);
  };

  private handleEnded = () => {
    if (this.store.config.mode === "loop") {
      this.seek(0, PlayerCommandOrigin.System);
      void this.resume(PlayerCommandOrigin.System);
      return;
    }
    void this.next(PlayerCommandOrigin.System);
  };

  private handleError = () => {
    if (this.suppressMediaError || !this.media || !this.store.currentSong) return;
    if (this.mediaRecoveryCount >= 1) {
      showMessage("媒体加载失败，已停止重试");
      return;
    }

    this.mediaRecoveryCount += 1;
    const position = this.media.currentTime;
    void this.playInternal(this.store.currentSong.origin, {
      queueIndex: this.store.config.indexInPlaylist,
      origin: PlayerCommandOrigin.System,
      onUnplayable: UnplayableAction.Skip,
      resumeAt: position,
      recovery: true,
    }, 0);
  };
}

export const playerController = new PlayerController();
