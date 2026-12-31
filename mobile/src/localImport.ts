import type { BookReaderSession } from './bookReader';
import type { Book } from './libraryRepository';

export type LocalImportAsset = {
  uri: string;
  name?: string | null;
  mimeType?: string | null;
  size?: number | null;
};

export type ImportedBookResult = {
  book: Book;
  reader?: BookReaderSession;
};

export type BatchImportSummary = {
  succeeded: ImportedBookResult[];
  failed: Array<{ name: string; reason: string }>;
};

export async function importLocalAssetBatch(
  assets: readonly LocalImportAsset[],
  importOne: (asset: LocalImportAsset) => Promise<ImportedBookResult>,
): Promise<BatchImportSummary> {
  const succeeded: ImportedBookResult[] = [];
  const failed: Array<{ name: string; reason: string }> = [];
  for (const asset of assets) {
    const label = asset.name?.trim() || '未命名文件';
    try {
      const result = await importOne(asset);
      succeeded.push(result);
    } catch (error) {
      failed.push({
        name: label,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { succeeded, failed };
}

export function formatBatchImportSummary(summary: BatchImportSummary): { title: string; body: string } {
  const successCount = summary.succeeded.length;
  const failCount = summary.failed.length;
  if (!failCount) {
    return {
      title: '批量导入完成',
      body: `已成功导入 ${successCount} 本书籍到书架。`,
    };
  }
  const failureLines = summary.failed.slice(0, 5).map((item) => `· ${item.name}：${item.reason}`);
  if (summary.failed.length > 5) {
    failureLines.push(`· 其余 ${summary.failed.length - 5} 个文件导入失败`);
  }
  if (!successCount) {
    return {
      title: '导入失败',
      body: `选中的 ${failCount} 个文件均未能导入：\n${failureLines.join('\n')}`,
    };
  }
  return {
    title: '批量导入完成',
    body: `成功导入 ${successCount} 本，失败 ${failCount} 本：\n${failureLines.join('\n')}`,
  };
}
