namespace Jellyfin.Plugin.WatchRecommendations.Model;

public sealed record RecommendationWeights
{
    public static RecommendationWeights Default { get; } = new();

    public double SimilarityWeight { get; init; } = 0.75;

    public double RatingWeight { get; init; } = 0.15;

    public double RecencyWeight { get; init; } = 0.10;

    public double InLibraryBoost { get; init; } = 0.03;

    public double RecentHistoryBoost { get; init; } = 0.25;

    public double FavoriteHistoryBoost { get; init; } = 0.5;

    public int RecentHistoryBoostDecayDays { get; init; } = 180;

    public RecommendationWeights Sanitize() => this with
    {
        SimilarityWeight = Normalize(SimilarityWeight, Default.SimilarityWeight),
        RatingWeight = Normalize(RatingWeight, Default.RatingWeight),
        RecencyWeight = Normalize(RecencyWeight, Default.RecencyWeight),
        InLibraryBoost = Normalize(InLibraryBoost, Default.InLibraryBoost),
        RecentHistoryBoost = Normalize(RecentHistoryBoost, Default.RecentHistoryBoost),
        FavoriteHistoryBoost = Normalize(FavoriteHistoryBoost, Default.FavoriteHistoryBoost),
        RecentHistoryBoostDecayDays = Math.Clamp(RecentHistoryBoostDecayDays, 1, 3650)
    };

    private static double Normalize(double value, double fallback) =>
        double.IsFinite(value) ? Math.Clamp(value, 0, 1) : fallback;
}