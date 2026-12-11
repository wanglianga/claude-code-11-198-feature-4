from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
import argparse
import re


class CaptionHost(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_GET(self):
        media = Path(self.directory) / 'replay.wav'
        if self.path != '/replay.wav' or not self.headers.get('Range'):
            return super().do_GET()
        length = media.stat().st_size
        match = re.fullmatch(r'bytes=(\d+)-(\d*)',self.headers['Range'])
        if not match or int(match[1]) >= length:
            self.send_response(416)
            self.send_header('Content-Range',f'bytes */{length}')
            self.end_headers()
            return
        start = int(match[1])
        stop = min(int(match[2]),length-1) if match[2] else length-1
        if stop < start:
            self.send_error(416)
            return
        self.send_response(206)
        self.send_header('Content-Type','audio/wav')
        self.send_header('Accept-Ranges','bytes')
        self.send_header('Content-Range',f'bytes {start}-{stop}/{length}')
        self.send_header('Content-Length',str(stop-start+1))
        self.end_headers()
        try:
            with media.open('rb') as stream:
                stream.seek(start)
                self.wfile.write(stream.read(stop-start+1))
        except (BrokenPipeError,ConnectionResetError,ConnectionAbortedError):
            return


@contextmanager
def host(directory):
    handler = partial(CaptionHost,directory=str(directory))
    with ThreadingHTTPServer(('127.0.0.1',0),handler) as server:
        thread = Thread(target=server.serve_forever,daemon=True)
        thread.start()
        try:
            yield f'http://127.0.0.1:{server.server_port}/'
        finally:
            server.shutdown()
            thread.join()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port',type=int,default=8765)
    args = parser.parse_args()
    directory = Path(__file__).resolve().parent/'dist'
    with ThreadingHTTPServer(('127.0.0.1',args.port),partial(CaptionHost,directory=str(directory))) as server:
        print(f'http://127.0.0.1:{args.port}/',flush=True)
        server.serve_forever()
