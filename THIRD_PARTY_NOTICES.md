# Third-party notices

## Multi-site novel downloader

The retired Python adapter (locally backed up under `.local-backups/desktop-downloader-20261004/`) used
[`novel-downloader-spiritlhl`](https://github.com/spiritLHLS/novel-downloader),
pinned to `3.1.1.post2026062701`. This maintained branch derives from
[`saudadez21/novel-downloader`](https://github.com/saudadez21/novel-downloader).
The installed distribution includes the following license:

MIT License

Copyright (c) 2025 Saudade Z

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Retired Tomato Novel private-use-area character mapping

The PUA-to-Han-character data formerly in `mobile/src/fanqieHtml.ts` was removed
from the active product with the Tomato source on 2026-10-04. Historical attribution is retained here.
The data was
adapted from the mapping in [lisiyang2004-pixel/fanqie-novel-client](https://github.com/lisiyang2004-pixel/fanqie-novel-client),
whose README identifies the project as MIT licensed. The upstream repository
describes its table as a combination of chapter-alignment, glyph-comparison,
and contextual-inference results. This mapping targets the observed reader
font family `dc027189e0ba4cd`; it may not cover later font revisions.

MIT License

Copyright (c) lisiyang2004-pixel

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Integrated Python downloader

The retired headless Python core (removed from the active product) adapted the standalone downloader
and related server fixes from
[Jiangqiesi/fanqienovel-downloader](https://github.com/Jiangqiesi/fanqienovel-downloader),
reported in [upstream issue #301](https://github.com/ying-ck/fanqienovel-downloader/issues/301).
The original repository's AGPL-3.0 `LICENSE` is preserved in the local backup as `LICENSE`.
The web frontend, interactive CLI, and Socket.IO server are excluded from
the active product. The archived Python font table also uses
the MIT-licensed mappings credited above and below.

The third-party `/api/search` and `/api/raw_full` request contract and chapter
HTML cleaning follow [ying-ck/fanqienovel-downloader](https://github.com/ying-ck/fanqienovel-downloader/blob/main/src/main.py).
That upstream is also AGPL-3.0 licensed. Book metadata and directory retrieval
use the third-party server's `/api/detail` and `/api/book` APIs, respectively,
instead of the upstream's official-site catalog scraper.

## Retired supplemental Tomato Novel font mapping

The supplemental PUA mappings formerly in `mobile/src/fanqieHtml.ts` (now removed)
were derived from the
GID-to-Unicode table in [fysh1010/mcp-server-fanqie](https://github.com/fysh1010/mcp-server-fanqie/blob/main/src/fontDecrypt.ts).
The source repository is distributed under the [MIT License](https://github.com/fysh1010/mcp-server-fanqie/blob/main/LICENSE).

MIT License

Copyright (c) 2026 fysh1010

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Phone-native source research

[guohuiyuan/go-novel-dl](https://github.com/guohuiyuan/go-novel-dl) was used as a
reference for its supported source list, public search forms and catalog structures.
The phone-native Fsshu and Biquge345 adapters were independently implemented in
TypeScript against public HTML, without embedding its Go program or copying its
implementation. The upstream project is not a runtime dependency.

## Embedded browser

The Android embedded browser uses [react-native-webview](https://github.com/react-native-webview/react-native-webview), version 13.16.1, under the following MIT License.

MIT License

Copyright (c) 2015-present, Facebook, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
