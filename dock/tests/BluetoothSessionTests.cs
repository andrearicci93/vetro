using System;
using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;
using Launcher.Core;

namespace Launcher.Tests
{
    /// <summary>Pure checks of <see cref="BluetoothSession"/>: when the volume pill may replace Samsung's banner on a Bluetooth output.</summary>
    internal static class BluetoothSessionTests
    {
        private const string Id = "AA:BB:CC:DD:EE:FF";

        private static BluetoothSample Local(int level, int selection = 5, int support = 15, int mute = 0)
        {
            return new BluetoothSample { Selection = selection, Support = support, Level = level, Mute = mute };
        }

        private sealed class Fixture : ISourceControl, IDisposable
        {
            public readonly string FileName = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString());
            public readonly List<string> Events = new List<string>();
            public readonly List<string> Calls = new List<string>();
            public readonly ReceiverBanners Banners;
            public readonly BluetoothSession Session;
            public readonly List<TaskCompletionSource<string>> Checks = new List<TaskCompletionSource<string>>();
            public readonly List<int> Shown = new List<int>();
            public int Bits, Hidden;
            public bool Ready = true, Throw, NullTask;

            public Fixture()
            {
                Banners = new ReceiverBanners(this, () => Bits, FileName, volumeOnly: true);
                Session = new BluetoothSession(Banners, () => {
                    if (Throw) throw new InvalidOperationException(Id);
                    if (NullTask) return null;
                    var r = new TaskCompletionSource<string>();
                    Checks.Add(r);
                    return r.Task;
                }, () => Ready, Shown.Add, () => Hidden++, Events.Add);
            }

            public void Answer(int i, string id = Id) { Checks[i].SetResult(id); }

            public int Create(out IntPtr h) { h = new IntPtr(1); return 0; }
            public int SetAppId(IntPtr h, string id) { Calls.Add(id); return 0; }
            public int AddData(IntPtr h, string key, string value) { Calls.Add(key + "=" + value); return 0; }
            public int Send(IntPtr h) { Calls.Add("send"); return 0; }
            public void Destroy(IntPtr h) { Calls.Add("destroy"); }
            public void Dispose() { File.Delete(FileName); }

            public void NoSecret()
            {
                foreach (var e in Events) T.True(e.IndexOf(Id, StringComparison.Ordinal) < 0, "identity never logged: " + e);
            }
        }

