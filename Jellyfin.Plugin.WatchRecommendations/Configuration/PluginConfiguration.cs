using MediaBrowser.Model.Plugins;

namespace Jellyfin.Plugin.WatchRecommendations.Configuration;

public class PluginConfiguration : BasePluginConfiguration
{
    public double SimilarityWeight { get; set; } = 0.75;

    public double RatingWeight { get; set; } = 0.15;

    public double RecencyWeight { get; set; } = 0.10;

    public double InLibraryBoost { get; set; } = 0.03;
}