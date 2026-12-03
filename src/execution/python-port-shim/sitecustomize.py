import os

_port = os.environ.get("PORT")
if _port:
    from http.server import HTTPServer

    _orig = HTTPServer.__init__

    def _init(self, server_address, RequestHandlerClass, bind_and_activate=True):
        host = server_address[0]
        _orig(self, (host, int(_port)), RequestHandlerClass, bind_and_activate)

    HTTPServer.__init__ = _init
