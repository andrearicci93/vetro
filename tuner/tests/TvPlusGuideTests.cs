using System.Collections.Generic;
using Tuner.Core;

internal static partial class Tests
{
    // Samsung TV Plus channels have no programmes in the daemon: the guide reads their schedule from the TV Plus service
    // (TvPlusReply holds the request text and the reply parser that TvPlus/Tvs sends and parses over libslive-dbus-proxy).
    private static void TvPlusGuideTests()
    {
        Check(TvPlusReply.Request(10376294640977347584UL, 1798536858, 86400)
            == "{\"TCServiceId\":\"10376294640977347584\",\"start_time\":1798536858,\"duration\":86400}",
            "tvplus guide: the GetProgramList request the daemon accepts (TCServiceId, start_time, duration)");

        const string reply = "{\"ret\":true,\"virtual_program_map\":["
            + "{\"key\":1798538415,\"duration\":1800,\"title\":\"FailFactory - S9 E08\",\"short_desc\":\"Second one\"},"
            + "{\"key\":1798536614,\"duration\":1801,\"title\":\"FailFactory - S9 E05\",\"short_desc\":\"First \\u2013 one\"},"
            + "{\"key\":1798540215,\"duration\":0,\"title\":\"No length\"},"
            + "{\"key\":1798540300,\"duration\":600,\"title\":\"\"}]}";
        List<GuideEvent> ev;
        Check(TvPlusReply.Parse(reply, false, out ev) && ev.Count == 2, "tvplus guide: sorted, a programme without a length or a title is left out");
        Check(ev[0].Start == 1798536614 && ev[0].Duration == 1801 && ev[0].Title == "FailFactory - S9 E05" && ev[0].End == 1798538415, "tvplus guide: start, duration and title of the first");
        Check(ev[0].Description == "" && TvPlusReply.Parse(reply, true, out ev) && ev[0].Description == "First – one", "tvplus guide: the text only with keepDescription");
        Check(TvPlusReply.Parse(reply, true, out ev) && ev[1].Description == "Second one", "tvplus guide: the text of the second");

        Check(TvPlusReply.At(ev, 1798536700).Title == "FailFactory - S9 E05", "tvplus guide: the programme on air");
        Check(TvPlusReply.At(ev, 1798538415).Title == "FailFactory - S9 E08", "tvplus guide: the next one starts where the first ends");
        Check(TvPlusReply.At(ev, 1798536000).Title == "FailFactory - S9 E05", "tvplus guide: before the first, the first one");
        Check(TvPlusReply.At(ev, 1798541000) == null, "tvplus guide: after the last, nothing");

        Check(!TvPlusReply.Parse("{\"ret\":false}", false, out ev) && ev.Count == 0, "tvplus guide: a refused call says so");
        Check(!TvPlusReply.Parse("not json", false, out ev), "tvplus guide: garbage is not an empty schedule");
        Check(!TvPlusReply.Parse("", false, out ev), "tvplus guide: no reply is not an empty schedule");
        Check(TvPlusReply.Parse("{\"ret\":true}", false, out ev) && ev.Count == 0, "tvplus guide: ret with no map is an empty schedule");
        Check(TvPlusReply.At(null, 1) == null && TvPlusReply.At(new List<GuideEvent>(), 1) == null, "tvplus guide: no schedule, no programme");
    }
}
