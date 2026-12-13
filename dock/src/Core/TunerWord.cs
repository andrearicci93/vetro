namespace Launcher.Core
{
    /// <summary>
    /// The word the launcher writes on Vetro TV Tuner's control pipe once its window has gone and live TV is what stays on screen:
    /// <c>resume</c> (the tuner comes back if live TV is in front), <c>live</c> (the TV input was chosen: the tuner also leaves a Samsung TV Plus
    /// channel for the antenna) or <c>tvplus</c> (the Samsung TV Plus tile that Vetro marked for the tuner: the tuner lands on a TV Plus channel
    /// instead). Pure logic, so the choice is tested without a TV. A tuner that is not running reads nothing, and the tile has already opened
    /// Samsung's live TV app as it always did.
    /// </summary>
    internal static class TunerWord
    {
        public const string Resume = "resume", Live = "live", TvPlus = "tvplus";

        /// <param name="chosen">The entry opened as the window went away, or null when nothing was opened.</param>
        /// <param name="sourceCounts">The entry's input switch is the launcher's own (the apps and Sources pages): source 0 asks for "live".</param>
        public static string For(AppEntry chosen, bool sourceCounts)
        {
            if (chosen == null) return Resume;
            if (sourceCounts && chosen.SourceType == 0) return Live;
            if (IsTvPlusTile(chosen)) return TvPlus;
            return Resume;
        }

        /// <summary>The Samsung TV Plus tile marked for the tuner: a plain launch of Samsung's live TV app, nothing else in front of it.</summary>
        public static bool IsTvPlusTile(AppEntry chosen)
        {
            return chosen != null && chosen.TvPlusTuner && chosen.SourceType < 0 && chosen.AppId == Catalog.ViewerAppId && chosen.Key == null && chosen.Panel == null
                && chosen.Tile == null && chosen.UsbPath == null && !chosen.UsbTemplate && !chosen.ViaShard && !chosen.SystemApp && chosen.KillFirst == null && chosen.HbbtvLink == null;
        }
    }
}
