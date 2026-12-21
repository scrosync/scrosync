package com.streamsync;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

/** Canned TMDB responses, keyed by "path?decoded-query". Show 1399 (2 seasons), movie 603, one /find hit. */
final class TmdbStub {

    static final AtomicInteger REQUESTS = new AtomicInteger();

    private static final Map<String, String> ROUTES = new java.util.HashMap<>(Map.of(
            "/tv/1399?append_to_response=external_ids", """
                    {"id":1399,"name":"Game of Thrones","poster_path":"/got.jpg","first_air_date":"2011-04-17","episode_run_time":[60],
                     "genres":[{"id":18,"name":"Drama"},{"id":10765,"name":"Sci-Fi & Fantasy"}],
                     "seasons":[{"season_number":0},{"season_number":1},{"season_number":2}],
                     "next_episode_to_air":{"season_number":2,"episode_number":3,"air_date":"2099-01-01","name":"Future"},
                     "external_ids":{"imdb_id":"tt0944947","tvdb_id":121361}}""",
            "/tv/1399?append_to_response=season/0,season/1,season/2", """
                    {"season/0":{"episodes":[{"season_number":0,"episode_number":1,"air_date":"2010-12-05","name":"Special","runtime":15}]},
                     "season/1":{"episodes":[
                        {"season_number":1,"episode_number":1,"air_date":"2011-04-17","name":"Winter Is Coming","runtime":62,"still_path":"/s1e1.jpg","overview":"Ned is asked to serve."},
                        {"season_number":1,"episode_number":2,"air_date":"2011-04-24","name":"The Kingsroad","runtime":56},
                        {"season_number":1,"episode_number":3,"air_date":"2011-05-01","name":"Lord Snow","runtime":58}]},
                     "season/2":{"episodes":[
                        {"season_number":2,"episode_number":1,"air_date":"2012-04-01","name":"The North Remembers","runtime":53},
                        {"season_number":2,"episode_number":2,"air_date":"2012-04-08","name":"The Night Lands","runtime":54},
                        {"season_number":2,"episode_number":3,"air_date":"2099-01-01","name":"Future","runtime":50}]}}""",
            "/movie/603?append_to_response=external_ids", """
                    {"id":603,"title":"The Matrix","poster_path":"/matrix.jpg","release_date":"1999-03-30","runtime":136,
                     "genres":[{"id":878,"name":"Science Fiction"}],"external_ids":{"imdb_id":"tt0133093"}}""",
            "/find/tt1480055?external_source=imdb_id", """
                    {"movie_results":[],"tv_results":[],"tv_episode_results":[{"id":63056,"show_id":1399,"season_number":1,"episode_number":1}]}""",
            "/find/tt0133093?external_source=imdb_id", """
                    {"movie_results":[{"id":603}],"tv_results":[],"tv_episode_results":[]}""",
            "/find/tt0944947?external_source=imdb_id", """
                    {"movie_results":[],"tv_results":[{"id":1399}],"tv_episode_results":[]}""",
            "/search/movie?query=The Matrix", """
                    {"results":[{"id":603,"title":"The Matrix","release_date":"1999-03-30"}]}"""));

