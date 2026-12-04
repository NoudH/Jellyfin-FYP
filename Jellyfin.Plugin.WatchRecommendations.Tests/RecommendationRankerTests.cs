using Jellyfin.Plugin.WatchRecommendations.Model;
using Jellyfin.Plugin.WatchRecommendations.Services;
using Xunit;

namespace Jellyfin.Plugin.WatchRecommendations.Tests;

public class RecommendationRankerTests
{
    [Fact]
    public void RanksMetadataSimilarItemsAndExcludesStartedOrWatchedCandidates()
    {
        var now = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        var profile = new RecommendationProfile
        {
            History =
            [
                new RecommendationTitle
                {
                    MediaType = "Movie",
                    Genres = ["Action", "Science Fiction"],
                    Completion = 1,
                    UserRating = 9,
                    LastPlayedUtc = now
                }
            ],
            Candidates =
            [
                Candidate("similar", "Movie", ["Action", "Science Fiction"]),
                Candidate("unrelated", "Movie", ["Romance"]),
                Candidate("started", "Series", ["Action"], isStarted: true),
                Candidate("watched", "Movie", ["Action"], isWatched: true)
            ]
        };

        var ranked = new RecommendationRanker().Rank(profile, nowUtc: now);

        Assert.Equal(new[] { "similar", "unrelated" }, ranked.Select(result => result.Item.Id));
        Assert.True(ranked[0].Score > ranked[1].Score);
    }

    [Fact]
    public void DeduplicatesByProviderAndMediaTypeWhileKeepingMoviesAndSeries()
    {
        var profile = new RecommendationProfile
        {
            Candidates =
            [
                Candidate("first", "Movie", ["Drama"], "123"),
                Candidate("duplicate", "Movie", ["Drama"], "123"),
                Candidate("series", "Series", ["Drama"], "123")
            ]
        };

        var ranked = new RecommendationRanker().Rank(profile);

        Assert.Equal(2, ranked.Count);
        Assert.Contains(ranked, result => result.Item.MediaType == "Movie");
        Assert.Contains(ranked, result => result.Item.MediaType == "Series");
    }

    [Fact]
    public void OptionalRatingsAndMetadataDoNotPreventRanking()
    {
        var profile = new RecommendationProfile
        {
            History = [new RecommendationTitle { MediaType = "Series", Genres = ["Anime"], Completion = 0.5 }],
            Candidates = [Candidate("anime", "Series", ["Anime"])]
        };

        var ranked = new RecommendationRanker().Rank(profile);

        Assert.Single(ranked);
        Assert.True(double.IsFinite(ranked[0].Score));
    }

    [Fact]
    public void GivesInLibraryCandidatesASmallScoreBoost()
    {
        var profile = new RecommendationProfile
        {
            History = [new RecommendationTitle { MediaType = "Movie", Genres = ["Action"] }],
            Candidates =
            [
                Candidate("external", "Movie", ["Action", "Drama"], isInLibrary: false),
                Candidate("local", "Movie", ["Action", "Drama"])
            ]
        };

        var ranked = new RecommendationRanker().Rank(profile);

        Assert.Equal(new[] { "local", "external" }, ranked.Select(result => result.Item.Id));
        Assert.Equal(0.03, ranked[0].Score - ranked[1].Score, precision: 10);

        var withoutOtherSignals = new RecommendationRanker().Rank(new RecommendationProfile
        {
            Candidates =
            [
                Candidate("external-no-signals", "Movie", [], isInLibrary: false),
                Candidate("local-no-signals", "Movie", [])
            ]
        });

        Assert.Equal(new[] { "local-no-signals", "external-no-signals" }, withoutOtherSignals.Select(result => result.Item.Id));
    }

