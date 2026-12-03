"""StreamSync scrobbler for Kodi: start/pause/stop with the library's show-level ids."""
import json
import urllib.request

import xbmc
import xbmcaddon

ADDON = xbmcaddon.Addon()


def rpc(method, params):
    return json.loads(xbmc.executeJSONRPC(json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}))).get("result", {})


def identify(tag):
    kind = tag.getMediaType()
    if kind == "movie":
        return {"type": "movie", "tmdbId": _int(tag.getUniqueID("tmdb")), "imdbId": tag.getUniqueID("imdb") or None, "title": tag.getTitle()}
    if kind == "episode":
        # Episode unique ids identify the episode; StreamSync wants the SHOW's ids plus season/episode.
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

    def send(self, action, pct):
        server, token = ADDON.getSetting("server").rstrip("/"), ADDON.getSetting("token")
        if not self.item or not server or not token:
            return
        body = dict(self.item, progress=round(max(0.0, min(100.0, pct)), 1), source="kodi")
        req = urllib.request.Request(server + "/api/v1/scrobble/" + action, data=json.dumps(body).encode(), method="POST",
                                     headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"})
        try:
            urllib.request.urlopen(req, timeout=10).close()
        except Exception as e:  # never break playback over a scrobble
            xbmc.log("StreamSync: %s failed: %s" % (action, e), xbmc.LOGWARNING)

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
