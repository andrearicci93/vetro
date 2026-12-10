using System;
using System.Globalization;

namespace Launcher.Core
{
    /// <summary>The launcher's clock (the dashboard's Clock option): how <c>--clock</c> reads and how the time is written. No EFL types.</summary>
    public static class ClockFormat
    {
        /// <summary>12 or 24 for <c>--clock 12</c> / <c>--clock 24</c>; 0 (no clock) for anything else or nothing.</summary>
        public static int ParseMode(string arg)
        {
            if (arg == "12") return 12;
            if (arg == "24") return 24;
            return 0;
        }

        /// <summary>"21:05" (24) or "9:05 PM" (12), in the invariant culture so AM/PM never comes out empty or translated.</summary>
        public static string Text(DateTime t, int mode)
        {
            return t.ToString(mode == 12 ? "h:mm tt" : "HH:mm", CultureInfo.InvariantCulture);
        }
    }
}
