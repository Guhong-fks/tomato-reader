import { requireOptionalNativeModule } from 'expo-modules-core';

export type PdfInspectResult = {
  uri: string;
  pageCount: number;
  width: number;
  height: number;
  pageWidth: number;
  pageHeight: number;
};

export type PdfRenderPageResult = {
  uri: string;
  pageCount: number;
  width: number;
  height: number;
  pageWidth: number;
  pageHeight: number;
};

type NativePdfRendererModule = {
  inspectPdf(fileUri: string, probeOutputUri: string, probeMaxWidth: number): Promise<PdfInspectResult>;
  renderPage(
    sessionId: string,
    fileUri: string,
    pageIndex: number,
    targetWidthPx: number,
    outputUri: string,
    requestId: string,
  ): Promise<PdfRenderPageResult>;
  cancelRequest(requestId: string): void;
  invalidateSession(sessionId: string): void;
};

const nativeModule = requireOptionalNativeModule<NativePdfRendererModule>('TomatoPdfRenderer');

function getNativeModule(): NativePdfRendererModule {
  if (!nativeModule) {
    throw new Error('当前安装包未包含原生 PDF 渲染模块，请重新构建 Android 应用。');
  }
  return nativeModule;
}

export function isPdfRendererAvailable(): boolean {
  return nativeModule !== null;
}

export async function inspectPdfDocument(
  fileUri: string,
  probeOutputUri: string,
  probeMaxWidth = 720,
): Promise<PdfInspectResult> {
  return getNativeModule().inspectPdf(fileUri, probeOutputUri, probeMaxWidth);
}

export async function renderPdfPage(
  sessionId: string,
  fileUri: string,
  pageIndex: number,
  targetWidthPx: number,
  outputUri: string,
  requestId: string,
): Promise<PdfRenderPageResult> {
  return getNativeModule().renderPage(sessionId, fileUri, pageIndex, targetWidthPx, outputUri, requestId);
}

export function cancelPdfRequest(requestId: string): void {
  nativeModule?.cancelRequest(requestId);
}

export function invalidatePdfSession(sessionId: string): void {
  nativeModule?.invalidateSession(sessionId);
}
