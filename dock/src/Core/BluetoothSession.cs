using System;
using System.Threading.Tasks;

namespace Launcher.Core
{
    // One read of the local volume keys while sound goes to a Bluetooth device.
    // The default value is unusable: every field must be read and plain.
    internal struct BluetoothSample
    {
        public int Selection, Support, Level, Mute;

        public bool Usable()
        {
            return Selection == 5 && Support == 15 && Level >= 0 && Level <= 100 && Mute == 0;
        }
    }

    // One burst of volume up/down keys on a Bluetooth output. All transitions run on the
    // UI thread. Nothing is guessed: the pill only shows a level that changed in the key's
    // direction and that a fresh device check confirmed for the burst's device.
    internal sealed class BluetoothSession
    {
        private const double ExpectSeconds = 0.8, CheckSeconds = 0.5;

        private readonly ReceiverBanners _banners;
        private readonly Func<Task<string>> _device;
        private readonly Func<bool> _prepare;
        private readonly Action<int> _show;
        private readonly Action _hide;
        private readonly Action<string> _log;

        private Task<string> _check;
        private int _checkLevel;          // level the check confirms, -1 for the burst identity only
        private double _checkBy;
        private string _identity;         // never logged
        private int _direction, _base, _wanted = -1, _confirmed = -1;
        private double _until, _expectBy;
        private bool _expecting, _visible;

        public BluetoothSession(ReceiverBanners banners, Func<Task<string>> device, Func<bool> prepare,
            Action<int> show, Action hide, Action<string> log)
        {
            _banners = banners;
            _device = device;
            _prepare = prepare;
            _show = show;
            _hide = hide;
            _log = log;
        }

        public bool Active { get; private set; }

        public void Key(double now, int direction, BluetoothSample local)
        {
            if (_banners.Restoring) { Stop(now); return; }
            if (direction != 1 && direction != -1) { Fallback(now, "unknown key"); return; }
            if (!local.Usable()) { Fallback(now, "unavailable"); return; }
            if (!Active)
            {
                Active = true;
                _identity = null;
                _base = local.Level;
                _direction = direction;
                _wanted = _confirmed = -1;
                if (!StartCheck(now, -1)) { Fallback(now, "device unavailable"); return; }
            }
            else if (direction != _direction)
            {
                // A change already seen belongs to the other key: never show it for this one.
                _direction = direction;
                _base = local.Level;
                _wanted = _confirmed = -1;
            }
            // Repeats must not prolong a loss of feedback indefinitely.
            if (!_expecting) _expectBy = now + ExpectSeconds;
            _expecting = true;
            _until = Math.Max(_until, now + VolumeFade.HoldSeconds);
        }

        private bool StartCheck(double now, int level)
        {
            Task<string> task;
            try { task = _device(); }
            catch (Exception) { task = null; }
            if (task == null) return false;
            _check = task;
            _checkLevel = level;
            _checkBy = now + CheckSeconds;
            return true;
        }

        private bool Fallback(double now, string reason)
        {
            _log("volume: bluetooth " + reason);
            return Stop(now);
        }

        public bool Stop(double now)
        {
            // Dropping the task also drops any late answer. Only Tick consumes it.
            _check = null;
            _identity = null;
            Active = _expecting = false;
            _wanted = _confirmed = -1;
            _until = 0;
            bool retry = _banners.Restore(now);
            if (_visible) { _visible = false; _hide(); }
            return retry;
        }

        // True keeps the timer alive, including while waiting for an enable acknowledgement.
        public bool Tick(double now, BluetoothSample local)
        {
            if (!Active || now >= _until) return Stop(now);
            if (!local.Usable()) return Fallback(now, "unavailable");
            if (_expecting && now >= _expectBy) return Fallback(now, "no change confirmed");

            bool ready = _banners.Ready(now);
            if (_banners.Restoring) return Fallback(now, "banner acknowledgement lost");

            if (local.Level != _base)
            {
                // A change on the accessory after the last confirmed step must
                // not keep the Samsung banner disabled beyond the key burst.
                if (!_expecting && _visible && _wanted < 0 && _confirmed < 0)
                    return Fallback(now, "external change");
                // A drop to zero from above one may be a reset or a lost read, not a step.
                if (local.Level == 0 && _base > 1) return Fallback(now, "ambiguous zero");
                if ((local.Level - _base) * _direction < 0) return Fallback(now, "level against key");
                _base = local.Level;
                _wanted = local.Level;
                _confirmed = -1;
                _expecting = false;
            }

            if (_check != null && now >= _checkBy) return Fallback(now, "device timed out");
            if (_check != null && _check.IsCompleted)
            {
                var done = _check;
                _check = null;
                string id = done.Status == TaskStatus.RanToCompletion ? done.Result : null;
                if (string.IsNullOrEmpty(id)) return Fallback(now, "device not confirmed");
                if (_identity == null) _identity = id;
                else if (!string.Equals(id, _identity, StringComparison.Ordinal))
                    return Fallback(now, "device changed");
                if (_checkLevel >= 0 && _checkLevel == _wanted && local.Level == _checkLevel)
                {
                    _confirmed = _checkLevel;
                    _wanted = -1;
                    if (!_banners.Owned && (!_prepare() || !_banners.Begin(now)))
                        return Fallback(now, "display unavailable");
                }
            }

            // One check in flight; intermediate levels of a long press coalesce into the newest.
            if (_check == null && (_identity == null || _wanted >= 0))
            {
                if (!StartCheck(now, _identity == null ? -1 : _wanted))
                    return Fallback(now, "device unavailable");
            }

            if (_confirmed >= 0 && ready && local.Level == _confirmed)
            {
                bool first = !_visible;
                _visible = true;
                _show(_confirmed);
                if (first) _log("volume: bluetooth shown");
                _confirmed = -1;
                _until = now + VolumeFade.HoldSeconds + VolumeFade.FadeOutSeconds;
            }
            return true;
        }
    }
}
