// Shared build-time globals injected by scripts/v2-build.cjs and scripts/shelf-source.cjs
declare const ANI_RELEASE_DATE: string;
declare const ANI_ICON: string;
declare const ANI_ICON_BODY: string;
declare const communityImages: { sponsor: string; feedback: string };
declare const renderShelf: (...args: any[]) => any;
declare const detailActions: (...args: any[]) => any;
declare const loadShelfCover: (...args: any[]) => any;
declare const renderSections: (...args: any[]) => any;
declare const settingsControls: (...args: any[]) => any;
declare const sideAction: (...args: any[]) => any;
declare const openExternal: (...args: any[]) => any;
declare const detailSubscription: (...args: any[]) => any;
declare const detailSourceBar: (...args: any[]) => any;
declare const displayShow: (...args: any[]) => any;
declare const seasonUrl: (...args: any[]) => any;
declare const validateSetting: (...args: any[]) => any;
declare const searchPage: (...args: any[]) => any;
declare const renderShelfCards: (...args: any[]) => any;
declare const installPolling: (...args: any[]) => any;
declare const saveSnapshot: (...args: any[]) => any;
declare const playerLabel: (...args: any[]) => any;
declare const playLocal: (...args: any[]) => any;
declare const rankFeeds: (...args: any[]) => any;
declare const groupRow: (...args: any[]) => any;
declare const indexFeed: (...args: any[]) => any;
declare const scanTasks: (...args: any[]) => any;
declare const taskVideos: (...args: any[]) => any;
declare const identifyDownload: (...args: any[]) => any;
declare const verifiedTaskFiles: (...args: any[]) => any;
declare const torrentTaskHashes: (...args: any[]) => any;
declare const subscriptionEpisodeId: (...args: any[]) => any;
declare const readyEpisodes: (...args: any[]) => any;
interface Crypto {
  createHash: (...args: any[]) => any;
  randomBytes: (...args: any[]) => any;
  randomUUID: () => `${string}-${string}-${string}-${string}-${string}`;
}
