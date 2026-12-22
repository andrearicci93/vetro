using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace Tuner.Core
{
    /// <summary>
    /// One channel of an IPTV playlist. Plain data, like <see cref="Channel"/>: no network, no player. A channel that the playlist lists
    /// more than once with the same guide id and name (an FHD, an HD and an SD line, say) is one entry with several streams: the first is the
    /// main one, the others are variants the player falls back to (<see cref="IptvFailover"/>).
    /// </summary>
    internal sealed class IptvEntry
    {
        public string Key = "";                                    // what names the channel from one read of the playlist to the next: guide id and name, never the number or the address
        public string Name = "";
        public string GuideId = "";                                 // tvg-id: the key of the channel in the XMLTV guide
        public string Group = "";                                   // group-title
        public string Logo;                                         // tvg-logo, an http(s) address; null without one
        public int Number;                                          // tvg-chno; 0 when the playlist gives none
        public readonly List<string> Streams = new List<string>();  // absolute http(s) addresses, the main one first
    }

    /// <summary>
    /// A playlist in the M3U/M3U8 form IPTV providers use: "#EXTM3U x-tvg-url=..." and, per channel, "#EXTINF:-1 tvg-id=.. tvg-name=.. tvg-logo=..
    /// group-title=.. tvg-chno=.. vetro-fallback=url|url,Name" followed by the address. Pure: the text in, the entries out.
    /// </summary>
    internal static class IptvPlaylist
    {
        private static readonly Regex Attribute = new Regex("([\\w-]+)\\s*=\\s*\"([^\"]*)\"", RegexOptions.CultureInvariant);
        private static readonly Regex Duration = new Regex("^#EXTINF:\\s*(-?\\d+)", RegexOptions.CultureInvariant);

        /// <summary>The most addresses one channel keeps (the main one and its variants): a line that lists more is cut.</summary>
        public const int MaxStreams = 8;
        public const int MaxNumber = 9999;

        /// <summary>
        /// Reads a playlist. Only live entries count (a duration of 0 or less: a film has its length there). An entry with no name or no
        /// usable address is left out. <paramref name="basis"/> resolves relative addresses (the playlist's own); <paramref name="guide"/> is the
        /// guide the header names (x-tvg-url, or url-tvg), null when it names none. Never throws on a bad line.
        /// </summary>
        public static List<IptvEntry> Parse(string text, Uri basis, out Uri guide)
        {
            var entries = new List<IptvEntry>();
            var byKey = new Dictionary<string, IptvEntry>(StringComparer.Ordinal);
            guide = null;
            IptvEntry pending = null;
            var extra = new List<string>();
            foreach (string raw in (text ?? "").Split('\n'))
            {
                string line = raw.Trim().TrimStart('\ufeff');
                if (line.StartsWith("#EXTM3U", StringComparison.Ordinal))
                {
                    Dictionary<string, string> head = Attributes(line);
                    string listed = Get(head, "x-tvg-url");
                    if (listed.Length == 0) listed = Get(head, "url-tvg");
                    int comma = listed.IndexOf(',');
                    guide = HttpUri(comma >= 0 ? listed.Substring(0, comma) : listed, basis);   // some playlists list several guides: the first
                }
                else if (line.StartsWith("#EXTINF:", StringComparison.Ordinal))
                {
                    pending = null;
                    int split = Separator(line);
                    Match duration = Duration.Match(line);
                    int seconds;
                    if (split < 0 || !duration.Success || !int.TryParse(duration.Groups[1].Value, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out seconds) || seconds > 0) continue;
                    Dictionary<string, string> attrs = Attributes(line.Substring(0, split));
                    string name = line.Substring(split + 1).Trim();
                    if (name.Length == 0) name = Get(attrs, "tvg-name").Trim();
                    if (name.Length == 0) continue;
                    Uri logo = HttpUri(Get(attrs, "tvg-logo"), basis);
                    pending = new IptvEntry { Name = name, GuideId = Get(attrs, "tvg-id").Trim(), Group = Get(attrs, "group-title").Trim(), Logo = logo == null ? null : logo.AbsoluteUri, Number = Number(Get(attrs, "tvg-chno")) };
                    extra.Clear();
                    foreach (string value in Get(attrs, "vetro-fallback").Split('|')) extra.Add(value);
                }
                else if (pending != null && line.Length > 0 && line[0] != '#')
                {
                    string main = Stream(line, basis);
                    if (main != null)
                    {
                        pending.Key = (pending.GuideId + "\n" + pending.Name).ToLowerInvariant();
                        IptvEntry known;
                        if (!byKey.TryGetValue(pending.Key, out known)) { byKey[pending.Key] = known = pending; entries.Add(pending); }
                        else if (known.Number == 0) known.Number = pending.Number;
                        if (known.Logo == null) known.Logo = pending.Logo;
                        AddStream(known, main);
                        foreach (string value in extra) { string alt = Stream(value, basis); if (alt != null) AddStream(known, alt); }
                    }
                    pending = null;
                }
            }
            return entries;
        }

        private static void AddStream(IptvEntry e, string stream)
        {
            if (e.Streams.Count < MaxStreams && !e.Streams.Contains(stream)) e.Streams.Add(stream);
        }

        /// <summary>The address of a stream as the player gets it: absolute http(s), without credentials and without a fragment ("#4k" marks a variant in the playlist, it is not sent). Null when it is not one.</summary>
        public static string Stream(string value, Uri basis)
        {
            Uri uri = HttpUri(value, basis);
            return uri == null ? null : uri.GetLeftPart(UriPartial.Query);
        }

        /// <summary>An absolute http or https address (relative ones are resolved against <paramref name="basis"/>) with no user info; null otherwise.</summary>
        public static Uri HttpUri(string value, Uri basis = null)
        {
            if (string.IsNullOrWhiteSpace(value)) return null;
            value = value.Trim();
            Uri uri;
            if (!(basis == null ? Uri.TryCreate(value, UriKind.Absolute, out uri) : Uri.TryCreate(basis, value, out uri))) return null;
            if ((uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps) || uri.UserInfo.Length != 0) return null;
            return uri;
        }

        /// <summary>The comma that ends the attributes: the first one outside quotes (a name may hold commas, an attribute value may too).</summary>
        private static int Separator(string line)
        {
            bool quoted = false;
            for (int i = 0; i < line.Length; i++)
            {
                if (line[i] == '"') quoted = !quoted;
                else if (line[i] == ',' && !quoted) return i;
            }
            return -1;
        }

        private static Dictionary<string, string> Attributes(string text)
        {
            var d = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (Match m in Attribute.Matches(text)) d[m.Groups[1].Value] = m.Groups[2].Value;
            return d;
        }

        private static string Get(Dictionary<string, string> attrs, string key)
        {
            string v;
            return attrs.TryGetValue(key, out v) ? v : "";
        }

        private static int Number(string value)
        {
            int n;
            return int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out n) && n >= 1 && n <= MaxNumber ? n : 0;
        }

        /// <summary>
        /// The channels of the list. Without <paramref name="only"/> the Samsung channels (<paramref name="broadcast"/>) stay and the playlist's come after
        /// them; with it they are the whole list. A number the playlist gives (<paramref name="playlistNumbers"/>) is kept when it is free, the
        /// others are numbered from <paramref name="start"/> up in the playlist's order, skipping the numbers in use. Past 9999 there is no number:
        /// the channel is left out (the pad types four digits).
        /// </summary>
        public static List<Channel> Lineup(IEnumerable<Channel> broadcast, IEnumerable<IptvEntry> entries, bool only, int start, bool playlistNumbers)
        {
            var list = new List<Channel>();
            if (!only && broadcast != null) list.AddRange(broadcast);
            var numbers = new HashSet<int>();
            var ids = new HashSet<ulong>();
            foreach (Channel c in list) { ids.Add(c.Id); if (!c.Hidden) numbers.Add(c.Major); }
            var items = new List<IptvEntry>(entries ?? new IptvEntry[0]);
            var number = new int[items.Count];
            if (playlistNumbers)
                for (int i = 0; i < items.Count; i++)
                    if (items[i].Number > 0 && numbers.Add(items[i].Number)) number[i] = items[i].Number;
            int next = Math.Max(1, Math.Min(MaxNumber, start));
            for (int i = 0; i < items.Count; i++)
            {
                if (number[i] == 0)
                {
                    while (next <= MaxNumber && !numbers.Add(next)) next++;
                    if (next > MaxNumber) continue;
                    number[i] = next++;
                }
                ulong id = Id(items[i].Key);
                while (!ids.Add(id)) id++;
                list.Add(new Channel { Id = id, Major = number[i], Name = items[i].Name, Iptv = items[i] });
            }
            return list;
        }

        /// <summary>The channel's id in the list: a hash of its key (FNV-1a), with the top bit set so it never meets a service id of the TV.</summary>
        public static ulong Id(string key)
        {
            ulong h = 14695981039346656037UL;
            foreach (byte b in Encoding.UTF8.GetBytes(key ?? "")) h = (h ^ b) * 1099511628211UL;
            return h | 0x8000000000000000UL;
        }
    }
}
