import asyncio
from contextlib import contextmanager
from pathlib import Path
import sys
import shutil
import time
import unittest
import uuid
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core import DownloadError, NovelDownloader
from server import create_app
from sources import PluginSources, export_name, source_ref, split_ref


@contextmanager
def test_directory():
    # tempfile.mkdtemp's private Windows ACL excludes the sandbox test account.
    parent = Path(__file__).resolve().parent
    target = parent / f'.test-source-{uuid.uuid4().hex}'
    target.mkdir()
    try:
        yield target
    finally:
        if target.resolve().parent != parent or not target.name.startswith('.test-source-'):
            raise RuntimeError('Unexpected test cleanup path')
        for attempt in range(3):
            try:
                shutil.rmtree(target)
                break
            except OSError:
                if attempt == 2:
                    raise
                time.sleep(0.05)


class FixtureSources:
    def __init__(self):
        self.calls = []
        self.count = 2
        self.bad_body = False
        self.inaccessible = False

    def sites(self):
        return [{'id': 'alpha', 'name': '甲书源', 'searchable': True},
                {'id': 'beta', 'name': '乙书源', 'searchable': True}]

    def require_site(self, site):
        if site not in ('alpha', 'beta'):
            raise ValueError('不支持该书源')

    async def search(self, keyword, site=None):
        return ([{'id': source_ref(key, '100'), 'title': keyword, 'sourceId': key,
                  'sourceName': key} for key in ([site] if site else ['alpha', 'beta'])], [])

    async def catalog(self, book):
        site, raw = split_ref(book)
        self.require_site(site)
        return {'title': '同名小说', 'chapters': [
            {'id': source_ref(site, str(index)), 'title': '同名章节', 'accessible': not self.inaccessible}
            for index in range(1, self.count + 1)]}

    async def chapter(self, book, chapter):
        self.calls.append((book, chapter))
        return '\ue3e9' if self.bad_body else split_ref(book)[0] + ' 正文 <真实字符> ' + split_ref(chapter)[1]


class SourceServiceTests(unittest.TestCase):
    def setUp(self):
        self.temporary = self.enterContext(test_directory())
        self.engine = NovelDownloader(self.temporary, api_url='', api_key='')
        self.provider = FixtureSources()
        self.engine.sources = self.provider
        self.client = create_app(downloader=self.engine).test_client()
        self.book = source_ref('alpha', '100')

    def download(self, book=None, chapter='1'):
        book = book or self.book
        source, _ = split_ref(book)
        return self.client.post(f'/api/books/{book}/download', json={'chapterIds': [source_ref(source, chapter)]})

    def test_source_identity_validation_and_safe_export(self):
        ref = source_ref('alpha', '9-9194')
        self.assertEqual(split_ref(ref), ('alpha', '9-9194'))
        self.assertNotEqual(source_ref('alpha', '100'), source_ref('beta', '100'))
        self.assertEqual(export_name('100'), '100')
        self.assertEqual(len(export_name(ref)), 64)
        for raw in ['../outside', 'https://private.test/', 'a?key=secret', '', 'a' * 181]:
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                source_ref('alpha', raw)
        for ref in ['alpha~', 'alpha~MTAw=', 'alpha~MR', 'alpha~MTEh', '../100', 100]:
            with self.subTest(ref=ref), self.assertRaises(ValueError):
                self.engine.validate_id(ref)

    def test_search_without_tomato_api_and_partial_upstream_failure(self):
        self.assertTrue(self.client.get('/api/health').json['multiSource'])
        self.assertFalse(self.client.get('/api/health').json['upstreamConfigured'])
        self.assertEqual(len(self.client.get('/api/sources').json['sources']), 2)
        result = self.client.get('/api/search?q=同名小说&source=all')
        self.assertEqual(result.status_code, 200)
        self.assertEqual(len(result.json['books']), 2)
        self.engine.api_url = 'https://novels.test'
        with patch.object(self.engine, 'search', side_effect=DownloadError('offline')):
            result = self.client.get('/api/search?q=同名小说&source=all')
        self.assertEqual(len(result.json['books']), 2)
        self.assertEqual(result.json['warnings'][0]['sourceId'], 'tomato')
        self.assertEqual(self.client.get('/api/search?q=test&source=unknown').status_code, 400)

    def test_same_ids_in_different_sources_cache_and_export_separately(self):
        other = source_ref('beta', '100')
        self.assertEqual(self.download().status_code, 200)
        self.assertEqual(self.download(other).status_code, 200)
        self.assertNotEqual(self.engine.file_path(self.book), self.engine.file_path(other))
        self.assertIn('alpha 正文', self.engine.file_path(self.book).read_text(encoding='utf-8'))
        self.assertIn('beta 正文', self.engine.file_path(other).read_text(encoding='utf-8'))
        restarted = NovelDownloader(self.temporary, api_url='', api_key='')
        restarted.sources = self.provider
        calls = len(self.provider.calls)
        self.assertTrue(restarted.download(self.book, [source_ref('alpha', '1')])[0]['cached'])
        self.assertEqual(len(self.provider.calls), calls)
        with self.client.get(f'/api/books/{self.book}/file') as response:
            self.assertEqual(response.status_code, 200)
            self.assertIn('alpha 正文', response.data.decode())

    def test_range_update_and_failed_body_keep_original_and_do_not_apply_tomato_font(self):
        self.download(chapter='2')
        path = self.engine.file_path(self.book)
        original = path.read_text(encoding='utf-8')
        self.provider.count = 3
        self.provider.bad_body = True
        self.assertEqual(self.client.post(f'/api/books/{self.book}/update').status_code, 502)
        self.assertEqual(path.read_text(encoding='utf-8'), original)
        self.provider.bad_body = False
        self.assertEqual(self.client.post(f'/api/books/{self.book}/update').json['count'], 1)
        text = path.read_text(encoding='utf-8')
        self.assertNotIn('真实字符> 1', text)
        self.assertEqual(text.count('=== TOMATO_CHAPTER:'), 2)
        self.assertEqual(self.client.post(f'/api/books/{self.book}/update').json['count'], 0)

    def test_wrong_source_and_inaccessible_chapters_never_fetch(self):
        result = self.client.post(f'/api/books/{self.book}/download', json={'chapterIds': [source_ref('beta', '1')]})
        self.assertEqual(result.status_code, 400)
        self.provider.inaccessible = True
        self.engine.catalogs.clear()
        self.assertEqual(self.download().status_code, 502)
        self.assertEqual(self.provider.calls, [])
        self.assertFalse(self.engine.file_path(self.book).exists())


