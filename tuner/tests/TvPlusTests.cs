using Tuner.Core;

internal static partial class Tests
{
    private static Channel Plus(int major, string name, ulong id) { return new Channel { Major = major, Name = name, Id = id, Virtual = true }; }

    private static void TvPlusTests()
    {
        var mixed = new ChannelList(new[] { Ch(1, "Rai 1"), Plus(4965, "Cine Thriller", 10376294640978334720UL), Plus(4801, "News", 4801000), Ch(2, "Rai 2"),
            new Channel { Major = 4700, Name = "Hidden plus", Id = 4700000, Virtual = true, Hidden = true } });
        Check(mixed.TvPlusChoice(10376294640978334720UL).Major == 4965, "tvplus: the last TV Plus channel on screen is chosen while it is in the list");
        Check(mixed.TvPlusChoice(0).Major == 4801, "tvplus: no last channel, the first TV Plus channel in list order");
        Check(mixed.TvPlusChoice(999).Major == 4801, "tvplus: a last channel no longer in the list gives the first one");
        Check(mixed.TvPlusChoice(1000).Major == 4801, "tvplus: an antenna channel is never the choice, even when it is the one asked for");
        Check(mixed.TvPlusChoice(4700000).Major == 4801, "tvplus: a hidden TV Plus channel is not the choice");
        var reordered = new ChannelList(new[] { Plus(4965, "Cine Thriller", 10376294640978334720UL), Ch(2, "Rai 2"), Plus(4801, "News", 4801000), Ch(1, "Rai 1") });
        Check(reordered.TvPlusChoice(0).Id == mixed.TvPlusChoice(0).Id, "tvplus: the choice follows the list order, not the order the daemon gave");
        Check(Sample().TvPlusChoice(0) == null && Sample().TvPlusChoice(1000) == null, "tvplus: a list without TV Plus channels has no choice");
        Check(new ChannelList(new Channel[0]).TvPlusChoice(0) == null, "tvplus: an empty list has no choice");
        Check(mixed.TvPlusChoice(4801000, 10376294640978334720UL).Major == 4801, "tvplus: the TV Plus channel on air comes before the last one on screen");
        Check(mixed.TvPlusChoice(0, 10376294640978334720UL).Major == 4965, "tvplus: not on TV Plus: the last TV Plus channel on screen");
        Check(mixed.TvPlusChoice(1000, 10376294640978334720UL).Major == 4965, "tvplus: an antenna channel on air is skipped for the last TV Plus one");
        Check(mixed.TvPlusChoice(999, 998).Major == 4801, "tvplus: neither still in the list: the first TV Plus channel");
        Check(mixed.TvPlusChoice().Major == 4801 && mixed.TvPlusChoice(null).Major == 4801, "tvplus: no preference at all: the first TV Plus channel");

        var request = new TvPlusRequest();
        Check(request.Poll(0, false, true, 0, FrontApp.Kind.Tv, true) == TvPlusRequest.Step.None && !request.Pending, "tvplus: nothing asked, nothing to do");

        request.Ask(10);
        Check(request.Poll(10.1, false, true, 0, FrontApp.Kind.Tv, true) == TvPlusRequest.Step.Tune && !request.Pending, "tvplus: Samsung's app in front on the TV input: tune at once, once");
        Check(request.Poll(10.6, false, true, 0, FrontApp.Kind.Tv, true) == TvPlusRequest.Step.None, "tvplus: a tuned request is over");

        request.Ask(10);
        Check(request.Poll(10.1, false, true, -1, FrontApp.Kind.Own, true) == TvPlusRequest.Step.Tune, "tvplus: Samsung's own TV Plus playback (source -1) with the tuner in front: tune");
        request.Ask(10);
        Check(request.Poll(10.1, false, true, TvPlusRequest.SourceUnknown, FrontApp.Kind.Tv, true) == TvPlusRequest.Step.Tune, "tvplus: an input that cannot be read counts as the TV, as everywhere in the tuner");

        request.Ask(10);
        Check(request.Poll(10.1, true, true, 0, FrontApp.Kind.Unknown, true) == TvPlusRequest.Step.Wait, "tvplus: a launcher window open: wait");
        Check(request.Poll(10.6, false, true, 0, FrontApp.Kind.Unknown, true) == TvPlusRequest.Step.Wait, "tvplus: nobody known in front: wait");
        Check(request.Poll(11.1, false, false, 0, FrontApp.Kind.Tv, true) == TvPlusRequest.Step.Wait, "tvplus: Samsung's app not up yet: wait");
        Check(request.Poll(11.6, false, true, 0, FrontApp.Kind.Tv, false) == TvPlusRequest.Step.Wait, "tvplus: no channel list yet: wait");
        Check(request.Poll(12.1, false, true, 0, FrontApp.Kind.Tv, true) == TvPlusRequest.Step.Tune, "tvplus: then tune");

        request.Ask(10);
        Check(request.Poll(10.1, false, true, -1, FrontApp.Kind.Other, true) == TvPlusRequest.Step.Wait, "tvplus: the app under the launcher is still in front before the viewer comes: wait");
        Check(request.Poll(11.0, false, true, -1, FrontApp.Kind.Tv, true) == TvPlusRequest.Step.Tune, "tvplus: and the viewer coming in front tunes");

        request.Ask(10);
        Check(request.Poll(10.1, false, true, 0, FrontApp.Kind.Tv, false) == TvPlusRequest.Step.Wait, "tvplus: viewer in front, list still read");
        Check(request.Poll(10.6, false, true, 0, FrontApp.Kind.Other, true) == TvPlusRequest.Step.Drop && !request.Pending, "tvplus: another app after the viewer: dropped, never tuned later");
        Check(request.Dropped != null, "tvplus: the log says why");
        Check(request.Poll(11.0, false, true, 0, FrontApp.Kind.Tv, true) == TvPlusRequest.Step.None, "tvplus: and coming back to live TV does not tune any more");

        request.Ask(10);
        Check(request.Poll(10.1, false, true, 13, FrontApp.Kind.Tv, true) == TvPlusRequest.Step.Drop, "tvplus: on HDMI: dropped");
        request.Ask(10);
        Check(request.Poll(10.1, false, true, 0, FrontApp.Kind.Tv, false) == TvPlusRequest.Step.Wait, "tvplus: waiting for the list");
        Check(request.Poll(10 + TvPlusRequest.WindowSeconds + 0.1, false, true, 0, FrontApp.Kind.Tv, true) == TvPlusRequest.Step.Drop, "tvplus: past the window: dropped, no late switch");
        request.Ask(10);
        Check(request.Poll(9, false, true, 0, FrontApp.Kind.Tv, true) == TvPlusRequest.Step.Drop, "tvplus: a clock that went back drops the request");

        request.Ask(10);
        Check(request.Cancel() && !request.Pending, "tvplus: live, resume, tune or a key cancel a pending request");
        Check(!request.Cancel(), "tvplus: cancelling twice says there was nothing");
        Check(request.Poll(10.1, false, true, 0, FrontApp.Kind.Tv, true) == TvPlusRequest.Step.None, "tvplus: a cancelled request never tunes");
        request.Ask(20);
        Check(request.Dropped == null && request.Pending, "tvplus: a new request starts clean");
    }
}
