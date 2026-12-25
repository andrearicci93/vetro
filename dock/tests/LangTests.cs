using System;
using System.IO;
using System.Runtime.CompilerServices;
using Launcher.Core;

namespace Launcher.Tests
{
    /// <summary>The texts on the TV in another language (#409): the file, the fallback to English and the shipped Czech one.</summary>
    internal static class LangTests
    {
        private static string Res([CallerFilePath] string here = "") { return Path.Combine(Path.GetDirectoryName(here), "..", "res"); }

        public static void Run()
        {
            T.Run("language: codes and files", () =>
            {
                T.Eq(Lang.Code, "en", "English to start with");
                T.True(Lang.CleanCode("cs") == "cs" && Lang.CleanCode("cs_CZ.UTF-8") == "cs" && Lang.CleanCode("pt-BR") == "pt", "the TV's own form of a language is accepted");
                T.True(Lang.CleanCode(null) == null && Lang.CleanCode("") == null && Lang.CleanCode("c") == null && Lang.CleanCode("../x") == null && Lang.CleanCode("CS") == null && Lang.CleanCode("ces") == null, "anything else is not");
                Lang.Load(Res(), "xx", _ => { });
                T.True(Lang.Code == "en" && Lang.T("Settings") == "Settings", "a language without a file stays English");
                Lang.Use("xx", new[] { "# a comment\tx", "", "no tab", "Empty\t", "\tno key", "Off\tAus\r", "{0} min\t{0} Min.", "TV off in {0} min\tbroken {1}" });
                T.True(Lang.T("Off") == "Aus" && Lang.T("Empty") == "Empty" && Lang.T("no tab") == "no tab" && Lang.T(null) == null, "a translation, or the English text");
                T.Eq(Lang.F("{0} min", 30), "30 Min.", "a value in the text");
                T.Eq(Lang.F("TV off in {0} min", 30), "TV off in 30 min", "a broken placeholder shows the English text");
                Lang.Use("en", new string[0]);
            });

            T.Run("language: Czech on the screen", () =>
            {
                Lang.Load(Res(), "cs_CZ.UTF-8", _ => { });
                try
                {
                    T.Eq(Lang.Code, "cs", "read from res/lang-cs.tsv");
                    T.Eq(ControlCenter.HintText(new[] { CardKind.Tasks, CardKind.Audio }), "Ovládací centrum", "the hint under the bar");
                    T.Eq(ControlCenter.Title(CardKind.Tasks), "Spuštěné aplikace", "a card's title");
                    var rows = OutputPickerModel.Build(null, 2, true);
                    T.True(rows[0].Label == "Reproduktory TV" && rows[1].Label == "Receiver (HDMI)" && rows[rows.Count - 1].Label == "Vypnout obraz", "the sound outputs");
                    ChoiceState st = SleepTimer.Build(SleepTimer.IndexKey + ", value = 2 (Int32)\n" + SleepTimer.LeftKey + ", value = 45 (string)");
                    T.True(st.Rows[0].Label == "Vypnuto" && st.Rows[2].Label == "60 min" && st.Rows[2].Active && st.Note == "Zbývá 45 min", "the sleep timer");
                    T.Eq(SleepTimer.Build("").Note, "Není k dispozici", "a card that cannot be read");
                    string r;
                    T.Eq(ShardCard.Parse("status\tunavailable\nnote\tNot running\n", out r).Note, "Neběží", "the service's reason on a Shard's card");
                    T.Eq(ShardCard.Parse("status\tok\nnote\tIt did not work\nrow\ta\tA\t\t0\n", out r).Note, "Nepovedlo se to", "and its word after a choice");
                    T.Eq(ShardCard.Parse("status\tok\nnote\t2 lamps\nrow\ta\tA\t\t0\n", out r).Note, "2 lamps", "a Shard's own words stay");
                    T.Eq(string.Join("|", Array.ConvertAll(RowEdit.MoveKeys, Lang.T)), "‹ › přesun|||key_down|odebrat|||key_ok|hotovo|||key_back|zrušit", "the hint while a tile moves: the keys' pictures keep their names");
                    T.Eq(new AppEntry("settings", "Settings", "org.tizen.menu", null).Name, "Nastavení", "the launcher's own tile");
                    T.True(new AppEntry("settings", "My menu", "org.tizen.menu", null).Name == "My menu" && new AppEntry("movie", "Movie", "a.b", null).Name == "Movie", "a renamed tile and an app keep their names");
                }
                finally { Lang.Use("en", new string[0]); }
                T.Eq(ControlCenter.Title(CardKind.Sleep), "Sleep timer", "and back to English");
            });
        }
    }
}
