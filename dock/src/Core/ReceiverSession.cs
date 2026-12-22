using System;
using System.Threading.Tasks;

namespace Launcher.Core
{
    // One burst of forwarded volume keys. All transitions run on the UI thread.
    // The background read never draws and may finish after a switch of output.
    internal sealed class ReceiverSession
    {
        private readonly ReceiverBanners _banners;
        private readonly Func<Task<ReceiverFeedback>> _read;
        private readonly Func<bool> _prepare;
        private readonly Action<ReceiverFeedback> _show;
        private readonly Action _hide;
        private readonly Action<string> _log;
        private ReceiverFeedback.LocalRead _last, _requested;
        private ReceiverFeedback _pending;
        private Task<ReceiverFeedback> _worker;
        private double _until, _expectBy;
        private bool _checkCurrent, _expecting, _discard, _visible;

        public ReceiverSession(ReceiverBanners banners, Func<Task<ReceiverFeedback>> read,
            Func<bool> prepare, Action<ReceiverFeedback> show, Action hide, Action<string> log)
        {
            _banners = banners;
            _read = read;
            _prepare = prepare;
            _show = show;
            _hide = hide;
            _log = log;
        }

        public bool Active { get; private set; }

        public void Key(double now, ReceiverFeedback.LocalRead local, bool forwarded = false)
        {
            if (_banners.Restoring) { Stop(now); return; }
            var reason = local.UnavailableReason();
            if (reason != null) { Fallback(now, "unavailable: " + reason); return; }
            if (!Active)
            {
                // A native press may have taken effect before the notification arrived.
                // Confirm the current state once, even if the first sample already has it.
                _checkCurrent = forwarded;
                _last = local;
                Active = true;
            }
            // Repeats must not prolong a loss of feedback indefinitely.
            if (!_expecting) _expectBy = now + 0.8;
            _expecting = true;
            _until = now + VolumeFade.HoldSeconds;
        }

        private bool Fallback(double now, string reason)
        {
            _log("volume: receiver " + reason);
            return Stop(now);
        }

        public bool Stop(double now)
        {
            Active = _expecting = false;
            _pending = null;
            _discard = _worker != null;
            bool retry = _banners.Restore(now);
            if (_visible) { _visible = false; _hide(); }
            return retry;
        }

        // True keeps the timer alive, including while waiting for an enable acknowledgement.
        public bool Tick(double now, ReceiverFeedback.LocalRead local)
        {
            if (!Active || now >= _until) return Stop(now);
            var reason = local.UnavailableReason();
            if (reason != null) return Fallback(now, "unavailable: " + reason);
            if (_expecting && now >= _expectBy) return Fallback(now, "no change confirmed");

            bool ready = _banners.Ready(now);
            if (_banners.Restoring) return Fallback(now, "banner acknowledgement lost");

            if (_worker != null && _worker.IsCompleted)
            {
                var done = _worker;
                _worker = null;
                if (!_discard && local.SameAs(_requested))
                {
                    var sample = done.Status == TaskStatus.RanToCompletion ? done.Result : null;
                    if (sample == null || sample.Level != local.Level || sample.Muted != (local.Mute == 1))
                        return Fallback(now, "read not confirmed");
                    _last = local;
                    _pending = sample;
                    _expecting = false;
                    if (!_banners.Owned && (!_prepare() || !_banners.Begin(now)))
                        return Fallback(now, "display unavailable");
                }
            }

            // During a long press, coalesce intermediate levels into the newest one.
            if (_checkCurrent || local.Level != _last.Level || local.Mute != _last.Mute)
            {
                if (_worker == null)
                {
                    _checkCurrent = false;
                    _requested = local;
                    _discard = false;
                    _worker = _read();
                }
            }
            else if (_pending != null && ready)
            {
                bool first = !_visible;
                _visible = true;
                _show(_pending);
                if (first) _log("volume: receiver shown");
                _pending = null;
                _until = now + VolumeFade.HoldSeconds + VolumeFade.FadeOutSeconds;
            }
            return true;
        }
    }
}
