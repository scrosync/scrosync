-- ScroSync scrobbler for mpv.
-- Install: copy to ~/.config/mpv/scripts/ and create ~/.config/mpv/script-opts/scrosync.conf with
--   server=https://scrosync.example.com
--   token=<SCROBBLE_API integration token from ScroSync settings>
-- The item is identified from the file name ("Show.Name.S01E02..." or "Movie Name (1999)"); the server picks the
-- top TMDB match. The token is passed to curl on stdin, never on the command line.
local mp = require 'mp'
local msg = require 'mp.msg'
local utils = require 'mp.utils'
local options = require 'mp.options'

local opts = { server = '', token = '' }
options.read_options(opts, 'scrosync')

local item, last_pct, shown = nil, 0, nil

-- One message on screen per problem and file; all of them in the log.
local function report(result, title)
  local code = (result.stdout or ''):match('(%d%d%d)$')
  if result.killed_by_us or (code and code:match('^2')) then return end
  local text = 'cannot reach the server.'
  if code == '401' then text = 'the token is not valid. Create a new one in ScroSync under You > Integrations.'
  elseif code == '402' then text = 'the trial or subscription has ended, so plays are not saved.'
  elseif code == '422' then text = 'no match for "' .. title .. '". This play is not saved.'
  elseif code and code:match('^3') then text = 'the server address redirects. Set server to the address it leads to.'
  elseif code and code ~= '000' then text = 'the server answered with error ' .. code .. '.' end
  msg.warn(text)
  if shown ~= text then mp.osd_message('ScroSync: ' .. text, 6) end
  shown = text
end

local function post(action, pct)
  if not item or opts.server == '' or opts.token == '' then return end
  local body = { type = item.type, title = item.title, season = item.season, episode = item.episode,
                 progress = math.floor(math.max(0, math.min(100, pct or 0)) * 10) / 10, source = 'mpv' }
  mp.command_native_async({
    name = 'subprocess', playback_only = false, capture_stdout = true,
    args = { 'curl', '-sS', '--max-time', '10', '-w', '\n%{http_code}', '-X', 'POST', '-H', '@-', '--data-binary', utils.format_json(body),
             opts.server:gsub('/+$', '') .. '/api/v1/scrobble/' .. action },
    stdin_data = 'Authorization: Bearer ' .. opts.token .. '\nContent-Type: application/json\n',
  }, function(_, result) report(result or {}, body.title) end)
end

-- A bracketed year ends the title; else the first plain one, or the later of two in a row ("Blade Runner 2049 2017").
local function movie_title(base)
  local bracketed = base:match('^(%S.-)%s*[%(%[]%d%d%d%d[%)%]]')
  if bracketed then return bracketed end
  local latest, cut, stop = tonumber(os.date('%Y')) + 1, nil, nil
  for from, year, to in (base .. ' '):gmatch('%f[%w]()(%d%d%d%d)()%f[%s%)%]]') do
    local y = tonumber(year)
    if from > 1 and y >= 1900 and y <= latest and (not cut or from == stop + 1) then cut, stop = from, to end
  end
  local title = cut and base:sub(1, cut - 1) or base:match('^(%S.-)[%s%-]+[%(%[]?%d%d%d%d?[ipx]') or base
  return (title:gsub('[%s%(%[%-]+$', ''))
end

local function parse(name)
  local base = name:gsub('%.[^.]+$', ''):gsub('[._]', ' ')
  local show, s, e = base:match('^(.-)%s*[-%s]*[Ss](%d+)%s*[Ee](%d+)')
  if show and show ~= '' then
    return { type = 'episode', title = show, season = tonumber(s), episode = tonumber(e) }
  end
  return { type = 'movie', title = movie_title(base) }
end

mp.register_event('file-loaded', function()
  item, last_pct, shown = parse(mp.get_property('filename') or ''), 0, nil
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
