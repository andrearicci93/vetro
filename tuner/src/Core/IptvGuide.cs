using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text.RegularExpressions;
using System.Xml;

namespace Tuner.Core
{
    /// <summary>
    /// The programme guide of an IPTV playlist, XMLTV: &lt;programme channel="id" start="20261222090000 -0300" stop="..."&gt;&lt;title&gt;..&lt;/title&gt;&lt;desc&gt;..&lt;/desc&gt;.
    /// Pure: the stream in, the programmes of the wanted channels out, as <see cref="GuideEvent"/> in true UTC like every other schedule of the tuner.
    /// </summary>
    internal static class IptvGuide
    {
        private static readonly Regex Time = new Regex("^(\\d{14})(?:\\s*([+-])(\\d{2})(\\d{2}))?", RegexOptions.CultureInvariant);

        /// <summary>A guide larger than this many characters is refused (the reader stops): what a TV can hold in memory.</summary>
        public const long MaxCharacters = 96L * 1024 * 1024;

        /// <summary>
        /// The programmes of the <paramref name="channels"/> (guide ids, compared without case) that end after <paramref name="from"/> and start before
        /// <paramref name="until"/>, Unix seconds, sorted by start for each channel. A programme with no title, no usable times or an end that is not after
        /// its start is skipped. Throws when the text is not XML.
        /// </summary>
        public static Dictionary<string, List<GuideEvent>> Parse(Stream input, long from, long until, ICollection<string> channels)
        {
            var result = new Dictionary<string, List<GuideEvent>>(StringComparer.OrdinalIgnoreCase);
            var wanted = new HashSet<string>(channels, StringComparer.OrdinalIgnoreCase);
            var settings = new XmlReaderSettings { DtdProcessing = DtdProcessing.Ignore, XmlResolver = null, MaxCharactersInDocument = MaxCharacters };
            using (XmlReader r = XmlReader.Create(input, settings))
            {
                while (r.Read())
                {
                    if (r.NodeType != XmlNodeType.Element || r.LocalName != "programme") continue;
                    string channel = r.GetAttribute("channel");
                    long start, stop;
                    if (channel == null || !wanted.Contains(channel) || !TryTime(r.GetAttribute("start"), out start) || !TryTime(r.GetAttribute("stop"), out stop)) continue;
                    if (stop <= start || stop <= from || start >= until || stop - start > int.MaxValue) continue;
                    string title = "", desc = "";
                    using (XmlReader p = r.ReadSubtree())
                    {
                        p.Read();                                   // onto the programme itself
                        while (!p.EOF)
                        {
                            if (p.NodeType == XmlNodeType.Element && p.LocalName == "title" && title.Length == 0) title = p.ReadElementContentAsString().Trim();
                            else if (p.NodeType == XmlNodeType.Element && p.LocalName == "desc" && desc.Length == 0) desc = p.ReadElementContentAsString().Trim();
                            else p.Read();
                        }
                    }
                    if (title.Length == 0) continue;
                    List<GuideEvent> events;
                    if (!result.TryGetValue(channel, out events)) result[channel] = events = new List<GuideEvent>();
                    events.Add(new GuideEvent { EventId = (ushort)(start / 60), Start = start, Duration = (int)(stop - start), Title = title, Description = desc });
                }
            }
            foreach (List<GuideEvent> events in result.Values) events.Sort((a, b) => a.Start.CompareTo(b.Start));
            return result;
        }

        /// <summary>The programmes that overlap [from, from + seconds), as copies; <paramref name="keepDescription"/> false leaves the text out, as the TV's own schedules do.</summary>
        public static List<GuideEvent> Slice(List<GuideEvent> events, long from, long seconds, bool keepDescription)
        {
            var slice = new List<GuideEvent>();
            if (events == null) return slice;
            foreach (GuideEvent e in events)
            {
                if (e.End <= from || e.Start >= from + seconds) continue;
                slice.Add(new GuideEvent { EventId = e.EventId, Start = e.Start, Duration = e.Duration, Title = e.Title, Description = keepDescription ? e.Description : "" });
            }
            return slice;
        }

        /// <summary>"20261222090000 -0300" (or no offset: UTC) as Unix seconds in UTC.</summary>
        public static bool TryTime(string text, out long unix)
        {
            unix = 0;
            Match m = Time.Match(text ?? "");
            DateTime t;
            if (!m.Success || !DateTime.TryParseExact(m.Groups[1].Value, "yyyyMMddHHmmss", CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out t)) return false;
            unix = new DateTimeOffset(t, TimeSpan.Zero).ToUnixTimeSeconds();
            if (m.Groups[2].Success)
            {
                int minutes = int.Parse(m.Groups[3].Value, CultureInfo.InvariantCulture) * 60 + int.Parse(m.Groups[4].Value, CultureInfo.InvariantCulture);
                unix -= (m.Groups[2].Value == "-" ? -minutes : minutes) * 60L;
            }
            return true;
        }
    }
}