    static {
        // Episode-level TVDB id (as Emby/Jellyfin send) and show-level TVDB id.
        ROUTES.put("/find/3254641?external_source=tvdb_id", """
                {"movie_results":[],"tv_results":[],"tv_episode_results":[{"id":63057,"show_id":1399,"season_number":1,"episode_number":2}]}""");
        ROUTES.put("/find/121361?external_source=tvdb_id", """
                {"movie_results":[],"tv_results":[{"id":1399}],"tv_episode_results":[]}""");
        // Show 1400 airs its next episode three days from now, for calendar tests.
        ROUTES.put("/tv/1400?append_to_response=external_ids", """
                {"id":1400,"name":"Soon Show","poster_path":"/soon.jpg","first_air_date":"2020-01-01","episode_run_time":[30],"genres":[],
                 "seasons":[{"season_number":1}],"external_ids":{"imdb_id":"tt1400000"}}""");
        ROUTES.put("/tv/1400?append_to_response=season/1", """
                {"season/1":{"episodes":[
                   {"season_number":1,"episode_number":1,"air_date":"2020-01-01","name":"Pilot","runtime":30},
                   {"season_number":1,"episode_number":2,"air_date":"%s","name":"Soon","runtime":30}]}}""".formatted(java.time.LocalDate.now().plusDays(3)));
        // Search-tab people: person search, person detail with combined credits, weekly trending.
        ROUTES.put("/search/person?query=Brad Pitt", """
                {"results":[{"id":287,"name":"Brad Pitt","profile_path":"/kU3B75.jpg","known_for_department":"Acting",
                 "known_for":[{"id":550,"media_type":"movie","title":"Fight Club"},{"id":655,"media_type":"tv","name":"Growing Pains"}]}]}""");
        ROUTES.put("/person/287?append_to_response=combined_credits", """
                {"id":287,"name":"Brad Pitt","profile_path":"/kU3B75.jpg","biography":"Brad Pitt is an American actor.",
                 "combined_credits":{
                  "cast":[{"id":550,"media_type":"movie","title":"Fight Club","release_date":"1999-10-15","poster_path":"/fight.jpg","character":"Tyler Durden"},
                          {"id":1399,"media_type":"tv","name":"Game of Thrones","first_air_date":"2011-04-17","poster_path":"/got.jpg","character":"Himself"}],
                  "crew":[{"id":603,"media_type":"movie","title":"The Matrix","release_date":"1999-03-30","job":"Director"},
                          {"id":999,"media_type":"movie","title":"Soundcheck","release_date":"2001-01-01","job":"Sound"},
                          {"id":550,"media_type":"movie","title":"Fight Club","release_date":"1999-10-15","job":"Director"}]}}""");
        // Show 1401 is Korean: English episode names are TMDB placeholders, the Korean call has the real ones.
        ROUTES.put("/tv/1401?append_to_response=external_ids", """
                {"id":1401,"name":"My Show","original_language":"ko","poster_path":"/ko.jpg","first_air_date":"2023-08-04","genres":[],
                 "seasons":[{"season_number":1}],"external_ids":{}}""");
        ROUTES.put("/tv/1401?append_to_response=season/1", """
                {"season/1":{"episodes":[{"season_number":1,"episode_number":1,"air_date":"2023-08-04","name":"Episode 1"},
                                         {"season_number":1,"episode_number":2,"air_date":"2023-08-05","name":"Episode 2"}]}}""");
        ROUTES.put("/tv/1401?append_to_response=season/1&language=ko", """
                {"season/1":{"episodes":[{"season_number":1,"episode_number":1,"name":"첫 만남","overview":"두 사람이 만난다."},
                                         {"season_number":1,"episode_number":2,"name":"Episode 2"}]}}""");
        // Title page and episode sheet details.
        ROUTES.put("/tv/1399?append_to_response=aggregate_credits,videos,content_ratings,external_ids", """
                {"overview":"Nine noble families fight.","tagline":"Winter is coming.","backdrop_path":"/back.jpg","status":"Ended",
                 "original_name":"Game of Thrones","vote_average":8.456,"vote_count":25000,"number_of_seasons":8,"number_of_episodes":73,
                 "networks":[{"name":"HBO"}],"created_by":[{"id":9813,"name":"David Benioff"}],
                 "aggregate_credits":{"cast":[{"id":22970,"name":"Peter Dinklage","profile_path":"/pd.jpg","total_episode_count":67,"roles":[{"character":"Tyrion Lannister"}]}]},
                 "videos":{"results":[{"site":"YouTube","type":"Teaser","key":"tease"},{"site":"YouTube","type":"Trailer","key":"fan","official":false},
                                      {"site":"YouTube","type":"Trailer","key":"real","official":true}]},
                 "content_ratings":{"results":[{"iso_3166_1":"US","rating":"TV-MA"}]},"external_ids":{"imdb_id":"tt0944947"}}""");
        // OMDb shares this stub: "/?i=<imdb id>&apikey=<key>".
        ROUTES.put("/?i=tt0944947&apikey=test-key", """
                {"Response":"True","imdbRating":"9.2","imdbVotes":"2,400,000","Awards":"Won 59 Primetime Emmys.","BoxOffice":"N/A",
                 "Ratings":[{"Source":"Internet Movie Database","Value":"9.2/10"},{"Source":"Rotten Tomatoes","Value":"89%"}]}""");
        ROUTES.put("/tv/1399/season/1/episode/1", """
                {"overview":"Ned is asked to serve.","still_path":"/s1e1.jpg","air_date":"2011-04-17","runtime":62,"vote_average":7.9,"vote_count":300,
                 "crew":[{"id":44797,"name":"Tim Van Patten","job":"Director"},{"id":1,"name":"Grip","job":"Key Grip"}],
                 "guest_stars":[{"id":3,"name":"Guest","character":"Wight","profile_path":"/g.jpg"}]}""");
        ROUTES.put("/trending/all/week", """
                {"results":[{"id":603,"media_type":"movie","title":"The Matrix"},
                            {"id":1399,"media_type":"tv","name":"Game of Thrones"},
                            {"id":287,"media_type":"person","name":"Brad Pitt"}]}""");
    }

    private static String baseUrl;

    private TmdbStub() {}

    static synchronized String baseUrl() {
        if (baseUrl != null) return baseUrl;
        try {
            var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/", exchange -> {
                REQUESTS.incrementAndGet();
                var uri = exchange.getRequestURI();
                String query = uri.getRawQuery() == null ? "" : "?" + URLDecoder.decode(uri.getRawQuery(), StandardCharsets.UTF_8);
                String body = ROUTES.get(uri.getPath() + query);
                byte[] bytes = (body == null ? "{\"status_code\":34}" : body).getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().add("Content-Type", "application/json");
                exchange.sendResponseHeaders(body == null ? 404 : 200, bytes.length);
                exchange.getResponseBody().write(bytes);
                exchange.close();
            });
            server.start();
            baseUrl = "http://127.0.0.1:" + server.getAddress().getPort();
            return baseUrl;
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
