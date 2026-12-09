namespace Tuner.Core
{
    /// <summary>
    /// Samsung's own subtitles, drawn by tv-viewer over live TV. The remote's subtitle key (XF86Subtitle, 207 in the TV's key layout; the
    /// owner confirms it for #369) opens them: the tuner does not draw subtitles, it only gets out of the way, because the window manager
    /// hands the key to Samsung's app as well, as for teletext (#392). Unlike a teletext page the subtitles own no channel key, so CH+/-
    /// still zap and still wake the tuner; only the automatic takeover and the focus reclaim must not cover them. The on/off state lives in
    /// a vconf key (0 = off). Pure logic: the vconf call lives in Program.cs.
    /// </summary>
    internal static class SubtitleHandoff
    {
        /// <summary>
        /// The vconf key that holds whether subtitles are on (0 = off, anything else on). CANDIDATE, to confirm on the TV: this is the
        /// subtitle on/off setting the tuner's own Audio toast writes and reads (Tvs.SubtitleSettings.OnKey, the same string), and the one
        /// Samsung's renderer is told about. Whether the remote's subtitle key drives this same key, or a separate runtime state the way
        /// tv-viewer does for teletext (memory/ttx/ttx_mode, #392), is what a Frame test has to show. A key that cannot be read keeps the
        /// tuner's old behaviour, so a wrong guess here loses nothing but the "stay away" and "come back" refinements.
        /// </summary>
        public const string OnKey = "db/menu/subtitle/subtitle";

        /// <summary>True when the value means subtitles are on: any non-zero, as the setting is read elsewhere (SubtitleSettings.Read).</summary>
        public static bool IsOn(int value) { return value != 0; }

        /// <summary>
        /// The remote's subtitle key. The TV's key layout has two names for it, XF86Subtitle 207 and XF86Caption 213 (the same in the Tizen
        /// 6.0, 6.5, 9 and 10 firmware); the Frame's AD.SUBT key reads 213 (#369). The tuner steps aside for both.
        /// </summary>
        public const int SubtitleKey = 207, CaptionKey = 213;

        public static bool IsKey(int code) { return code == SubtitleKey || code == CaptionKey; }
    }

    /// <summary>
    /// Remembers a subtitle handoff that really started (the tuner stepped aside for the remote's subtitle key), not the Audio toast's own
    /// writes to the same setting. Failed readings never end a handoff and never resume it. The tuner must not cover the subtitles while
    /// they are on, and comes back once they are confirmed off again.
    /// </summary>
    internal sealed class SubtitleHandoffSession
    {
        private bool _onSeen;

        /// <summary>
        /// One reading of the on/off setting. True once, when the subtitles are confirmed off after having been seen on and the tuner may
        /// come back; false while they are on, while a reading failed, while another app or input cancelled the handoff, or while the tuner
        /// may not resume yet (the launcher is open).
        /// </summary>
        /// <param name="on">The setting as read now; null when it could not be read.</param>
        /// <param name="liveTv">Samsung's live TV is still what is on screen (false: another app or input took over).</param>
        /// <param name="canResume">The tuner may come back now (no launcher, the TV app is up on the TV input and has the keys).</param>
        public bool Observe(int? on, bool liveTv, bool canResume)
        {
            if (!liveTv) { _onSeen = false; return false; }                 // another app or input: the handoff is over
            if (!on.HasValue) return false;                                  // a failed reading is not an answer
            if (SubtitleHandoff.IsOn(on.Value)) { _onSeen = true; return false; }   // subtitles on: stay away, never resume
            if (!_onSeen || !canResume) return false;                        // not seen on yet, or the tuner may not come back yet
            _onSeen = false;
            return true;                                                     // confirmed off after on: bring the tuner back
        }
    }
}