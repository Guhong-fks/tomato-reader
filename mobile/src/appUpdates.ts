export const GITHUB_RELEASES_URL = 'https://github.com/Guhong-fks/tomato-reader/releases';
export const GITHUB_LATEST_RELEASE_API = 'https://api.github.com/repos/Guhong-fks/tomato-reader/releases/latest';

export type AppRelease = {
  tag: string;
  version: string;
  name: string;
  notes: string;
  publishedAt: string;
  downloadUrl: string;
  assetSize: number;
};

type GitHubReleasePayload = {
  tag_name?: unknown;
  name?: unknown;
  body?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  published_at?: unknown;
  assets?: unknown;
};

type GitHubReleaseAsset = {
  name?: unknown;
  browser_download_url?: unknown;
  size?: unknown;
};

export function parseStableVersion(value: string): [number, number, number] | null {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareVersions(left: string, right: string): number | null {
  const leftParts = parseStableVersion(left);
  const rightParts = parseStableVersion(right);
  if (!leftParts || !rightParts) return null;
  for (let index = 0; index < leftParts.length; index += 1) {
    if (leftParts[index] !== rightParts[index]) return leftParts[index] > rightParts[index] ? 1 : -1;
  }
  return 0;
}

export function parseLatestRelease(payload: unknown): AppRelease | null {
  if (!payload || typeof payload !== 'object') throw new Error('GitHub Release 响应格式无效');
  const release = payload as GitHubReleasePayload;
  if (release.draft === true || release.prerelease === true) return null;
  const tag = typeof release.tag_name === 'string' ? release.tag_name : '';
  const parts = parseStableVersion(tag);
  if (!parts) throw new Error('最新 Release 的版本号不是稳定版格式（v主版本.次版本.修订号）');
  const version = parts.join('.');
  const assets = Array.isArray(release.assets) ? release.assets as GitHubReleaseAsset[] : [];
  const asset = assets.find((item) => item.name === `TomatoReader-v${version}.apk`);
  if (!asset) throw new Error(`GitHub Release v${version} 未附带 TomatoReader-v${version}.apk`);
  const downloadUrl = typeof asset.browser_download_url === 'string' ? asset.browser_download_url : '';
  if (!downloadUrl.startsWith(`${GITHUB_RELEASES_URL}/download/v${version}/`)) {
    throw new Error('APK 下载地址不属于本项目的 GitHub Releases');
  }
  const assetSize = typeof asset.size === 'number' && Number.isFinite(asset.size) ? asset.size : 0;
  if (assetSize <= 0) throw new Error('GitHub Release 中的 APK 文件大小无效');
  return {
    tag,
    version,
    name: typeof release.name === 'string' && release.name.trim() ? release.name.trim() : `番茄阅读器 v${version}`,
    notes: typeof release.body === 'string' ? release.body.trim() : '',
    publishedAt: typeof release.published_at === 'string' ? release.published_at : '',
    downloadUrl,
    assetSize,
  };
}

export async function fetchLatestRelease(fetcher: typeof fetch = fetch): Promise<AppRelease | null> {
  const response = await fetcher(GITHUB_LATEST_RELEASE_API, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    if (response.status === 403 || response.status === 429) {
      throw new Error('GitHub 暂时限制了更新检查请求，请稍后再试');
    }
    throw new Error(`GitHub 更新检查失败（HTTP ${response.status}）`);
  }
  return parseLatestRelease(await response.json());
}

export function isNewerRelease(release: AppRelease, currentVersion: string): boolean {
  return compareVersions(release.version, currentVersion) === 1;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '大小未知';
  const megabytes = bytes / (1024 * 1024);
  return `${megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)} MB`;
}
