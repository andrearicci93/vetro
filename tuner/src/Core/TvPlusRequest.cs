namespace Tuner.Core
{
    /// <summary>
    /// The launcher's Samsung TV Plus tile, on a TV with TV Plus channels and no standalone TV Plus app: the tile opens Samsung's live TV app,
    /// which plays whatever it played last (an antenna channel on the Q80A), and writes "tvplus" on the control pipe. The tuner then lands on
    /// a TV Plus channel of its own list (<see cref="ChannelList.TvPlusChoice"/>) once Samsung's app is the one in front, and never later than
    /// <see cref="WindowSeconds"/> after the request: a tune that comes after the viewer has moved on would be a switch nobody asked for.
    ///
    /// Rules (pure logic, fed about twice a second like <see cref="Takeover"/>):
    ///  * Tune when Samsung's app is up, it or the tuner has the keys, no launcher window is open, the channel list is there and the input is
    ///    the TV (source 0) or an app's (-1: Samsung's own TV Plus playback);
    ///  * Drop when the window has passed, the input is HDMI or another one, or another app has the keys after Samsung's app had them in this
    ///    request (an app that was in front when the tile was chosen, Netflix under the launcher, is still in front until the viewer comes);
    ///  * Wait otherwise. A later "live", "resume", "tune", a key or Power cancels the request (<see cref="Cancel"/>).
    /// </summary>
    internal sealed class TvPlusRequest
    {
        public const double WindowSeconds = 8;
        /// <summary>The source type read when the input cannot be read: every input then counts as the TV, as in the tuner's own input check.</summary>
        public const int SourceUnknown = int.MinValue;

        public enum Step { None, Wait, Tune, Drop }

        private double _askedAt = -1;
        private bool _seenTv;

        /// <summary>Why the last request was dropped, for the log; null while none was.</summary>
        public string Dropped { get; private set; }

        public bool Pending { get { return _askedAt >= 0; } }

        public void Ask(double now)
        {
            _askedAt = now < 0 ? 0 : now;
            _seenTv = false;
            Dropped = null;
        }

        /// <summary>Forgets a pending request; true when there was one.</summary>
        public bool Cancel()
        {
            bool was = Pending;
            _askedAt = -1;
            _seenTv = false;
            return was;
        }

        /// <param name="now">Seconds on the same clock as <see cref="Ask"/>.</param>
        /// <param name="launcherOpen">A launcher window (the Dock, its Task manager, the osd 123) is on screen.</param>
        /// <param name="up">The application manager says Samsung's live TV app is up (focus or visible).</param>
        /// <param name="source">Samsung's source type (0 TV, 13-16 HDMI, -1 an app), or <see cref="SourceUnknown"/>.</param>
        /// <param name="front">Who has the keys.</param>
        /// <param name="ready">The tuner has a channel list.</param>
        public Step Poll(double now, bool launcherOpen, bool up, int source, FrontApp.Kind front, bool ready)
        {
            if (!Pending) return Step.None;
            if (now < _askedAt || now - _askedAt > WindowSeconds) return Drop("no live TV within " + WindowSeconds + " s");
            if (source != SourceUnknown && source != 0 && source != -1) return Drop("the input is " + source + ", not the TV");
            bool liveInFront = front == FrontApp.Kind.Tv || front == FrontApp.Kind.Own;
            if (front == FrontApp.Kind.Other && _seenTv) return Drop("another app came in front");
            if (liveInFront && up) _seenTv = true;
            if (launcherOpen || !ready || !up || !liveInFront) return Step.Wait;
            Cancel();
            return Step.Tune;
        }

        private Step Drop(string why)
        {
            Cancel();
            Dropped = why;
            return Step.Drop;
        }
    }
}
