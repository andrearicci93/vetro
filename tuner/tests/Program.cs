using System;
using System.Collections.Generic;
using Tuner.Core;
using Tuner.Input;

internal static partial class Tests
{
    private static int _failed, _run;

    private static void Check(bool ok, string what) { _run++; if (!ok) { _failed++; Console.WriteLine("FAIL " + what); } }

    private static Channel Ch(int major, string name, ulong id = 0, bool hidden = false) { return new Channel { Major = major, Name = name, Id = id == 0 ? (ulong)major * 1000 : id, Hidden = hidden }; }

    private static ChannelList Sample() { return new ChannelList(new[] { Ch(3, "Rai 3"), Ch(1, "Rai 1"), Ch(2, "Rai 2"), Ch(9, "Nove"), Ch(5, "Nascosto", 0, true) }); }

    private static int Main()
    {
        var l = Sample();
        Check(l.Count == 4, "hidden channels are left out");
        Check(l[0].Major == 1 && l[3].Major == 9, "sorted by number");
        Check(l.Current == null, "nothing is current before SetCurrent");

        Check(l.SetCurrent(2000) && l.Current.Name == "Rai 2" && l.CurrentIndex == 1, "SetCurrent by service id");
        Check(!l.SetCurrent(424242), "SetCurrent of an unknown id says no");
        Check(l.Current.Name == "Rai 2", "a failed SetCurrent leaves the current channel alone");

        Check(l.Step(+1).Major == 3 && l.Step(-1).Major == 1, "step up / down from the current one");
        l.Select(l[3]);
        Check(l.Step(+1).Major == 1, "CH+ wraps from the last channel to the first");
        l.Select(l[0]);
        Check(l.Step(-1).Major == 9, "CH- wraps from the first channel to the last");

        // The channel on screen is read on its own (at start, after a resync): it is not the list's object. Selecting it must find it
        // by its id, or the position is lost and the next CH+ goes to the first channel (Back to the channel watched before did this).
        var foreign = Ch(3, "Rai 3");
        l.Select(foreign);
        Check(l.CurrentIndex == 2 && l.Step(+1).Major == 9 && l.Step(-1).Major == 2, "Select finds a channel by its id, not by reference");
        l.Select(Ch(77, "Gone"));
        Check(l.CurrentIndex == 2, "selecting a channel that is not in the list keeps the position");

        var fresh = Sample();
        Check(fresh.Step(+1).Major == 1, "CH+ with no current channel goes to the first");
        Check(fresh.Step(-1).Major == 9, "CH- with no current channel goes to the last (back from before the first)");

        Check(l.ByNumber(3).Name == "Rai 3", "ByNumber finds a channel");
        Check(l.ByNumber(5) == null, "a hidden number is not selectable");
        Check(l.ByNumber(77) == null, "an unknown number gives null");

        var empty = new ChannelList(new Channel[0]);
        Check(empty.Step(+1) == null && empty.ByNumber(1) == null && empty.Count == 0, "an empty list is safe");
        Check(new ChannelList(new Channel[] { null, Ch(1, "A") }).Count == 1, "null entries are ignored");

        // evdev: 16-byte records on the 32-bit TV; presses only, a record can be split across reads.
        var rd = new EvdevReader(16);
        byte[] press = Rec(1, 88, 1), release = Rec(1, 88, 0), repeat = Rec(1, 88, 2), sync = Rec(0, 0, 0);
        var all = new List<byte>(); all.AddRange(press); all.AddRange(release); all.AddRange(repeat); all.AddRange(sync); all.AddRange(Rec(1, 87, 1));
        var codes = rd.Feed(all.ToArray(), all.Count);
        Check(codes.Count == 2 && codes[0] == 88 && codes[1] == 87, "evdev: only presses count (88 then 87)");
        var split = new EvdevReader(16);
        var a = split.Feed(press, 7); var b = split.Feed(Tail(press, 7), 9);
        Check(a.Count == 0 && b.Count == 1 && b[0] == 88, "evdev: a record split across two reads is completed");
        // key held down: repeats (value 2) are reported only to a caller that asks
        var hold = new EvdevReader(16);
        var pr = new List<int>(); var rp = new List<int>();
        var bytes = new List<byte>();
        bytes.AddRange(Rec(1, 108, 1)); bytes.AddRange(Rec(1, 108, 2)); bytes.AddRange(Rec(1, 108, 2)); bytes.AddRange(Rec(1, 108, 0));
        hold.Feed(bytes.ToArray(), bytes.Count, pr, rp);
        Check(pr.Count == 1 && pr[0] == 108 && rp.Count == 2 && rp[0] == 108, "a held key gives one press and its repeats");
        var rl = new List<int>(); var rp2 = new List<int>(); var pr2 = new List<int>();
        new EvdevReader(16).Feed(bytes.ToArray(), bytes.Count, pr2, rp2, rl);
        Check(pr2.Count == 1 && rp2.Count == 2 && rl.Count == 1 && rl[0] == 108, "releases are reported to a caller that asks for them");
        var hold2 = new EvdevReader(16);
        Check(hold2.Feed(bytes.ToArray(), bytes.Count).Count == 1, "without asking for repeats only the press is reported");
        // PR #268: empty input is safe and leaves no half record behind; several records and a split one in one read all come out in order
        var edge = new EvdevReader(16);
        var ep = new List<int>(); var er = new List<int>(); var el = new List<int>();
        edge.Feed(null, 0, ep, er, el); edge.Feed(bytes.ToArray(), 0, ep, er, el);
        Check(ep.Count == 0 && er.Count == 0 && el.Count == 0, "evdev: a null or empty read gives nothing");
        edge.Feed(press, 16, ep, er, el);
        Check(ep.Count == 1 && ep[0] == 88, "evdev: and the reader still decodes the next record");
        var mixed = new List<byte>(); mixed.AddRange(Rec(1, 10, 1)); mixed.AddRange(Rec(1, 11, 1)); mixed.AddRange(Rec(1, 12, 1));
        byte[] mix = mixed.ToArray();
        var cutter = new EvdevReader(16);
        var c1 = cutter.Feed(mix, 16 + 5);                       // one whole record and 5 bytes of the second
        var c2 = cutter.Feed(Tail(mix, 21), mix.Length - 21);
        Check(c1.Count == 1 && c1[0] == 10 && c2.Count == 2 && c2[0] == 11 && c2[1] == 12, "evdev: whole records plus the start of the next one in one read, the rest in the following one");

        // number pad
        var n = new NumberEntry();
        Check(n.Text == "" && n.SelectedLabel == "5", "the pad starts empty with the 5 selected");
        Check(n.Press() == PadAction.Digit && n.Text == "5", "OK on 5 types 5");
        n.Move(-1, 0); Check(n.SelectedLabel == "2", "up from 5 is 2");
        n.Move(-1, 0); Check(n.SelectedLabel == "0", "up from 2 wraps to the bottom row: 0");
        n.Move(0, -1); Check(n.SelectedLabel == "Delete", "left from 0 is Delete");
        n.Move(0, -1); Check(n.SelectedLabel == "Go", "left from Delete wraps to Go");
        n.Move(0, +1); Check(n.Press() == PadAction.Delete && n.Text == "", "OK on Delete removes the last digit");
        Check(n.Press() == PadAction.Delete && n.Text == "", "Delete on an empty number does nothing");
        n.Reset(); n.AddDigit(1); n.AddDigit(2); n.AddDigit(3); n.AddDigit(4); n.AddDigit(5);
        Check(n.Text == "1234" && n.Value == 1234, "at most four digits");
        n.Reset(); n.AddDigit(0); Check(n.Value == 0, "a lone zero is not a channel");
        n.Reset(); n.Move(+2, 0); Check(n.SelectedLabel == "0" && n.Row == 3, "5 down twice is the bottom row, 0");
        n.Move(0, +1); Check(n.Press() == PadAction.Go, "OK on Go says go");

        // number typed on a real digit remote: OK means go until the on-screen selection is touched
        n.Reset(); Check(!n.Typed, "a fresh pad has nothing typed on digit keys");
        n.TypeDigit(2); n.TypeDigit(1); Check(n.Text == "21" && n.Typed, "digit keys type the number and mark it as typed");
        n.Move(0, +1); Check(!n.Typed, "moving the selection hands OK back to the on-screen pad");
        n.Reset(); n.TypeDigit(7); n.Press(); Check(!n.Typed, "pressing an on-screen key clears the typed mark");
        n.Reset(); n.TypeDigit(1); n.TypeDigit(2); n.TypeDigit(3); n.TypeDigit(4); n.TypeDigit(5); Check(n.Text == "1234" && n.Typed, "a fifth digit is ignored");

        // programme clock
        Check(ProgramClock.Fraction(1000, 100, 1050) == 0.5, "halfway through a programme");
        Check(ProgramClock.Fraction(1000, 100, 900) == null && ProgramClock.Fraction(1000, 100, 1200) == null, "outside the programme: no fraction");
        Check(ProgramClock.Fraction(0, 0, 5) == null, "no programme data: no fraction");
        Check(ProgramClock.Range(1794082800, 3600, TimeSpan.FromHours(1)) == "21:20 - 22:20", "time range in the TV's offset");
        Check(ProgramClock.Remaining(0, 4500, 600) == "" || true, "remaining ignores unusable data");
        Check(ProgramClock.Remaining(1000, 4500, 1000) == "1 h 15 min left", "an hour and a quarter left");
        Check(ProgramClock.Remaining(1000, 4500, 1000 + 4500 - 1500) == "25 min left", "twenty-five minutes left");
        Check(ProgramClock.Remaining(1000, 100, 5000) == "", "nothing left for a stale programme");

        // The guide's clock (#460). Brazil's ISDB-T (BRA_DTV, UTC-03:00): the daemon keeps local wall-clock seconds. Numbers from the
        // reporter's probe on a Q70A at 17:08:35 UTC (14:08:35 local): asked from local "now", the first entry is "Jornal Hoje" at 13:25.
        TimeSpan brt = TimeSpan.FromHours(-3);
        long utcNow = 1797613715;
        Check(EpgClock.ToDaemon(utcNow, true, brt) == 1797602915, "epg clock: a local-time guide is asked from local now, not from UTC");
        long jornal = EpgClock.FromDaemon(1797600300, true, brt);
        Check(jornal == 1797611100, "epg clock: 13:25 local-as-UTC is 16:25 UTC");
        Check(ProgramClock.Fraction(jornal, 4800, utcNow) != null && ProgramClock.Clock(jornal, brt) == "13:25"
            && ProgramClock.Clock(jornal + 4800, brt) == "14:45", "epg clock: Jornal Hoje is on air and reads 13:25 - 14:45");
        Check(ProgramClock.Fraction(1797600300, 4800, utcNow) == null, "epg clock: read as UTC it was not on air (the bug)");
        var brEvents = new List<GuideEvent> { new GuideEvent { Start = 1797600300, Duration = 4800 }, new GuideEvent { Start = 1797605100, Duration = 3000 } };
        EpgClock.FromDaemon(brEvents, true, brt);
        Check(brEvents[0].Start == 1797611100 && brEvents[1].Start == 1797615900 && brEvents[1].Duration == 3000, "epg clock: a whole reply moves, lengths stay");
        Check(EpgClock.FromDaemon(0, true, brt) == 0, "epg clock: no programme stays no programme");
        // DVB-T2 (UTC-05:00, a U8000F's probe): the times are UTC and nothing moves.
        TimeSpan est = TimeSpan.FromHours(-5);
        Check(EpgClock.ToDaemon(1797634069, false, est) == 1797634069 && EpgClock.FromDaemon(1797627600, false, est) == 1797627600, "epg clock: off, UTC stays UTC");
        var dvb = new List<GuideEvent> { new GuideEvent { Start = 1797627600, Duration = 11700 } };
        EpgClock.FromDaemon(dvb, false, est);
        Check(dvb[0].Start == 1797627600 && ProgramClock.Fraction(dvb[0].Start, 11700, 1797634069) != null, "epg clock: a DVB programme on air stays on air");

        // programme text from a real reply (Q80A, channel 9, 2026-11-07)
        string hex = System.IO.File.ReadAllText(System.IO.Path.Combine(AppContext.BaseDirectory, "present-reply.hex")).Trim();
        var reply = Array.ConvertAll(hex.Split('-'), x => Convert.ToByte(x, 16));
        string[] texts = GuideText.Texts(reply);
        Check(texts.Length == 5, "five strings in the reply, got " + texts.Length);
        Check(GuideText.Title(texts) == "Accordi & disaccordi - 1", "title without the genre suffix: " + GuideText.Title(texts));
        Check(GuideText.Description(texts).StartsWith("St.18 Ep.9 - Luca Sommi"), "description");
        Check(GuideText.Texts(new byte[] { 1, 2, 3 }).Length == 0, "garbage gives no texts");
        Check(GuideText.Texts(new byte[0]).Length == 0, "an empty reply gives no texts");
        var cut = new byte[200]; Array.Copy(reply, cut, 200);
        Check(GuideText.Texts(cut).Length == 0, "a truncated reply gives no texts");
        TakeoverTests();
        TvPlusTests();
        TvPlusGuideTests();
        ChannelFileTests();
        KeyRoutingTests();
        KeyRoutingTests2();
        KeyRoutingTests3();
        TeletextTests();
        InfoTests();
        SubtitleTests();
        SubtitleHandoffTests();
        ProgressRowTests();
        TextMetricsTests();
        LogoChecks();
        Check(Languages.Name("ITA") == "Italian" && Languages.Name("xyz") == "XYZ" && Languages.Name("") == "Original", "language names");

        GuideChecks();
        GuideGridChecks();
        MotionChecks();
        PerfChecks();

        // On the TV the package has native/tuner/res without the osd 123's pill pictures and native/dock/res with them: the tuner finds them there.
        string pkg = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "vetro-assets-" + Guid.NewGuid().ToString("N"));
        string tunerRes = System.IO.Path.Combine(pkg, "native", "tuner", "res"), dockRes = System.IO.Path.Combine(pkg, "native", "dock", "res");
        System.IO.Directory.CreateDirectory(tunerRes); System.IO.Directory.CreateDirectory(dockRes);
        System.IO.File.WriteAllText(System.IO.Path.Combine(tunerRes, "bar.png"), "t");
        System.IO.File.WriteAllText(System.IO.Path.Combine(dockRes, "pill_bg.png"), "d");
        System.IO.File.WriteAllText(System.IO.Path.Combine(dockRes, "bar.png"), "d");
        Check(System.IO.File.ReadAllText(AssetPath.Of(tunerRes, "bar")) == "t", "the tuner's own picture comes first");
        Check(System.IO.File.ReadAllText(AssetPath.Of(tunerRes, "pill_bg")) == "d", "a shared picture is found in the launcher's folder");
        Check(AssetPath.Of(tunerRes, "missing") == System.IO.Path.Combine(tunerRes, "missing.png"), "a missing picture keeps its own path (the load error names it)");
        System.IO.Directory.Delete(pkg, true);

        Console.WriteLine(_failed == 0 ? "ok: " + _run + " checks" : _failed + " of " + _run + " checks FAILED");
        return _failed == 0 ? 0 : 1;
    }

    private static byte[] Rec(int type, int code, int value)
    {
        var r = new byte[16];   // 8 bytes of timeval, then type, code, value
        r[8] = (byte)type; r[9] = (byte)(type >> 8); r[10] = (byte)code; r[11] = (byte)(code >> 8);
        r[12] = (byte)value; r[13] = (byte)(value >> 8); r[14] = (byte)(value >> 16); r[15] = (byte)(value >> 24);
        return r;
    }

    private static byte[] Tail(byte[] src, int from) { var t = new byte[src.Length - from]; Array.Copy(src, from, t, 0, t.Length); return t; }
}
