using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using Tuner.Core;

internal static partial class Tests
{
    // A small playlist in the shape providers use. The addresses are made up (example.test): nothing here is a real host.
    private const string Playlist =
        "\ufeff#EXTM3U x-tvg-url=\"http://lists.example.test/guide.xml\"\r\n" +
        "#EXTINF:-1 tvg-id=\"Alpha.br\" tvg-name=\"Alpha São Paulo\" tvg-logo=\"http://lists.example.test/logo/1.png\" group-title=\"Abertos\" tvg-chno=\"1\" vetro-fallback=\"http://lists.example.test/live/12.m3u8|http://lists.example.test/live/13.m3u8#hd|ftp://lists.example.test/live/99|http://lists.example.test/live/11.m3u8\",Alpha São Paulo\r\n" +
        "http://lists.example.test/live/11.m3u8\r\n" +
        "#EXTVLCOPT:http-user-agent=x\r\n" +
        "#EXTINF:-1 tvg-id=\"Beta.br\" tvg-name=\"Beta\" tvg-chno=\"7\" group-title=\"Filmes, séries\",Beta, o canal\r\n" +
        "/live/21.m3u8\r\n" +
        "#EXTINF:-1 tvg-id=\"Alpha.br\" tvg-name=\"Alpha São Paulo\" tvg-chno=\"900\" group-title=\"Abertos\",Alpha São Paulo\r\n" +
        "http://lists.example.test/live/14.m3u8\r\n" +
        "#EXTINF:-1 tvg-id=\"Alpha.br\" tvg-name=\"Alpha São Paulo 4K\" tvg-chno=\"1\" group-title=\"4K\",Alpha São Paulo 4K\r\n" +
        "http://lists.example.test/live/15.m3u8#4k\r\n" +
        "#EXTINF:5400 tvg-id=\"Film.br\" tvg-name=\"A film\",A film\r\n" +
        "http://lists.example.test/movie/1.mp4\r\n" +
        "#EXTINF:-1 tvg-id=\"Gamma.br\",\r\n" +
        "http://lists.example.test/live/31.m3u8\r\n" +
        "#EXTINF:-1 tvg-id=\"Delta.br\" tvg-name=\"Delta\",Delta\r\n" +
        "ftp://lists.example.test/live/41\r\n" +
        "#EXTINF:-1 tvg-id=\"Echo.br\" tvg-name=\"Echo\",Echo\r\n" +
        "http://user:secret@lists.example.test/live/51.m3u8\r\n" +
        "#EXTINF:-1 tvg-name=\"Foxtrot\" tvg-chno=\"0\",\r\n" +
        "http://lists.example.test/live/61.m3u8\r\n";

