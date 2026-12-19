using System;
using System.Collections.Generic;
using System.IO;
using System.Threading.Tasks;
using Launcher.Core;

namespace Launcher.Tests
{
    internal static class ReceiverSessionTests
    {
        private static ReceiverFeedback.LocalRead Local(int level, int mute = 0)
        {
            return new ReceiverFeedback.LocalRead {
                SpeakerOk = true, Speaker = 2, SupportOk = true, Support = 15,
                LevelOk = true, Level = level, MuteOk = true, Mute = mute
            };
        }

        private static ReceiverFeedback Sample(int level, int mute = 0)
        {
            var local = Local(level, mute);
            return ReceiverFeedback.FromSnapshot(local, "i " + level + "\ni " + mute, local);
        }

        private sealed class Fixture : ISourceControl, IDisposable
        {
            public readonly string FileName = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString());
            public readonly List<string> Events = new List<string>();
            public readonly List<string> Calls = new List<string>();
            public readonly ReceiverBanners Banners;
            public readonly ReceiverSession Session;
            public readonly List<TaskCompletionSource<ReceiverFeedback>> Reads = new List<TaskCompletionSource<ReceiverFeedback>>();
            public readonly List<ReceiverFeedback> Shown = new List<ReceiverFeedback>();
            public int Bits, Hidden;
            public bool Fail, Ready = true;

            public Fixture()
            {
                Banners = new ReceiverBanners(this, () => Bits, FileName);
                Session = new ReceiverSession(Banners, () => {
                    var r = new TaskCompletionSource<ReceiverFeedback>();
                    Reads.Add(r);
                    return r.Task;
                }, () => Ready, Shown.Add, () => Hidden++, Events.Add);
            }

            public int Create(out IntPtr h) { h = new IntPtr(1); return 0; }
            public int SetAppId(IntPtr h, string id) { Calls.Add(id); return 0; }
            public int AddData(IntPtr h, string key, string value) { Calls.Add(key + "=" + value); return 0; }
            public int Send(IntPtr h)
            {
                T.True(File.Exists(FileName), "recovery possible before dispatch");
                Calls.Add("send");
                return Fail ? -1 : 0;
            }
            public void Destroy(IntPtr h) { Calls.Add("destroy"); }
            public void Dispose() { File.Delete(FileName); }
        }

