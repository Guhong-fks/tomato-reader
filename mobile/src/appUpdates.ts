export const GITHUB_RELEASES_URL = 'https://github.com/Guhong-fks/tomato-reader/releases';
export const GITHUB_RELEASES_API = 'https://api.github.com/repos/Guhong-fks/tomato-reader/releases?per_page=20';
export const GITHUB_LATEST_RELEASE_API = GITHUB_RELEASES_API;

export type AppRelease = {
  tag: string;
  version: string;
  name: string;
  notes: string;
  publishedAt: string;
  downloadUrl: string;
  assetSize: number;
  prerelease: boolean;
};

type ParsedVersion = {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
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

export function parseVersion(value: string): ParsedVersion | null {
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/.exec(value.trim());
  if (!match) return null;
  const prerelease = match[4]
    ? match[4].split('.').filter((part) => part.length > 0)
    : [];
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
  };
}

export function parseStableVersion(value: string): [number, number, number] | null {
  const parsed = parseVersion(value);
  if (!parsed || parsed.prerelease.length > 0) return null;
  return [parsed.major, parsed.minor, parsed.patch];
}

function comparePrerelease(left: string[], right: string[]): number {
  if (left.length === 0 && right.length === 0) return 0;
  if (left.length === 0) return 1;
  if (right.length === 0) return -1;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    const aNum = /^\d+$/.test(a);
    const bNum = /^\d+$/.test(b);
    if (aNum && bNum) {
      const diff = Number(a) - Number(b);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else if (a !== b) {
      return a > b ? 1 : -1;
    }
  }
  return 0;
}

export function compareVersions(left: string, right: string): number | null {
  const leftParts = parseVersion(left);
  const rightParts = parseVersion(right);
  if (!leftParts || !rightParts) return null;
  if (leftParts.major !== rightParts.major) return leftParts.major > rightParts.major ? 1 : -1;
  if (leftParts.minor !== rightParts.minor) return leftParts.minor > rightParts.minor ? 1 : -1;
  if (leftParts.patch !== rightParts.patch) return leftParts.patch > rightParts.patch ? 1 : -1;
  return comparePrerelease(leftParts.prerelease, rightParts.prerelease);
}

function pickApkAsset(assets: GitHubReleaseAsset[], tag: string, version: string): GitHubReleaseAsset | undefined {
  const apkAssets = assets.filter(
    (item) => typeof item?.name === 'string' && item.name.toLowerCase().endsWith('.apk'),
  );
  if (!apkAssets.length) return undefined;
  return (
    apkAssets.find((item) => item.name === `TomatoReader-${tag}.apk`)
    ?? apkAssets.find((item) => item.name === `TomatoReader-v${version}.apk`)
    ?? apkAssets[0]
  );
}

export function parseLatestRelease(payload: unknown): AppRelease | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('GitHub Release 响应格式无效');
  }
  const release = payload as GitHubReleasePayload;
  if (release.draft === true) return null;
  const tag = typeof release.tag_name === 'string' ? release.tag_name.trim() : '';
  const parts = parseVersion(tag);
  if (!parts) throw new Error('最新 Release 的版本号格式无效（需为 v主版本.次版本.修订号）');
  const baseVersion = `${parts.major}.${parts.minor}.${parts.patch}`;
  const version = parts.prerelease.length > 0
    ? `${baseVersion}-${parts.prerelease.join('.')}`
    : baseVersion;
  const assets = Array.isArray(release.assets) ? release.assets as GitHubReleaseAsset[] : [];
  const asset = pickApkAsset(assets, tag, version);
  if (!asset) throw new Error(`GitHub Release ${tag || `v${version}`} 未附带 .apk 安装包`);
  const downloadUrl = typeof asset.browser_download_url === 'string' ? asset.browser_download_url : '';
  if (!downloadUrl.startsWith(`${GITHUB_RELEASES_URL}/download/`)) {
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
    prerelease: release.prerelease === true || parts.prerelease.length > 0,
  };
}

export function selectLatestRelease(payload: unknown): AppRelease | null {
  if (!Array.isArray(payload)) {
    return parseLatestRelease(payload);
  }
  const candidates: AppRelease[] = [];
  let firstError: unknown = null;
  for (const entry of payload) {
    try {
      const parsed = parseLatestRelease(entry);
      if (parsed) candidates.push(parsed);
    } catch (error) {
      firstError ??= error;
    }
  }
  if (candidates.length === 0) {
    if (payload.length > 0 && firstError) throw firstError;
    return null;
  }
  candidates.sort((left, right) => {
    const cmp = compareVersions(right.version, left.version);
    if (cmp !== null && cmp !== 0) return cmp;
    return right.publishedAt.localeCompare(left.publishedAt);
  });
  return candidates[0];
}

export async function fetchLatestRelease(fetcher: typeof fetch = fetch): Promise<AppRelease | null> {
  const response = await fetcher(GITHUB_RELEASES_API, {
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
  return selectLatestRelease(await response.json());
}

export function isNewerRelease(release: AppRelease, currentVersion: string): boolean {
  return compareVersions(release.version, currentVersion) === 1;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '大小未知';
  const megabytes = bytes / (1024 * 1024);
  return `${megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)} MB`;
}
