namespace Launcher.Core
{
    /// <summary>
    /// Open at wake (--show-on-wake, #122): the launcher comes up when the TV wakes from standby (Instant On), as it does once after
    /// a cold boot. The remote wakes the TV over infrared, so no key reaches Vetro; the signal is deviced's display state
    /// (memory/pm/state: 1 on, 2 dimmed, 3 picture off, 4 standby, 5 sleep), read by the launcher itself once a second. A wake is
    /// standby (4 or 5) seen, then on (1 or 2): Picture Off turning back on (3 to 1) is not one. The launcher is frozen with the rest
    /// of the TV while it sleeps, so the first reading after the thaw already says 1, about a second after the picture.
    /// After the wake it opens only over Live TV or an input (tv-viewer in front, no screensaver or Ambient), so a cast or an app the
    /// wake brought up keeps the screen. Over an external input only when it is the one the TV was on before the screen went off (an
    /// empty HDMI port the TV comes back to): another input, or any input when none was noted (an app was in front), may be an
    /// HDMI-CEC device that turned the TV on and switched it to itself. If that happens a moment after the launcher opened, and no
    /// key was pressed since, it closes again. Not told apart: a CEC device on the very input the TV was on.
    /// </summary>
    public sealed class WakeShow
    {
        public const string PmKey = "memory/pm/state";
        public const string FrontKey = "memory/appfw/current_fullscreen_appid";
        public const string ScreensaverKey = "memory/window_system/screensaver_on_off";
        public const string LiveTv = "org.tizen.tv-viewer";
        /// <summary>How often the display state is read while the TV is on or asleep.</summary>
        public const double PollSeconds = 1.0;
        /// <summary>After a wake: how often the app in front is read, and how long the TV may take to put Live TV or the input there.</summary>
        public const double SettlePollSeconds = 0.25;
        public const double SettleSeconds = 6.0;
        /// <summary>After the launcher opened at a wake: how long an app or another input coming in front closes it again.</summary>
        public const double WatchSeconds = 8.0;
        /// <summary>No input known (source_type is only kept when it names one: 0 the TV, 13-16 HDMI and so on).</summary>
        public const int Unknown = int.MinValue;

        public enum Step { None, Slept, Woke }
        public enum Verdict { Wait, Show, Skip }

        private int _last = -1;
        public int Last { get { return _last; } }

        public static bool IsOn(int pm) { return pm == 1 || pm == 2; }
        public static bool IsAsleep(int pm) { return pm == 4 || pm == 5; }

        /// <summary>One reading of memory/pm/state. Slept: the screen just went off (Picture Off or standby; the input is noted then).
        /// Woke: standby, then on. A value outside 1-5 (unreadable) leaves the last state as it was.</summary>
        public Step Feed(int pm)
        {
            if (pm < 1 || pm > 5) return Step.None;
            int was = _last;
            _last = pm;
            if (IsOn(was) && !IsOn(pm)) return Step.Slept;
            if (IsAsleep(was) && IsOn(pm)) return Step.Woke;
            return Step.None;
        }

        /// <summary>The input to remember when the screen goes off: an app in front (-1) keeps the input noted before.</summary>
        public static int NoteInput(int noted, int source) { return source >= 0 ? source : noted; }

        /// <summary>Whether the screen after the wake is one the launcher may open over: Live TV, or the external input the TV was on
        /// before, with no screensaver.</summary>
        public static bool Fits(string front, bool screensaver, int source, int inputBefore)
        {
            if (screensaver || front != LiveTv) return false;
            return !(source > 0 && source != inputBefore);
        }

        /// <summary>What to do <paramref name="sinceWake"/> seconds after the wake: open now, look again, or give up.</summary>
        public static Verdict Decide(string front, bool screensaver, int source, int inputBefore, double sinceWake)
        {
            // Another input than before, in front of Live TV: something switched it at the wake. Final, the user's device keeps it.
            if (front == LiveTv && !screensaver && source > 0 && source != inputBefore) return Verdict.Skip;
            if (Fits(front, screensaver, source, inputBefore)) return Verdict.Show;
            return sinceWake >= SettleSeconds ? Verdict.Skip : Verdict.Wait;
        }

        /// <summary>While the launcher opened at a wake is up and untouched: false once an app (not Live TV) or another external input
        /// came in front, so it closes. An unreadable app id (null) keeps it.</summary>
        public static bool StillFits(string front, int source, int inputBefore)
        {
            if (front != null && front != LiveTv) return false;
            return !(source > 0 && source != inputBefore);
        }
    }
}
