/*
 * AniLink-Obsidian
 * Copyright (C) 2026 北漠海 (beimohai)
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

/** Data stored by AniLink; these declarations have no runtime side effects. */
declare namespace AniLinkData {
  interface Settings {
    qbUrl: string; qbUser: string; qbPassword: string; qbExe: string; qbProfile?: string;
    bgmToken: string; bgmSyncMinutes: number; bgmSyncStartup: boolean; bgmSyncExit: boolean;
    bgmAutoComplete: boolean; bgmConflictPolicy: string; bgmMirror: boolean;
    bgmMirrorApi?: boolean; bgmMirrorWeb?: boolean; bgmMirrorData?: boolean;
    playerExe: string; playerUrl: string; playerToken: string; rcloneExe?: string;
    downloadRoot: string; libraryRoot: string; multiLibraryEnabled: boolean; extraLibraryRoots: string[];
    cleanupMode: string; cleanupAfterWatch?: boolean; downloadMode: string; idleMinutes: number; wakeMinutes?: number;
    remoteRoot: string; localRoot: string; storageMode: string; storageLabel: string;
    pollSeconds: number; rssRefreshMinutes: number; rssMinutes?: number; autoRefresh: boolean;
    dateFormat: string; browserMode: string; openFirstShow: boolean; cardDensity: string; showOriginalName: boolean;
    logScope: string; logRetention: string; shelfQuarterDefault: string; shelfSort: string;
    shelfColumns: string; lastShelfQuarter?: string; searchStatuses: number[];
    informationPanel: boolean; informationPage: string; toolbarOrder?: string[];
    downloaderOnStartup: boolean; clearCompletedTasks: boolean; deleteTorrentWithFiles: boolean;
    startupNotifications: boolean; playbackNotifications: boolean; progressNotifications: boolean;
    downloadNotifications: boolean; refreshNotifications: boolean; syncNotifications: boolean;
    rssUpgradeUnwatched: boolean; rssDefaultQuality?: string; rssDefaultLanguage?: string; rssDefaultExclude?: string;
    remoteEnabled: boolean; remoteProtocol: string; remoteAddress?: string; remoteUser?: string;
    remotePassword?: string; remoteDirectory?: string;
    networkPlayer: string; networkPlayerUrl?: string; networkPlayerToken?: string;
    networkPlayerSession?: string; networkPlayerRoot?: string;
    calibrateDanmaku: boolean; calibrationStatus?: DependencyStatus;
    biliOfficialFirst: boolean; biliRegional: boolean; biliCutAlignment: boolean;
    biliFilterRules: FilterRule[]; biliFilterRevision?: number; biliUploaders: string; biliUploadersVersion?: number;
    previousQbProxy?: Record<string, string | number | boolean>;
    defaultBackend?: string; aniUrl?: string; aniKey?: string; abUrl?: string; abToken?: string;
    deviceSync?: boolean; demo?: boolean; metadataHours?: number;
  }
  interface DependencyStatus { python: boolean; numpy: boolean; ffmpeg: boolean; pythonCommand?: string }
  interface FilterRule { id?: string; type?: number; filter: string; enabled?: boolean }
  interface ReleaseTags { language: string; quality: string; codec: string; subtitle: string; legacyTitles?: string[] }
  interface Subscription {
    feed: string; keyword: string; group: string; quality: string; language: string; exclude: string;
    start: number; end: number; enabled: boolean; savePath: string; backend?: string;
    numbering?: string; singleTitles?: string[]; singleTargets?: { title: string; id: number }[]; profile?: ReleaseTags; customized?: boolean; revisionPolicy?: string;
    appliedRevisionPolicy?: string; search?: SourceSearch; [key: string]: unknown;
  }
  interface SourceSearch { language?: string | string[]; quality?: string | string[]; codec?: string | string[]; subtitle?: string | string[] }
  interface MediaFile {
    hash: string; index: number; name: string; path: string; progress: number;
    taskTitle?: string; downloadState?: string; completedAt?: number; episodeId?: number | null; localExists?: boolean;
    remotePath?: string; remoteStore?: string; danmakuPath?: string; danmakuOptions?: string; danmakuMatchVersion?: number; localOnly?: boolean; localIdentity?: string; size?: number; [key: string]: unknown;
  }
  interface Episode {
    id: number; sort: number; ep?: number; title: string; type: number; airdate: string;
    watched: boolean; files: MediaFile[]; danmaku?: { cid?: number; offset?: number; path?: string; [key: string]: unknown };
    pendingRevision?: { hash: string; title: string; replacementHashes?: string[] }; [key: string]: unknown;
  }
  interface Show {
    metadataAttempt?: number; metadataAt?: number; cancelCheckAt?: number;
    syncBase?: SyncSnapshot; notifiedDownloads?: string[];
    deferredWatched?: { ids: number[]; hashes: string[] };
    id: number; title: string; name: string; name_cn?: string; cover: string; date: string;
    bangumiAliases?: string[];
    total: number; status: number; rate: number; comment: string; private: boolean;
    episodes: Episode[]; subscription: Subscription; blockedTitles: string[]; fankuUrl: string;
    unmatched?: MediaFile[]; lastSync: number | null; progressAt?: number; localChangedAt?: number;
    localRevision?: number; addedAt?: number; [key: string]: unknown;
  }
  interface SyncSnapshot { title?: string; name?: string; status?: number; rate?: number; comment?: string; private?: boolean; watched?: number[]; [key: string]: unknown }
  interface Job {
    key: string; kind: string; showId: number; episodeId?: number;
    payload: Record<string, string | number | boolean>; attempts?: number; error?: string;
    updated?: number; revision?: number; [key: string]: unknown;
  }
  interface State {
    bgmAccountId?: string; bgmCooldowns?: Record<string, number>; bgmCooldownUntil?: number;
    version: number; settings: Settings; shows: Show[]; queue: Job[];
    events: { at: number; message: string }[]; hiddenShows?: number[];
    syncError?: string; [key: string]: unknown;
  }
  interface BangumiSubject {
    id: number | string; name: string; name_cn?: string; date?: string; eps?: number; total_episodes?: number;
    images?: { medium?: string; common?: string };
    infobox?: Array<{ key: string; value: string | Array<string | { k?: string; v: string }> }> | null;
  }
  interface BangumiEpisode { id: number; sort: number; ep?: number; name?: string; name_cn?: string; type?: number; airdate?: string }
  interface Torrent { hash: string; name: string; save_path: string; completion_on?: number; progress?: number; state?: string; category?: string; tags?: string; rssEpisodeId?: number; rssSingleEpisode?: boolean; infohash_v1?: string; infohash_v2?: string }
  interface TorrentFile { index: number; name: string; progress: number; size?: number }
  interface Article { title: string; [key: string]: unknown }
  interface HttpResponse { status: number; text: string; headers: Record<string, string>; arrayBuffer?: ArrayBuffer }
  type Transport = (request: import('obsidian').RequestUrlParam) => Promise<HttpResponse>;
}
