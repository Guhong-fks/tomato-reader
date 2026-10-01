"""Headless download core, adapted from the legacy AGPL downloader.

The chapter cache is authoritative; TXT is regenerated at the same book-ID path.
No interactive CLI, web reader, templates or export-format UI is imported.
"""
from contextlib import closing
from html import unescape
import json
import os
from pathlib import Path
import re
import sqlite3
import threading
import time
import uuid
from urllib.parse import urlencode, urlsplit

from bs4 import BeautifulSoup
from sources import PluginSources, export_name, run_async, split_ref

DEFAULT_API_URL = 'http://101.35.133.34:5000'

try:
    from curl_cffi import requests as http
    IMPERSONATE = True
except ImportError:
    import requests as http
    IMPERSONATE = False


class DownloadError(RuntimeError):
    pass


class NovelDownloader:
    def __init__(self, data_dir, timeout=15, retries=3, api_url=None, api_key=None):
        # Reference project's server; operators can replace it with their own API.
        self.api_url = self.normalize_api_url(os.environ.get('TOMATO_API_URL', DEFAULT_API_URL) if api_url is None else api_url)
        self.api_key = os.environ.get('TOMATO_API_KEY', '') if api_key is None else api_key
        self.api_headers = {}
        if self.api_key:
            header = os.environ.get('TOMATO_API_KEY_HEADER', 'X-API-Key')
            prefix = os.environ.get('TOMATO_API_KEY_PREFIX', '').strip()
            value = f'{prefix} {self.api_key}' if prefix else self.api_key
            if not re.fullmatch(r'[!#$%&\'*+.^_`|~0-9A-Za-z-]+', header) or '\r' in value or '\n' in value:
                raise ValueError('API 密钥请求头配置无效')
            self.api_headers[header] = value
        self.root = Path(data_dir).resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.timeout = timeout
        self.retries = retries
        self.lock = threading.RLock()
        self.catalogs = {}
        self.sources = PluginSources(self.root, timeout, retries)
        self.font_map = json.loads((Path(__file__).parent / 'font-map.json').read_text(encoding='utf-8'))
        with closing(self.database()) as db:
            db.executescript('''
                CREATE TABLE IF NOT EXISTS books (id TEXT PRIMARY KEY, title TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS chapters (
                    book_id TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL,
                    content TEXT NOT NULL, position INTEGER NOT NULL,
                    PRIMARY KEY(book_id, id));
            ''')
            db.commit()

    def database(self):
        return sqlite3.connect(self.root / 'cache.sqlite3')

    @staticmethod
    def normalize_api_url(value):
        value = value.strip()
        if not value:
            return ''
        try:
            url = urlsplit(value)
            port = url.port
        except ValueError as exc:
            raise ValueError('第三方 API 地址无效') from exc
        if (url.scheme not in ('http', 'https') or not url.hostname or url.username is not None
                or url.password is not None or url.query or url.fragment or '?' in value or '#' in value
                or any(char.isspace() for char in value) or '\\' in value or port == 0):
            raise ValueError('第三方 API 地址须为 HTTP/HTTPS 根地址，不得包含账号、查询参数或片段')
        return value.rstrip('/')

    def api_payload(self, path, parameters):
        if not self.api_url:
            raise DownloadError('尚未配置第三方 API，请设置 TOMATO_API_URL 或启动参数 --api-url')
        response = self.request(self.api_url + path + '?' + urlencode(parameters))
        try:
            payload = response.json()
        except ValueError as exc:
            raise DownloadError('第三方 API 未返回有效 JSON') from exc
        if not isinstance(payload, dict):
            raise DownloadError('第三方 API 返回格式无效，应为 JSON 对象')
        if str(payload.get('code')) != '200':
            message = payload.get('message')
            raise DownloadError(message if isinstance(message, str) and message else '第三方 API 返回错误')
        return payload

    @staticmethod
    def validate_id(value):
        if not isinstance(value, str):
            raise ValueError('小说或章节 ID 无效')
        if not re.fullmatch(r'[0-9]{1,30}', value):
            split_ref(value)
        return value

    def file_path(self, book_id):
        self.validate_id(book_id)
        return self.root / f'{export_name(book_id)}.txt'

    def source_list(self):
        return ([{'id': 'tomato', 'name': '番茄（第三方 API）', 'searchable': True}]
                if self.api_url else []) + self.sources.sites()

    def resolve_book(self, url):
        parsed = urlsplit(url)
        if (parsed.scheme in ('http', 'https') and parsed.hostname in ('fanqienovel.com', 'www.fanqienovel.com')
                and parsed.username is None and parsed.password is None and self.api_url):
            match = re.fullmatch(r'/page/([0-9]{1,30})/?', parsed.path)
            if match:
                return {'id': match[1], 'title': match[1], 'sourceId': 'tomato', 'sourceName': '番茄（第三方 API）'}
        return self.sources.resolve(url)

    def discover(self, keyword, source='all'):
        if source not in ('all', 'tomato'):
            self.sources.require_site(source)
        books, warnings = [], []
        if source in ('all', 'tomato') and self.api_url:
            try:
                payload = self.search(keyword)
                def visit(value):
                    if isinstance(value, list):
                        for item in value:
                            visit(item)
                    elif isinstance(value, dict):
                        book_id = value.get('book_id')
                        if isinstance(book_id, str) and re.fullmatch(r'[0-9]{1,30}', book_id) and value.get('book_name'):
                            books.append({'id': book_id, 'title': self.clean(value['book_name']),
                                          'author': self.clean(str(value.get('author', ''))),
                                          'description': self.clean(str(value.get('abstract', ''))),
                                          'coverUrl': value.get('thumb_url', ''), 'sourceId': 'tomato',
                                          'sourceName': '番茄（第三方 API）'})
                        for item in value.values():
                            visit(item)
                visit(payload)
            except Exception:
                if source == 'tomato':
                    raise
                warnings.append({'sourceId': 'tomato', 'message': '番茄第三方 API 不可用'})
        elif source == 'tomato':
            raise DownloadError('尚未配置番茄第三方 API')
        if source != 'tomato':
            plugin_books, plugin_warnings = run_async(self.sources.search(keyword, None if source == 'all' else source), 65)
            books.extend(plugin_books)
            warnings.extend(plugin_warnings)
        return {'books': list({book['id']: book for book in books}.values()), 'warnings': warnings}

    def request(self, url):
        options = {
            'timeout': self.timeout,
            'headers': {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36',
                        'Accept': 'application/json', **self.api_headers},
            # Custom API-key headers must never follow redirects to another host.
            'allow_redirects': False,
        }
        if IMPERSONATE:
            options['impersonate'] = 'chrome'
        response = http.get(url, **options)
        if 300 <= response.status_code < 400:
            raise DownloadError('第三方 API 地址发生重定向，请配置最终服务器地址')
        response.raise_for_status()
        if '验证码中间页' in response.text:
            raise DownloadError('第三方服务要求验证码，请稍后重试；已缓存章节可继续下载')
        return response

    def search(self, keyword):
        return self.api_payload('/api/search', {'key': keyword, 'offset': 0})

    def catalog(self, book_id):
        self.validate_id(book_id)
        with self.lock:
            cached = self.catalogs.get(book_id)
            if cached and time.monotonic() - cached[0] < 60:
                return cached[1]
        if '~' in book_id:
            result = run_async(self.sources.catalog(book_id), 40)
            result['title'] = self.plain_text(result['title'])
            for chapter in result['chapters']:
                chapter['title'] = self.plain_text(chapter['title'])
            with self.lock:
                self.catalogs[book_id] = (time.monotonic(), result)
            return result
        # /detail contains metadata only; the server exposes chapters via /book.
        payload = self.api_payload('/api/detail', {'book_id': book_id})
        detail = payload.get('data') or {}
        if isinstance(detail, dict) and isinstance(detail.get('data'), dict):
            detail = detail['data']
        if not isinstance(detail, dict):
            raise DownloadError('第三方目录接口返回格式无效')
        directory = self.api_payload('/api/book', {'book_id': book_id}).get('data') or {}
        if isinstance(directory, dict) and isinstance(directory.get('data'), dict):
            directory = directory['data']
        if not isinstance(directory, dict):
            raise DownloadError('第三方目录接口返回格式无效')
        chapter_groups = directory.get('chapterListWithVolume') or directory.get('chapter_list') or directory.get('chapters') or []
        chapters = []
        for group in chapter_groups if isinstance(chapter_groups, list) else []:
            for value in group if isinstance(group, list) else [group]:
                if not isinstance(value, dict):
                    continue
                chapter_id = value.get('itemId') or value.get('item_id') or value.get('chapterId') or value.get('id')
                title = value.get('title') or value.get('chapter_title')
                if chapter_id and title:
                    try:
                        self.validate_id(str(chapter_id))
                    except ValueError as exc:
                        raise DownloadError('第三方目录返回无效章节 ID') from exc
                    chapter_title = self.clean(str(title))
                    if not chapter_title:
                        raise DownloadError('第三方目录返回空章节标题')
                    chapters.append({'id': str(chapter_id), 'title': chapter_title})
        unique = {chapter['id']: chapter for chapter in chapters}
        if not unique:
            raise DownloadError('第三方目录接口没有返回章节')
        title = detail.get('book_name') or detail.get('bookName') or detail.get('title') or book_id
        result = {'title': self.clean(str(title)), 'chapters': list(unique.values()),
                  'sourceId': 'tomato', 'sourceName': '番茄（第三方 API）'}
        with self.lock:
            self.catalogs[book_id] = (time.monotonic(), result)
        return result

    @staticmethod
    def clean(value):
        return unescape(BeautifulSoup(value, 'html.parser').get_text()).strip()

    @staticmethod
    def plain_text(value):
        if not isinstance(value, str) or not value.strip():
            raise DownloadError('书源返回空正文或标题')
        if re.search(r'[\ue000-\uf8ff]', value):
            raise DownloadError('书源包含未知字体字符，已停止保存，请更换来源')
        if any(marker in value for marker in ('内容加载失败', '页面不存在', '访问太频繁')):
            raise DownloadError('书源未返回有效内容')
        return value.strip()

    def decode(self, content, page='', html=True):
        font_ids = re.findall(r'(?:font-family\s*:\s*[\"\']?)([a-f0-9]{12,32})', page, re.I)
        font_ids += re.findall(r'([a-f0-9]{12,32})\.woff2?', page, re.I)
        mapping = self.font_map if not font_ids or 'dc027189e0ba4cd' in [item.lower() for item in font_ids] else {}
        content = unescape(content) if html else content
        content = ''.join(mapping.get(str(ord(char)), char) for char in content)
        unknown = sorted({f'U+{ord(char):04X}' for char in content if '\ue000' <= char <= '\uf8ff'})
        if unknown:
            raise DownloadError('无法识别字体字符，已停止保存：' + ', '.join(unknown[:12]))
        if not html:
            if not content.strip():
                raise DownloadError('正文为空')
            return content.strip()
        # Match upstream raw_full cleaning, including voice placeholders.
        content = re.sub(r'\{!--\s*PGC_VOICE:.*?--\}', '', content, flags=re.DOTALL)
        soup = BeautifulSoup(content, 'html.parser')
        for node in soup.select('script, style, .novel-fm-asr, .muye-reader-content-voice'):
            node.decompose()
        paragraphs = soup.find_all('p')
        lines = [paragraph.get_text().strip() for paragraph in paragraphs] if paragraphs else soup.get_text('\n').splitlines()
        text = '\n\n'.join(line.strip() for line in lines if line.strip())
        if not text or any(marker in text for marker in ('内容加载失败', '页面不存在', '访问太频繁')):
            raise DownloadError('接口没有返回有效正文')
        return text

    def fetch_chapter(self, chapter_id):
        self.validate_id(chapter_id)
        error = None
        for attempt in range(self.retries):
            try:
                payload = self.api_payload('/api/raw_full', {'item_id': chapter_id})
                data = payload.get('data') or {}
                content = data.get('content') if isinstance(data, dict) else None
                if isinstance(content, str):
                    return self.decode(content)
                raise DownloadError('第三方正文接口没有返回正文')
            except Exception as exc:
                error = exc
                if '验证码' in str(exc) or not self.api_url:
                    raise DownloadError(str(exc)) from exc
            if attempt + 1 < self.retries:
                time.sleep(min(2 ** attempt, 4))
        raise DownloadError(f'章节下载失败（已重试 {self.retries} 次）：{error}')

    def export(self, db, book_id):
        rows = db.execute('SELECT title,content FROM chapters WHERE book_id=? ORDER BY position', (book_id,)).fetchall()
        text = '=== TOMATO_BOOK_EXPORT_V1 ===\n\n' + '\n\n'.join(
            f'=== TOMATO_CHAPTER: {re.sub(chr(10), " ", title).replace(chr(13), " ")} ===\n\n{content}'
            for title, content in rows
        )
        target = self.file_path(book_id)
        temporary = self.root / f'{export_name(book_id)}.{uuid.uuid4().hex}.tmp'
        try:
            temporary.write_text(text + '\n', encoding='utf-8', newline='\n')
            os.replace(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)

    def download(self, book_id, chapter_ids):
        self.validate_id(book_id)
        if not isinstance(chapter_ids, list) or not 1 <= len(chapter_ids) <= 50:
            raise ValueError('每次请求应包含 1–50 个章节 ID')
        for chapter_id in chapter_ids:
            self.validate_id(chapter_id)
        catalog = self.catalog(book_id)
        directory = {chapter['id']: (index, chapter['title']) for index, chapter in enumerate(catalog['chapters'])}
        if len(set(chapter_ids)) != len(chapter_ids) or any(item not in directory for item in chapter_ids):
            raise ValueError('章节重复或不属于这本小说')
        selected = {chapter['id']: chapter for chapter in catalog['chapters']}
        if any(selected[item].get('accessible') is False for item in chapter_ids):
            raise DownloadError('所选章节需要登录或购买，请选择可访问章节或更换书源')
        result = []
        # Serialize cache + export across requests so one book has one ordered TXT.
        with self.lock, closing(self.database()) as db:
            for chapter_id in chapter_ids:
                position, title = directory[chapter_id]
                cached = db.execute('SELECT content FROM chapters WHERE book_id=? AND id=?', (book_id, chapter_id)).fetchone()
                if '~' in book_id:
                    content = cached[0] if cached else run_async(self.sources.chapter(book_id, chapter_id), 120)
                    content, title = self.plain_text(content), self.plain_text(title)
                else:
                    content = cached[0] if cached else self.fetch_chapter(chapter_id)
                    content = self.decode(content, html=False)
                    title = self.decode(title, html=False)
                db.execute('INSERT OR REPLACE INTO books VALUES (?,?)', (book_id, catalog['title']))
                db.execute('INSERT OR REPLACE INTO chapters VALUES (?,?,?,?,?)', (book_id, chapter_id, title, content, position))
                db.commit()  # Successful chapters survive a later chapter/network failure.
                self.export(db, book_id)
                result.append({'id': chapter_id, 'title': title, 'text': content, 'cached': bool(cached)})
        return result

    def update(self, book_id):
        self.validate_id(book_id)
        with self.lock, closing(self.database()) as db:
            existing = {row[0] for row in db.execute('SELECT id FROM chapters WHERE book_id=?', (book_id,))}
            if not existing:
                raise ValueError('请先下载这本小说')
            self.catalogs.pop(book_id, None)
        catalog = self.catalog(book_id)
        last = max((index for index, chapter in enumerate(catalog['chapters']) if chapter['id'] in existing), default=-1)
        if last < 0:
            raise DownloadError('已缓存章节不在当前目录中，无法安全更新')
        ids = [chapter['id'] for chapter in catalog['chapters'][last + 1:] if chapter['id'] not in existing]
        for start in range(0, len(ids), 50):
            self.download(book_id, ids[start:start + 50])
        return len(ids)