    [Fact]
    public void GivesRecentlyWatchedHistoryAnAdditionalSimilarityBoost()
    {
        var now = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        var weights = new RecommendationWeights
        {
            SimilarityWeight = 1,
            RatingWeight = 0,
            RecencyWeight = 0,
            InLibraryBoost = 0
        };

        double ScoreFor(DateTime? lastPlayedUtc)
        {
            var profile = new RecommendationProfile
            {
                History =
                [
                    new RecommendationTitle
                    {
                        MediaType = "Movie",
                        Genres = ["Action"],
                        Completion = 1,
                        LastPlayedUtc = lastPlayedUtc
                    }
                ],
                Candidates = [Candidate("match", "Movie", ["Action", "Drama"], isInLibrary: false)]
            };

            return new RecommendationRanker().Rank(profile, nowUtc: now, weights: weights).Single().Score;
        }

        var recentScore = ScoreFor(now);
        Assert.Equal(0.40625, recentScore, precision: 10);
        Assert.True(recentScore > ScoreFor(now.AddDays(-365)));
        Assert.Equal(0.1625, ScoreFor(null), precision: 10);
    }

    [Fact]
    public void UsesConfiguredRecentHistoryBoostAndDecay()
    {
        var now = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);

        double ScoreFor(DateTime lastPlayedUtc, double boost, int decayDays)
        {
            var profile = new RecommendationProfile
            {
                History =
                [
                    new RecommendationTitle
                    {
                        MediaType = "Movie",
                        Genres = ["Action"],
                        Completion = 1,
                        LastPlayedUtc = lastPlayedUtc
                    }
                ],
                Candidates = [Candidate("match", "Movie", ["Action", "Drama"], isInLibrary: false)]
            };
            var weights = new RecommendationWeights
            {
                SimilarityWeight = 1,
                RatingWeight = 0,
                RecencyWeight = 0,
                InLibraryBoost = 0,
                RecentHistoryBoost = boost,
                RecentHistoryBoostDecayDays = decayDays
            };

            return new RecommendationRanker().Rank(profile, nowUtc: now, weights: weights).Single().Score;
        }

