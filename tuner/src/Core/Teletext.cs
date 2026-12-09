namespace Tuner.Core
{
    /// <summary>
    /// Samsung's own teletext, drawn by tv-viewer over live TV. While its page is on screen the remote's CH+/- keys turn its pages,
    /// so they are not a zap: the tuner must not answer them (it reads the remote in parallel, so the press still reaches Samsung's app).
    /// tv-viewer writes the state in a vconf key: 0 closed, 1 the teletext page (normal or MIX), 2 teletext subtitles. Subtitles are
    /// not a page and leave the channel keys alone, so only 1 counts. Pure logic: the vconf call lives in Program.cs.
    /// </summary>
    internal static class Teletext
    {
        /// <summary>The vconf key tv-viewer keeps the teletext mode in.</summary>
        public const string ModeKey = "memory/ttx/ttx_mode";

        /// <summary>
        /// The remote's teletext key: XF86TTXMIX is 192 in the TV's key layout (tizen_key_layout.txt.tv, the same in the Tizen 6.0, 6.5, 9
        /// and 10 firmware). The tuner steps aside for it, so the press reaches Samsung's app.
        /// </summary>
        public const int Key = 192;

        public static bool IsKey(int code) { return code == Key; }

        /// <summary>The mode of the teletext page (Samsung's TTX_KEY_MODE value for normal/MIX teletext).</summary>
        public const int PageMode = 1;

        /// <summary>True when the teletext page is on screen and owns CH+/- as page up/down.</summary>
        public static bool IsOn(int mode) { return mode == PageMode; }
    }

    /// <summary>Remembers a real page session, not a TTX key toggle. Failed readings never end a session.</summary>
    internal sealed class TeletextSession
    {
        private bool _pageSeen;
        public bool Observe(int? mode, bool liveTv, bool canResume)
        {
            if (!liveTv) { _pageSeen = false; return false; }
            if (!mode.HasValue) return false;
            if (Teletext.IsOn(mode.Value)) { _pageSeen = true; return false; }
            if (!_pageSeen || (mode.Value != 0 && mode.Value != 2) || !canResume) return false;
            _pageSeen = false;
            return true;
        }
    }
}