    private static void IptvTests()
    {
        // ---- the playlist ----
        Uri guide;
        List<IptvEntry> e = IptvPlaylist.Parse(Playlist, new Uri("http://lists.example.test/lineup.m3u"), out guide);
        Check(guide != null && guide.AbsoluteUri == "http://lists.example.test/guide.xml", "iptv: the header names the guide");
        Check(e.Count == 4, "iptv: live entries with a name and an http address (a film, a nameless line, an ftp one and one with a login are left out), got " + e.Count);
        IptvEntry alpha = e[0];
        Check(alpha.Name == "Alpha São Paulo" && alpha.GuideId == "Alpha.br" && alpha.Group == "Abertos" && alpha.Number == 1, "iptv: name, guide id, group and number of the first entry");
        Check(alpha.Logo == "http://lists.example.test/logo/1.png", "iptv: the logo address");
        Check(alpha.Streams.Count == 4 && alpha.Streams[0] == "http://lists.example.test/live/11.m3u8", "iptv: the main stream comes first");
        Check(alpha.Streams[1] == "http://lists.example.test/live/12.m3u8" && alpha.Streams[2] == "http://lists.example.test/live/13.m3u8" && alpha.Streams[3] == "http://lists.example.test/live/14.m3u8",
            "iptv: the fallbacks follow in order, a fragment is not kept, one that is not http is dropped, the main stream is not listed twice, a repeated entry adds its stream");
        Check(e[1].Name == "Beta, o canal" && e[1].Group == "Filmes, séries" && e[1].Streams[0] == "http://lists.example.test/live/21.m3u8", "iptv: a comma in a name or a group, and a relative address resolved against the playlist");
        Check(e[2].Name == "Alpha São Paulo 4K" && e[2].Number == 1 && e[2].Streams[0] == "http://lists.example.test/live/15.m3u8", "iptv: the same guide id with another name is another channel, and '#4k' is not part of the address");
        Check(e[3].Name == "Foxtrot" && e[3].GuideId == "" && e[3].Number == 0, "iptv: a name from tvg-name when the line has none, no number for chno 0");
        Check(alpha.Key != e[2].Key && alpha.Key == IptvPlaylist.Parse(Playlist, null, out guide)[0].Key, "iptv: the key is the same on every read and differs between channels");
        Uri none;
        Check(IptvPlaylist.Parse("", null, out none).Count == 0 && none == null, "iptv: an empty playlist");
        Check(IptvPlaylist.Parse("#EXTM3U url-tvg=\"http://a.example.test/g.xml.gz,http://b.example.test/g.xml\"\n#EXTINF:-1,A\nhttp://a.example.test/1", null, out none).Count == 1 && none.Host == "a.example.test", "iptv: url-tvg with several guides gives the first");
        Check(IptvPlaylist.Parse("#EXTINF:-1 tvg-name=\"A\",A\n#EXTINF:-1,B\nhttp://a.example.test/1\nhttp://a.example.test/2", null, out none).Count == 1, "iptv: an EXTINF with no address is dropped, an address with no EXTINF too");
        Check(IptvPlaylist.Parse("#EXTINF:abc,A\nhttp://a.example.test/1\n#EXTINF:-1\nhttp://a.example.test/2", null, out none).Count == 0, "iptv: a broken EXTINF is skipped, never thrown");

        // ---- the list the viewer sees ----
        var tv = new List<Channel> { new Channel { Id = 11, Major = 1, Name = "Rai 1" }, new Channel { Id = 12, Major = 2, Name = "Rai 2" }, new Channel { Id = 13, Major = 3, Name = "Hidden", Hidden = true } };
        List<Channel> only = IptvPlaylist.Lineup(tv, e, true, 1, true);
        Check(only.Count == 4 && only.TrueForAll(c => c.Iptv != null), "iptv: only leaves the TV's own channels out");
        var byNumber = new ChannelList(only);
        Check(byNumber.ByNumber(1).Name == "Alpha São Paulo" && byNumber.ByNumber(7).Name == "Beta, o canal", "iptv: playlistNumbers makes the typed number the playlist's tvg-chno");
        Check(byNumber.ByNumber(2).Name == "Alpha São Paulo 4K" && byNumber.ByNumber(3).Name == "Foxtrot", "iptv: a number taken or missing is numbered from start in the playlist's order, skipping the used ones");
        List<Channel> seq = IptvPlaylist.Lineup(null, e, true, 100, false);
        var bySeq = new ChannelList(seq);
        Check(bySeq.ByNumber(100).Name == "Alpha São Paulo" && bySeq.ByNumber(101).Name == "Beta, o canal" && bySeq.ByNumber(103).Name == "Foxtrot", "iptv: without playlistNumbers the channels are numbered from start");
        List<Channel> mixed = IptvPlaylist.Lineup(tv, e, false, 1, true);
        var mixedList = new ChannelList(mixed);
        Check(mixed.Count == 7 && mixedList.ByNumber(1).Iptv == null && mixedList.ByNumber(2).Iptv == null, "iptv: with the TV's channels kept they keep their numbers");
        Check(mixedList.ByNumber(3).Iptv != null && mixedList.ByNumber(7).Name == "Beta, o canal", "iptv: a hidden channel's number is free for the playlist");
        var ids = new HashSet<ulong>();
        foreach (Channel c in mixed) Check(ids.Add(c.Id), "iptv: ids are unique");
        Check(only[0].Id >= 0x8000000000000000UL && IptvPlaylist.Id("a\nb") == IptvPlaylist.Id("a\nb") && IptvPlaylist.Id("a\nb") != IptvPlaylist.Id("a\nc"), "iptv: ids are stable hashes with the top bit set");
        var crowd = new List<IptvEntry>();
        for (int i = 0; i < 10005; i++) { var x = new IptvEntry { Key = "k" + i, Name = "n" + i }; x.Streams.Add("http://a.example.test/" + i); crowd.Add(x); }
        Check(IptvPlaylist.Lineup(null, crowd, true, 1, false).Count == 9999, "iptv: past 9999 there is no number, so no channel");

        // ---- the settings ----
        IptvSettings s = IptvSettings.Parse("{\"mode\":\"m3u\",\"sourceMode\":\"m3u\",\"url\":\"http://lists.example.test/lineup.m3u\",\"guide\":\"\",\"user\":\"u\",\"password\":\"p\",\"only\":true,\"playlistNumbers\":\"true\",\"start\":7}");
        Check(s.Usable && s.Only && s.PlaylistNumbers && s.Start == 7 && s.Guide == "", "iptv settings: a file as the service writes it");
        Check(!IptvSettings.Parse("{\"mode\":\"xtream\",\"url\":\"http://a.example.test\"}").Usable && !IptvSettings.Parse("{\"mode\":\"m3u\",\"url\":\"file:///x\"}").Usable && !IptvSettings.Parse("{}").Usable, "iptv settings: only m3u with an http address is usable");
        IptvSettings d = IptvSettings.Parse("{\"mode\":\"m3u\",\"url\":\"http://a.example.test/l.m3u\",\"start\":0}");
        Check(!d.Only && !d.PlaylistNumbers && d.Start == 1, "iptv settings: everything off by default, start at least 1");
        Check(IptvSettings.Parse("{\"mode\":\"m3u\",\"url\":\"http://a.example.test/l\",\"start\":99999}").Start == 9999, "iptv settings: start at most 9999");
        bool bad = false;
        try { IptvSettings.Parse("not json"); } catch (Exception) { bad = true; }
        Check(bad, "iptv settings: text that is not JSON throws (the tuner then runs without IPTV)");

        // ---- the guide ----
        const string xml = "<?xml version='1.0' encoding='utf-8'?><!DOCTYPE tv [<!ENTITY x 'y'>]><tv>" +
            "<channel id=\"Alpha.br\"><display-name>Alpha</display-name></channel>" +
            "<programme channel=\"Alpha.br\" start=\"20261222100000 -0300\" stop=\"20261222110000 -0300\"><title lang=\"pt\">Jornal</title><title>Other</title><desc>News &amp; weather</desc></programme>" +
            "<programme channel=\"alpha.br\" start=\"20261222090000 -0300\" stop=\"20261222100000 -0300\"><title>Early</title></programme>" +
            "<programme channel=\"Alpha.br\" start=\"20261222140000\" stop=\"20261222150000\"><title>Utc time</title></programme>" +
            "<programme channel=\"Alpha.br\" start=\"20261222150000\" stop=\"20261222150000\"><title>Zero length</title></programme>" +
            "<programme channel=\"Alpha.br\" start=\"20261222160000\" stop=\"20261222170000\"><desc>No title</desc></programme>" +
            "<programme channel=\"Alpha.br\" start=\"20261201000000\" stop=\"20261201010000\"><title>Long ago</title></programme>" +
            "<programme channel=\"Other.br\" start=\"20261222100000\" stop=\"20261222110000\"><title>Not wanted</title></programme>" +
            "<programme channel=\"Alpha.br\" start=\"garbage\" stop=\"20261222110000\"><title>Bad time</title></programme>" +
            "</tv>";
        long t10 = 1797944400;   // 2026-12-22 13:00:00 UTC, which is 10:00 at -0300
        long early = IptvGuide.Parse(new MemoryStream(Encoding.UTF8.GetBytes(xml)), t10 - 4 * 3600, t10 + 6 * 3600, new[] { "Alpha.br" })["Alpha.br"][0].Start;
        Check(early == t10 - 3600, "iptv guide: 09:00 at -0300 is 12:00 UTC");
        Dictionary<string, List<GuideEvent>> g = IptvGuide.Parse(new MemoryStream(Encoding.UTF8.GetBytes(xml)), t10 - 4 * 3600, t10 + 6 * 3600, new[] { "Alpha.br" });
        List<GuideEvent> a = g["Alpha.br"];
        Check(g.Count == 1 && a.Count == 3, "iptv guide: the wanted channel's programmes in the window, got " + a.Count);
        Check(a[0].Title == "Early" && a[1].Title == "Jornal" && a[2].Title == "Utc time", "iptv guide: sorted by start, ids compared without case, the first title wins, bad ones skipped");
        Check(a[1].Description == "News & weather" && a[1].Duration == 3600 && a[1].Start == t10 && a[2].Start == t10 + 3600, "iptv guide: description decoded, length from the times, no offset means UTC");
        Check(IptvGuide.Slice(a, t10 + 600, 60, false).Count == 1 && IptvGuide.Slice(a, t10 + 600, 60, false)[0].Description == "" && IptvGuide.Slice(a, t10 + 600, 60, true)[0].Description == "News & weather", "iptv guide: a slice overlaps the window and keeps the text on request");
        Check(IptvGuide.Slice(null, 0, 10, true).Count == 0 && IptvGuide.Slice(a, t10 + 100 * 3600, 10, true).Count == 0, "iptv guide: nothing known, nothing in the window");
        long unix;
        Check(IptvGuide.TryTime("20261222130000 +0000", out unix) && unix == t10 && IptvGuide.TryTime("20261222130000", out unix) && unix == t10, "iptv guide: +0000 and no offset are UTC");
        Check(IptvGuide.TryTime("20261222133000 +0530", out unix) && unix == t10 - 5 * 3600, "iptv guide: a half-hour offset east of UTC");
        Check(IptvGuide.TryTime("20261222100000 -0300", out unix) && unix == t10 && IptvGuide.TryTime("20261222153000 +0230", out unix) && unix == t10, "iptv guide: east and west of UTC");
        Check(!IptvGuide.TryTime("", out unix) && !IptvGuide.TryTime(null, out unix) && !IptvGuide.TryTime("2026122", out unix) && !IptvGuide.TryTime("20261322100000", out unix), "iptv guide: unusable times");
        bool notXml = false;
        try { IptvGuide.Parse(new MemoryStream(Encoding.UTF8.GetBytes("<tv><programme")), 0, long.MaxValue, new[] { "a" }); } catch (Exception) { notXml = true; }
        Check(notXml, "iptv guide: text that is not XML throws");

        // ---- which address next ----
        var f = new IptvFailover(3);
        f.Playing(100);
        Check(f.Failed(110) == 0 && f.Failed(111) == 0, "iptv failover: the same address twice before the next one");
        Check(f.Failed(112) == 1 && f.Index == 1, "iptv failover: then the next variant");
        Check(f.Failed(113) == 1 && f.Failed(114) == 1 && f.Failed(115) == 2, "iptv failover: its own two retries, then the one after");
        Check(f.Failed(116) == 2 && f.Failed(117) == 2 && f.Failed(118) == -1, "iptv failover: every variant failed: nothing is left");
        var one = new IptvFailover(1);
        Check(one.Failed(0) == 0 && one.Failed(1) == 0 && one.Failed(2) == -1, "iptv failover: a channel with one address is retried twice, then given up");
        var healthy = new IptvFailover(2);
        healthy.Failed(0); healthy.Failed(1);
        healthy.Playing(2);
        Check(healthy.Failed(2 + IptvFailover.HealthySeconds) == 0, "iptv failover: a stream that played a minute has its retries back");
        var back = new IptvFailover(3);
        back.Failed(0); back.Failed(1); Check(back.Failed(2) == 1, "iptv failover: onto the first variant");
        back.Playing(10);
        Check(back.Failed(10 + IptvFailover.StableSeconds) == 1 && back.Failed(10 + IptvFailover.StableSeconds + 1) == 1, "iptv failover: a stable variant is retried at its address first");
        Check(back.Failed(10 + IptvFailover.StableSeconds + 2) == 0 && back.Index == 0, "iptv failover: then the main stream, not the next variant");
        Check(back.Failed(10 + IptvFailover.StableSeconds + 3) == 0 && back.Failed(10 + IptvFailover.StableSeconds + 4) == 0 && back.Failed(10 + IptvFailover.StableSeconds + 5) == 1, "iptv failover: and from the main stream on as at the start");
        var shortStay = new IptvFailover(3);
        shortStay.Failed(0); shortStay.Failed(0); shortStay.Failed(0);
        shortStay.Playing(5);
        shortStay.Failed(5 + IptvFailover.StableSeconds - 1); shortStay.Failed(5 + IptvFailover.StableSeconds - 1);
        Check(shortStay.Failed(5 + IptvFailover.StableSeconds - 1) == 2, "iptv failover: not stable for ten minutes: the next variant");

        // ---- favourites ----
        string dir = Path.Combine(Path.GetTempPath(), "vetro-favorites-" + Guid.NewGuid().ToString("N")), file = Path.Combine(dir, "fav.json");
        Directory.CreateDirectory(dir);
        var favs = new Favorites(file);
        Channel c1 = only[0], c2 = only[1], c3 = tv[0];
        Check(favs.Count == 0 && !favs.Has(c1), "favourites: none at the start, no file needed");
        Check(c1.ListName == c1.Name && c1.ListName.Length == c1.Name.Length, "favourites: an unmarked channel shows its name as it is");
        Check(favs.Toggle(c1) && c1.Favorite && favs.Has(c1) && favs.Count == 1, "favourites: a channel is marked");
        Check(c1.ListName == "\u25C6 " + c1.Name, "favourites: a marked channel shows a diamond before its name in the list and the guide");
        Check(favs.Toggle(c3) && favs.Count == 2, "favourites: a channel of the TV too");
        var again = new Favorites(file);
        Check(again.Has(c1) && again.Has(c3) && !again.Has(c2), "favourites: kept in the file");
        Check(!again.Toggle(c1) && !again.Has(c1) && !c1.Favorite, "favourites: toggled off");
        var renumbered = IptvPlaylist.Lineup(null, e, true, 500, false);
        Check(again.Has(renumbered[0]) == false && new Favorites(file).Has(renumbered[0]) == false, "favourites: off stays off");
        again.Toggle(c1);
        Check(new Favorites(file).Has(renumbered[0]) && renumbered[0].Major == 500, "favourites: a channel is known by what it is, not by its number");
        List<Channel> marked = IptvPlaylist.Lineup(tv, e, false, 1, true);
        new Favorites(file).Mark(marked);
        Check(marked.FindAll(c => c.Favorite).Count == 2, "favourites: Mark sets the flag on the channels of a new list");
        ChannelList favList = new Favorites(file).Of(new ChannelList(marked), only[0].Id);
        Check(favList.Count == 2 && favList.Current != null && favList.Current.Id == only[0].Id, "favourites: the list of favourites, positioned on the channel on screen");
        File.WriteAllText(file, "[\"iptv:alpha são paulo\",\"iptv:beta, o canal\"]");
        var legacy = new Favorites(file);
        Check(legacy.Has(only[0]) && legacy.Has(only[1]) && !legacy.Has(only[2]) && !legacy.Has(c3), "favourites: the keys of the older IPTV tuner (the name in lower case) still mark the channel with that name");
        Check(!legacy.Toggle(only[0]) && !legacy.Has(only[0]) && legacy.Has(only[1]), "favourites: unmarking drops the old key");
        Check(!new Favorites(file).Has(only[0]) && new Favorites(file).Has(only[1]) && legacy.Toggle(only[0]) && new Favorites(file).Has(only[0]), "favourites: and the file follows, with the new key for what is marked now");
        File.WriteAllText(file, "{not an array");
        Check(new Favorites(file).Count == 0, "favourites: a damaged file is an empty set");
        File.WriteAllText(file, "[1,\"iptv:x\",null]");
        Check(new Favorites(file).Count == 1, "favourites: only the strings count");
        Check(new Favorites(null).Toggle(c1) && !new Favorites(Path.Combine(dir, "missing", "x.json")).Toggle(null), "favourites: no file means memory only");
        Directory.Delete(dir, true);

        // ---- words ----
        UiText.Select("pt_BR.utf8");
        Check(UiText.T("Loading…") == "Carregando…" && UiText.T("Not a known text") == "Not a known text", "text: Portuguese words, an unknown one stays");
        Check(UiText.NoChannel(12) == "Canal 12 não existe", "text: no such channel");
        Check(UiText.Date(new DateTimeOffset(2026, 12, 22, 10, 0, 0, TimeSpan.Zero), false) == "terça-feira 22 de dezembro" && UiText.Date(new DateTimeOffset(2026, 12, 22, 10, 0, 0, TimeSpan.Zero), true) == "ter 22 dez", "text: Portuguese date");
        Check(ProgramClock.Remaining(1000, 4500, 1000) == "1 h 15 min restantes", "text: the progress row follows the language");
        UiText.Select("en_US.utf8");
        Check(!UiText.Translated && UiText.T("Loading…") == "Loading…" && UiText.NoChannel(12) == "No channel 12" && UiText.Date(new DateTimeOffset(2026, 12, 22, 10, 0, 0, TimeSpan.Zero), true) == "Tue 22 Dec", "text: English is what the code holds");
        UiText.Select(null);
        Check(ProgramClock.Remaining(1000, 4500, 1000) == "1 h 15 min left", "text: no language, no change");
    }
}
