using Tuner.Core;

// The TV's own subtitles over live TV: the on/off setting and the scoped handoff that keeps the tuner off them (#369).
internal static partial class Tests
{
    private static void SubtitleHandoffTests()
    {
        Check(SubtitleHandoff.OnKey == "db/menu/subtitle/subtitle", "subtitles: the vconf key the setting lives in (the Audio toast's own key)");
        Check(!SubtitleHandoff.IsOn(0), "subtitles: 0 is off");
        Check(SubtitleHandoff.IsOn(1), "subtitles: 1 is on");
        Check(SubtitleHandoff.IsOn(2), "subtitles: any non-zero counts as on, as the setting is read elsewhere");

        var session = new SubtitleHandoffSession();
        Check(!session.Observe(0, true, true), "subtitles: starting off does not resume a held tuner");
        Check(!session.Observe(1, true, true), "subtitles: subtitles on never resume the tuner");
        Check(!session.Observe(null, true, true), "subtitles: a failed read is not an answer");
        Check(!session.Observe(0, true, false), "subtitles: going off under the launcher waits");
        Check(session.Observe(0, true, true), "subtitles: going off after being on resumes without a channel key");
        Check(!session.Observe(0, true, true), "subtitles: a resume happens once");
        session.Observe(1, true, true);
        Check(!session.Observe(0, false, true) && !session.Observe(0, true, true),
            "subtitles: switching to another app or input cancels the handoff");
        session.Observe(1, true, true);
        Check(!session.Observe(null, true, true), "subtitles: a failed read after being on does not resume");
    }
}