"""独立可用性核验主机：与发布站完全隔离的静态目录。

与标准库 http.server 的差别：
  - 为 .vtt 显式给出 text/vtt，保证 Chromium 原生 TextTrack 按 WebVTT 加载；
  - 支持媒体 Range 请求（206），避免浏览器探测音轨时中断请求。
"""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from functools import partial
from pathlib import Path
import argparse
import os
import re


class VttHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def guess_type(self, path):
        if path.lower().endswith('.vtt'):
            return 'text/vtt; charset=utf-8'
        return super().guess_type(path)

    def do_GET(self):
        media = Path(self.directory) / 'replay.wav'
        if self.path != '/replay.wav' or not self.headers.get('Range'):
            return super().do_GET()
        length = media.stat().st_size
        match = re.fullmatch(r'bytes=(\d+)-(\d*)', self.headers['Range'])
        if not match or int(match[1]) >= length:
            self.send_response(416)
            self.send_header('Content-Range', f'bytes */{length}')
            self.end_headers()
            return
        start = int(match[1])
        stop = min(int(match[2]), length - 1) if match[2] else length - 1
        if stop < start:
            self.send_error(416)
            return
        self.send_response(206)
        self.send_header('Content-Type', 'audio/wav')
        self.send_header('Accept-Ranges', 'bytes')
        self.send_header('Content-Range', f'bytes {start}-{stop}/{length}')
        self.send_header('Content-Length', str(stop - start + 1))
        self.end_headers()
        try:
            with media.open('rb') as stream:
                stream.seek(start)
                self.wfile.write(stream.read(stop - start + 1))
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            return


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8903)
    parser.add_argument('--dir', required=True)
    args = parser.parse_args()
    handler = partial(VttHandler, directory=os.path.abspath(args.dir))
    with ThreadingHTTPServer(('127.0.0.1', args.port), handler) as server:
        print(f'http://127.0.0.1:{args.port}/', flush=True)
        server.serve_forever()
