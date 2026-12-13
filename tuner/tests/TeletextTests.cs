using Tuner.Core;

// The TV's own teletext: page ownership and automatic return to live TV.
internal static partial class Tests
{
    private static void TeletextTests()
    {
        Check(!Teletext.IsOn(0), "teletext: mode 0 is closed");
        Check(Teletext.IsOn(1), "teletext: mode 1 is the page (normal or MIX), its CH+/- turn the page");
        Check(!Teletext.IsOn(2), "teletext: mode 2 is teletext subtitles, the channel keys still zap");
        Check(!Teletext.IsOn(3) && !Teletext.IsOn(-1), "teletext: anything else is not a page");
        Check(Teletext.ModeKey == "memory/ttx/ttx_mode", "teletext: the vconf key tv-viewer writes");
        Check(Teletext.IsKey(192), "teletext: XF86TTXMIX 192 sends the tuner away, so the press reaches Samsung's teletext");
        Check(!Teletext.IsKey(191) && !Teletext.IsKey(193) && !Teletext.IsKey(188) && !Teletext.IsKey(140),
            "teletext: only 192 is the teletext key (not Info 188 or 123)");

        var session = new TeletextSession();
        Check(!session.Observe(0, true, true), "teletext: starting closed does not resume a held tuner");
        Check(!session.Observe(1, true, true), "teletext: an open page never resumes the tuner");
        Check(!session.Observe(null, true, true), "teletext: a failed read is not a close");
        Check(!session.Observe(0, true, false), "teletext: closing under the launcher waits");
        Check(session.Observe(0, true, true), "teletext: closing resumes without a channel key");
        Check(!session.Observe(0, true, true), "teletext: a close resumes once");
        session.Observe(1, true, true);
        Check(session.Observe(2, true, true), "teletext: leaving the page for subtitles resumes live TV");
        session.Observe(1, true, true);
        Check(!session.Observe(0, false, true) && !session.Observe(0, true, true),
            "teletext: switching to another app or input cancels the session");
        session.Observe(1, true, true);
        Check(!session.Observe(3, true, true), "teletext: an unknown mode is not a confirmed close");

        Check(Teletext.ShouldResend(0, false, true), "teletext: no page after stepping aside, Samsung's app in front: the key is passed on");
        Check(!Teletext.ShouldResend(1, false, true), "teletext: the page opened by itself: no second key (it would switch to MIX)");
        Check(!Teletext.ShouldResend(2, false, true), "teletext: teletext subtitles on: no second key");
        Check(!Teletext.ShouldResend(null, false, true), "teletext: a mode that cannot be read sends nothing");
        Check(!Teletext.ShouldResend(0, true, true), "teletext: the tuner is back on screen: nothing is passed on");
        Check(!Teletext.ShouldResend(0, false, false), "teletext: another app or input in front: nothing is passed on");
        Check(Teletext.KeyName == "XF86TTXMIX" && Teletext.ResendSeconds > 0.3 && Teletext.ResendSeconds < 1.5,
            "teletext: XF86TTXMIX, checked after the window manager has handed the keys back");

    }
}
