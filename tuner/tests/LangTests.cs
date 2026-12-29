using System;
using System.IO;
using System.Runtime.CompilerServices;
using Tuner.Core;

internal static partial class Tests
{
    private static string Res([CallerFilePath] string here = "") { return Path.Combine(Path.GetDirectoryName(here), "..", "res"); }

    // The texts on the TV in another language (#409): the shipped Czech file, through the code that makes the texts.
    private static void LangTests()
    {
        Check(Lang.Code == "en" && Lang.T("Watch") == "Watch", "language: English to start with");
        Check(Languages.Name("cze") == "Czech" && Languages.Name("ces") == "Czech" && Languages.Name("slo") == "Slovak" && Languages.Name("slk") == "Slovak", "language: both codes of Czech and Slovak are known");
        Lang.Load(Res(), "cs", _ => { });
        try
        {
            Check(Lang.Code == "cs", "language: read from res/lang-cs.tsv");
            Check(InfoText.Date(1794103440, TimeSpan.FromHours(1)) == "neděle 8. listopadu", "language: the long date: " + InfoText.Date(1794103440, TimeSpan.FromHours(1)));
            Check(Lang.Date(DateTimeOffset.FromUnixTimeSeconds(1794103440), "ddd d MMM") == "ne 8. 11.", "language: the guide's date: " + Lang.Date(DateTimeOffset.FromUnixTimeSeconds(1794103440), "ddd d MMM"));
            Check(ProgramClock.Remaining(1000, 7200, 1000) == "zbývá 2 h 0 min" && ProgramClock.Remaining(1000, 1800, 1000) == "zbývá 30 min", "language: the time left");
            Check(Subtitles.Label(new[] { new SubtitleTrack("cze", true) }, 0) == "Čeština pro neslyšící" && Subtitles.AudioValue("ENG", 1) == "Angličtina (2)", "language: tracks");
            Check(InfoText.Audio("CZE", 1) == "Čeština · stopa 2", "language: the audio track of Info");
            Check(GuideScene.NothingFor(null) == "Bez informací" && NumberEntry.Label(3, 0) == "Delete", "language: the guide; the number pad's labels stay English inside");
        }
        finally { Lang.Use("en", new string[0]); }
        Check(InfoText.Date(1794103440, TimeSpan.FromHours(1)) == "Sunday 8 November", "language: and back to English");
    }
}
