# Reader performance benchmark

This benchmark measures local book import, reader indexing, first visible text, TXT stream-window reads, scrolling byte advancement, and Android process memory for generated large TXT and EPUB files. The app emits measurement markers only when built with `EXPO_PUBLIC_READER_BENCHMARK=1`; normal release builds leave the flag unset.

## Repeatable setup

From `mobile`, generate disposable fixtures outside the repository:

```powershell
node scripts/create-reader-benchmark-samples.cjs "$env:TEMP\tomato-reader-benchmark" 16 8
adb push "$env:TEMP\tomato-reader-benchmark\reader-benchmark-large.txt" /sdcard/Download/
adb push "$env:TEMP\tomato-reader-benchmark\reader-benchmark-large.epub" /sdcard/Download/
```

Build and install a measurement APK, then import both fixtures through **Import local book** and Android's Downloads picker. Keep app data intact because it contains the user's library and reading progress. After measuring, delete only the two benchmark books in the app and their generated files in Downloads.

Start each profile's event session before opening/importing the sample. The script records a PSS snapshot when invoked; `-ClearEvents` also clears the device log so a later `-ReadEvents` export contains only that session:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/benchmark-reader.ps1 -Label standard-start -ClearEvents
# Open the sample, wait for first visible text, scroll through at least 20 TXT windows.
powershell -ExecutionPolicy Bypass -File scripts/benchmark-reader.ps1 -Label standard-reader-open
powershell -ExecutionPolicy Bypass -File scripts/benchmark-reader.ps1 -Label standard-reader-scrolled -ReadEvents
```

Use `-ClearEvents` once at the start of each profile session, not on the final event-export call. The script validates the display fields and appends `dumpsys meminfo` Total PSS, Native Heap, and Dalvik Heap (KiB) with device/build and display profile to `READER_BENCHMARK_RESULTS.csv`. The event capture writes a sibling `.events.log`. Heap values are Android process estimates, not Hermes-only JavaScript heap measurements. Repeat each profile three times under similar battery and background-app conditions and compare medians before making a release-performance claim.

## Screen-size comparison limits

The attached test phone was an OPPO PGBM10 / OP5287 running Android 14 / API 34 with physical resolution 1080×2400 and standard density 480 dpi. ColorOS blocked the `wm size` override, so profiles were changed reversibly through **Settings → Display & brightness → Display size**. The physical screen stayed the same; only UI density and logical viewport changed. Restore **Standard** before returning the phone.

| Display size option | Density | Logical screen | Reader viewport observed |
|---|---:|---:|---:|
| Larger UI (较大) | 540 dpi | 320×711 dp | 320×559 dp |
| Standard (标准) | 480 dpi | 360×800 dp | 360×648 dp |
| Smaller UI (较小) | 408 dpi | 424×941 dp | 424×789 dp |

These profiles compare layout and viewport effects on one handset. They do not model different CPU, memory, storage, GPU, refresh rate, or Android-vendor behavior and should not be described as results from different device models.

## Measurements from the current run

The generated TXT was 16,777,224 bytes with 97,542 paragraphs. The generated EPUB archive was 143,762 bytes with one 46,346-paragraph chapter; the reader opened 3,151,526 text characters from that chapter. The current run was a single pass per profile, not a three-run median:

| Profile | TXT observation | EPUB observation |
|---|---|---|
| Standard, 480 dpi | Cold copy 81 ms; cold indexing 21 ms; chapter preparation 58 ms. After long scrolling, PSS snapshots were about 180–191 MiB. | Initial chapter conversion was about 3.28 s; an import/open snapshot reached about 239 MiB PSS. |
| Larger UI, 540 dpi | Resumed near byte 400k; four subsequent ~128 KiB windows reached about byte 925k, each read in 21–35 ms. First-visible PSS snapshot was 139,326 KiB. | Index 15 ms; chapter preparation 3.27 s; first visible at 3.78 s; PSS snapshot 168,900 KiB. |
| Smaller UI, 408 dpi | Index 14 ms; chapter preparation 49 ms; two ~128 KiB reads took 17–21 ms. PSS snapshot after opening was 142,361 KiB. | Index 34 ms; chapter preparation 3.37 s; first visible at 3.88 s; PSS snapshot 210,508 KiB. |

The raw snapshots are in `READER_BENCHMARK_RESULTS.csv`; event records from the latest capture are in `READER_BENCHMARK_RESULTS.events.log`. PSS snapshots were taken at slightly different points in the import/open lifecycle and are sensitive to allocator and garbage-collection timing, so they are observations, not a controlled memory comparison. The TXT scroll-byte-rate probe used rapid injected swipes; its rate and jank do not represent ordinary reading behavior.

## Interpretation

TXT reading keeps each body read near 128 KiB plus lookahead regardless of the full file size. The EPUB reader indexes chapter locators without retaining every body, but reads and converts an entire chapter when opened. In this large single-chapter sample, EPUB chapter conversion dominated first-visible time at about 3.3 seconds across both density profiles; changing logical screen width did not materially change that work. The generated samples and their hashes are recorded by `scripts/create-reader-benchmark-samples.cjs`.
