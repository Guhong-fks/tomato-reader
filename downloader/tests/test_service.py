from pathlib import Path
import sys
import shutil
import time
import uuid
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core import DownloadError, NovelDownloader
from server import create_app


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.temp = Path(__file__).parent / f'.test-{uuid.uuid4().hex}'
        self.temp.mkdir()
        self.addCleanup(self.cleanup_data)
        self.engine = NovelDownloader(self.temp, api_url='https://novels.test', api_key='')
        self.directory = {'title': '测试小说', 'chapters': [
            {'id': '11', 'title': '同名章'}, {'id': '12', 'title': '同名章'}, {'id': '13', 'title': '新章节'},
        ]}
        self.engine.catalog = lambda _book_id: self.directory
        self.fetch = patch.object(self.engine, 'fetch_chapter', side_effect=lambda item: '正文 ' + item).start()
        self.addCleanup(patch.stopall)
        self.client = create_app(downloader=self.engine).test_client()

    def cleanup_data(self):
        target = self.temp.resolve()
        if target.parent != Path(__file__).resolve().parent or not target.name.startswith('.test-'):
            raise RuntimeError('Unexpected test cleanup path')
        for attempt in range(3):
            try:
                shutil.rmtree(target)
                return
            except FileNotFoundError:
                return
            except OSError:
                if attempt == 2:
                    raise
                time.sleep(0.05)

    def download(self, ids, book_id='100'):
        return self.client.post(f'/api/books/{book_id}/download', json={'chapterIds': ids})

    def test_reader_api_and_no_webpage(self):
        self.assertEqual(self.client.get('/').status_code, 404)
        self.assertEqual(self.client.get('/static/js/main.js').status_code, 404)
        self.assertEqual(self.client.get('/api/health').json['service'], 'tomato-downloader')
        self.engine.search = lambda query: {'data': [{'book_id': '100', 'book_name': query}]}
        self.assertEqual(self.client.get('/api/search?q=测试').json['data'][0]['book_id'], '100')
        self.assertEqual(len(self.client.get('/api/books/100/chapters').json['chapters']), 3)

    def test_search_catalog_and_chapter_use_only_third_party_host(self):
        search = Mock()
        search.json.return_value = {'code': 200, 'data': {'search_tabs': [{'data': [
            {'book_data': [{'book_id': '100', 'book_name': '测试小说'}]},
        ]}]}}
        detail = Mock()
        detail.json.return_value = {'code': 200, 'data': {'data': {
            'book_name': '测试小说',
        }}}
        directory = Mock()
        directory.json.return_value = {'code': 200, 'data': {'data': {
            'chapterListWithVolume': [[
                {'itemId': '11', 'title': '第一章'}, {'itemId': '12', 'title': '第二章'},
            ]],
        }}}
        body = Mock()
        body.json.return_value = {'code': 200, 'data': {'content': '<p>第三方正文</p>'}}
        del self.engine.catalog
        with patch.object(self.engine, 'request', side_effect=[search, detail, directory, body]) as request:
            self.engine.search('测试小说')
            catalog = self.engine.catalog('100')
            text = NovelDownloader.fetch_chapter(self.engine, '11')
        self.assertEqual(catalog['title'], '测试小说')
        self.assertEqual(catalog['chapters'], [
            {'id': '11', 'title': '第一章'}, {'id': '12', 'title': '第二章'},
        ])
        self.assertEqual(text, '第三方正文')
        urls = [call.args[0] for call in request.call_args_list]
        self.assertEqual(len(urls), 4)
        self.assertTrue(all(url.startswith('https://novels.test/') for url in urls))
        self.assertEqual([urlsplit(url).path for url in urls], ['/api/search', '/api/detail', '/api/book', '/api/raw_full'])
        self.assertEqual(parse_qs(urlsplit(urls[0]).query), {'key': ['测试小说'], 'offset': ['0']})
        self.assertEqual(parse_qs(urlsplit(urls[1]).query), {'book_id': ['100']})
        self.assertEqual(parse_qs(urlsplit(urls[2]).query), {'book_id': ['100']})
        self.assertEqual(parse_qs(urlsplit(urls[3]).query), {'item_id': ['11']})

    def test_configuration_environment_and_header_authentication(self):
        with patch.dict('os.environ', {'TOMATO_API_URL': 'https://private.test/novels/',
                                     'TOMATO_API_KEY': 'test-secret', 'TOMATO_API_KEY_HEADER': 'Authorization',
                                     'TOMATO_API_KEY_PREFIX': 'Bearer'}):
            engine = NovelDownloader(self.temp)
        self.assertEqual(engine.api_url, 'https://private.test/novels')
        response = Mock(status_code=200, text='{}')
        response.json.return_value = {'code': 200, 'data': {}}
        with patch('core.http.get', return_value=response) as get:
            engine.search('书名 & 作者')
        self.assertEqual(get.call_args.kwargs['headers']['Authorization'], 'Bearer test-secret')
        self.assertFalse(get.call_args.kwargs['allow_redirects'])
        url = get.call_args.args[0]
        self.assertEqual(urlsplit(url).path, '/novels/api/search')
        self.assertNotIn('test-secret', url)
        self.assertEqual(parse_qs(urlsplit(url).query)['key'], ['书名 & 作者'])
        health = create_app(downloader=engine).test_client().get('/api/health')
        self.assertTrue(health.json['upstreamConfigured'])
        self.assertNotIn(b'test-secret', health.data)
        with patch.object(engine, 'search', side_effect=DownloadError('bad test-secret')):
            error = create_app(downloader=engine).test_client().get('/api/search?q=test')
        self.assertEqual(error.status_code, 502)
        self.assertNotIn(b'test-secret', error.data)

    def test_missing_and_invalid_api_configuration(self):
        engine = NovelDownloader(self.temp, api_url='', api_key='')
        client = create_app(downloader=engine).test_client()
        self.assertFalse(client.get('/api/health').json['upstreamConfigured'])
        with patch('core.http.get') as get:
            self.assertEqual(client.get('/api/search?q=test').status_code, 502)
            get.assert_not_called()
        for url in ['file:///books', 'https://user:key@host', 'https://host?key=secret',
                    'https://host#secret', 'https://host:invalid', 'https://host:0', 'http://', 'https://host\\bad']:
            with self.subTest(url=url), self.assertRaises(ValueError):
                NovelDownloader(self.temp, api_url=url, api_key='')

    def test_upstream_invalid_json_and_redirects_do_not_save(self):
        response = Mock(status_code=302, text='redirect')
        with patch('core.http.get', return_value=response) as get, self.assertRaises(DownloadError):
            self.engine.search('test')
        self.assertFalse(get.call_args.kwargs['allow_redirects'])
        for payload in [[], {'code': 403, 'message': '没有权限'}, {'code': 200, 'data': {}}]:
            response.json.return_value = payload
            with patch.object(self.engine, 'request', return_value=response), patch('core.time.sleep'):
                with self.assertRaises(DownloadError):
                    NovelDownloader.fetch_chapter(self.engine, '11')
        response.json.side_effect = ValueError('not json')
        with patch.object(self.engine, 'request', return_value=response), self.assertRaisesRegex(DownloadError, 'JSON'):
            self.engine.search('test')
        self.assertFalse((self.engine.root / '100.txt').exists())

    def test_raw_full_cleaning_preserves_inline_text_and_removes_voice(self):
        html = '<script>noise</script><p>第一<span>段</span>内容</p><div class="novel-fm-asr"><p>语音广告</p></div>' \
               '<p>{!-- PGC_VOICE: ignored\n metadata --}第二段</p><style>noise</style>'
        self.assertEqual(self.engine.decode(html), '第一段内容\n\n第二段')

    def test_update_same_file_no_duplicates_after_restart(self):
        self.assertEqual(self.download(['11', '12']).status_code, 200)
        path = self.engine.root / '100.txt'
        before = path.read_text(encoding='utf-8')
        self.assertEqual(self.client.post('/api/books/100/update').json['count'], 1)
        after = path.read_text(encoding='utf-8')
        self.assertTrue(after.startswith(before.rstrip()))
        self.assertEqual(after.count('=== TOMATO_CHAPTER:'), 3)
        self.assertEqual(self.client.post('/api/books/100/update').json['count'], 0)
        self.assertEqual(after, path.read_text(encoding='utf-8'))
        restarted = NovelDownloader(self.temp)
        restarted.catalog = lambda _: self.directory
        restarted.fetch_chapter = lambda _: self.fail('Cached chapter was downloaded again')
        self.assertTrue(restarted.download('100', ['11'])[0]['cached'])
        with self.client.get('/api/books/100/file') as response:
            self.assertEqual(response.data.decode(), after)

    def test_invalid_ids_and_wrong_book_never_written(self):
        for ids in [None, [], ['../outside'], [11], ['999'], ['11', '11']]:
            self.assertEqual(self.download(ids).status_code, 400)
        self.assertFalse((self.engine.root / '100.txt').exists())
        self.assertEqual(self.client.post('/api/books/abc/download', json={'chapterIds': ['11']}).status_code, 400)

    def test_partial_failure_keeps_completed_cache_and_original_txt(self):
        self.download(['11'])
        original = (self.engine.root / '100.txt').read_text(encoding='utf-8')
        self.fetch.side_effect = DownloadError('网络失败')
        self.assertEqual(self.download(['12']).status_code, 502)
        self.assertEqual((self.engine.root / '100.txt').read_text(encoding='utf-8'), original)
        self.fetch.side_effect = lambda chapter: '正文 ' + chapter
        self.assertTrue(self.download(['11']).json['chapters'][0]['cached'])

    def test_export_failure_is_recoverable_from_cache(self):
        with patch('core.os.replace', side_effect=OSError('磁盘失败')):
            self.assertEqual(self.download(['11']).status_code, 502)
        self.fetch.side_effect = lambda _: self.fail('Cache was lost after export failure')
        self.assertEqual(self.download(['11']).status_code, 200)
        self.assertTrue((self.engine.root / '100.txt').exists())

    def test_range_update_only_downloads_following_chapters(self):
        self.download(['12'])
        self.assertEqual(self.client.post('/api/books/100/update').json['count'], 1)
        text = (self.engine.root / '100.txt').read_text(encoding='utf-8')
        self.assertNotIn('正文 11', text)
        self.assertEqual(text.count('=== TOMATO_CHAPTER:'), 2)

    def test_same_titles_in_different_books_do_not_overwrite(self):
        self.download(['11'], '100')
        self.download(['12'], '200')
        self.assertIn('正文 11', (self.engine.root / '100.txt').read_text(encoding='utf-8'))
        self.assertIn('正文 12', (self.engine.root / '200.txt').read_text(encoding='utf-8'))

    def test_font_decoding_and_unknown_character_check(self):
        self.assertEqual(self.engine.decode('正文 <真实字符>', html=False), '正文 <真实字符>')
        self.assertEqual(self.engine.decode('<p>\ue3e9家</p>'), '在家')
        with self.assertRaises(DownloadError):
            self.engine.decode('<p>\ue3e9</p>', 'font-family: abcdef123456')
        with self.assertRaises(DownloadError):
            self.engine.decode('<p>\uf000</p>')

    def test_retry_and_captcha_stop(self):
        with patch.object(self.engine, 'request', side_effect=OSError('offline')) as request, patch('core.time.sleep'):
            with self.assertRaises(DownloadError):
                NovelDownloader.fetch_chapter(self.engine, '11')
            self.assertEqual(request.call_count, 3)
        with patch.object(self.engine, 'request', side_effect=DownloadError('验证码')) as request:
            with self.assertRaises(DownloadError):
                NovelDownloader.fetch_chapter(self.engine, '11')
            self.assertEqual(request.call_count, 1)


if __name__ == '__main__':
    unittest.main()
