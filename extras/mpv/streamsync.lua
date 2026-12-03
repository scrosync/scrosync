-- StreamSync scrobbler for mpv.
-- Install: copy to ~/.config/mpv/scripts/ and create ~/.config/mpv/script-opts/streamsync.conf with
--   server=https://streamsync.example.com
--   token=<SCROBBLE_API integration token from StreamSync settings>
-- The item is identified from the file name ("Show.Name.S01E02..." or "Movie Name (1999)"); the server picks the
-- top TMDB match. The token is passed to curl on stdin, never on the command line.
local mp = require 'mp'
local utils = require 'mp.utils'
local options = require 'mp.options'

local opts = { server = '', token = '' }
options.read_options(opts, 'streamsync')

local item, last_pct = nil, 0

local function post(action, pct)
  if not item or opts.server == '' or opts.token == '' then return end
  local body = { type = item.type, title = item.title, season = item.season, episode = item.episode,
                 progress = math.floor(math.max(0, math.min(100, pct or 0)) * 10) / 10, source = 'mpv' }
  mp.command_native_async({
    name = 'subprocess', playback_only = false, capture_stdout = true,
    args = { 'curl', '-sS', '--max-time', '10', '-X', 'POST', '-H', '@-', '--data-binary', utils.format_json(body),
             opts.server:gsub('/+$', '') .. '/api/v1/scrobble/' .. action },
    stdin_data = 'Authorization: Bearer ' .. opts.token .. '\nContent-Type: application/json\n',
  }, function() end)
end

local function parse(name)
  local base = name:gsub('%.[^.]+$', ''):gsub('[._]', ' ')
  local show, s, e = base:match('^(.-)%s*[-%s]*[Ss](%d+)%s*[Ee](%d+)')
  if show and show ~= '' then
    return { type = 'episode', title = show, season = tonumber(s), episode = tonumber(e) }
  end
  local title = base:match('^(.-)%s*[%(%[]?%f[%d]%d%d%d%d%f[%D]') or base
  return { type = 'movie', title = title }
end

mp.register_event('file-loaded', function()
  item, last_pct = parse(mp.get_property('filename') or ''), 0
  post('start', mp.get_property_number('percent-pos', 0))
end)

mp.observe_property('percent-pos', 'number', function(_, v) if v then last_pct = v end end)

mp.observe_property('pause', 'bool', function(_, paused)
  if item then post(paused and 'pause' or 'start', last_pct) end
end)

mp.register_event('end-file', function(ev)
  post('stop', ev.reason == 'eof' and 100 or last_pct)
  item = nil
end)
