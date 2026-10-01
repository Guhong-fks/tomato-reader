"""Reader-owned JSON API; no webpage routes or websocket dependencies."""
import argparse
import os
from pathlib import Path

from flask import Flask, jsonify, request, send_file
from werkzeug.exceptions import HTTPException

from core import DEFAULT_API_URL, NovelDownloader


def create_app(data_dir=None, downloader=None, api_url=None):
    app = Flask(__name__, static_folder=None)
    app.config['MAX_CONTENT_LENGTH'] = 64 * 1024
    engine = downloader or NovelDownloader(data_dir or Path(__file__).parent / 'data', api_url=api_url)

    @app.errorhandler(Exception)
    def error(exc):
        if isinstance(exc, HTTPException):
            status = exc.code
        elif isinstance(exc, ValueError):
            status = 400
        else:
            status = 502
        message = str(exc)
        if engine.api_key:
            message = message.replace(engine.api_key, '[已隐藏]')
        app.logger.warning('Downloader request failed: %s', message)
        return jsonify(error=message), status

    @app.get('/api/health')
    def health():
        return jsonify(service='tomato-downloader', version=1, upstreamConfigured=bool(engine.api_url),
                       multiSource=True)

    @app.get('/api/sources')
    def sources():
        return jsonify(sources=engine.source_list())

    @app.get('/api/resolve')
    def resolve():
        return jsonify(engine.resolve_book(request.args.get('url', '')))

    @app.get('/api/search')
    def search():
        query = request.args.get('q', '').strip()
        if not query or len(query) > 200:
            raise ValueError('请输入 1–200 个字符的书名或作者')
        source = request.args.get('source')
        return jsonify(engine.discover(query, source)) if source else jsonify(engine.search(query))

    @app.get('/api/books/<book_id>/chapters')
    def catalog(book_id):
        return jsonify(engine.catalog(book_id))

    @app.post('/api/books/<book_id>/download')
    def download(book_id):
        payload = request.get_json()
        if not isinstance(payload, dict):
            raise ValueError('请求正文必须是 JSON 对象')
        return jsonify(chapters=engine.download(book_id, payload.get('chapterIds')))

    @app.post('/api/books/<book_id>/update')
    def update(book_id):
        return jsonify(count=engine.update(book_id))

    @app.get('/api/books/<book_id>/file')
    def file(book_id):
        engine.validate_id(book_id)
        path = engine.file_path(book_id)
        if not path.exists():
            return jsonify(error='小说尚未下载'), 404
        return send_file(path, as_attachment=True, download_name=f'{book_id}.txt', mimetype='text/plain')

    return app


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='番茄阅读器下载与更新服务')
    parser.add_argument('--host', default='0.0.0.0')
    parser.add_argument('--port', type=int, default=5000)
    parser.add_argument('--data-dir', default=str(Path(__file__).parent / 'data'))
    parser.add_argument('--api-url', default=os.environ.get('TOMATO_API_URL', DEFAULT_API_URL), help='第三方 API 根地址，也可设置 TOMATO_API_URL')
    args = parser.parse_args()
    from waitress import serve
    serve(create_app(args.data_dir, api_url=args.api_url), host=args.host, port=args.port, threads=4)
