"""ScroSync scrobbler for Kodi: start/pause/stop with the library's show-level ids."""
import ipaddress
import json
import urllib.error
import urllib.parse
import urllib.request

import xbmc
import xbmcaddon
import xbmcgui

ADDON = xbmcaddon.Addon()


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """A followed redirect would hand the token to another address and turn the POST into a GET."""

    def redirect_request(self, *args):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def is_plain(server):
    """True if the token would cross the internet unencrypted."""
    url = urllib.parse.urlsplit(server)
    host = url.hostname or ""
    if url.scheme != "http":
        return False
    try:
        return ipaddress.ip_address(host).is_global
    except ValueError:
        return "." in host and not host.endswith((".local", ".lan", ".home", ".internal", ".home.arpa", ".localhost"))


def rpc(method, params):
    return json.loads(xbmc.executeJSONRPC(json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}))).get("result", {})


def identify(tag):
    kind = tag.getMediaType()
    if kind == "movie":
        return {"type": "movie", "tmdbId": _int(tag.getUniqueID("tmdb")), "imdbId": tag.getUniqueID("imdb") or None, "title": tag.getTitle()}
    if kind == "episode":
        # Episode unique ids identify the episode; ScroSync wants the SHOW's ids plus season/episode.
        show = {}
        if tag.getDbId() > 0:
            ep = rpc("VideoLibrary.GetEpisodeDetails", {"episodeid": tag.getDbId(), "properties": ["tvshowid"]}).get("episodedetails", {})
            if ep.get("tvshowid"):
                show = rpc("VideoLibrary.GetTVShowDetails", {"tvshowid": ep["tvshowid"], "properties": ["uniqueid"]}).get("tvshowdetails", {}).get("uniqueid", {})
        return {"type": "episode", "tmdbId": _int(show.get("tmdb")), "imdbId": show.get("imdb"), "tvdbId": _int(show.get("tvdb")),
                "season": tag.getSeason(), "episode": tag.getEpisode(), "title": tag.getTVShowTitle()}
    return None


def _int(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


class Scrobbler(xbmc.Player):
    def __init__(self):
        super().__init__()
        self.item = None
        self.pct = 0.0
        self.told = set()

    def tell(self, server, message):
        """Shows a settings problem once per server address."""
        if (server, message) not in self.told:
            self.told.add((server, message))
            xbmcgui.Dialog().notification("ScroSync", ADDON.getLocalizedString(message), xbmcgui.NOTIFICATION_WARNING, 8000)

    def send(self, action, pct):
        server, token = ADDON.getSetting("server").rstrip("/"), ADDON.getSetting("token")
        if not self.item or not server or not token:
            return
        body = dict(self.item, progress=round(max(0.0, min(100.0, pct)), 1), source="kodi")
        try:
            if is_plain(server):
                self.tell(server, 32003)
            req = urllib.request.Request(server + "/api/v1/scrobble/" + action, data=json.dumps(body).encode(), method="POST",
                                         headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"})
            OPENER.open(req, timeout=10).close()
        except Exception as e:  # never break playback over a scrobble
            xbmc.log("ScroSync: %s failed: %s" % (action, e), xbmc.LOGWARNING)
            if isinstance(e, urllib.error.HTTPError) and 300 <= e.code < 400:
                self.tell(server, 32004)

    def progress(self):
        try:
            total = self.getTotalTime()
            return self.getTime() / total * 100 if total > 0 else self.pct
        except RuntimeError:
            return self.pct

    def onAVStarted(self):
        self.item = identify(self.getVideoInfoTag()) if self.isPlayingVideo() else None
        self.pct = self.progress()
        self.send("start", self.pct)

    def onPlayBackPaused(self):
        self.pct = self.progress()
        self.send("pause", self.pct)

    def onPlayBackResumed(self):
        self.send("start", self.progress())

    def onPlayBackStopped(self):
        self.send("stop", self.pct)
        self.item = None

    def onPlayBackEnded(self):
        self.send("stop", 100.0)
        self.item = None


if __name__ == "__main__":
    player = Scrobbler()
    monitor = xbmc.Monitor()
    while not monitor.waitForAbort(10):
        if player.item and player.isPlayingVideo():
            player.pct = player.progress()  # remembered for onPlayBackStopped, when the player can no longer be asked
