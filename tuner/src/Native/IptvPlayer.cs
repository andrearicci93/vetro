using System;
using System.Runtime.InteropServices;
using Tuner.Core;

namespace Tuner.Native
{
    /// <summary>What the player is doing, for the tuner's backdrop and its one-line message.</summary>
    internal enum IptvState { Idle, Buffering, Playing, NoSignal }

    /// <summary>
    /// Plays an IPTV channel with the TV's own media player (libcapi-media-player) into the tuner's window, so the picture is the video plane
    /// under the tuner's transparent window and the banner, list and guide are drawn over it. One channel at a time. A stream that fails
    /// (an error, the end of a live stream, a picture that stops, one that does not start) is opened again and then replaced by the channel's
    /// next variant, as <see cref="IptvFailover"/> decides; when nothing is left the state is <see cref="IptvState.NoSignal"/> and the channel is
    /// tried again from its main stream after <see cref="RetryAfterSeconds"/>, for as long as it stays on. Everything runs on the UI thread: the
    /// player's own callbacks come from another one and are handed over through <c>post</c>.
    /// </summary>
    internal sealed class IptvPlayer
    {
        private const string Lib = "libcapi-media-player.so.0";
        private const int DisplayOverlay = 0;
        private const double PrepareLimitSeconds = 15.0, StallLimitSeconds = 15.0, RetryAfterSeconds = 30.0, ProgressLogSeconds = 30.0;