        public static void Run()
        {
            T.Run("Bluetooth: claim and recover only volume, leaving mute and key guide alone", () =>
            {
                using var f = new Fixture { Bits = 7 };
                var b = new ReceiverBanners(f, () => f.Bits, f.FileName, volumeOnly: true);
                T.True(!b.Begin(0) && f.Calls.Count == 0, "someone else owns volume");
                f.Bits = 5;
                T.True(b.Begin(0) && !b.Ready(.06), "mute and guide bits do not confirm volume");
                T.True(f.Calls.Contains("disable=volume"), "one banner requested");
                f.Bits = 7;
                T.True(b.Ready(.12), "volume acknowledged");
                var restarted = new ReceiverBanners(f, () => f.Bits, f.FileName, volumeOnly: true);
                T.True(restarted.Restore(1) && f.Calls.Contains("enable=volume"), "volume only after crash");
                f.Bits = 5;
                T.True(!restarted.Restore(1.3) && !File.Exists(f.FileName), "mute and guide untouched");
                T.True(!f.Calls.Exists(c => c.Contains("mute")), "no mute request");
            });

            T.Run("receiver: a changed, confirmed value and both banner acknowledgements are required", () =>
            {
                using var f = new Fixture { Bits = 4 };
                var s = f.Session;
                s.Key(0, Local(1));
                s.Tick(.06, Local(1));
                T.Eq(f.Reads.Count, 0, "no queries for unchanged level");
                s.Tick(.12, Local(0));
                T.Eq(f.Calls.Count, 0, "no suppression until the receiver answers");
                f.Reads[0].SetResult(Sample(0));
                s.Tick(.18, Local(0));
                T.Eq(string.Join(",", f.Calls), "org.tizen.volume-app,disable=mute|volume,called_app=vetrotvapp.svc,send,destroy", "selective request");
                f.Bits = 5;
                s.Tick(.24, Local(0));
                T.Eq(f.Shown.Count, 0, "partial acknowledgement");
                T.Eq(f.Events.Count, 0, "do not log success early");
                f.Bits = 7;
                s.Tick(.3, Local(0));
                T.True(f.Shown.Count == 1 && f.Shown[0].Level == 0 && !f.Shown[0].Muted, "real zero");
                s.Key(.31, Local(0));
                s.Tick(.36, Local(0, 1));
                f.Reads[1].SetResult(Sample(0, 1));
                s.Tick(.42, Local(0, 1));
                T.True(f.Shown.Count == 2 && f.Shown[1].Muted, "confirmed mute");
                T.Eq(f.Calls.Count, 5, "one request for the burst");
                T.Eq(string.Join(",", f.Events), "volume: receiver shown", "one event per burst without device or level");
                T.True(s.Tick(.48, default), "output changed, wait for restoration");
                T.Eq(f.Hidden, 1, "dismiss immediately");
                T.Eq(string.Join(",", f.Calls.GetRange(5, 5)), "org.tizen.volume-app,enable=mute|volume,called_app=vetrotvapp.svc,send,destroy", "matching enable");
                f.Bits = 4;
                T.True(!s.Tick(.8, default) && !File.Exists(f.FileName), "idle again, key guide untouched");
            });

            T.Run("receiver: no feedback, no pill or existing owner leaves Samsung in charge", () =>
            {
                using var f = new Fixture();
                foreach (int bits in new[] { -1, 1, 2, 3, 7 })
                {
                    f.Bits = bits;
                    T.True(!f.Banners.Begin(0), "unreadable or busy " + bits);
                }
                f.Bits = 0;
                f.Session.Key(0, Local(10));
                f.Session.Key(.7, Local(10));
                T.True(!f.Session.Tick(.81, Local(10)), "repeat does not extend lost feedback");
                for (int i = 1; i <= 3; i++)
                {
                    f.Ready = i != 3;
                    f.Session.Key(i, Local(9));
                    f.Session.Tick(i + .1, Local(10));
                    f.Reads[i-1].SetResult(i == 1 ? null : i == 2 ? Sample(11) : Sample(10));
                    T.True(!f.Session.Tick(i + .2, Local(10)), "unavailable, disagrees or window creation failed");
                }
                T.True(f.Calls.Count == 0 && f.Shown.Count == 0, "no side effects");
                f.Fail = true;
                T.True(!f.Banners.Begin(5) && !File.Exists(f.FileName), "rejected request needs no release");
            });

            T.Run("receiver: coalesce repeats and discard late results from an old route", () =>
            {
                using var f = new Fixture();
                var s = f.Session;
                s.Key(0, Local(10));
                s.Tick(.06, Local(11));
                s.Stop(.1);
                s.Key(.2, Local(10));
                f.Reads[0].SetResult(Sample(11));
                s.Tick(.26, Local(11));
                T.True(f.Reads.Count == 2 && !f.Banners.Owned, "same level after restart still needs a fresh read");
                s.Key(.3, Local(11));
                s.Tick(.32, Local(12));
                s.Tick(.38, Local(13));
                T.Eq(f.Reads.Count, 2, "one read in flight");
                f.Reads[1].SetResult(Sample(11));
                s.Tick(.44, Local(13));
                f.Reads[2].SetResult(Sample(13));
                s.Tick(.5, Local(13));
                f.Bits = 3;
                s.Tick(.56, Local(13));
                T.True(f.Shown.Count == 1 && f.Shown[0].Level == 13, "latest only");
                T.True(s.Tick(2.5, Local(13)) && f.Banners.Restoring, "release after the pill fades");
            });

            T.Run("receiver: losing the acknowledgement or a read releases the display", () =>
            {
                foreach (bool lost in new[] { true, false })
                {
                    using var f = new Fixture();
                    var s = f.Session;
                    s.Key(0, Local(1));
                    s.Tick(.1, Local(2));
                    f.Reads[0].SetResult(Sample(2));
                    s.Tick(.2, Local(2));
                    f.Bits = 3;
                    s.Tick(.3, Local(2));
                    if (lost) f.Bits = 1;
                    s.Tick(.4, Local(3));
                    if (!lost)
                    {
                        f.Reads[1].SetResult(null);
                        s.Tick(.5, Local(3));
                    }
                    T.True(!s.Active && f.Hidden == 1 && f.Banners.Restoring, "fail closed during display");
                    T.Eq(f.Events[1], lost ? "volume: receiver banner acknowledgement lost" : "volume: receiver read not confirmed", "reason in diagnostic report");
                }
            });

            T.Run("receiver: bounded release after missed acknowledgement and recovery on restart", () =>
            {
                using var f = new Fixture();
                var b = f.Banners;
                T.True(b.Begin(0), "accepted");
                f.Bits = 1;
                T.True(!b.Ready(.46) && b.Restoring, "partial request timed out");
                b.Restore(.75);
                b.Restore(1.05);
                T.True(!b.Restore(1.35) && File.Exists(f.FileName), "leave recovery marker");
                T.Eq(f.Calls.FindAll(c => c == "enable=mute|volume").Count, 3, "bounded retries");
                var restarted = new ReceiverBanners(f, () => f.Bits, f.FileName);
                f.Fail = true;
                T.True(!restarted.Begin(2) && restarted.Restore(2), "recover before any new claim");
                f.Bits = 0;
                f.Fail = false;
                T.True(restarted.Restore(2.3), "refused release must be retried even when bits read clear");
                T.True(!restarted.Restore(2.6) && !File.Exists(f.FileName), "successful recovery");
            });
        }
    }
}
