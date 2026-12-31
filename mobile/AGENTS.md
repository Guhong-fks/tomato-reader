# Project guidance

This is an Android-first Expo/React Native reader and the only product target. Default network import aggregates phone-native book sources, streams results, groups matching titles with known matching authors, and lets users choose an original source. Preview must succeed before creating a download. The embedded browser offers supplemental web search and catalog recognition. Do not add or restore a desktop downloader or computer-hosted service.

## Architecture

- `App.tsx` owns screen composition and coordinates user actions and persisted download tasks.
- `src/WebNovelBrowser.tsx` owns the visible browser and mounted reader WebView. `src/webPageSession.ts` registers page loaders, validates URLs/HTML, and takes a fixed page snapshot.
- `src/webNovelParser.ts` and `src/webNovelSources.ts` recognize supported text containers and chapter naming patterns. Web pages are fetched through static HTTP when possible, with WebView rendering as fallback for page state or failed static reads. Catalog and body pagination each stop at 50 pages; refuse a catalog when its pagination cannot be recognized. Do not promise compatibility with arbitrary sites, image text, OCR, or DRM; a first-chapter preview does not prove later chapters will parse.
- `src/nativeSources.ts` routes nine phone-native sources (Fsshu, Biquge345, Ixdzs8, Biquge5, Tianya, Aaatxt, Shucheng51, Diyizhan, Washai), applies a 15-second search budget per source, and reports partial results and source status. `src/nativeSourceRules.ts` declares each site's identity, host, URL, and path policy; `src/nativeSourceEngine.ts` provides shared URL validation, cancellable requests, and descriptor-based search/catalog/chapter dispatch. Keep site-specific extraction and exceptional pagination/challenge handling in each adapter/parser. `src/bookSearchGroups.ts` groups display results without rewriting book/chapter identities; unknown authors remain separate. `src/nativeHttp.ts` owns throttling, retry, and text decoding. `src/fsshuSource.ts`, `src/biquge345Source.ts`, `src/ixdzs8Source.ts`, `src/aaatxtSource.ts`, `src/shucheng51Source.ts`, `src/diyizhanSource.ts`, and `src/washaiSource.ts` own their HTML/form adapters; `src/biqugeParser.ts`, `src/htmlTree.ts`, and `src/tianyaParser.ts` own the Biquge5/Tianya HTML rules. `src/webText.ts` decodes UTF-8/GBK without Node or native dependencies. Reject damaged text and challenge pages; never execute arbitrary source scripts. Tomato is retired: refuse its numeric/encoded IDs and URLs before fetching; keep existing local books, cache, tasks and reading progress intact.
- `src/chapterCache.ts` stores validated per-book/per-chapter JSON cache entries with atomic writes. Persisted download tasks can be paused, partially saved, source-switched, and continued after a restart; two transfers may run concurrently and additional tasks queue; completed chapters are reusable. Active Android downloads keep a `dataSync` foreground service notification via `modules/download-foreground-service/` and stop it automatically when no transfers remain.
- `src/useDownloadTasks.ts` owns task admission and the single scheduling effect that starts transfers via `src/downloadTaskQueue.ts`. Enqueue/resume only persist and submit state; keep pending-admission reservations and synchronous controller reservations so asynchronous saves cannot exceed the two-transfer limit. Test hook behavior with the real React scheduler in `tests/ui/useDownloadTasks.test.tsx`.
- `src/tomatoDownload.ts` owns selected-chapter downloads, local save, and book updates. `src/libraryRepository.ts` owns SQLite persistence for the shelf, reading progress, settings, and download tasks; schema changes use ordered `PRAGMA user_version` migrations and preserve existing records.
- `src/txtMetadata.ts` owns bounded export chapter-marker scanning shared by update checks, reader indexing, and download-copy validation. Update checks must not load full TXT bytes or construct chapter bodies; collect titles only for legacy source matching. Keep per-caller header and body-validation policies explicit, and preserve file/SQLite recovery checks.
- `src/epub.ts` owns TXT/EPUB parsing; `src/readerContent.ts` defines plain-text reader chapter content. Tomato API and font decoder modules have been removed.
- Saved book and chapter identities must remain stable. Never match chapters across books by chapter ID alone.
- The app uses a small screen-state union and modal flows. Do not add a routing framework unless the product grows into separate route navigation.
- Local Android Expo Modules live under `modules/` (`modules/pdf-renderer/` for isolated PDF rendering, `modules/download-foreground-service/` for `dataSync` download progress notifications); there is no Rust bridge in the active source.

## Expo changes

Expo changes between SDK versions. Before changing Expo, React Native, or native-module APIs:

1. Read the Expo major version from `package.json`.
2. Consult the matching versioned documentation at `https://docs.expo.dev/versions/`.
3. Use `npx expo install <package>` for Expo-compatible native dependencies and update `package-lock.json`.

## Generated Android project

`android/` and `ios/` are generated by Expo Continuous Native Generation. Do not edit them by hand. Change `app.json` or app source, then regenerate the native project when required.

## Local checks

Run `npm run typecheck`, `npm run lint`, and `npm test` from `mobile/` after TypeScript changes. The default test command runs both logic and real React UI/hook regressions.
