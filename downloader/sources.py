"""Adapter for the pinned novel-downloader package; our SQLite owns persistence."""
import asyncio
import base64
from contextvars import ContextVar
import hashlib
import re
import threading
import time
from urllib.parse import urlsplit


def source_ref(site, value):
    if not re.fullmatch(r'[a-z][a-z0-9_]{0,39}', site):
        raise ValueError('书源标识无效')
    # Upstream plugins interpolate IDs into known site URL templates. Never accept
    # URLs, query strings or traversal as IDs from API clients or search results.
    if not isinstance(value, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,180}', value):
        raise ValueError('书籍或章节来源 ID 无效')
    token = base64.urlsafe_b64encode(value.encode()).decode().rstrip('=')
    return f'{site}~{token}'


def split_ref(value):
    if not isinstance(value, str) or not re.fullmatch(r'[a-z][a-z0-9_]{0,39}~[A-Za-z0-9_-]{1,240}', value):
        raise ValueError('小说或章节 ID 无效')
    site, token = value.split('~')
    try:
        raw = base64.b64decode(token + '=' * (-len(token) % 4), altchars=b'-_', validate=True).decode()
        if source_ref(site, raw) != value:
            raise ValueError('来源 ID 编码无效')
    except (ValueError, UnicodeError) as exc:
        raise ValueError('小说或章节 ID 无效') from exc
    return site, raw


def export_name(book_id):
    return book_id if book_id.isascii() and book_id.isdigit() else hashlib.sha256(book_id.encode()).hexdigest()


