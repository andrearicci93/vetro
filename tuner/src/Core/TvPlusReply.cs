using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text.Json;

namespace Tuner.Core
{
    /// <summary>
    /// Samsung TV Plus (IP) channels have no programmes in tvs-daemon: their schedule comes from Samsung's TV Plus service, which the
    /// TV's slive provider daemon serves. <see cref="Tvs.TvPlus"/> sends the request; this holds the request text and the reply parser,
    /// so the format is testable without the TV.
    ///
    /// Request to the daemon's <c>GetProgramList</c>:
    ///   {"TCServiceId":"&lt;the channel's tvs service id, as text&gt;","start_time":&lt;unix seconds&gt;,"duration":&lt;seconds&gt;}
    /// Reply:
    ///   {"ret":true,"virtual_program_map":[{"key":&lt;start unix seconds&gt;,"duration":&lt;seconds&gt;,
    ///     "title":"…","short_desc":"…", …}]}
    /// The key names were read off the TV (the provider's <c>FCMarshal::VCServiceIdToJson</c>/<c>StartTimeToJson</c>/<c>DurationToJson</c>
    /// write TCServiceId, start_time and duration; the daemon's reply has the same shape as its cached_programs file).
    /// </summary>
    internal static class TvPlusReply
    {
        /// <summary>The JSON request of GetProgramList for a window.</summary>
        public static string Request(ulong serviceId, long start, long seconds)
        {
            return "{\"TCServiceId\":\"" + serviceId.ToString(CultureInfo.InvariantCulture)
                + "\",\"start_time\":" + start.ToString(CultureInfo.InvariantCulture)
                + ",\"duration\":" + seconds.ToString(CultureInfo.InvariantCulture) + "}";
        }

        /// <summary>
        /// The programmes in a reply, in start order. Returns false only when the reply is not the expected JSON (so a refusal can be
        /// told from "no data": ret true with an empty map is a true with no events). Programmes without a length or a title are left out.
        /// </summary>
        public static bool Parse(string reply, bool keepDescription, out List<GuideEvent> events)
        {
            events = new List<GuideEvent>();
            if (string.IsNullOrEmpty(reply)) return false;
            try
            {
                using (JsonDocument doc = JsonDocument.Parse(reply))
                {
                    JsonElement root = doc.RootElement, ret, map;
                    if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("ret", out ret) || ret.ValueKind != JsonValueKind.True) return false;
                    if (!root.TryGetProperty("virtual_program_map", out map) || map.ValueKind != JsonValueKind.Array) return true;
                    foreach (JsonElement p in map.EnumerateArray())
                    {
                        long s = Number(p, "key"), d = Number(p, "duration");
                        string title = GuideText.Clean(Text(p, "title"));
                        if (d <= 0 || title.Length == 0) continue;
                        // The TV Plus titles have no "^Genre" suffix (that is the daemon's), Clean is all they need.
                        events.Add(new GuideEvent
                        {
                            Start = s, Duration = d, Title = title,
                            Description = keepDescription ? GuideText.Clean(Text(p, "short_desc")) : ""
                        });
                    }
                    events.Sort((a, b) => a.Start.CompareTo(b.Start));
                }
            }
            catch (JsonException) { return false; }
            return true;
        }

        /// <summary>The programme on air at <paramref name="now"/> in a schedule (or, when the schedule starts later, the next one).</summary>
        public static GuideEvent At(List<GuideEvent> events, long now)
        {
            if (events == null || events.Count == 0) return null;
            foreach (GuideEvent e in events) if (e.Start <= now && now < e.End) return e;
            return events[0].Start > now ? events[0] : null;
        }

        private static long Number(JsonElement p, string name)
        {
            JsonElement v;
            if (p.ValueKind != JsonValueKind.Object || !p.TryGetProperty(name, out v)) return 0;
            if (v.ValueKind == JsonValueKind.Number) { long n; return v.TryGetInt64(out n) ? n : 0; }
            if (v.ValueKind == JsonValueKind.String) { long n; return long.TryParse(v.GetString(), NumberStyles.Integer, CultureInfo.InvariantCulture, out n) ? n : 0; }
            return 0;
        }

        private static string Text(JsonElement p, string name)
        {
            JsonElement v;
            if (p.ValueKind != JsonValueKind.Object || !p.TryGetProperty(name, out v)) return "";
            return v.ValueKind == JsonValueKind.String ? v.GetString() ?? "" : "";
        }
    }
}
