using System;
using System.Collections.Generic;

namespace Tuner.Core
{
    /// <summary>
    /// The clock of the daemon's guide times. On DVB (Europe, the Americas' DVB-T2) <c>ProgramData.StartTime</c> and the schedule's starts are
    /// Unix UTC seconds. On Brazil's ISDB-T (local set BRA_DTV) the broadcaster sends the EIT in local time and the daemon keeps those
    /// wall-clock seconds as if they were UTC, and <c>GetProgramList</c> filters on that same clock (#460: probes on a Q70A, BRA_DTV,
    /// 2310.0, and on a U8000F, DVB-T2). The GPS offset between StartTime and UtcStartTime is the same on both, so the TV's data cannot
    /// tell them apart: the service says which (the start argument --epg-local-time, from the local set). Everything past the tuner's
    /// calls to the daemon works in true UTC; this is the one conversion, both ways. Off, it changes nothing.
    /// </summary>
    internal static class EpgClock
    {
        /// <summary>A UTC time as the daemon's guide reads it: the window start of a schedule request.</summary>
        public static long ToDaemon(long utc, bool local, TimeSpan offset)
        {
            return local ? utc + (long)offset.TotalSeconds : utc;
        }

        /// <summary>A time from the daemon's guide as true UTC. 0 (no programme) stays 0.</summary>
        public static long FromDaemon(long time, bool local, TimeSpan offset)
        {
            return local && time > 0 ? time - (long)offset.TotalSeconds : time;
        }

        /// <summary>Every start of a schedule reply as true UTC; lengths do not change.</summary>
        public static void FromDaemon(List<GuideEvent> events, bool local, TimeSpan offset)
        {
            if (!local || events == null) return;
            foreach (GuideEvent e in events) e.Start = FromDaemon(e.Start, true, offset);
        }
    }
}