        private sealed class PlayerFailure : Exception { public PlayerFailure(string call, int code) : base(call + " " + code) { } }

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate void PlayerEvent(IntPtr data);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate void PlayerError(int code, IntPtr data);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)] private delegate void Buffering(int percent, IntPtr data);

        private readonly IntPtr _window;
        private readonly Action<Action> _post;
        private readonly Action<string> _log;
        private readonly Action<IptvState> _state;

        private Channel _channel;
        private IptvFailover _failover;
        private IntPtr _player, _timer;
        private int _session;                  // changes whenever the native player is replaced or closed: a callback of an older one is dropped
        private bool _started, _gaveUp;
        private int _position, _videoWidth, _videoHeight;
        private double _opened, _lastAdvance, _nextLog, _gaveUpAt;
        private IptvState _last = IptvState.Idle;

        // Kept in fields: the garbage collector must not take a delegate the native side still holds.
        private readonly PlayerEvent _prepared, _completed;
        private readonly PlayerError _error;
        private readonly Buffering _buffering;
        private readonly Efl.TaskCb _tick;

        public IptvPlayer(IntPtr window, Action<Action> post, Action<string> log, Action<IptvState> state)
        {
            _window = window; _post = post; _log = log; _state = state;
            _prepared = c => Dispatch(c, Start);
            _completed = c => Dispatch(c, () => Fail("ended"));
            _error = (code, c) => Dispatch(c, () => Fail("error " + code));
            _buffering = (percent, c) => Dispatch(c, () => { if (percent < 100 && !_started) Say(IptvState.Buffering); });
            _tick = d => { Tick(); return 1; };
        }

        /// <summary>The channel being played, null when stopped.</summary>
        public Channel Channel { get { return _channel; } }

        /// <summary>Plays the channel from its main stream, replacing whatever played.</summary>
        public void Tune(Channel c)
        {
            Stop();
            if (c == null || c.Iptv == null || c.Iptv.Streams.Count == 0) return;
            if (_timer == IntPtr.Zero) _timer = Efl.ecore_timer_add(1.0, _tick, IntPtr.Zero);
            Begin(c);
        }

        private void Begin(Channel c)
        {
            _channel = c;
            _failover = new IptvFailover(c.Iptv.Streams.Count);
            _gaveUp = false;
            Open();
        }

        /// <summary>Stops the picture and the sound. The player is left ready for the next <see cref="Tune"/>.</summary>
        public void Stop()
        {
            Close();
            if (_timer != IntPtr.Zero) { Efl.ecore_timer_del(_timer); _timer = IntPtr.Zero; }
            _channel = null; _failover = null; _gaveUp = false;
            Say(IptvState.Idle);
        }

        private void Say(IptvState state)
        {
            if (state == _last) return;
            _last = state;
            _state(state);
        }

        private int Number { get { return _channel == null ? 0 : _channel.Major; } }

        private void Close()
        {
            _session++;
            if (_player != IntPtr.Zero) { player_destroy(_player); _player = IntPtr.Zero; }
            _started = false;
        }

        private void Open()
        {
            Close();
            Say(IptvState.Buffering);
            string address = _channel.Iptv.Streams[_failover.Index];
            try
            {
                Check("create", player_create(out _player));
                IntPtr data = new IntPtr(_session);
                Check("display", player_set_display(_player, DisplayOverlay, _window));
                Check("uri", player_set_uri(_player, address));
                Check("error_cb", player_set_error_cb(_player, _error, data));
                Check("completed_cb", player_set_completed_cb(_player, _completed, data));
                player_set_buffering_cb(_player, _buffering, data);       // only a hint for the message: its failure changes nothing
                _position = -1;
                _videoWidth = _videoHeight = 0;
                _opened = _lastAdvance = _nextLog = Efl.ecore_time_get();
                Check("prepare", player_prepare_async(_player, _prepared, data));
            }
            catch (Exception ex) { Fail(ex is PlayerFailure ? ex.Message : ex.GetType().Name); }
        }

        /// <summary>The native player's callbacks run on a thread of its own: the work goes to the UI thread, and is dropped when the player it was for is gone.</summary>
        private void Dispatch(IntPtr data, Action action)
        {
            _post(() => { if (data.ToInt64() == _session && _player != IntPtr.Zero) action(); });
        }

        private void Start()
        {
            int r = player_start(_player);
            if (r != 0) { Fail("start " + r); return; }
            _started = true;
            _lastAdvance = Efl.ecore_time_get();
            _log("iptv: playing channel=" + Number + " variant=" + (_failover.Index + 1) + "/" + _channel.Iptv.Streams.Count);
        }

        private void Tick()
        {
            double now = Efl.ecore_time_get();
            if (_player == IntPtr.Zero)
            {
                if (_gaveUp && _channel != null && now - _gaveUpAt >= RetryAfterSeconds)
                {
                    _log("iptv: trying channel=" + Number + " again from its main stream");
                    Begin(_channel);                       // not Tune: that would delete the timer this runs from
                }
                return;
            }
            int ms;
            if (_started && player_get_play_position(_player, out ms) == 0 && ms != _position)
            {
                _position = ms;
                _lastAdvance = now;
                _failover.Playing(DateTimeOffset.UtcNow.ToUnixTimeSeconds());
                if (_videoWidth == 0) player_get_video_size(_player, out _videoWidth, out _videoHeight);
                Say(IptvState.Playing);
                if (now >= _nextLog)
                {
                    _log("iptv: progress channel=" + Number + " positionMs=" + ms + " video=" + _videoWidth + "x" + _videoHeight);
                    _nextLog = now + ProgressLogSeconds;
                }
            }
            if (_started ? now - _lastAdvance > StallLimitSeconds : now - _opened > PrepareLimitSeconds) Fail(_started ? "stalled" : "no start");
        }

        /// <summary>The stream in use failed: the same address again, or the next variant, or nothing left.</summary>
        private void Fail(string reason)
        {
            if (_channel == null || _failover == null) return;
            _log("iptv: " + reason + " channel=" + Number + " variant=" + (_failover.Index + 1) + "/" + _channel.Iptv.Streams.Count);
            int before = _failover.Index;
            int next = _failover.Failed(DateTimeOffset.UtcNow.ToUnixTimeSeconds());
            Close();
            if (next < 0)
            {
                _log("iptv: no variant left for channel=" + Number);
                _gaveUp = true; _gaveUpAt = Efl.ecore_time_get();
                Say(IptvState.NoSignal);
                return;
            }
            _log(next == before ? "iptv: same address again, channel=" + Number : "iptv: switching channel=" + Number + " to variant " + (next + 1) + "/" + _channel.Iptv.Streams.Count);
            Open();
        }

        private static void Check(string call, int code) { if (code != 0) throw new PlayerFailure(call, code); }

        [DllImport(Lib)] private static extern int player_create(out IntPtr player);
        [DllImport(Lib)] private static extern int player_destroy(IntPtr player);
        [DllImport(Lib)] private static extern int player_set_display(IntPtr player, int type, IntPtr window);
        [DllImport(Lib)] private static extern int player_set_uri(IntPtr player, [MarshalAs(UnmanagedType.LPUTF8Str)] string uri);
        [DllImport(Lib)] private static extern int player_prepare_async(IntPtr player, PlayerEvent callback, IntPtr data);
        [DllImport(Lib)] private static extern int player_start(IntPtr player);
        [DllImport(Lib)] private static extern int player_get_play_position(IntPtr player, out int ms);
        [DllImport(Lib)] private static extern int player_get_video_size(IntPtr player, out int width, out int height);
        [DllImport(Lib)] private static extern int player_set_error_cb(IntPtr player, PlayerError callback, IntPtr data);
        [DllImport(Lib)] private static extern int player_set_completed_cb(IntPtr player, PlayerEvent callback, IntPtr data);
        [DllImport(Lib)] private static extern int player_set_buffering_cb(IntPtr player, Buffering callback, IntPtr data);
    }
}
