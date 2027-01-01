// Shared build-time globals injected by scripts/v2-build.cjs and scripts/shelf-source.cjs
declare const ANI_RELEASE_DATE: string;
declare const ANI_ICON: string;
declare const ANI_ICON_BODY: string;
declare const communityImages: { sponsor: string; feedback: string };
declare const renderShelf: typeof import("../src/shelf").renderShelf;
declare const detailActions: typeof import("../src/detail").detailActions;
declare const loadShelfCover: typeof import("../src/covers").loadShelfCover;
declare const renderSections: typeof import("../src/controls").renderSections;
declare const settingsControls: typeof import("../src/controls").settingsControls;
declare const detailSubscription: typeof import("../src/detail").detailSubscription;
declare const displayShow: typeof import("../src/shelf").displayShow;
declare const seasonUrl: typeof import("../src/controls").seasonUrl;
declare const validateSetting: typeof import("../src/controls").validateSetting;
declare const searchPage: typeof import("../src/controls").searchPage;
declare const installPolling: typeof import("../src/polling").installPolling;
declare const saveSnapshot: typeof import("../src/polling").saveSnapshot;
declare const playerLabel: typeof import("../src/player").playerLabel;
declare const playLocal: typeof import("../src/player").playLocal;
declare const rankFeeds: typeof import("../src/detail").rankFeeds;
declare const groupRow: typeof import("../src/detail").groupRow;
declare const indexFeed: typeof import("../src/downloads").indexFeed;
declare const scanTasks: typeof import("../src/downloads").scanTasks;
declare const downloadGuard: typeof import("../src/downloads").downloadGuard;
declare const taskIndex: typeof import("../src/downloads").taskIndex;
declare const completedTask: typeof import("../src/downloads").completedTask;
declare const taskVideos: typeof import("../src/downloads").taskVideos;
declare const identifyDownload: typeof import("../src/downloads").identifyDownload;
declare const verifiedTaskFiles: typeof import("../src/downloads").verifiedTaskFiles;
declare const torrentTaskHashes: typeof import("../src/detail").torrentTaskHashes;
declare const readyEpisodes: typeof import("../src/shelf").readyEpisodes;
interface Crypto {
  createHash: typeof import("node:crypto").createHash;
  randomBytes: typeof import("node:crypto").randomBytes;
  randomUUID: () => `${string}-${string}-${string}-${string}-${string}`;
}