        public static void Run()
        {
            T.Run("bluetooth: samples", () =>
            {
                T.True(Local(0).Usable() && Local(100).Usable() && Local(37).Usable(), "plain levels");
                T.True(!default(BluetoothSample).Usable(), "default is unusable");
                foreach (int s in new[] { 0, 1, 2, 4, 6, -5, 0x105 }) T.True(!Local(10, selection: s).Usable(), "selection " + s);
                foreach (int m in new[] { 0, 5, 7, 12, 13, 31, -1 }) T.True(!Local(10, support: m).Usable(), "support " + m);
                T.True(!Local(-1).Usable() && !Local(101).Usable(), "level range");
                T.True(!Local(10, mute: 1).Usable() && !Local(10, mute: -1).Usable(), "muted or unknown mute");
            });

            T.Run("bluetooth: a confirmed step on the same device, then the banner claim", () =>
            {
                using var f = new Fixture();
                var s = f.Session;
                s.Key(0, 1, Local(10));
                T.Eq(f.Checks.Count, 1, "identity checked at the start of the burst");
                s.Tick(.05, Local(10));
                f.Answer(0);
                s.Tick(.1, Local(10));
                T.True(f.Calls.Count == 0 && f.Checks.Count == 1, "no claim and no update check without a change");
                s.Tick(.15, Local(11));
                T.Eq(f.Checks.Count, 2, "fresh check for the changed level");
                T.Eq(f.Calls.Count, 0, "no claim before the device is confirmed again");
                f.Answer(1);
                s.Tick(.2, Local(11));
                T.Eq(string.Join(",", f.Calls), "org.tizen.volume-app,disable=volume,called_app=vetrotvapp.svc,send,destroy", "claim after confirmation");
                T.Eq(f.Shown.Count, 0, "not before the acknowledgement");
                f.Bits = 2;
                s.Tick(.25, Local(11));
                T.True(f.Shown.Count == 1 && f.Shown[0] == 11, "confirmed level shown");
                s.Key(.3, 1, Local(11));
                s.Tick(.35, Local(12));
                f.Answer(2);
                s.Tick(.4, Local(12));
                T.True(f.Shown.Count == 2 && f.Shown[1] == 12, "next step");
                T.Eq(f.Calls.Count, 5, "one claim per burst");
                T.Eq(string.Join(",", f.Events), "volume: bluetooth shown", "one event per burst");
                T.True(s.Tick(2.5, Local(12)), "release after the pill fades");
                T.True(f.Hidden == 1 && !s.Active && f.Banners.Restoring, "hidden and restoring");
                f.Bits = 0;
                T.True(!s.Tick(2.8, Local(12)) && !File.Exists(f.FileName), "restored, marker gone");
                f.NoSecret();
            });

            T.Run("bluetooth: absent, altered, failed or slow device fails closed", () =>
            {
                foreach (string bad in new[] { null, "", "11:22:33:44:55:66", "faulted", "canceled", "slow", "throw", "nulltask" })
                {
                    using var f = new Fixture();
                    var s = f.Session;
                    f.Throw = bad == "throw";
                    f.NullTask = bad == "nulltask";
                    s.Key(0, 1, Local(10));
                    if (bad == "throw" || bad == "nulltask")
                    {
                        T.True(!s.Active && f.Events.Count == 1, "no device task: " + bad);
                        T.Eq(f.Calls.Count, 0, "no claim: " + bad);
                        f.NoSecret();
                        continue;
                    }
                    f.Answer(0);
                    s.Tick(.05, Local(11));
                    var c = f.Checks[1];
                    if (bad == "faulted") c.SetException(new Exception(Id));
                    else if (bad == "canceled") c.SetCanceled();
                    else if (bad != "slow") c.SetResult(bad);
                    s.Tick(.1, Local(11));
                    if (bad == "slow")
                    {
                        T.True(s.Active, "still waiting within the bound");
                        s.Key(.3, 1, Local(11));
                        T.True(!s.Tick(.56, Local(11)) && !s.Active, "check timed out despite repeats");
                    }
                    T.True(!s.Active && f.Calls.Count == 0 && f.Shown.Count == 0, "no claim, no pill: " + (bad ?? "null"));
                    f.NoSecret();
                }
                using (var f = new Fixture())
                {
                    f.Session.Key(0, 1, Local(10));
                    f.Checks[0].SetResult(null);
                    T.True(!f.Session.Tick(.05, Local(10)) && !f.Session.Active, "no device connected at the start");
                }
            });

            T.Run("bluetooth: a device switch while the pill shows hides it", () =>
            {
                using var f = new Fixture();
                var s = f.Session;
                s.Key(0, -1, Local(20));
                f.Answer(0);
                s.Tick(.05, Local(19));
                f.Answer(1);
                s.Tick(.1, Local(19));
                f.Bits = 2;
                s.Tick(.15, Local(19));
                T.Eq(f.Shown.Count, 1, "shown");
                s.Key(.2, -1, Local(19));
                s.Tick(.25, Local(18));
                f.Answer(2, "11:22:33:44:55:66");
                s.Tick(.3, Local(18));
                T.True(!s.Active && f.Hidden == 1 && f.Banners.Restoring && f.Shown.Count == 1, "fail closed on another device");
                T.Eq(f.Events[f.Events.Count - 1], "volume: bluetooth device changed", "reason");
                f.NoSecret();
            });

            T.Run("bluetooth: late answers from an older burst are ignored", () =>
            {
                using var f = new Fixture();
                var s = f.Session;
                s.Key(0, 1, Local(10));
                s.Stop(.05);
                s.Key(.1, 1, Local(10));
                T.Eq(f.Checks.Count, 2, "new burst has its own check");
                f.Answer(0, "11:22:33:44:55:66");
                s.Tick(.15, Local(10));
                T.True(s.Active, "old answer neither fails nor confirms");
                f.Answer(1);
                s.Tick(.2, Local(11));
                f.Answer(2);
                s.Tick(.25, Local(11));
                f.Bits = 2;
                s.Tick(.3, Local(11));
                T.True(f.Shown.Count == 1 && f.Shown[0] == 11, "new burst works");
            });

            T.Run("bluetooth: coalesce a long press into the newest level", () =>
            {
                using var f = new Fixture();
                var s = f.Session;
                s.Key(0, 1, Local(10));
                f.Answer(0);
                s.Tick(.05, Local(11));
                s.Key(.08, 1, Local(11));
                s.Tick(.1, Local(12));
                s.Tick(.12, Local(13));
                T.Eq(f.Checks.Count, 2, "one check in flight");
                f.Answer(1);
                s.Tick(.15, Local(13));
                T.True(f.Calls.Count == 0 && f.Checks.Count == 3, "an outdated check shows nothing and asks again");
                f.Answer(2);
                s.Tick(.2, Local(13));
                f.Bits = 2;
                s.Tick(.25, Local(14));
                T.Eq(f.Shown.Count, 0, "level moved past the confirmed one");
                f.Answer(3);
                s.Tick(.3, Local(14));
                T.True(f.Shown.Count == 1 && f.Shown[0] == 14, "only the newest level");
            });

            T.Run("bluetooth: zero, direction and stale levels", () =>
            {
                using (var f = new Fixture())
                {
                    var s = f.Session;
                    s.Key(0, -1, Local(1));
                    f.Answer(0);
                    s.Tick(.05, Local(0));
                    f.Answer(1);
                    s.Tick(.1, Local(0));
                    f.Bits = 2;
                    s.Tick(.15, Local(0));
                    T.True(f.Shown.Count == 1 && f.Shown[0] == 0, "1 to 0 is a real step");
                }
                using (var f = new Fixture())
                {
                    f.Session.Key(0, -1, Local(5));
                    f.Answer(0);
                    T.True(!f.Session.Tick(.05, Local(0)) && !f.Session.Active, "5 to 0 is ambiguous");
                    T.Eq(f.Events[0], "volume: bluetooth ambiguous zero", "reason");
                    T.Eq(f.Checks.Count, 1, "never checked");
                }
                using (var f = new Fixture())
                {
                    f.Session.Key(0, 1, Local(10));
                    f.Answer(0);
                    T.True(!f.Session.Tick(.05, Local(9)) && f.Calls.Count == 0, "up key, level went down");
                    T.Eq(f.Events[0], "volume: bluetooth level against key", "reason");
                }
                using (var f = new Fixture())
                {
                    // Reversal: a step seen for the up key is not shown after a down key.
                    var s = f.Session;
                    s.Key(0, 1, Local(10));
                    f.Answer(0);
                    s.Tick(.05, Local(11));
                    s.Key(.08, -1, Local(11));
                    f.Answer(1);
                    s.Tick(.1, Local(11));
                    T.True(s.Active && f.Calls.Count == 0, "old step dropped");
                    s.Tick(.15, Local(10));
                    f.Answer(2);
                    s.Tick(.2, Local(10));
                    f.Bits = 2;
                    s.Tick(.25, Local(10));
                    T.True(f.Shown.Count == 1 && f.Shown[0] == 10, "down step shown");
                    T.True(s.Tick(.3, Local(11)) && !s.Active && f.Hidden == 1 && f.Banners.Restoring, "late up step after the reversal fails closed");
                }
                using (var f = new Fixture())
                {
                    f.Session.Key(0, 2, Local(10));
                    T.True(!f.Session.Active && f.Checks.Count == 0, "only +1 and -1");
                }
            });

            T.Run("bluetooth: a completed but late check cannot acquire the banner", () =>
            {
                using var f = new Fixture();
                var s = f.Session;
                s.Key(0, 1, Local(10));
                f.Answer(0);
                s.Tick(.05, Local(11));
                f.Answer(1);
                T.True(!s.Tick(.56, Local(11)) && f.Calls.Count == 0, "delayed UI tick");
            });

            T.Run("bluetooth: a reversal before the first tick uses the latest baseline", () =>
            {
                using var f = new Fixture();
                var s = f.Session;
                s.Key(0, 1, Local(10));
                f.Answer(0);
                s.Key(.03, -1, Local(11));
                s.Tick(.06, Local(10));
                f.Answer(1);
                s.Tick(.12, Local(10));
                f.Bits = 2;
                s.Tick(.18, Local(10));
                T.True(f.Shown.Count == 1 && f.Shown[0] == 10, "new direction wins");
                T.True(s.Tick(.24, Local(9)) && f.Banners.Restoring && !s.Active,
                    "an accessory change alone cannot keep the banner");
            });

            T.Run("bluetooth: no change, repeats and unusable reads", () =>
            {
                using (var f = new Fixture())
                {
                    var s = f.Session;
                    s.Key(0, 1, Local(100));
                    f.Answer(0);
                    s.Tick(.06, Local(100));
                    s.Key(.5, 1, Local(100));
                    s.Tick(.6, Local(100));
                    s.Key(.7, 1, Local(100));
                    T.True(!s.Tick(.81, Local(100)) && !s.Active, "repeats do not extend lost feedback");
                    T.True(f.Calls.Count == 0 && f.Shown.Count == 0, "Samsung keeps the banner");
                }
                foreach (var bad in new[] { Local(11, mute: 1), Local(11, selection: 2), Local(11, support: 7), Local(101), default(BluetoothSample) })
                {
                    using var f = new Fixture();
                    var s = f.Session;
                    s.Key(0, 1, Local(10));
                    f.Answer(0);
                    s.Tick(.05, Local(11));
                    f.Answer(1);
                    s.Tick(.1, Local(11));
                    f.Bits = 2;
                    s.Tick(.15, Local(11));
                    T.Eq(f.Shown.Count, 1, "shown before the bad read");
                    T.True(s.Tick(.2, bad), "bad read: wait for restoration");
                    T.True(!s.Active && f.Hidden == 1 && f.Banners.Restoring, "hidden and restoring");
                    f.Bits = 0;
                    T.True(!s.Tick(.5, bad) && !File.Exists(f.FileName), "restored");
                }
                using (var f = new Fixture())
                {
                    f.Session.Key(0, 1, Local(10, mute: 1));
                    T.True(!f.Session.Active && f.Checks.Count == 0, "a muted key never starts a burst");
                }
            });

            T.Run("bluetooth: stop, lost acknowledgement and display failures restore", () =>
            {
                using (var f = new Fixture())
                {
                    var s = f.Session;
                    s.Key(0, 1, Local(10));
                    f.Answer(0);
                    s.Tick(.05, Local(11));
                    f.Answer(1);
                    s.Tick(.1, Local(11));
                    f.Bits = 2;
                    s.Tick(.15, Local(11));
                    T.True(s.Stop(.2), "mute or output change: restore pending");
                    T.True(f.Hidden == 1 && !s.Active, "hidden at once");
                    T.True(s.Tick(.3, Local(11)), "timer keeps retrying");
                    T.True(s.Tick(.46, Local(11)), "retry sent");
                    f.Bits = 0;
                    T.True(!s.Tick(.75, Local(11)) && !File.Exists(f.FileName), "restored");
                    T.Eq(f.Calls.FindAll(c => c == "enable=volume").Count, 2, "bounded retries");
                }
                using (var f = new Fixture())
                {
                    var s = f.Session;
                    s.Key(0, 1, Local(10));
                    f.Answer(0);
                    s.Tick(.05, Local(11));
                    f.Answer(1);
                    s.Tick(.1, Local(11));
                    f.Bits = 1;
                    s.Tick(.3, Local(11));
                    T.True(s.Active && f.Shown.Count == 0, "partial acknowledgement waits");
                    T.True(s.Tick(.6, Local(11)) && !s.Active, "acknowledgement lost");
                    T.True(f.Banners.Restoring && f.Shown.Count == 0, "restoring, never shown");
                    T.Eq(f.Events[0], "volume: bluetooth banner acknowledgement lost", "reason");
                }
                using (var f = new Fixture { Ready = false })
                {
                    var s = f.Session;
                    s.Key(0, 1, Local(10));
                    f.Answer(0);
                    s.Tick(.05, Local(11));
                    f.Answer(1);
                    T.True(!s.Tick(.1, Local(11)) && f.Calls.Count == 0, "window could not be prepared");
                    T.Eq(f.Events[0], "volume: bluetooth display unavailable", "reason");
                }
                using (var f = new Fixture { Bits = 2 })
                {
                    var s = f.Session;
                    s.Key(0, 1, Local(10));
                    f.Answer(0);
                    s.Tick(.05, Local(11));
                    f.Answer(1);
                    T.True(!s.Tick(.1, Local(11)) && f.Calls.Count == 0, "someone else holds a banner");
                }
            });
        }
    }
}