        Assert.Equal(0.4875, ScoreFor(now, 0.5, 30), precision: 10);
        var expectedThirtyDayScore = 0.325 * Math.Exp(-30d / 730) * (1 + (0.5 * Math.Exp(-1)));
        Assert.Equal(expectedThirtyDayScore, ScoreFor(now.AddDays(-30), 0.5, 30), precision: 10);
        Assert.True(ScoreFor(now.AddDays(-30), 0.5, 180) > expectedThirtyDayScore);
        Assert.Equal(0.40625, ScoreFor(now, 0.25, 180), precision: 10);
    }

    [Fact]
    public void FavoriteHistoryBoostImprovesSimilarRecommendationsAndExcludesTheFavoriteItself()
    {
        var favorite = Candidate("favorite", "Series", ["Mystery"]);
        favorite.IsFavorite = true;
        var profile = new RecommendationProfile
        {
            History =
            [
                favorite,
                Candidate("ordinary-history", "Movie", ["Comedy"], isStarted: true)
            ],
            Candidates =
            [
                favorite,
                Candidate("favorite-match", "Movie", ["Mystery"]),
                Candidate("ordinary-match", "Movie", ["Comedy"])
            ]
        };
        var weights = new RecommendationWeights
        {
            SimilarityWeight = 1,
            RatingWeight = 0,
            RecencyWeight = 0,
            InLibraryBoost = 0,
            RecentHistoryBoost = 0
        };

        var ranked = new RecommendationRanker().Rank(profile, weights: weights);

        Assert.Equal(new[] { "favorite-match", "ordinary-match" }, ranked.Select(result => result.Item.Id));
        Assert.Equal(ranked[1].Score * 1.5, ranked[0].Score, precision: 10);
        Assert.DoesNotContain(ranked, result => result.Item.Id == "favorite");

        var noFavoriteBoost = new RecommendationRanker().Rank(profile, weights: weights with { FavoriteHistoryBoost = 0 });
        Assert.Equal(noFavoriteBoost.Single(result => result.Item.Id == "favorite-match").Score,
            noFavoriteBoost.Single(result => result.Item.Id == "ordinary-match").Score);
    }

    [Fact]
    public void UsesCustomFavoriteBoostValue()
    {
        var profile = new RecommendationProfile
        {
            History = [new RecommendationTitle { MediaType = "Movie", Genres = ["Drama"], IsFavorite = true }],
            Candidates = [Candidate("match", "Movie", ["Drama"], isInLibrary: false)]
        };
        var weights = new RecommendationWeights
        {
            SimilarityWeight = 1,
            RatingWeight = 0,
            RecencyWeight = 0,
            InLibraryBoost = 0,
            RecentHistoryBoost = 0,
            FavoriteHistoryBoost = 0.2
        };

        var score = new RecommendationRanker().Rank(profile, weights: weights).Single().Score;

        Assert.Equal(0.234, score, precision: 10);
    }

    [Fact]
    public void UsesConfiguredWeightsAndSanitizesInvalidValues()
    {
        var now = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        var similarityCandidate = Candidate("similarity", "Movie", ["Action"]);
        similarityCandidate.CommunityRating = 0;
        similarityCandidate.PremiereDate = now.AddYears(-10);
        var ratingCandidate = Candidate("rating", "Movie", ["Romance"]);
        ratingCandidate.CommunityRating = 10;
        ratingCandidate.PremiereDate = now;
        var profile = new RecommendationProfile
        {
            History = [new RecommendationTitle
            {
                MediaType = "Movie",
                Genres = ["Action"],
                Completion = 1,
                UserRating = 10,
                LastPlayedUtc = now
            }],
            Candidates = [similarityCandidate, ratingCandidate]
        };

        var defaults = new RecommendationRanker().Rank(profile, nowUtc: now);
        var ratingFocused = new RecommendationRanker().Rank(profile, nowUtc: now, weights: new RecommendationWeights
        {
            SimilarityWeight = 0,
            RatingWeight = 1,
            RecencyWeight = 0,
            InLibraryBoost = 0
        });

        Assert.Equal("similarity", defaults[0].Item.Id);
        Assert.Equal("rating", ratingFocused[0].Item.Id);

        var sanitized = new RecommendationWeights
        {
            SimilarityWeight = double.NaN,
            RatingWeight = -1,
            RecencyWeight = 2,
            InLibraryBoost = double.PositiveInfinity,
            RecentHistoryBoost = 2,
            FavoriteHistoryBoost = 2,
            RecentHistoryBoostDecayDays = 0
        }.Sanitize();

        Assert.Equal(0.75, sanitized.SimilarityWeight);
        Assert.Equal(0, sanitized.RatingWeight);
        Assert.Equal(1, sanitized.RecencyWeight);
        Assert.Equal(0.03, sanitized.InLibraryBoost);
        Assert.Equal(1, sanitized.RecentHistoryBoost);
        Assert.Equal(1, sanitized.FavoriteHistoryBoost);
        Assert.Equal(1, sanitized.RecentHistoryBoostDecayDays);
        Assert.All(new RecommendationRanker().Rank(profile, nowUtc: now, weights: sanitized),
            result => Assert.True(double.IsFinite(result.Score)));
    }

    [Fact]
    public void SanitizesRecentHistoryDecayUpperBoundAndInvalidValues()
    {
        Assert.Equal(3650, new RecommendationWeights { RecentHistoryBoostDecayDays = 5000 }.Sanitize().RecentHistoryBoostDecayDays);
        Assert.Equal(1, new RecommendationWeights { RecentHistoryBoostDecayDays = -10 }.Sanitize().RecentHistoryBoostDecayDays);
    }

    [Fact]
    public void RecommendationWeightsMatchTheExistingRankingDefaults()
    {
        var configuration = new Jellyfin.Plugin.WatchRecommendations.Configuration.PluginConfiguration();

        Assert.Equal(RecommendationWeights.Default.SimilarityWeight, configuration.SimilarityWeight);
        Assert.Equal(RecommendationWeights.Default.RatingWeight, configuration.RatingWeight);
        Assert.Equal(RecommendationWeights.Default.RecencyWeight, configuration.RecencyWeight);
        Assert.Equal(RecommendationWeights.Default.InLibraryBoost, configuration.InLibraryBoost);
        Assert.Equal(RecommendationWeights.Default.RecentHistoryBoost, configuration.RecentHistoryBoost);
        Assert.Equal(RecommendationWeights.Default.FavoriteHistoryBoost, configuration.FavoriteHistoryBoost);
        Assert.Equal(RecommendationWeights.Default.RecentHistoryBoostDecayDays, configuration.RecentHistoryBoostDecayDays);
    }

    [Fact]
    public void ExcludesExternalCandidateMatchingWatchedTmdbIdentity()
    {
        var profile = new RecommendationProfile
        {
            History = [Candidate("watched-library-id", "Movie", ["Drama"], "123")],
            Candidates = [Candidate("external-tmdb-id", "Movie", ["Drama"], "123", isWatched: false)]
        };

        var ranked = new RecommendationRanker().Rank(profile);

        Assert.Empty(ranked);
    }

    [Fact]
    public void ExcludesExternalCandidateWhenAnyProviderIdentityMatchesHistory()
    {
        var watched = Candidate("watched-library-id", "Movie", ["Drama"], "123");
        watched.ProviderIds["Imdb"] = "tt1234567";
        var duplicate = Candidate("different-tmdb-id", "Movie", ["Drama"], "456", isInLibrary: false);
        duplicate.ProviderIds["Imdb"] = "tt1234567";
        var profile = new RecommendationProfile
        {
            History = [watched],
            Candidates = [duplicate]
        };

        var ranked = new RecommendationRanker().Rank(profile);

        Assert.Empty(ranked);
    }

    [Theory]
    [InlineData("Movie")]
    [InlineData("Series")]
    public void ExcludesSeerrCandidateMatchingRecentlyWatchedTitleWithoutProviderId(string mediaType)
    {
        var year = new DateTime(2024, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        var watched = new RecommendationTitle
        {
            Id = "jellyfin-watched-id",
            MediaType = mediaType,
            Name = "The Recently Watched Title",
            Genres = ["Drama"],
            PremiereDate = year,
            LastPlayedUtc = year.AddDays(10)
        };
        var seerrDuplicate = Candidate("seerr-tmdb-id", mediaType, ["Drama"], "123", isInLibrary: false);
        seerrDuplicate.Name = "The Recently Watched Title";
        seerrDuplicate.PremiereDate = year;
        var profile = new RecommendationProfile
        {
            History = [watched],
            Candidates =
            [
                seerrDuplicate,
                Candidate("similar-unwatched-title", mediaType, ["Drama"], isInLibrary: false)
            ]
        };

        var ranked = new RecommendationRanker().Rank(profile);

        Assert.DoesNotContain(ranked, result => result.Item.Id == "seerr-tmdb-id");
        Assert.Contains(ranked, result => result.Item.Id == "similar-unwatched-title");
    }

    private static RecommendationTitle Candidate(
        string id,
        string mediaType,
        List<string> genres,
        string? tmdbId = null,
        bool isStarted = false,
        bool isWatched = false,
        bool isInLibrary = true) =>
        new()
        {
            Id = id,
            MediaType = mediaType,
            Name = id,
            Genres = genres,
            ProviderIds = tmdbId is null
                ? new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
                : new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) { ["Tmdb"] = tmdbId },
            IsInLibrary = isInLibrary,
            IsStarted = isStarted,
            IsWatched = isWatched
        };
}