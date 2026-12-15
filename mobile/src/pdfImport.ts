import { Directory, File, FileMode, Paths, type FileHandle } from 'expo-file-system';

import { inspectPdfDocument } from '../modules/pdf-renderer';
import { createLocalId } from './id';
import { findBookByFileHash, persistBook, type Book } from './libraryRepository';
import { readerBenchmark } from './readerBenchmark';

export const MAX_PDF_BYTES = 256 * 1024 * 1024;
export const MIN_FREE_DISK_MARGIN_BYTES = 32 * 1024 * 1024;
const COPY_CHUNK_BYTES = 256 * 1024;
const PDF_STAGING_DIR = 'pdf-import-staging';
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

export function hasPdfHeader(chunk: Uint8Array): boolean {
  const limit = Math.min(chunk.length, 1024) - PDF_MAGIC.length;
  for (let offset = 0; offset <= limit; offset += 1) {
    let matched = true;
    for (let i = 0; i < PDF_MAGIC.length; i += 1) {
      if (chunk[offset + i] !== PDF_MAGIC[i]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

class StreamingFingerprint {
  private totalBytes = 0;
  private crc = 0xffffffff;
  private fnv = 0xcbf29ce484222325n;

  update(chunk: Uint8Array): void {
    this.totalBytes += chunk.length;
    let crc = this.crc;
    let fnv = this.fnv;
    for (let i = 0; i < chunk.length; i += 1) {
      const byte = chunk[i];
      crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
      fnv = ((fnv ^ BigInt(byte)) * 0x100000001b3n) & 0xffffffffffffffffn;
    }
    this.crc = crc;
    this.fnv = fnv;
  }

  digest(): string {
    const finalCrc = (this.crc ^ 0xffffffff) >>> 0;
    return `${this.totalBytes}:${finalCrc.toString(16).padStart(8, '0')}:${this.fnv.toString(16).padStart(16, '0')}`;
  }
}

export function cleanupPdfImportStaging(): void {
  try {
    const stagingDir = new Directory(Paths.cache, PDF_STAGING_DIR);
    if (!stagingDir.exists) return;
    for (const entry of stagingDir.list()) {
      try {
        entry.delete();
      } catch {
        /* Best-effort cleanup of interrupted import staging files only. */
      }
    }
  } catch {
    /* Staging directory cleanup must never block startup. */
  }
}

function checkAvailableSpace(expectedBytes?: number): void {
  let available = 0;
  try {
    available = Paths.availableDiskSpace;
  } catch {
    return;
  }
  if (!Number.isFinite(available) || available <= 0) return;
  const required = (expectedBytes && expectedBytes > 0 ? expectedBytes : 0) + MIN_FREE_DISK_MARGIN_BYTES;
  if (available < required) {
    throw new Error('设备可用存储空间不足，无法导入此 PDF 文件');
  }
}

export type ImportPdfInput = {
  sourceUri: string;
  fileName: string;
  declaredSize?: number;
};

export type ImportPdfResult = {
  book: Book;
  savedToShelf: boolean;
};

export async function importPdfToLibrary({
  sourceUri,
  fileName,
  declaredSize,
}: ImportPdfInput): Promise<ImportPdfResult> {
  if (declaredSize !== undefined && declaredSize > MAX_PDF_BYTES) {
    throw new Error('PDF 文件超过 256 MB 上限，暂不支持导入');
  }
  checkAvailableSpace(declaredSize);

  const stagingDir = new Directory(Paths.cache, PDF_STAGING_DIR);
  stagingDir.create({ idempotent: true, intermediates: true });

  const localId = createLocalId();
  const stagingFile = new File(stagingDir, `${localId}.pdf.part`);
  const probeFile = new File(stagingDir, `${localId}.probe.jpg`);
  let storedFile: File | undefined;
  let savedToShelf = false;

  const copyStartedAt = Date.now();
  let sourceHandle: FileHandle | undefined;
  let stagingHandle: FileHandle | undefined;

  try {
    try {
      sourceHandle = new File(sourceUri).open(FileMode.ReadOnly);
    } catch {
      throw new Error('无法读取所选 PDF 文件，请确认文件存在且已授予访问权限');
    }

    const handleSize = sourceHandle.size ?? declaredSize;
    if (handleSize !== null && handleSize !== undefined && handleSize > MAX_PDF_BYTES) {
      throw new Error('PDF 文件超过 256 MB 上限，暂不支持导入');
    }
    if (handleSize !== null && handleSize !== undefined) {
      checkAvailableSpace(handleSize);
    }

    stagingFile.create({ intermediates: true, overwrite: true });
    stagingHandle = stagingFile.open(FileMode.WriteOnly);

    const fingerprint = new StreamingFingerprint();
    let totalCopied = 0;
    let checkedHeader = false;

    while (true) {
      const chunk = sourceHandle.readBytes(COPY_CHUNK_BYTES);
      if (!chunk || chunk.length === 0) break;

      if (!checkedHeader) {
        checkedHeader = true;
        if (!hasPdfHeader(chunk)) {
          throw new Error('所选文件不是有效的 PDF 文档（缺少 PDF 文件头）');
        }
      }

      totalCopied += chunk.length;
      if (totalCopied > MAX_PDF_BYTES) {
        throw new Error('PDF 文件超过 256 MB 上限，暂不支持导入');
      }

      fingerprint.update(chunk);
      stagingHandle.writeBytes(chunk);
    }

    if (totalCopied === 0) {
      throw new Error('所选 PDF 文件为空');
    }

    stagingHandle.close();
    stagingHandle = undefined;
    sourceHandle.close();
    sourceHandle = undefined;

    readerBenchmark('import-copy', {
      format: 'pdf',
      fileBytes: totalCopied,
      durationMs: Date.now() - copyStartedAt,
    });

    const fileHash = fingerprint.digest();
    const duplicate = await findBookByFileHash('pdf', fileHash);
    if (duplicate) {
      const existingFile = new File(duplicate.uri);
      if (existingFile.exists) {
        throw new Error(`书架中已存在相同内容的 PDF：《${duplicate.title}》`);
      }
    }

    const inspectStartedAt = Date.now();
    const inspected = await inspectPdfDocument(stagingFile.uri, probeFile.uri, 720);
    readerBenchmark('index-ready', {
      format: 'pdf',
      fileBytes: totalCopied,
      chapterCount: inspected.pageCount,
      durationMs: Date.now() - inspectStartedAt,
      source: 'import',
    });

    const booksDir = new Directory(Paths.document, 'books');
    booksDir.create({ idempotent: true, intermediates: true });
    storedFile = new File(booksDir, `${localId}.pdf`);
    stagingFile.move(storedFile);

    const title = stripExtension(fileName) || '未命名 PDF';
    const book: Book = {
      id: localId,
      title,
      uri: storedFile.uri,
      format: 'pdf',
      createdAt: Date.now(),
      chapterCount: inspected.pageCount,
      fileHash,
    };

    await persistBook(book);
    savedToShelf = true;

    return { book, savedToShelf };
  } catch (error) {
    if (!savedToShelf) {
      try {
        if (storedFile?.exists) storedFile.delete();
      } catch {
        /* Preserve the original import error. */
      }
    }
    throw error;
  } finally {
    try {
      sourceHandle?.close();
    } catch {
      /* Ignore close errors. */
    }
    try {
      stagingHandle?.close();
    } catch {
      /* Ignore close errors. */
    }
    try {
      if (stagingFile.exists) stagingFile.delete();
    } catch {
      /* Ignore staging cleanup errors. */
    }
    try {
      if (probeFile.exists) probeFile.delete();
    } catch {
      /* Ignore probe cleanup errors. */
    }
  }
}

function stripExtension(value: string): string {
  return value.replace(/\.[^.]+$/, '').trim();
}
