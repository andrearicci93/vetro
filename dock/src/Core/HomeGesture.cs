namespace Launcher.Core
{
    internal enum HomeGestureAction { None, Press, Double }

    // Uses kernel event times, not the time buffered reads happen to reach the UI.
    // A pair requires down/up/down from the same input node. Repeats and duplicates
    // cannot complete it; a third quick tap is consumed until the burst ends.
    internal sealed class HomeGesture
    {
        private bool _down, _armed, _consumed;
        private const long WindowUs = 350000;
        private long _first, _last;
        private int _node = -1;
        public void Reset() { _down = _armed = _consumed = false; _node = -1; }
        public HomeGestureAction Feed(int node, int value, double time)
        {
            // Compare the kernel's microseconds so a tap at exactly 350 ms is not lost to rounding.
            long stamp = (long)System.Math.Round(time * 1000000);
            if (node != _node || stamp < _last) { Reset(); _node = node; }
            _last = stamp;
            if (value == 0) { _down = false; return HomeGestureAction.None; }
            if (value == 2) { _armed = false; return HomeGestureAction.None; }
            if (value != 1 || _down) return HomeGestureAction.None;
            _down = true;
            if (stamp <= 0) { _armed = false; return HomeGestureAction.Press; }
            if (_consumed && stamp - _first <= WindowUs) return HomeGestureAction.None;
            if (_armed && stamp > _first && stamp - _first <= WindowUs)
            {
                _armed = false; _consumed = true; _first = stamp;
                return HomeGestureAction.Double;
            }
            _first = stamp; _armed = true; _consumed = false;
            return HomeGestureAction.Press;
        }
    }
}