class PluginSources:
    def __init__(self, root, timeout=15, retries=3):
        self.root = root
        self.timeout = timeout
        self.retries = retries
        self._lock = threading.RLock()
        self._sites = None
        self._next_request = {}

    def sites(self):
        with self._lock:
            if self._sites is None:
                from novel_downloader.apps.constants import DOWNLOAD_SUPPORT_SITES
                from novel_downloader.plugins import registrar
                from novel_downloader.schemas import ParserConfig
                searchers = {cls.site_name: cls for cls in registrar.get_searcher_classes()}
                supported = []
                for site, name in DOWNLOAD_SUPPORT_SITES.items():
                    try:
                        registrar.get_parser(site, ParserConfig(cache_dir=str(self.root / 'plugin-cache')))
                        # Discover installed implementations without creating network sessions.
                        registrar._try_import_site(site, 'fetcher')
                        if site not in registrar._fetchers:
                            continue
                    except ImportError:
                        continue
                    supported.append({'id': site, 'name': name,
                                      'searchable': site in searchers})
                self._sites = supported
            return [dict(site) for site in self._sites]

    def require_site(self, site):
        if site not in {item['id'] for item in self.sites()}:
            raise ValueError('该书源未安装或不受支持')

    def resolve(self, url):
        from novel_downloader.infra.book_url_resolver import resolve_book_url
        parsed = urlsplit(url)
        if (len(url) > 2048 or parsed.scheme not in ('http', 'https') or not parsed.hostname
                or parsed.username is not None or parsed.password is not None):
            raise ValueError('请输入有效的小说目录链接')
        resolved = resolve_book_url(url)
        if not resolved or not resolved.get('book_id'):
            raise ValueError('暂不支持此链接，请选择书源搜索或使用小说目录链接')
        site = resolved['site_key']
        self.require_site(site)
        return {'id': source_ref(site, resolved['book_id']), 'title': resolved['book_id'],
                'sourceId': site, 'sourceName': self.name(site)}

    def name(self, site):
        return next(item['name'] for item in self.sites() if item['id'] == site)

    async def search(self, keyword, site=None):
        import aiohttp
        from novel_downloader.plugins import registrar
        from novel_downloader.infra.http_defaults import DEFAULT_USER_HEADERS
        searchable = [item['id'] for item in self.sites() if item['searchable']]
        if site:
            self.require_site(site)
            if site not in searchable:
                raise ValueError('该书源仅支持目录链接下载，暂不支持搜索')
        classes = registrar.get_searcher_classes([site] if site else searchable)
        if not site:
            # Match the upstream search API's default source selection.
            classes = [cls for cls in classes if not cls(None).nsfw]
        semaphore = asyncio.Semaphore(8)
        active_site = ContextVar('search_site', default='')
        failed = set()
        trace = aiohttp.TraceConfig()
        async def request_end(session, context, params):
            if params.response.status >= 400:
                failed.add(active_site.get())
        async def request_exception(session, context, params):
            failed.add(active_site.get())
        trace.on_request_end.append(request_end)
        trace.on_request_exception.append(request_exception)
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=8), headers=DEFAULT_USER_HEADERS,
                                         trace_configs=[trace]) as session:
            async def run(cls):
                async with semaphore:
                    active_site.set(cls.site_name)
                    try:
                        rows = await asyncio.wait_for(cls(session).search(keyword, limit=5), timeout=10)
                        return cls.site_name, rows, '搜索超时或书源不可用' if not rows and cls.site_name in failed else None
                    except Exception:
                        return cls.site_name, [], '搜索超时或书源不可用'
            responses = await asyncio.gather(*(run(cls) for cls in classes))
        books, warnings, seen = [], [], set()
        for key, rows, error in responses:
            if error:
                warnings.append({'sourceId': key, 'message': error})
            for row in rows:
                try:
                    ref = source_ref(key, row['book_id'])
                except (ValueError, KeyError):
                    continue
                if ref in seen or not row.get('title'):
                    continue
                seen.add(ref)
                books.append({'id': ref, 'title': row['title'], 'author': row.get('author', ''),
                              'description': '', 'coverUrl': row.get('cover_url', ''),
                              'sourceId': key, 'sourceName': self.name(key)})
        return books, warnings

    def _client(self, site):
        from novel_downloader.plugins import registrar
        from novel_downloader.schemas import ClientConfig, FetcherConfig, ParserConfig
        self.require_site(site)
        cache = str(self.root / 'plugin-cache')
        return registrar.get_client(site, ClientConfig(cache_dir=cache, raw_data_dir=cache,
            output_dir=str(self.root), cache_book_info=False, cache_chapter=False,
            retry_times=self.retries - 1,
            fetcher_cfg=FetcherConfig(timeout=self.timeout, retry_times=self.retries - 1,
                request_interval=1.0, backend='curl_cffi', impersonate='chrome', cache_dir=cache),
            parser_cfg=ParserConfig(cache_dir=cache)))

    async def _throttle(self, site):
        with self._lock:
            now = time.monotonic()
            scheduled = max(now, self._next_request.get(site, now))
            self._next_request[site] = scheduled + 1.0
        await asyncio.sleep(scheduled - now)

    async def catalog(self, book_ref):
        site, book_id = split_ref(book_ref)
        await self._throttle(site)
        async with self._client(site) as client:
            info = await client.get_book_info(book_id)
        if not info or not info.get('book_name'):
            raise RuntimeError('书源没有返回有效书籍目录，可能需要登录或站点规则已变化')
        chapters, seen = [], set()
        for volume in info.get('volumes', []):
            for chapter in volume.get('chapters', []):
                raw_id = chapter.get('chapterId')
                if not raw_id or not chapter.get('title'):
                    continue
                ref = source_ref(site, raw_id)
                if ref in seen:
                    continue
                seen.add(ref)
                chapters.append({'id': ref, 'title': chapter['title'],
                                 'accessible': chapter.get('accessible', True)})
        if not chapters:
            raise RuntimeError('书源没有返回章节，请更换来源或稍后重试')
        return {'title': info['book_name'], 'chapters': chapters, 'sourceId': site, 'sourceName': self.name(site)}

    async def chapter(self, book_ref, chapter_ref):
        site, book_id = split_ref(book_ref)
        chapter_site, chapter_id = split_ref(chapter_ref)
        if site != chapter_site:
            raise ValueError('章节不属于这本小说的书源')
        await self._throttle(site)
        async with self._client(site) as client:
            chapter = await client.get_chapter(book_id, chapter_id)
            if chapter and client._dl_check_refetch(chapter):
                raise RuntimeError('章节仍包含加密或混淆内容，请更换书源')
        if not chapter or chapter.get('id') != chapter_id or not chapter.get('content', '').strip():
            raise RuntimeError('书源没有返回有效正文，可能需要登录、图片识别或站点规则已变化')
        return chapter['content']


def run_async(coroutine, timeout):
    async def bounded():
        return await asyncio.wait_for(coroutine, timeout)
    try:
        return asyncio.run(bounded())
    except TimeoutError as exc:
        raise RuntimeError('书源请求超时，请稍后重试；已下载章节保留在缓存中') from exc
