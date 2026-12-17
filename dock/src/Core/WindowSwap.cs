namespace Launcher.Core
{
    /// <summary>
    /// When the launcher's window may change its size while it is on screen (#433). The Control center lives in a window grown upwards; Back
    /// takes it back to the dock's size. The window's place goes to the compositor as a request of its own and its size comes with the next
    /// frame; most likely the compositor then showed the last frame with the cards at the dock's place for a moment, since the window
    /// was moved in the same pass that hid them: the Control center flashed as it closed (not seen on a TV, inferred). Now the cards are
    /// hidden first, and the window changes once the frame without them has been sent (the canvas's render,flush,post), or after
    /// <see cref="MaxTicks"/> animator ticks if that never comes. A window that is not on screen changes at once.
    /// Nothing runs at rest: the host only asks while a change waits.
    /// </summary>
    internal sealed class WindowSwap
    {
        /// <summary>
        /// Animator ticks a change waits for the flush at most (about 0.2 s) before it goes ahead anyway. Only a flush that never comes
        /// reaches it: a TV slow to draw (gaps of 100 ms were reported) still waits for its flush.
        /// </summary>
        public const int MaxTicks = 12;

        private bool _flushed;
        private int _ticks;

        /// <summary>A change waits for the frame without the old content.</summary>
        public bool Pending { get; private set; }

        /// <summary>The last change came after a flush (false: after <see cref="MaxTicks"/> ticks without one). For the log.</summary>
        public bool ByFlush { get; private set; }

        /// <summary>Ticks the last change waited.</summary>
        public int Waited { get { return _ticks; } }

        /// <summary>
        /// The window is to change. True: change it now (<paramref name="onScreen"/> false, nothing can show at the wrong place).
        /// False: wait; the host watches the flush and asks <see cref="Due"/> on each tick.
        /// </summary>
        public bool Request(bool onScreen)
        {
            _flushed = false;
            _ticks = 0;
            Pending = onScreen;
            return !onScreen;
        }

        /// <summary>A frame was flushed. Only one that comes after the request counts (the old content was hidden before it was drawn).</summary>
        public void Flushed() { if (Pending) _flushed = true; }

        /// <summary>One animator tick: true once, when the waiting change is to be made now.</summary>
        public bool Due()
        {
            if (!Pending) return false;
            ++_ticks;
            if (!_flushed && _ticks < MaxTicks) return false;
            Pending = false;
            ByFlush = _flushed;
            return true;
        }

        /// <summary>
        /// True while a change waits and the page coming in is still rising (<paramref name="showing"/>): the host does not advance its
        /// entrance, which starts with the first frame in the new size. A hide is not held (it ends the wait when the page is gone).
        /// </summary>
        public bool Holds(bool showing) { return Pending && showing; }

        /// <summary>Ends the wait at once (the window is going away, or another page takes it over): true if a change was waiting.</summary>
        public bool Take()
        {
            bool was = Pending;
            Pending = false;
            return was;
        }
    }
}
