namespace Tuner.Core
{
    /// <summary>
    /// The TV's own casting screens over live TV: AirPlay (the pairing code, then the picture) and Smart View screen mirroring. While one
    /// comes up, Samsung's live TV app can still be "visible", so the takeover would keep the tuner on top, or bring it back, over the
    /// casting screen. The application manager's status of the casting apps tells; while one is starting or on screen, the tuner steps
    /// aside. Pure logic: the readings are made in Program.cs.
    ///
    /// Read on an AU7199 (Tizen 6.0) with the tuner off: Samsung's AirPlay app is not running until a cast starts. In one cast it went
    /// straight to 3 (visible) and back to 4 (background) when the picture ended; in another it was 0 and then 4 for its whole minute, with
    /// live TV still 3. So an app that has just started counts too, before it is visible.
    ///
    /// Rules:
    ///  * an app counts from the moment it starts or comes up, after it has been seen in another state. One that is up at the very first
    ///    reading may be a window the TV keeps loaded all the time, and the tuner would never show itself;
    ///  * one that has started but does not come up counts for <see cref="StartLimit"/> readings at most: it may stay in the background;
    ///  * a cast is over after <see cref="AwayLimit"/> readings in a row with the app not up, also when it goes on running in the
    ///    background. A reading that failed is the same as an app that is not running (the application manager answers an error for both),
    ///    so a single one changes nothing;
    ///  * when the viewer brings the tuner back (a TV key, the control pipe) what is on screen at that moment is ignored until it has gone,
    ///    so a status that stays "visible" after the cast can never lock the tuner out.
    /// </summary>
    internal sealed class CastScreen
    {
        /// <summary>
        /// The apps that draw over the picture, as Samsung names them. 2021 TVs have both AirPlay generations; the web app's package id may
        /// differ between models. An app the TV does not have only answers an error.
        /// </summary>
        public static readonly string[] Apps =
        {
            "com.samsung.tv.airplay-app", "com.samsung.tv.airplay-app-2", "NRi6kdBYJ0.AirPlayWebApp", "org.tizen.ScreenMirroring-app-tv"
        };

        /// <summary>In readings, one a second.</summary>
        public const int AwayLimit = 2, StartLimit = 60;

        /// <summary>Gone: not running. Starting: running since a moment ago, not up yet. Idle: running in the background. Ignored: up, but does not count.</summary>
        private enum State { Unknown, Gone, Starting, Up, Idle, Ignored }

        private readonly State[] _state = new State[Apps.Length];
        private readonly int[] _away = new int[Apps.Length];      // readings in a row that say the state is over
        private readonly int[] _start = new int[Apps.Length];     // readings since the app started

        /// <summary>True while a casting screen is starting or up: the tuner must not cover it.</summary>
        public bool On
        {
            get
            {
                foreach (State s in _state) if (s == State.Up || s == State.Starting) return true;
                return false;
            }
        }

        /// <summary>AUL: 0 launching, 1 created, 4 background.</summary>
        private static bool Runs(int status) { return status == 0 || status == 1 || status == 4; }

        /// <summary>One reading of one app.</summary>
        /// <param name="app">Its place in <see cref="Apps"/>.</param>
        /// <param name="status">Its AUL status (see <see cref="Takeover"/>); negative when it could not be read.</param>
        public void Read(int app, int status)
        {
            State was = _state[app];
            if (Takeover.IsUp(status))
            {
                _away[app] = 0;
                if (was == State.Unknown) _state[app] = State.Ignored;
                else if (was != State.Ignored) _state[app] = State.Up;
                return;
            }
            bool runs = Runs(status);
            switch (was)
            {
                case State.Unknown:
                    _state[app] = runs ? State.Idle : State.Gone;
                    return;
                case State.Gone:
                    if (runs) { _state[app] = State.Starting; _start[app] = 1; _away[app] = 0; }
                    return;
                case State.Starting:
                    if (++_start[app] > StartLimit) { _state[app] = State.Idle; _away[app] = 0; return; }
                    break;
            }
            // Starting and Idle end when the app is not running, Up and Ignored when it is not up.
            if (runs && (was == State.Starting || was == State.Idle)) { _away[app] = 0; return; }
            if (++_away[app] < AwayLimit) return;
            _state[app] = runs ? State.Idle : State.Gone;
            _away[app] = 0;
        }

        /// <summary>The viewer brought the tuner back: whatever is up now is ignored until it has gone. One still starting counts again when it comes up.</summary>
        public void Dismiss()
        {
            for (int i = 0; i < _state.Length; i++)
            {
                if (_state[i] == State.Up) _state[i] = State.Ignored;
                else if (_state[i] == State.Starting) _state[i] = State.Idle;
            }
        }
    }
}
