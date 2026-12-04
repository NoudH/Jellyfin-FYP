using Jellyfin.Plugin.WatchRecommendations.Model;

namespace Jellyfin.Plugin.WatchRecommendations.Services;

public interface IRecommendationWeightsProvider
{
    RecommendationWeights GetWeights();
}

public sealed class PluginRecommendationWeightsProvider : IRecommendationWeightsProvider
{
    public RecommendationWeights GetWeights()
    {
        var configuration = Plugin.Instance?.Configuration;
        if (configuration is null)
        {
            return RecommendationWeights.Default;
        }

        return new RecommendationWeights
        {
            SimilarityWeight = configuration.SimilarityWeight,
            RatingWeight = configuration.RatingWeight,
            RecencyWeight = configuration.RecencyWeight,
            InLibraryBoost = configuration.InLibraryBoost,
            RecentHistoryBoost = configuration.RecentHistoryBoost,
            FavoriteHistoryBoost = configuration.FavoriteHistoryBoost,
            RecentHistoryBoostDecayDays = configuration.RecentHistoryBoostDecayDays
        }.Sanitize();
    }
}