class InstalledPluginTests(unittest.TestCase):
    def test_actual_pinned_plugin_catalog_chapter_and_url_resolution(self):
        from novel_downloader.plugins.sites.tianyabooks.fetcher import TianyabooksFetcher
        directory = '<div class="catalog"><h1>测试小说</h1><dl><dt>正文</dt><dd><a href="11.html">第一章</a></dd></dl></div>'
        chapter = '<div class="article"><h2>第一章</h2><p>实际解析正文</p><p>第二段</p></div>'
        with test_directory() as temporary:
            engine = NovelDownloader(temporary, api_url='', api_key='')
            book = engine.resolve_book('https://www.tianyabooks.com/cn/example/')
            self.assertEqual(split_ref(book['id']), ('tianyabooks', 'cn-example'))
            with patch.object(TianyabooksFetcher, 'fetch', new_callable=AsyncMock, side_effect=[directory, chapter]) as fetch:
                catalog = engine.catalog(book['id'])
                downloaded = engine.download(book['id'], [catalog['chapters'][0]['id']])
            self.assertEqual(downloaded[0]['text'], '实际解析正文\n第二段')
            self.assertEqual(fetch.call_args_list[0].args[0], 'https://www.tianyabooks.com/cn/example/')
            self.assertEqual(fetch.call_args_list[1].args[0], 'https://www.tianyabooks.com/cn/example/11.html')
            with self.assertRaises(ValueError):
                engine.resolve_book('https://user:password@www.tianyabooks.com/cn/example/')
            with self.assertRaises(ValueError):
                engine.resolve_book('http://127.0.0.1/private')

    def test_partial_search_timeout_does_not_discard_other_source(self):
        from novel_downloader.plugins import registrar
        class Good:
            site_name = 'alpha'
            nsfw = False
            def __init__(self, session):
                pass
            async def search(self, keyword, limit):
                return [{'book_id': '100', 'title': keyword}]
        class Bad(Good):
            site_name = 'beta'
            async def search(self, keyword, limit):
                raise TimeoutError()
        provider = PluginSources(Path(__file__).parent)
        provider._sites = FixtureSources().sites()
        with patch.object(registrar, 'get_searcher_classes', return_value=[Good, Bad]):
            books, warnings = asyncio.run(provider.search('测试小说'))
        self.assertEqual(len(books), 1)
        self.assertEqual(warnings[0]['sourceId'], 'beta')


if __name__ == '__main__':
    unittest.main()
