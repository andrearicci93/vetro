using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Tuner.Core;
using Tuner.Input;
using Tuner.Native;
using Tuner.Tvs;
using Tuner.Ui;

namespace Tuner
{
    /// <summary>
    /// Vetro Tuner: a full-screen transparent window over the TV's video plane, a channel banner, a channel list, a number pad and
    /// the keys to move between channels. Tuning itself is done by tvs-daemon; this process only asks and draws.
    /// With --resident the process stays alive with its window hidden and is shown by a line written to a control pipe
    /// (see <see cref="OnControl"/>), which makes opening it almost instant.
    /// </summary>
    internal static class Program
    {
        // Linux input codes (what the remote sends through evdev).
        // Seen on the Q80A with the Smart Control (2026-11-07): Back = 1 (ESC), CH+ = 88 and CH- = 87, OK = 28, arrows 103/105/106/108,
        // Home = 63 (the dock's --home-code). The remote has no digit keys: "123" (140) opens the system's own pad (and that cannot be stopped), so our pad is on Right.
        // 158/174/402/403 stay for other remotes.
        private const int KeyBack = 158, KeyEsc = 1, KeyExit = 174, KeyChannelUp = 88, KeyChannelDown = 87, KeyChannelUp2 = 402, KeyChannelDown2 = 403;
        private const int KeyUp = 103, KeyDown = 108, KeyLeft = 105, KeyRight = 106, KeyEnter = 28, KeyPower = 116;
        // With no menu open, the guide opens on Up and on the Guide / EPG keys of remotes that have one: Samsung's own Channel Guide key is
        // 130 (XF86ChannelGuide in the TV's key layout, the same in the firmware of 2021 to 2025; read on a QN74F's Smart Control 2016, #340), and
        // other remotes send KEY_EPG 365 or KEY_GUIDE 362. The Q80A's Smart Control has none of them.
        private const int KeyEpg = 365, KeyGuide = 362, KeyGuideSamsung = 130;
        private static bool IsGuideKey(int code) { return code == KeyEpg || code == KeyGuide || code == KeyGuideSamsung; }
        // The info panel opens on the Info key of remotes that have one (KEY_INFO 358; Samsung's own Info is 188 in the TV's key layout,
        // /usr/share/X11/xkb/tizen_key_layout.txt.tv) and on `info` from the control pipe: the dock's 123 pad sends that.
        private const int KeyInfo = 358, KeyInfoSamsung = 188;
        // Teletext (the TV's own, drawn by tv-viewer): XF86TTXMIX 192 in the TV's key layout (Teletext.Key). The tuner does not draw teletext:
        // it only gets out of the way, because the window manager hands the key to Samsung's app as well.
        // The subtitle key on remotes that have one: XF86Subtitle 207 and XF86Caption 213 (SubtitleHandoff.IsKey) — the Frame's AD.SUBT button
        // (audio description and subtitles on one key) reads 213, confirmed on the Frame for #369 (2026-12-07). The tuner does not draw
        // subtitles: it only gets out of the way, as for teletext (#392). Unlike a teletext page the subtitles own no channel key: CH+/- still
        // zap and still wake the tuner.
        // Play / pause on live TV shows the info panel too (the owner's choice: the Smart Control has no Info key). The Smart Control's play /
        // pause key reads 244 (XF86PlayBack in the TV's key layout; seen on the Q80A, 2026-11-17); the layout's other play codes, XF86AudioPlay 200,
        // XF86AudioPause 201 and XF86AudioPlayPause 520, are there for other remotes.
        private static readonly HashSet<int> PlayPauseKeys = new HashSet<int> { 244, 200, 201, 520 };
        private static bool IsInfoKey(int code) { return code == KeyInfo || code == KeyInfoSamsung || PlayPauseKeys.Contains(code); }
        // Keys that belong to the system: the tuner steps aside (hides, or exits) and the system handles the key as usual.
        private static readonly HashSet<int> SystemKeys = new HashSet<int> { 63, 172, 139, 116 };
        // The remote's 123 key. Vetro's own osd 123 holds it back in the remote bridge, so when the tuner reads it the TV is opening Samsung's
        // own 123 pad (Vetro's is off, or the key came on a part of the remote the bridge does not hold): the tuner's panels make room for it.
        private const int Key123 = 140;
        private const int ScreenW = 1920, ScreenH = 1080;
        private const double DigitSeconds = 2.0, ToastSeconds = 2.2, PadSeconds = 20.0, ListSeconds = 8.0, AudioSeconds = 8.0, InfoSeconds = 10.0;
        private static double BannerSeconds = 4.0;

        private static readonly TvsClient Tvs = new TvsClient();
        private static readonly LogoSource Logos = new LogoSource();   // the TV's own channel logos; read once after the list, nothing is downloaded
        /// <summary>True when there are logos to show and the "logos" switch is on: the views then keep room for one in every row.</summary>
        private static bool LogosOn { get { return (Logos.Available || _iptvHasLogos) && _features.On("logos"); } }
        private static string LogoOf(Channel c)
        {
            if (!LogosOn || c == null) return null;
            return c.Iptv != null ? _iptvSource.LogoPath(c) : Logos.PathFor(c);
        }
        private static ChannelList _list;            // null until the worker has read it
        private static Channel _shown;                // the channel the screen (and, soon, the daemon) is on
        private static Channel _previous;             // the one watched before it: Back goes there, as on Samsung's own tuner (and back again on the next Back)

        /// <summary>The channel on screen changes: the one it was on becomes the one Back returns to.</summary>
        private static void SetShown(Channel c)
        {
            if (_shown != null && c != null && _shown.Id != c.Id) _previous = _shown;
            if (c != null && (_shown == null || _shown.Id != c.Id)) SubtitlesForget();
            _shown = c;
            if (c != null && !c.Virtual) _lastAntenna = c;
            if (c != null && c.Virtual) _lastVirtual = c;
            PublishChannel(c);
        }
        // The channel on screen for Vetro's service (MQTT): rewritten only when it is another channel.
        private static string _channelPath;
        private static ulong _publishedId;
        private static void PublishChannel(Channel c)
        {
            if (c == null || _channelPath == null || c.Id == _publishedId) return;
            _programmeFor = 0; _programmePublished = null;               // another channel: the old programme is not this one's
            if (ChannelFile.Write(_channelPath, ChannelFile.Json(c, _ownPid, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()))) { _publishedId = c.Id; _programmeFor = c.Id; _programmePublished = ""; }
        }

        // The programme on air for the same file (MQTT's Programme sensor): rewritten when the programme (or the one after it) changes,
        // and again when it ends, because the tuner knows when that is. A channel with no programme information has none in the file.
        private static ulong _programmeFor;
        private static string _programmePublished;
        private static void PublishProgramme(Channel c, string title, long start, long duration)
        {
            if (c == null || _channelPath == null || _shown == null || _shown.Id != c.Id) return;
            long now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            ChannelFile.Programme p = null;
            if (!string.IsNullOrEmpty(title) && duration > 0 && start <= now && now < start + duration)
            {
                p = new ChannelFile.Programme { Title = title, Start = start, End = start + duration };
                GuideEvent next = Store.Next(c.Id, now);
                if (next != null && !string.IsNullOrEmpty(next.Title) && next.Start >= p.End - 1) { p.NextTitle = next.Title; p.NextStart = next.Start; }
            }
            string json = ChannelFile.Json(c, _ownPid, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), p);
            string sig = p == null ? "" : p.Title + "|" + p.Start + "|" + p.End + "|" + p.NextTitle + "|" + p.NextStart;
            if (_programmeFor != c.Id || _programmePublished != sig)
            {
                if (ChannelFile.Write(_channelPath, json)) { _programmeFor = c.Id; _programmePublished = sig; _publishedId = c.Id; }
            }
            // Ask again just after it ends (at most in 6 h), so the file and the topic move on without a zap.
            if (p != null)
            {
                double wait = Math.Min(p.End - now + 2, 6 * 3600);
                _programAttempt = 0;
                Restart(ref _programTimer, wait, OnProgramTimer);
            }
        }
        private static Channel _lastAntenna;   // the last channel on screen that is not a TV Plus one: where "live" goes back to
        /// <summary>The last Samsung TV Plus channel on screen (memory only): where the launcher's TV Plus tile goes back to (<see cref="TuneTvPlus"/>).</summary>
        private static Channel _lastVirtual;
        private static int _startMajor;
        private static bool _resident, _active;
        // --quiet (the service adds it when this start replaces a tuner that was running: an update, a new build): for the first
        // seconds the Banner does not come up by itself, so a restart nobody asked for draws nothing over the programme. A key shows it as ever.
        private const long QuietStartMs = 15000;
        private static long _quietUntilMs = -1;
        private static bool QuietStart() { return _clock.ElapsedMilliseconds < _quietUntilMs; }
        private static string _controlPath;
        // Takeover (--takeover APPID): the resident tuner shows itself when that app (Samsung's live TV, org.tizen.tv-viewer) is on screen.
        private static string _takeoverApp, _pidFile;
        private static bool _takeoverBroken;
        private static readonly Takeover TakeoverState = new Takeover();
        private static IntPtr _takeoverTimer;
        // Whether a key read from the remote went to the tuner's window (see KeyGate); "focus=0" in the features file turns the check off.
        private static readonly KeyGate Gate = new KeyGate();
        private static int _ownPid;
        private static int _controlFd = -1;
        private static IntPtr _controlHandler;
        private static readonly StringBuilder ControlBuf = new StringBuilder();

        // The thread that talks to tvs-daemon, and the way its results come back to the UI thread: a queue plus a pipe
        // the EFL main loop watches (the UI is single-threaded; nothing but the main thread touches EFL objects).
        private static readonly BlockingCollection<Action> Work = new BlockingCollection<Action>();
        private static Channel _firstRead;
        private static readonly ConcurrentQueue<Action> UiQueue = new ConcurrentQueue<Action>();
        private static readonly int[] Wake = new int[2];
        private static IntPtr _wakeHandler;
        private static long _wantId;                  // latest tune request; the worker takes it (0 = nothing pending)
        private static readonly GuideStore Store = new GuideStore();   // the schedules read so far: the banner and the guide both read from it
        private static int _prefetchGen;              // bumped on every zap: a prefetch pass from an earlier gen stops
        private static GuideView _guideView;          // made the first time the guide opens
        private static GuideGrid _grid;
        private static string _assets;
        private static int _guideGen;                 // bumped when the rows on screen change: a reading pass from an earlier gen stops
        private static IntPtr _guideTimer, _detailTimer;
        private static readonly Dictionary<string, string> Details = new Dictionary<string, string>();   // long texts of programmes, read on demand (UI thread only)

        private static IntPtr _win;
        private static Veil _veil;                    // the one veil under the Banner, Info and the guide
        private static BannerView _banner;
        private static InfoView _infoView;
        private static InfoData _info;
        private static int _infoGen;                  // a reading for an info panel that was closed or replaced is dropped
        private static ListView _listView;
        private static PadView _padView;
        private static ToastView _toast;              // one-line messages ("No channel 12")
        private static AudioToastView _audioToast;    // Left: the Audio toast, audio and subtitles
        private static readonly NumberEntry Entry = new NumberEntry();
        private static int _sel;                      // selected row of the channel list
        private static TimeSpan _utcOffset = TimeSpan.Zero;
        private static int _programAttempt, _repeats;   // programme lookups so far for this channel; auto-repeat events of the key held down

        private static IntPtr _bannerTimer, _listTimer, _padTimer, _toastTimer, _digitTimer, _programTimer, _quitTimer, _rescanTimer, _infoTimer;
        private static StreamWriter _log;
        // Log times are milliseconds since Main.
        private static readonly System.Diagnostics.Stopwatch _clock = System.Diagnostics.Stopwatch.StartNew();

        private static readonly List<int> _fds = new List<int>();
        private static readonly List<string> _paths = new List<string>();
        private static readonly List<EvdevReader> _readers = new List<EvdevReader>();
        private static readonly List<IntPtr> _handlers = new List<IntPtr>();
        private static readonly byte[] _buf = new byte[512];
        private static readonly List<int> _presses = new List<int>(), _held = new List<int>(), _released = new List<int>();
        // Delegates are kept in fields: the GC must not collect a callback the native side still holds.
        private static readonly Efl.TaskCb OnBannerTimeout = d => { _bannerTimer = IntPtr.Zero; _banner.Hide(); Perf.Label("banner timeout"); return 0; };
        private static readonly Efl.TaskCb OnListTimeout = d => { _listTimer = IntPtr.Zero; CloseList(); Perf.Label("list timeout"); return 0; };
        private static readonly Efl.TaskCb OnPadTimeout = d => { _padTimer = IntPtr.Zero; ClosePad(); Perf.Label("pad timeout"); return 0; };
        private static readonly Efl.TaskCb OnToastTimeout = d => { _toastTimer = IntPtr.Zero; HideToasts(); Perf.Label("toast timeout"); return 0; };
        private static readonly Efl.TaskCb OnDigitTimeout = d => { _digitTimer = IntPtr.Zero; CommitPad(); return 0; };
        private static readonly Efl.TaskCb OnInfoTimeout = d => { _infoTimer = IntPtr.Zero; CloseInfo(); Perf.Label("info timeout"); return 0; };
        private static readonly Efl.TaskCb OnGuideTimeout = d => { _guideTimer = IntPtr.Zero; CloseGuide(); Perf.Label("guide timeout"); return 0; };
        private static readonly Efl.TaskCb OnDetailTimer = d => { _detailTimer = IntPtr.Zero; LoadDetail(); return 0; };
        private static readonly Efl.TaskCb OnProgramTimer = d => { _programTimer = IntPtr.Zero; RequestProgram(); return 0; };
        private static readonly Efl.TaskCb OnTakeoverPoll = d => { try { PollTakeover(); } catch (Exception ex) { Log("takeover: " + ex.Message); } return (byte)(_takeoverBroken ? 0 : 1); };
        private static readonly Efl.TaskCb OnQuit = d => { Log("auto exit"); Efl.elm_exit(); return 0; };
        private static readonly Efl.TaskCb OnRescan = d => { try { WatchNodes(false); } catch (Exception ex) { Log("rescan: " + ex.Message); } return 1; };
        private static readonly Efl.FdCb OnInput = (d, h) => { try { return ReadInput((int)d); } catch (Exception ex) { Log("input: " + ex.Message); return 1; } };
        private static readonly Efl.FdCb OnControlFd = (d, h) => { try { OnControl(); } catch (Exception ex) { Log("control: " + ex.Message); } return 1; };

        // ---- IPTV (--iptv FILE) ----
        // With the settings file named by --iptv the channels of an IPTV playlist (Core/IptvPlaylist.cs) replace the TV's own or join them, are
        // played by the TV's media player into this window (Native/IptvPlayer.cs), and take their programmes from the playlist's XMLTV guide
        // (Tvs/IptvSource.cs). Without it none of this exists: _iptvSource stays null and every line below it is skipped.
        private static IptvSettings _iptvConfig;
        private static IptvSource _iptvSource;
        private static IptvPlayer _iptvPlayer;
        private static IntPtr _iptvBackdrop;                // opaque, under the views: covers Samsung's live TV while there is no picture of ours
        private static IptvState _iptvState = IptvState.Idle;
        private static bool _iptvOnly;
        private static volatile bool _iptvHasLogos;
        private static volatile Dictionary<ulong, IptvEntry> _iptvById = new Dictionary<ulong, IptvEntry>();   // replaced whole with the list; the worker reads it
        private static Favorites _favorites;
        private static int _logoLoading, _logoAround = -1;

        private static bool _favOnly;                    // the list and the guide show only the favourites
        private static ChannelList _favList;                 // the favourites among _list, made on demand; null after a change
        private static ChannelList ListOnScreen
        {
            get
            {
                if (!_favOnly || _favorites == null || _list == null) return _list;
                return _favList ?? (_favList = _favorites.Of(_list, _shown != null ? _shown.Id : 0));
            }
        }

        private static bool IsIptv(ulong id) { return _iptvById.ContainsKey(id); }
        private static IptvEntry IptvOf(ulong id) { IptvEntry e; return _iptvById.TryGetValue(id, out e) ? e : null; }
        /// <summary>The channel on screen comes from the playlist, or only the playlist's channels exist: the TV's tuner services (audio, subtitles, teletext, TV Plus) have nothing to say.</summary>
        private static bool IptvScreen() { return _iptvOnly || (_shown != null && _shown.Iptv != null); }

        private static void ConfigureIptv(string path)
        {
            if (path == null) return;
            IptvSettings settings;
            try { settings = IptvSettings.Read(path); }
            catch (Exception ex) { Log("iptv: settings unreadable (" + ex.GetType().Name + "), the TV's own channels only"); return; }
            if (!settings.Usable) { Log("iptv: settings ignored (mode must be m3u, with an http(s) url), the TV's own channels only"); return; }
            _iptvConfig = settings;
            _iptvOnly = settings.Only;
            _iptvSource = new IptvSource(settings);
            _iptvSource.TrimLogos();
            UiText.Select(TvLocale());
            Log("iptv: mode=" + settings.Mode + " only=" + (settings.Only ? "true" : "false") + " playlistNumbers=" + (settings.PlaylistNumbers ? "true" : "false") + " start=" + settings.Start + (UiText.Translated ? " language=pt" : ""));
        }

        /// <summary>The TV's language setting ("pt_BR.utf8"), null when it cannot be read.</summary>
        private static string TvLocale()
        {
            try
            {
                IntPtr text = Efl.vconf_get_str("db/menu_widget/language");
                return text == IntPtr.Zero ? null : Marshal.PtrToStringAnsi(text);
            }
            catch (Exception ex) when (ex is DllNotFoundException || ex is EntryPointNotFoundException) { return null; }
        }

        /// <summary>--iptv-check FILE: reads the settings, the playlist and the guide once and prints what it found (no window, no TV service). Exit 0 when the playlist has channels.</summary>
        private static int IptvCheck(string path)
        {
            try
            {
                IptvSettings settings = IptvSettings.Read(path);
                if (!settings.Usable) { Console.WriteLine("settings: not usable (mode m3u and an http(s) url are needed)"); return 1; }
                var source = new IptvSource(settings);
                List<IptvEntry> entries = source.ReadPlaylist();
                int variants = 0, logos = 0, numbered = 0;
                foreach (IptvEntry e in entries) { variants += e.Streams.Count - 1; if (e.Logo != null) logos++; if (e.Number > 0) numbered++; }
                Console.WriteLine("settings: mode=" + settings.Mode + " only=" + settings.Only + " playlistNumbers=" + settings.PlaylistNumbers + " start=" + settings.Start);
                Console.WriteLine("playlist: channels=" + entries.Count + " variants=" + variants + " logos=" + logos + " numbered=" + numbered);
                string status;
                source.LoadGuide(DateTimeOffset.UtcNow.ToUnixTimeSeconds(), out status);
                Console.WriteLine(status);
                return 0;
            }
            catch (Exception ex) { Console.WriteLine("iptv: " + ex.GetType().Name + ": " + ex.Message + (ex.InnerException != null ? " (" + ex.InnerException.GetType().Name + ": " + ex.InnerException.Message + ")" : "")); return 1; }
        }

        private static int Main(string[] args)
        {
            string iptvCheck = StrArg(args, "--iptv-check", null);
            if (iptvCheck != null) return IptvCheck(iptvCheck);
            long mMain = _clock.ElapsedMilliseconds;
            // --perf (by hand, never in the service's start line): timings in the log, see Ui/Perf.cs and the README.
            Perf.On = Flag(args, "--perf");
            // The launch is stamped by whoever starts it (Process.StartTime reads ~800 ms too high on this TV): VETRO_TUNER_LAUNCH_MS = Unix time in ms.
            long launchMs;
            if (Perf.On) { Perf.Log = Log; _perfProcessMs = long.TryParse(Environment.GetEnvironmentVariable("VETRO_TUNER_LAUNCH_MS"), out launchMs) && launchMs > 0 ? DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - launchMs : -1; }
            int autoExit = IntArg(args, "--seconds", 0);
            _startMajor = IntArg(args, "--major", 0);
            _resident = Flag(args, "--resident");
            if (Flag(args, "--quiet")) _quietUntilMs = _clock.ElapsedMilliseconds + QuietStartMs;
            _controlPath = StrArg(args, "--control", "/tmp/vetro-tuner.ctl");
            _logPath = StrArg(args, "--log", "/tmp/vetro-tuner.log");
            _pidFile = StrArg(args, "--pid-file", null);
            _channelPath = ChannelFile.PathNextTo(_pidFile);
            _features = new Features(StrArg(args, "--features", null));
            string takeover = StrArg(args, "--takeover", null);
            if (takeover != null && AppIdPattern.IsMatch(takeover)) _takeoverApp = takeover;
            if (Flag(args, "--hold")) BannerSeconds = 3600;   // for screenshots
            // --no-motion (Reduce motion, as the dock): every transition is immediate. "motion=0" in the features file does the same, live.
            if (Flag(args, "--no-motion")) Anim.Enabled = false;
            // The guide's times are local wall-clock seconds on this TV (Brazil's ISDB-T, #460): the service passes it from the local set.
            _epgLocal = Flag(args, "--epg-local-time");
            Anim.Switch = () => _features.On("motion");
            OpenLog();
            if (takeover != null && _takeoverApp == null) Log("takeover: bad app id ignored");
            ConfigureIptv(StrArg(args, "--iptv", null));
            if (_iptvSource != null) _favorites = new Favorites(StrArg(args, "--favorites", null));
            WritePid();
            _ownPid = Libc.getpid();
            Log("start pid=" + _ownPid + (_resident ? " resident" : ""));

            // The channel service starts now, on its own thread, while this thread builds the window: the two do not depend on each other.
            if (Libc.pipe(Wake) != 0) { Log("pipe failed"); return 5; }
            Libc.fcntl(Wake[0], Libc.F_SETFL, Libc.O_NONBLOCK);
            Libc.fcntl(Wake[1], Libc.F_SETFL, Libc.O_NONBLOCK);
            var worker = new Thread(WorkerMain) { IsBackground = true, Name = "tvs" };
            worker.Start();

            SetupEnvironment(Flag(args, "--shm"));
            long mInit = _clock.ElapsedMilliseconds;
            Log("elm_init start");   // with "elm_init done" below it tells a stall inside EFL's start from one before it (S95B, 2022)
            Efl.elm_init(0, IntPtr.Zero);
            long mInitDone = _clock.ElapsedMilliseconds;
            Log("elm_init done");
            _win = Efl.elm_win_add(IntPtr.Zero, "vetro-tuner", Flag(args, "--notif") ? Efl.ElmWinNotification : 0);   // 0 = ELM_WIN_BASIC
            if (_win == IntPtr.Zero) { Log("elm_win_add failed"); return 2; }
            Efl.elm_win_title_set(_win, "vetro-tuner");
            Efl.elm_win_alpha_set(_win, true);                         // transparent: the video plane shows through
            Efl.elm_win_borderless_set(_win, true);
            if (Flag(args, "--notif"))
            {
                // Above every app, as the dock does. The compositor otherwise keeps an unregistered window behind the foreground app.
                Efl.efl_util_set_notification_window_level(_win, 40);
                Efl.elm_win_layer_set(_win, 900);
            }
            Efl.elm_win_aux_hint_add(_win, "wm.policy.win.user.geometry", "1");
            Efl.elm_win_aux_hint_add(_win, "wm.comp.win.effect.enable", "0");
            Efl.evas_object_move(_win, 0, 0);
            Efl.evas_object_resize(_win, ScreenW, ScreenH);
            if (Flag(args, "--backdrop"))
            {
                // For screenshots only: the compositor shows the video plane as white, so give the views a dark ground to be seen on.
                IntPtr back = Efl.evas_object_rectangle_add(Efl.evas_object_evas_get(_win));
                Efl.evas_object_color_set(back, 40, 44, 52, 255);
                Efl.evas_object_resize(back, ScreenW, ScreenH);
                Efl.evas_object_show(back);
            }
            if (_iptvSource != null)
            {
                // Under every view (made before them): the same slate as the views' ground, hidden while the picture plays.
                _iptvBackdrop = Efl.evas_object_rectangle_add(Efl.evas_object_evas_get(_win));
                Efl.evas_object_color_set(_iptvBackdrop, 13, 19, 28, 255);
                Efl.evas_object_resize(_iptvBackdrop, ScreenW, ScreenH);
                _iptvPlayer = new IptvPlayer(_win, Ui, Log, IptvStatus);
                Efl.evas_object_show(_iptvBackdrop);
            }
            long mWin = _clock.ElapsedMilliseconds;
            BuildViews(Path.Combine(AppContext.BaseDirectory, "res"));
            long mViews = _clock.ElapsedMilliseconds;
            try { _utcOffset = TimeZoneInfo.Local.GetUtcOffset(DateTimeOffset.UtcNow); } catch (Exception) { }
            Log("utc offset " + _utcOffset + (_epgLocal ? ", guide times in local time" : ""));
            if (_resident) Log("resident: window stays hidden until 'show' arrives on " + _controlPath);
            else Activate();
            Log("window up engine=" + Efl.EngineName(Efl.evas_object_evas_get(_win)));
            UiReady.Set();   // only now may the worker load Samsung's client: see WorkerMain

            // From here on results of the worker may be applied.
            _wakeHandler = Efl.ecore_main_fd_handler_add(Wake[0], Efl.EcoreFdRead, OnWake, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
            if (_resident) { MarkShown(false); _tvUpMarked = true; MarkTvUp(false); OpenControl(); }          // a flag left by a tuner that was killed is stale
            if (_resident && _takeoverApp != null)
            {
                _takeoverTimer = Efl.ecore_timer_add(0.5, OnTakeoverPoll, IntPtr.Zero);
                Log("takeover: shows itself when " + _takeoverApp + " is on screen on the TV input");
                new Thread(FrontMain) { IsBackground = true, Name = "front" }.Start();
            }

            WatchNodes();
            _rescanTimer = Efl.ecore_timer_add(3.0, OnRescan, IntPtr.Zero);
            if (autoExit > 0) _quitTimer = Efl.ecore_timer_add(autoExit, OnQuit, IntPtr.Zero);
            if (Perf.On)
            {
                _perfStart = string.Format(System.Globalization.CultureInfo.InvariantCulture,
                    "perf start: launch to Main {0} ms, Main to elm_init {1} ms, elm_init {2} ms, window {3} ms, views {4} ms, then to the loop {5} ms",
                    _perfProcessMs >= 0 ? _perfProcessMs.ToString(System.Globalization.CultureInfo.InvariantCulture) : "? (no VETRO_TUNER_LAUNCH_MS)",
                    mInit - mMain, mInitDone - mInit, mWin - mInitDone, mViews - mWin, "{0}");
                _perfLoopMark = _clock.ElapsedMilliseconds;
                _perfLoopTimer = Efl.ecore_timer_add(0.0, OnPerfLoop, IntPtr.Zero);
            }

            Efl.elm_run();
            if (_iptvPlayer != null) _iptvPlayer.Stop();
            Log("elm_run returned");
            if (_controlFd >= 0) { Libc.close(_controlFd); Libc.unlink(_controlPath); }
            RemovePid();
            MarkShown(false);
            MarkTvUp(false);
            Efl.elm_shutdown();
            return 0;
        }

        // ---- showing and hiding the whole tuner ----

        /// <summary>
        /// Whether the tuner can do anything on screen: it has a channel list with at least one channel. Before that (Samsung's client still
        /// starting, a slow or failing first read, a TV with no channels) the window would cover Samsung's live TV and take its keys while
        /// CH, OK and the pad do nothing: Samsung's own app keeps the screen until the list is there.
        /// </summary>
        private static bool Ready() { return _list != null && _list.Count > 0; }
        private static bool _loggedNotReady;

        /// <summary>Puts the window on screen (the first time, or again after <see cref="Deactivate"/>) with the banner of the channel we are on.</summary>
        private static void Activate()
        {
            if (_active) return;
            if (!Ready())
            {
                if (!_loggedNotReady) { _loggedNotReady = true; Log("not shown: no channel list yet, Samsung's live TV keeps the screen"); }
                return;
            }
            _loggedNotReady = false;
            // Back on screen by any way (a TV key, the osd 123's "tune", the launcher's "show"): the subtitle handoff is over, or the next poll
            // would hide the tuner again while the subtitles stay on (they own no key the tuner needs).
            _subtitleHandoff = null;
            long perfAt = Perf.On ? Perf.Now() : 0;
            _active = true;
            MarkShown(true);
            Efl.evas_object_show(_win);
            Efl.elm_win_activate(_win);
            Efl.elm_win_raise(_win);
            Gate.Shown(Efl.ecore_time_get());
            // Things that may have changed while the tuner was away (it lives for weeks): the clock's offset (summer time, or a start
            // before the TV knew its time zone), the input the TV is on, and the channel list.
            try { TimeZoneInfo.ClearCachedData(); _utcOffset = TimeZoneInfo.Local.GetUtcOffset(DateTimeOffset.UtcNow); } catch (Exception) { }
            Tvs.SourceUnknown();
            if (_listReadMs >= 0 && _clock.ElapsedMilliseconds - _listReadMs > ListMaxAgeMs) QueueListRead();
            if (_shown != null && !QuietStart()) ShowBanner(_shown);
            StartPrefetch();                                            // schedules may have gone stale while hidden (the store ages them), and a zap may have happened from the pipe
            if (_list != null) { _resyncLeft = 1; ResyncNow(); }        // Samsung's app may have changed the channel while we were hidden
            if (_iptvSource != null) StartIptvOnShow();
            Log("shown");
            if (Perf.On) Perf.Handled("show", perfAt);
        }

        /// <summary>Closes everything and takes the window off the screen. A resident tuner stays alive; otherwise the process ends.</summary>
        /// <param name="hold">Keep the tuner away while Samsung's app stays up (Back, Home). False for Power: the TV goes to standby and wakes on the same app, which must find the tuner on.</param>
        private static void Deactivate(bool hold = true)
        {
            CloseList(); ClosePad(); CloseGuide(); CloseInfo();
            _banner.Hide(); HideToasts();
            if (_iptvPlayer != null) _iptvPlayer.Stop();                // the picture and the sound end with the window
            Anim.FinishAll();                                           // the window goes: nothing is left half way
            if (hold) TakeoverState.Dismissed();
            if (!_resident) { Efl.elm_exit(); return; }
            _active = false;
            MarkShown(false);
            Efl.evas_object_hide(_win);
            Gate.Hidden();
            Log("hidden");
        }

        // ---- the channel list ----

        private static long _listReadMs = -1;         // when (on _clock) the list in use was read
        private static int _listReading;              // a read is queued or running
        private static int _listRetries;
        private static IntPtr _listRetryTimer;
        private const long ListMaxAgeMs = 10 * 60 * 1000;
        private static readonly Efl.TaskCb OnListRetry = d => { _listRetryTimer = IntPtr.Zero; QueueListRead(); return 0; };

        private static void QueueListRead()
        {
            if (Interlocked.Exchange(ref _listReading, 1) == 0) Work.Add(() => LoadChannels(false));
        }

        /// <summary>
        /// Worker: reads the TV's channel list and gives it to the UI, then the logos (they take longer, and CH+/-, the list, the pad and
        /// the guide need only the channels). The process lives for weeks, so the list is read again when the tuner comes back after
        /// <see cref="ListMaxAgeMs"/> (a channel update or a rescan would otherwise never be seen), and a read that brings no channel
        /// (the daemon not ready at boot) is asked again, less and less often, instead of leaving the keys dead until a restart.
        /// </summary>
        /// <param name="first">The read at start: a failure there ends the process (the service starts it again), as any failure of the first conversation with the daemon.</param>
        private static void LoadChannels(bool first)
        {
            string status = "";
            List<Channel> all = null;
            if (_iptvOnly) status = "iptv only: the TV's own channels are not read";
            else if (first) all = Tvs.ReadChannels(out status);
            else try { all = Tvs.ReadChannels(out status); } catch (Exception ex) { status = "list: " + ex.Message; }
            Log("tvs: " + status);
            Dictionary<ulong, IptvEntry> iptvById = null;
            if (_iptvSource != null)
            {
                List<IptvEntry> entries = ReadIptvPlaylist();
                if (entries != null) all = IptvPlaylist.Lineup(all, entries, _iptvOnly, _iptvConfig.Start, _iptvConfig.PlaylistNumbers);
                else if (_iptvOnly || _iptvById.Count > 0) all = null;   // no playlist now: the list in use stays (and the read is asked again)
                if (all != null)
                {
                    _favorites.Mark(all);
                    iptvById = new Dictionary<ulong, IptvEntry>();
                    foreach (Channel c in all) if (c.Iptv != null) iptvById[c.Id] = c.Iptv;
                    Log("iptv: list count=" + all.Count + " only=" + (_iptvOnly ? "true" : "false"));
                }
            }
            bool usable = all != null && all.Count > 0;
            Ui(() =>
            {
                Interlocked.Exchange(ref _listReading, 0);
                if (!usable)
                {
                    if (_list != null && _list.Count > 0) return;      // the list we have stays
                    Restart(ref _listRetryTimer, Math.Min(300.0, 5.0 * Math.Pow(2, Math.Min(_listRetries++, 6))), OnListRetry);
                    return;
                }
                _listRetries = 0;
                bool had = _list != null && _list.Count > 0;
                if (had && (_listView.Visible || _padView.Visible || GuideOpen)) return;   // something on screen is walking the old list: the next time
                if (iptvById != null)
                {
                    _iptvById = iptvById;
                    _iptvHasLogos = _iptvSource != null && all.Exists(c => c.Iptv != null && c.Iptv.Logo != null);
                }
                _list = new ChannelList(all);
                _grid = null;                                          // the guide's grid holds the list it was made with
                _favList = null;
                _listReadMs = _clock.ElapsedMilliseconds;
                Channel on = _shown;
                if (on != null) _list.SetCurrent(on.Id);
                else if (!_iptvOnly) { _resyncLeft = 1; ResyncNow(); } // the first read found nothing on: ask again now that the list is here
                if (!had && _startMajor > 0)
                {
                    Channel want = _list.ByNumber(_startMajor);
                    if (want != null && (on == null || want.Id != on.Id)) GoTo(want);   // never re-tune the channel that is already on
                }
                if (_iptvOnly && _shown == null) GoTo(IptvStartChannel());   // nothing is on until the viewer picks: the first channel is
                StartPrefetch();                                       // the neighbours of where we are, before the first key
                if (_guideView == null) Restart(ref _guideBuildTimer, IdleWork.FirstDelay, OnGuideBuild);   // the guide's objects, made while nothing happens
                // A tuner that is not resident shows itself at start (Activate waits for the list); a resident one is shown by the takeover poll.
                if (!_resident && !_active && Ready()) Activate();
            });
            if (!usable) return;
            if (_iptvSource != null) LoadIptvGuide();                  // after the list is out: the guide is a download of seconds
            if (_iptvOnly) return;                                     // no broadcast channel has a logo in the TV's tables to look for
            string logoStatus = "";
            LogoIndex logoIndex = null;
            if (first) logoIndex = Logos.Read(all, out logoStatus);
            else try { logoIndex = Logos.Read(all, out logoStatus); } catch (Exception ex) { logoStatus = "logos: " + ex.Message; }
            Log(logoStatus);
            if (logoIndex == null) return;
            Ui(() =>
            {
                Logos.Install(logoIndex);
                if (_active && _banner.Visible && _shown != null) _banner.SetLogo(LogoOf(_shown), LogosOn);   // the banner that came up before the logos were read
            });
        }

        /// <summary>Worker: the playlist, or null (logged) when it cannot be read or holds no live channel.</summary>
        private static List<IptvEntry> ReadIptvPlaylist()
        {
            try
            {
                List<IptvEntry> entries = _iptvSource.ReadPlaylist();
                Log("iptv: playlist channels=" + entries.Count);
                return entries;
            }
            catch (Exception ex) { Log("iptv: playlist unavailable (" + ex.GetType().Name + ": " + ex.Message + ")"); return null; }
        }

        /// <summary>Worker: reads the XMLTV guide when it is due (the first time, then every 45 minutes), and what was shown without it is read again.</summary>
        private static void LoadIptvGuide()
        {
            long now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            if (!_iptvSource.GuideDue(now)) return;
            string note;
            bool ok = _iptvSource.LoadGuide(now, out note);
            Log("iptv: " + note);
            if (!ok) return;
            Ui(() =>
            {
                Store.Clear();
                if (_active && _shown != null) { _programAttempt = 0; RequestProgram(); }
                if (GuideOpen) GuideChanged(true);
            });
        }

        /// <summary>Where an IPTV-only tuner starts: the channel of --major, else the first.</summary>
        private static Channel IptvStartChannel()
        {
            Channel c = _startMajor > 0 ? _list.ByNumber(_startMajor) : null;
            return c ?? _list.Step(+1);
        }

        /// <summary>The tuner comes on screen: the IPTV channel it was on plays again; with only IPTV channels and none on, the first one starts.</summary>
        private static void StartIptvOnShow()
        {
            if (_shown != null && _shown.Iptv != null) _iptvPlayer.Tune(_shown);
            else if (_iptvOnly && _list != null && _list.Count > 0) GoTo(IptvStartChannel());
        }

        /// <summary>A channel is chosen: a playlist channel plays in our window, a channel of the TV stops the player (GoTo's job tells the daemon).</summary>
        private static void PlayIptv(Channel c)
        {
            if (_iptvPlayer == null) return;
            if (c.Iptv == null) _iptvPlayer.Stop();
            else if (_active) _iptvPlayer.Tune(c);
        }

        /// <summary>The player's state changed (UI thread). The picture is the video plane under this window: with none yet, an opaque backdrop hides what Samsung's live TV shows.</summary>
        private static void IptvStatus(IptvState state)
        {
            _iptvState = state;
            if (state == IptvState.Playing) { Efl.evas_object_hide(_iptvBackdrop); if (_toast.Visible) _toast.Hide(); }
            else Efl.evas_object_show(_iptvBackdrop);
            if (!_active || (state != IptvState.Buffering && state != IptvState.NoSignal)) return;
            ShowToast(UiText.T(state == IptvState.NoSignal ? "No signal" : "Buffering…"));
            if (state == IptvState.NoSignal) Restart(ref _toastTimer, 3600.0, OnToastTimeout);      // stays while there is no picture: the player tries again on its own
        }

        /// <summary>
        /// The logos of the channels around <paramref name="around"/> (a row of the list on screen) and of the one on screen are fetched on a pool
        /// thread, one pass at a time; what is on screen is drawn again when a picture came. A request made during a pass is run when it ends.
        /// </summary>
        private static void QueueIptvLogos(int around)
        {
            if (_iptvSource == null || !LogosOn || _list == null) return;
            _logoAround = around;
            if (Interlocked.Exchange(ref _logoLoading, 1) != 0) return;
            int centre = around;
            var wanted = new List<Channel>();
            if (_shown != null && _shown.Iptv != null) wanted.Add(_shown);
            for (int i = Math.Max(0, centre - 8); i < Math.Min(_list.Count, centre + 9); i++)
                if (_list[i].Iptv != null && !wanted.Contains(_list[i])) wanted.Add(_list[i]);
            ThreadPool.QueueUserWorkItem(_ =>
            {
                bool any = false;
                try { foreach (Channel c in wanted) any |= _iptvSource.CacheLogo(c); }
                catch (Exception ex) { Log("iptv: logos: " + ex.Message); }
                Ui(() =>
                {
                    Interlocked.Exchange(ref _logoLoading, 0);
                    if (any && _active)
                    {
                        if (_banner.Visible && _shown != null) _banner.SetLogo(LogoOf(_shown), LogosOn);
                        if (_listView.Visible) DrawList();
                        if (GuideOpen) DrawGuide();
                    }
                    if (_logoAround != centre) QueueIptvLogos(_logoAround);
                });
            });
        }

        // ---- the worker (everything that talks to tvs-daemon) ----

        // The worker loads Samsung's TV client only once the window is up. On an S95B (2022, the client from
        // /usr/share/dotnet.tizen/framework) the log stopped right after "start" while both started together; when the worker waited for
        // elm_init only (preview12), the log stopped right after "elm_init done", where the window and the client load ran together
        // again, and not even the worker's 10 s "no answer" line came. So the client load waits for the whole window. One after the other
        // costs the first read a few hundred milliseconds at a start that happens at boot; if the window never comes up the worker goes on
        // after 5 s anyway, and the log then says the main thread is the one stuck.
        private static readonly ManualResetEventSlim UiReady = new ManualResetEventSlim(false);
        private const int UiReadyWaitMs = 5000, TvsSlowMs = 10000;

        private static void WorkerMain()
        {
            Libc.NameThread("vetro-tvs");
            try
            {
                if (!UiReady.Wait(UiReadyWaitMs)) Log("tvs: the window system is not up after " + UiReadyWaitMs / 1000 + " s, reading the TV anyway");
                TvsClient.InstallResolver();
                string status;
                // A client that never answers (another firmware's) leaves no trace otherwise: say so in the log once.
                int answered = 0;
                using (new Timer(_ => { if (Volatile.Read(ref answered) == 0) Log("tvs: no answer from the TV service after " + TvsSlowMs / 1000 + " s"); }, null, TvsSlowMs, Timeout.Infinite))
                {
                    Channel first = null;
                    status = "iptv only: the TV's channel is not read";
                    if (!_iptvOnly) first = Tvs.ReadCurrent(out status);
                    Volatile.Write(ref answered, 1);
                    _firstRead = first;
                }
                Channel cur = _firstRead;
                Log("tvs: " + status + (cur != null ? " -> " + cur.Major + " " + cur.Name : ""));
                if (TvsClient.LoadedFrom != null) Log("tvs: client " + TvsClient.LoadedFrom);
                if (cur != null) Ui(() => { _shown = cur; PublishChannel(cur); if (_active && !QuietStart()) ShowBanner(cur); RequestProgram(); });
                Interlocked.Exchange(ref _listReading, 1);
                LoadChannels(true);
                foreach (Action a in Work.GetConsumingEnumerable()) a();
            }
            catch (Exception ex) { Log("tvs worker: " + ex); Ui(() => Efl.elm_exit()); }
        }

        /// <summary>Runs this on the UI thread, soon: queue it and poke the pipe the main loop watches.</summary>
        private static void Ui(Action a)
        {
            UiQueue.Enqueue(a);
            while ((long)Libc.write(Wake[1], WakeByte, (UIntPtr)1) < 0 && Marshal.GetLastWin32Error() == Libc.EINTR) { }
        }
        private static readonly byte[] WakeByte = { 1 };              // only read by write(): shared by every thread
        private static readonly byte[] WakeDrain = new byte[64];       // UI thread only

        private static readonly Efl.FdCb OnWake = (d, h) =>
        {
            while (true)
            {
                long got = (long)Libc.read(Wake[0], WakeDrain, (UIntPtr)WakeDrain.Length);
                if (got > 0) continue;
                if (got < 0 && Marshal.GetLastWin32Error() == Libc.EINTR) continue;
                break;
            }   // always: the handler is level-triggered
            // While a transition runs, the worker's results (a programme, a schedule, the info panel's texts) wait for its end: a redraw would
            // move the objects that are flying. At most a third of a second.
            if (Anim.Busy) { if (!_uiWaiting) { _uiWaiting = true; Anim.WhenIdle(DrainUi); } }
            else DrainUi();
            return 1;
        };
        private static bool _uiWaiting;

        private static void DrainUi()
        {
            _uiWaiting = false;
            Action a;
            while (UiQueue.TryDequeue(out a)) { try { a(); } catch (Exception ex) { Log("ui: " + ex); } }
        }

        // ---- tuning ----

        /// <summary>
        /// Asks for a channel. The banner and the list position change at once (so repeated CH+ presses chain), the daemon is told
        /// on the worker thread, and a burst of requests collapses into the last one.
        /// </summary>
        private static int _goGen;                    // bumped on every request of ours: a resync that was read before it is out of date
        private static void GoTo(Channel c)
        {
            if (c == null) return;
            Interlocked.Increment(ref _goGen);
            _resyncLeft = 0;                                            // a resync due in the next seconds would read the daemon mid-tune and could put the old channel back
            if (_resyncTimer != IntPtr.Zero) { Efl.ecore_timer_del(_resyncTimer); _resyncTimer = IntPtr.Zero; }
            if (_list != null) _list.Select(c);
            SetShown(c);
            PlayIptv(c);
            Interlocked.Increment(ref _prefetchGen);                    // a pass reading other channels gives way to the tune
            if (_active) { ShowBanner(c, false); ShowKnown(c); }        // the programme is asked for below, once the tune has gone out
            Interlocked.Exchange(ref _wantId, (long)c.Id);
            Work.Add(() =>
            {
                ulong id = (ulong)Interlocked.Exchange(ref _wantId, 0);
                if (id == 0) return;                                  // a later request already took it
                // The schedule does not depend on the tune (the daemon answers for any channel in ~40 ms): when the banner has nothing yet, it is read first.
                Channel shown = _shown;
                long t0 = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
                if (shown != null && shown.Id == id && Store.Current(id, t0) == null && ReadIntoStore(id, t0))
                {
                    GuideEvent e = Store.Current(id, t0);
                    if (e != null) Ui(() => ApplyProgram(shown, true, e.Start, e.Duration, e.Title, 0));
                }
                if (IsIptv(id)) return;                               // the player has it (PlayIptv); the daemon has nothing to tune
                var sw = System.Diagnostics.Stopwatch.StartNew();
                int r = -1;
                try { r = Tvs.Tune(id); } catch (Exception ex) { Log("tune: " + ex.Message); }
                Log("tune " + id + " r=" + r + " ms=" + sw.ElapsedMilliseconds + (Tvs.TuneNote != null ? " (" + Tvs.TuneNote + ")" : ""));
            });
            _programAttempt = 0;
            RequestProgram();                                           // after the tune: if the read before it found nothing yet, this one keeps asking (a few times) until the daemon has the tables
            QueueSubtitleRead(c);                                       // after the tune and the programme: the TV may change the subtitle settings on a new channel
            StartPrefetch();                                            // after that: the channels around, so the next zap already has them
        }

        /// <summary>The channel chosen in the list, the pad or by a command: when it is the one already on, its banner comes up and nothing is tuned (a tune of the channel on air only interrupts it).</summary>
        private static void GoToOrShow(Channel c)
        {
            if (c == null) return;
            if (_shown != null && _shown.Id == c.Id)
            {
                if (_list != null) _list.Select(c);
                if (c.Iptv != null && _active && _iptvState == IptvState.NoSignal) _iptvPlayer.Tune(c);   // chosen again with no signal: another try from the main stream
                if (_active) ShowBanner(c);
                return;
            }
            GoTo(c);
        }

        /// <summary>
        /// Reads the programme on air for the channel on screen (worker) and puts it on the banner (UI). The daemon has it only once the
        /// channel's tables have arrived (after a zap, 2-6 s on a new multiplex), so a lookup that finds nothing, or no title yet, is
        /// repeated a few times; if there is still nothing the banner says so.
        /// </summary>
        private static void RequestProgram()
        {
            Channel c = _shown;
            if (c == null) return;
            int attempt = _programAttempt;
            Work.Add(() => ProgramLookup(c, attempt));
        }

        /// <summary>Worker: what is on air on this channel, from its schedule; when the schedule has nothing for now, from the present-programme call.</summary>
        private static void ProgramLookup(Channel c, int attempt)
        {
            Channel on = _shown;
            if (on == null || on.Id != c.Id) return;                   // the owner zapped on while this waited in the queue (CH+ held: one lookup per step): nobody needs it
            long start = 0, duration = 0, now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            bool ok = false;
            string title = "";
            // The tune job and the prefetch have usually just read this channel: 72 h of schedule are read again only when the
            // store has nothing for now, or what it has is old.
            if (Store.Current(c.Id, now) != null && !Store.NeedsRead(c.Id, now, now + GuideGrid.HorizonSeconds) || ReadIntoStore(c.Id, now))
            {
                GuideEvent e = Store.Current(c.Id, now);
                if (e != null) { ok = true; start = e.Start; duration = e.Duration; title = e.Title; }
            }
            if (!ok)
            {
                try { ok = ReadPresent(c.Id, out start, out duration); } catch (Exception ex) { Log("present: " + ex.Message); start = duration = 0; }
                if (ok) try { title = GuideText.Title(Tvs.ReadPresentTexts(c.Id)); } catch (Exception ex) { Log("present text: " + ex.Message); }
            }
            Ui(() => ApplyProgram(c, ok, start, duration, title, attempt));
        }

        // The daemon's guide in true UTC (EpgClock): every read of a programme or a schedule goes through these two.
        private static bool _epgLocal;
        private static bool ReadPresent(ulong id, out long start, out long duration)
        {
            if (IsIptv(id)) { start = duration = 0; return false; }     // the playlist's guide is a schedule only (ReadSchedule)
            bool ok = Tvs.ReadPresent(id, out start, out duration);
            start = EpgClock.FromDaemon(start, _epgLocal, _utcOffset);
            return ok;
        }
        private static bool ReadSchedule(ulong id, long start, long seconds, bool keepDescription, out List<GuideEvent> events)
        {
            IptvEntry iptv = IptvOf(id);
            if (iptv != null) { events = _iptvSource.Schedule(iptv.GuideId, start, seconds, keepDescription); return true; }   // true UTC already (IptvGuide)
            TimeSpan offset = _utcOffset;
            bool ok = Tvs.ReadSchedule(id, EpgClock.ToDaemon(start, _epgLocal, offset), seconds, keepDescription, out events);
            EpgClock.FromDaemon(events, _epgLocal, offset);
            return ok;
        }

        /// <summary>
        /// Worker: reads a channel's schedule for the whole horizon into the store. False when the call failed: a channel nothing was known about
        /// is then recorded as empty (<see cref="GuideStore.PutFailed"/>), so the guide stops saying "Loading…"; it is asked again after 20 s.
        /// </summary>
        private static bool ReadIntoStore(ulong id, long now)
        {
            bool ok = false;
            string why = null;
            try
            {
                List<GuideEvent> events;
                ok = ReadSchedule(id, now, GuideGrid.HorizonSeconds, false, out events);
                if (ok) Store.Put(id, events, now, now + GuideGrid.HorizonSeconds);
                if (ok && events.Count == 0 && !IsIptv(id)) Counted(ref _scheduleEmpty, "schedule: empty reply");   // most of a playlist has no guide: not worth a line
            }
            catch (Exception ex) { Exception e = ex.InnerException ?? ex; why = "schedule: " + e.GetType().Name + ": " + e.Message; }
            if (!ok)
            {
                Store.PutFailed(id, now, now + GuideGrid.HorizonSeconds);
                Counted(ref _scheduleFailed, why ?? "schedule: the TV service gave no schedule");
            }
            return ok;
        }

        // The guide reads up to 24 channels at a time: a read that fails, or a channel with no programmes, is logged the first time and then
        // every 100th, with the count, so the log says what happens without filling up (and a diagnostic report keeps the line).
        private static int _scheduleEmpty, _scheduleFailed;
        private static void Counted(ref int counter, string line)
        {
            int n = Interlocked.Increment(ref counter);
            if (n == 1 || n % 100 == 0) Log(line + " (" + n + " so far)");
        }

        private const int ProgramAttempts = 6;

        private static void ApplyProgram(Channel c, bool ok, long start, long duration, string title, int attempt)
        {
            if (_shown == null || _shown.Id != c.Id) return;           // the owner zapped on meanwhile
            long now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            double? f = ok ? ProgramClock.Fraction(start, duration, now) : null;
            bool complete = f != null && title.Length > 0;
            Log("programme try " + attempt + ": " + (f != null ? ProgramClock.Range(start, duration, _utcOffset) + " \"" + title + "\" " + (int)(f.Value * 100) + "%" : "none"));
            if (f != null && title.Length > 0) PublishProgramme(c, title, start, duration);
            else if (attempt + 1 >= ProgramAttempts) PublishProgramme(c, null, 0, 0);   // nothing was found: the file says so, not an old programme
            if (!complete && attempt + 1 < ProgramAttempts)
            {
                _programAttempt = attempt + 1;
                Restart(ref _programTimer, 1.2, OnProgramTimer);
                if (_active && _banner.Visible) Restart(ref _bannerTimer, BannerSeconds, OnBannerTimeout);   // stay up while the programme is still being looked for
                if (f == null) return;                                  // nothing to show yet; with times but no title we show what we have
            }
            if (!_active || !_banner.Visible) return;
            if (f == null) { _banner.SetNoProgram(c.Virtual); return; }
            _banner.SetProgram(title, ProgramClock.Clock(start, _utcOffset), ProgramClock.Clock(start + duration, _utcOffset), ProgramClock.Remaining(start, duration, now), f.Value);
            Restart(ref _bannerTimer, BannerSeconds, OnBannerTimeout);  // the owner gets the full time to read it, from when it appeared
        }

        /// <summary>Puts the programme on the banner at once when it is already known (read earlier, or prefetched). False when it is not.</summary>
        private static bool ShowKnown(Channel c)
        {
            long now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            GuideEvent a = Store.Current(c.Id, now);
            if (a == null || !_banner.Visible) return false;
            double? f = ProgramClock.Fraction(a.Start, a.Duration, now);
            if (f == null) return false;
            _banner.SetProgram(a.Title, ProgramClock.Clock(a.Start, _utcOffset), ProgramClock.Clock(a.Start + a.Duration, _utcOffset), ProgramClock.Remaining(a.Start, a.Duration, now), f.Value);
            return true;
        }

        // ---- prefetch: what is on the channels around ----

        private const int PrefetchChannels = 24;

        /// <summary>
        /// The schedules of the channels next to the one on screen are read in the background, so the next CH+/- (or the guide) already has
        /// them: the five above and the five below first (+1, -1, +2, -2, ...; where a zap goes next), then outward up to
        /// <see cref="PrefetchChannels"/>. It starts when the channel list is known and whenever the tuner is shown, not only after a zap, so the first
        /// CH+ already finds its neighbours; the channel on screen is read first. The daemon answers for any channel in 30-50 ms. Runs on the worker in
        /// short slices, behind the tune, and gives way as soon as the owner zaps (the next pass starts from the new channel; what was read stays).
        /// </summary>
        private static void StartPrefetch()
        {
            if (_list == null || _shown == null) return;
            var ids = new List<ulong>();
            ids.Add(_shown.Id);
            foreach (int i in GuideStore.Nearest(_list.Count, _list.CurrentIndex, PrefetchChannels - 1)) ids.Add(_list[i].Id);
            int gen = Interlocked.Increment(ref _prefetchGen);          // one pass at a time: an older one stops at its next slice
            Work.Add(() => PrefetchSlice(gen, ids, 0));
        }

        private static void PrefetchSlice(int gen, List<ulong> ids, int pos)
        {
            var sw = System.Diagnostics.Stopwatch.StartNew();
            while (pos < ids.Count && sw.ElapsedMilliseconds < 100)
            {
                if (gen != Volatile.Read(ref _prefetchGen)) return;
                ulong id = ids[pos++];
                long now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
                if (Store.NeedsRead(id, now, now + GuideGrid.HorizonSeconds)) ReadIntoStore(id, now);
            }
            if (pos < ids.Count) Work.Add(() => PrefetchSlice(gen, ids, pos));
        }

        // ---- the guide ----

        private const double GuideSeconds = 60.0, DetailDelay = 0.25;

        private static bool GuideOpen { get { return _guideView != null && _guideView.Visible; } }

        private static void OpenGuide()
        {
            if (_audioToast.Visible || !_features.On("guide")) return;
            if (_list == null || _list.Count == 0) { ShowToast(UiText.T("Channels not loaded yet")); return; }
            if (_guideView == null) MakeGuideView();                        // not made yet while idle (a key came first, or "guide" was off then)
            if (_grid == null) _grid = new GuideGrid(ListOnScreen, Store);
            Choreo.Shot from = _banner.Visible ? Choreo.Capture(_banner) : null;   // Banner -> guide: the number and the name fly to their row
            CloseList(); ClosePad(); CloseInfo(); _banner.Hide();   // the control pipe can open the guide over another panel
            _grid.Open(Math.Max(0, ListOnScreen.CurrentIndex), DateTimeOffset.UtcNow.ToUnixTimeSeconds());
            GuideChanged(true);
            if (from != null) Choreo.Morph(from, _guideView, Choreo.BannerGuide, Motion.GuideOutSeconds, Motion.Linear);
        }

        /// <summary>
        /// The guide's objects (about 440). Made once: while the tuner is idle (<see cref="IdleWork"/>, a few seconds after the channel list has arrived),
        /// so that opening the guide only fills and shows them; or by the first opening, if it comes before that. Either way they then stay.
        /// </summary>
        private static void MakeGuideView()
        {
            if (_guideBuildTimer != IntPtr.Zero) { Efl.ecore_timer_del(_guideBuildTimer); _guideBuildTimer = IntPtr.Zero; }
            _guideView = new GuideView(new Surface(Efl.evas_object_evas_get(_win), _assets, ScreenW, ScreenH), _veil);
            _guideMeasure = _guideView.Measure;
        }

        private static IntPtr _guideBuildTimer;
        private static long _drawnStart = long.MinValue;                // the grid's window at the last draw (see DrawGuideNow)
        private static int _drawnFirst = -1;
        private static bool _guideDrawn;                               // --perf: the first opening still fills every object for the first time
        private static long _inputAt = Environment.TickCount64;       // the last key or command
        private static readonly Efl.TaskCb OnGuideBuild = d => { _guideBuildTimer = IntPtr.Zero; try { MakeGuideWhenIdle(); } catch (Exception ex) { Log("guide build: " + ex.Message); } return 0; };

        private static void MakeGuideWhenIdle()
        {
            bool onScreen = _banner.Visible || _listView.Visible || _padView.Visible || InfoOpen || ToastVisible;
            switch (IdleWork.Ask(_features.On("guide"), _guideView != null, _list != null && _list.Count > 0, onScreen, Anim.Busy, (Environment.TickCount64 - _inputAt) / 1000.0))
            {
                case IdleWork.Answer.Later: Restart(ref _guideBuildTimer, IdleWork.RetryDelay, OnGuideBuild); return;
                case IdleWork.Answer.Never: return;
            }
            var sw = System.Diagnostics.Stopwatch.StartNew();
            MakeGuideView();
            Log("guide: objects made while idle in " + sw.ElapsedMilliseconds + " ms");
        }

        private static void CloseGuide()
        {
            if (GuideOpen) StopHold();
            if (_guideView == null) return;
            if (_guideTimer != IntPtr.Zero) { Efl.ecore_timer_del(_guideTimer); _guideTimer = IntPtr.Zero; }
            if (_detailTimer != IntPtr.Zero) { Efl.ecore_timer_del(_detailTimer); _detailTimer = IntPtr.Zero; }
            Interlocked.Increment(ref _guideGen);                       // a reading pass in progress stops
            _guideView.Hide();
        }

        /// <summary>After any move: redraw, read what is newly on screen, and (a moment later) the long text of the focused programme.</summary>
        private static void GuideChanged(bool rowsMayHaveChanged)
        {
            DrawGuide();
            if (_grid != null) QueueIptvLogos(_grid.FocusRow);
            if (rowsMayHaveChanged) LoadGuideRows();
            Restart(ref _detailTimer, DetailDelay, OnDetailTimer);
            Restart(ref _guideTimer, GuideSeconds, OnGuideTimeout);
        }

        private static string DetailKey(Channel c, GuideEvent e) { return c.Id + ":" + e.EventId + ":" + e.Start; }

        private static void DrawGuide()
        {
            long perfAt = Perf.On ? Perf.Now() : 0, sets = Texts.NativeSets, measured = Texts.FitsMeasured, kept = Texts.FitsKept;
            DrawGuideNow();
            _guideDrawn = true;
            if (Perf.On)
                Perf.Write(string.Format(System.Globalization.CultureInfo.InvariantCulture, "perf guide draw: {0:0.0} ms, texts set {1}, cuts measured {2}, cuts kept {3}",
                    (Perf.Now() - perfAt) * 1000.0 / System.Diagnostics.Stopwatch.Frequency, Texts.NativeSets - sets, Texts.FitsMeasured - measured, Texts.FitsKept - kept));
        }

        private static void DrawGuideNow()
        {
            GuideEvent fe = _grid.FocusEvent;
            string desc = "";
            if (fe != null) Details.TryGetValue(DetailKey(_grid.FocusChannel, fe), out desc);
            // The focus glides to its new cell only when the grid did not page or scroll in time (the cells under it stand still).
            bool still = _grid.WindowStart == _drawnStart && _grid.FirstRow == _drawnFirst;
            _drawnStart = _grid.WindowStart; _drawnFirst = _grid.FirstRow;
            _guideView.Draw(GuideScene.Build(_grid, DateTimeOffset.UtcNow.ToUnixTimeSeconds(), _utcOffset, desc ?? "", LogosOn ? LogoOfFn : null, _guideMeasure, _guideScene), still);
        }
        // Made once: a method group passed as a delegate is a new object on every call.
        private static readonly Func<Channel, string> LogoOfFn = LogoOf;
        private static Func<string, int, int, int> _guideMeasure;          // the view's Measure, set when the view is made
        private static readonly List<Prim> _guideScene = new List<Prim>(); // the scene drawn last, filled again on every draw

        /// <summary>Starts a worker pass over the channels on screen and the pages around: each one not read yet (or stale) is read and the guide redrawn.</summary>
        private static void LoadGuideRows()
        {
            int gen = Interlocked.Increment(ref _guideGen);
            var ids = new List<ulong>();
            foreach (int i in _grid.RowsToRead()) ids.Add(_grid.At(i).Id);
            Work.Add(() => GuideSlice(gen, ids, 0));
        }

        private static void GuideSlice(int gen, List<ulong> ids, int pos)
        {
            var sw = System.Diagnostics.Stopwatch.StartNew();
            while (pos < ids.Count && sw.ElapsedMilliseconds < 100)
            {
                if (gen != Volatile.Read(ref _guideGen)) return;
                ulong id = ids[pos++];
                long now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
                if (!Store.NeedsRead(id, now, now + GuideGrid.HorizonSeconds)) continue;
                bool known = Store.Get(id) != null;
                if (ReadIntoStore(id, now) || !known) Ui(() => { if (gen == Volatile.Read(ref _guideGen) && GuideOpen && GuideShows(id)) DrawGuide(); });   // also after a first failed read: the row stops saying "Loading…"
            }
            if (pos < ids.Count) Work.Add(() => GuideSlice(gen, ids, pos));
        }

        /// <summary>True when this channel is one of the rows on screen: the pass also reads the pages around, and those change nothing that is drawn.</summary>
        private static bool GuideShows(ulong id)
        {
            if (_grid == null) return false;
            for (int r = 0; r < GuideLayout.Rows; r++) { Channel c = _grid.RowChannel(r); if (c != null && c.Id == id) return true; }
            return false;
        }

        /// <summary>The long text is not kept in the store (the schedules are parsed without it, to save memory): read the focused programme's window again with the texts on. Same call as the bulk read, only a shorter window.</summary>
        private static void LoadDetail()
        {
            if (!GuideOpen) return;
            GuideEvent e = _grid.FocusEvent; Channel c = _grid.FocusChannel;
            if (e == null || c == null) return;
            string key = DetailKey(c, e);
            if (Details.ContainsKey(key)) return;
            Work.Add(() =>
            {
                string text = "";
                try
                {
                    List<GuideEvent> ev;
                    if (ReadSchedule(c.Id, e.Start, 6 * 3600, true, out ev))
                        foreach (GuideEvent x in ev) if (x.EventId == e.EventId && x.Start == e.Start) { text = x.Description; break; }
                }
                catch (Exception ex) { Log("detail: " + ex.Message); }
                Ui(() =>
                {
                    if (Details.Count > 200) Details.Clear();
                    Details[key] = text;
                    if (GuideOpen) DrawGuide();
                });
            });
        }

        private static int _streakCode, _streak, _repeatLog;
        private static Features _features = new Features(null);   // the test switches (--features FILE); all on without one

        // ---- a key held down ----
        // This remote sends ONE press when an arrow is held and nothing more (no auto-repeat events; owner test 2026-11-07, "key 103" once per hold), then a release.
        // So the repeat is made here: 0.4 s after an Up/Down press with no release yet, a timer steps every 0.1 s (faster the longer it lasts) until the release.
        // It only starts on a device that has been seen sending releases, and never runs for more than 12 s, so a lost release cannot leave it running.
        private const double HoldFirst = 0.40, HoldEvery = 0.12, HoldMaxSeconds = 12.0;
        private static int _holdCode;
        private static long _holdStarted;
        private static IntPtr _holdTimer;
        private static bool _releasesSeen;
        private static readonly Efl.TaskCb OnHoldFirst = d => { _holdTimer = IntPtr.Zero; StartHoldRepeat(); return 0; };
        private static readonly Efl.TaskCb OnHoldTick = d =>
        {
            if (_holdCode == 0 || Environment.TickCount64 - _holdStarted > HoldMaxSeconds * 1000 || !_active || LauncherOpen() || !KeysAreOurs()) { _holdTimer = IntPtr.Zero; _holdCode = 0; return 0; }
            HoldStep();
            return 1;
        };

        private static int _noHold;     // the CH key that woke the tuner: Samsung's app zaps on it, the tuner must not repeat it

        private static void BeginHold(int code)
        {
            StopHold();
            if (code == _noHold) { _noHold = 0; return; }
            _noHold = 0;
            if (_audioToast.Visible || !_features.On("hold")) return;
            bool channel = IsChannelKey(code);
            if (!_active || (code != KeyUp && code != KeyDown && !channel && !(GuideOpen && (code == KeyLeft || code == KeyRight)))) return;
            if (channel) { if (!GuideOpen && (_listView.Visible || _padView.Visible || InfoOpen)) return; }     // CH+/- repeat while watching and in the guide
            else if (!GuideOpen && !_listView.Visible) return;
            _holdCode = code; _holdStarted = Environment.TickCount64;
            if (_releasesSeen) _holdTimer = Efl.ecore_timer_add(HoldFirst, OnHoldFirst, IntPtr.Zero);
        }

        private static void StartHoldRepeat()
        {
            if (!_active || _holdCode == 0) return;
            _holdTimer = Efl.ecore_timer_add(HoldEvery, OnHoldTick, IntPtr.Zero);
            HoldStep();
        }

        private static bool IsChannelKey(int code) { return code == KeyChannelUp || code == KeyChannelUp2 || code == KeyChannelDown || code == KeyChannelDown2; }

        private static void HoldStep()
        {
            Anim.FinishAll();
            string perfWhat = IsChannelKey(_holdCode) ? (GuideOpen ? "hold guide page" : "hold zap") : "hold move";
            HoldStepNow();
            Perf.Label(perfWhat);
        }

        private static void HoldStepNow()
        {
            if (IsChannelKey(_holdCode))
            {
                bool up = _holdCode == KeyChannelUp || _holdCode == KeyChannelUp2;
                if (GuideOpen) { _grid.MovePage(up ? +1 : -1); GuideChanged(true); }
                else if (!_listView.Visible && !_padView.Visible && !InfoOpen && _list != null) GoTo(_list.Step(up ? +1 : -1));
                else StopHold();
            }
            else if (GuideOpen) GuideMove(_holdCode);
            else if (_listView.Visible) OnRepeat(_holdCode, true);
            else StopHold();
        }

        private static void StopHold()
        {
            if (_holdTimer != IntPtr.Zero) { Efl.ecore_timer_del(_holdTimer); _holdTimer = IntPtr.Zero; }
            _holdCode = 0;
        }

        private static void EndHold(int code)
        {
            if (!_releasesSeen) { _releasesSeen = true; Log("release seen " + code); }
            if (code == _holdCode) StopHold();
        }
        private static long _streakAt;

        /// <summary>
        /// How many steps a held arrow takes. This remote does not send auto-repeat events while a key is held: it sends a new press about every
        /// 180 ms, so "held" means the same key again within 450 ms. The longer the streak the bigger the step (1, then 2, then 3: owner found 3 then 7 too fast).
        /// </summary>
        private static int GuideStep(int code)
        {
            long now = Environment.TickCount64;
            if (code == _streakCode && now - _streakAt < 450) _streak++; else _streak = 0;
            _streakCode = code; _streakAt = now;
            return _streak < 5 ? 1 : _streak < 14 ? 2 : 3;
        }

        private static void GuideMove(int code)
        {
            int step = GuideStep(code);
            if (code == KeyUp) _grid.MoveRow(-step);
            else if (code == KeyDown) _grid.MoveRow(+step);
            else for (int i = 0; i < step; i++) _grid.MoveTime(code == KeyLeft ? -1 : +1);
            GuideChanged(code == KeyUp || code == KeyDown);
        }

        private static void OnGuideKey(int code, bool back)
        {
            if (back || IsGuideKey(code)) { CloseGuide(); return; }
            if (code == KeyLeft && _favorites != null && _grid.AtEarliest) { ToggleFavoritesView(); return; }     // nowhere earlier to go: the favourites
            if (code == KeyUp || code == KeyDown || code == KeyLeft || code == KeyRight) { GuideMove(code); return; }
            if (code == KeyChannelUp || code == KeyChannelUp2) { _grid.MovePage(+1); GuideChanged(true); return; }
            if (code == KeyChannelDown || code == KeyChannelDown2) { _grid.MovePage(-1); GuideChanged(true); return; }
            if (code == KeyEnter) OkPress(_lastKeyFrom, GuideOk, FavoriteOfGuide);
        }

        private static void GuideOk()
        {
            if (!GuideOpen) return;
            Channel c = _grid.FocusChannel;
            Choreo.Shot from = Choreo.Capture(_guideView);                // guide -> Banner: the row's number and name fly back into the Banner
            CloseGuide();
            if (c != null && (_shown == null || _shown.Id != c.Id)) GoTo(c); else if (c != null) ShowBanner(c);
            if (_banner.Visible) Choreo.Morph(from, _banner, Choreo.GuideBanner, Motion.GuideOutSeconds, Motion.Linear);
        }

        private static void FavoriteOfList()
        {
            ChannelList shown = ListOnScreen;
            if (_listView.Visible && shown != null && _sel >= 0 && _sel < shown.Count) ToggleFavorite(shown[_sel]);
        }

        private static void FavoriteOfGuide() { if (GuideOpen) ToggleFavorite(_grid.FocusChannel); }

        private static void ListOk()
        {
            ChannelList shown = ListOnScreen;
            if (!_listView.Visible || shown == null || _sel < 0 || _sel >= shown.Count) return;
            Channel c = shown[_sel];
            CloseList();
            GoToOrShow(c);
        }

        // ---- favourites (IPTV only): hold OK on a row of the list or the guide; Left at its start shows only them ----
        // OK held for FavoriteHoldSeconds marks or unmarks the channel; OK let go sooner is OK as before. The press is therefore acted on at the release,
        // which needs a remote that sends releases (seen by EndHold): without one, and for a key from the control pipe, OK acts at once and cannot mark.
        private const double FavoriteHoldSeconds = 0.8;
        private static IntPtr _okTimer;
        private static Action _okNormal, _okHold;
        private static bool _okFired;
        private static long _okFiredAt;
        private static readonly Efl.TaskCb OnOkHold = d => { _okTimer = IntPtr.Zero; _okFired = true; _okFiredAt = Environment.TickCount64; Action hold = _okHold; _okNormal = _okHold = null; if (hold != null) hold(); return 0; };

        private static void OkPress(string from, Action normal, Action hold)
        {
            if (_okTimer != IntPtr.Zero) return;
            if (_okFired && Environment.TickCount64 - _okFiredAt < 3000) return;     // the key is still down after it marked: not another press
            _okFired = false;
            if (from == null || from == "pipe" || !_releasesSeen || _favorites == null) { normal(); return; }
            _okNormal = normal; _okHold = hold;
            _okTimer = Efl.ecore_timer_add(FavoriteHoldSeconds, OnOkHold, IntPtr.Zero);
        }

        private static void OkReleased()
        {
            _okFired = false;
            if (_okTimer == IntPtr.Zero) return;
            Efl.ecore_timer_del(_okTimer); _okTimer = IntPtr.Zero;
            Action normal = _okNormal;
            _okNormal = _okHold = null;
            if (normal != null) normal();
        }

        private static void ToggleFavorite(Channel c)
        {
            if (c == null || _favorites == null) return;
            bool had = _favorites.Has(c), now = _favorites.Toggle(c);
            if (!had && !now) { ShowToast(UiText.T("Favourites are full")); return; }
            _favorites.Mark(AllChannels());                                  // the same channel may be another object elsewhere (the one on screen)
            Log("favourites: " + (now ? "added " : "removed ") + c.Major + " (" + _favorites.Count + " in all)");
            _favList = null;
            ShowToast(UiText.T(now ? "Added to favourites" : "Removed from favourites"));
            if (_favOnly && ListOnScreen.Count == 0) { _favOnly = false; _grid = null; }          // the last one went: back to every channel
            if (_listView.Visible) { _sel = Math.Max(0, Math.Min(_sel, ListOnScreen.Count - 1)); DrawList(); }
            if (GuideOpen) { if (_favOnly) ReopenGuide(); else DrawGuide(); }
            if (_banner.Visible && _shown != null && _shown.Id == c.Id) ShowBanner(c);
        }

        private static List<Channel> AllChannels()
        {
            var all = new List<Channel>();
            if (_list != null) for (int i = 0; i < _list.Count; i++) all.Add(_list[i]);
            if (_shown != null) all.Add(_shown);
            return all;
        }

        private static void ToggleFavoritesView()
        {
            if (!_favOnly && (_favorites == null || _favorites.Of(_list, 0).Count == 0)) { ShowToast(UiText.T("No favourites yet: hold OK on a channel")); return; }
            _favOnly = !_favOnly;
            _favList = null;
            Log("favourites: view " + (_favOnly ? "favourites" : "all channels"));
            ShowToast(UiText.T(_favOnly ? "Favourites" : "All channels"));
            if (_listView.Visible)
            {
                if (_shown != null) ListOnScreen.SetCurrent(_shown.Id);
                _sel = Math.Max(0, ListOnScreen.CurrentIndex);
                DrawList();
            }
            if (GuideOpen) ReopenGuide();
        }

        /// <summary>The guide again, from the list on screen (the favourites came or went), on the channel that is on.</summary>
        private static void ReopenGuide()
        {
            _grid = new GuideGrid(ListOnScreen, Store);
            if (_shown != null) ListOnScreen.SetCurrent(_shown.Id);
            _grid.Open(Math.Max(0, ListOnScreen.CurrentIndex), DateTimeOffset.UtcNow.ToUnixTimeSeconds());
            GuideChanged(true);
        }

        // ---- the info panel (Info key) ----

        private static bool InfoOpen { get { return _infoView != null && _infoView.Visible; } }

        /// <summary>Opens the panel with what is known now (channel, programme from the store, clock), then reads the rest on the worker: description, audio track, tuner.</summary>
        private static void OpenInfo()
        {
            if (_audioToast.Visible || !_features.On("info")) return;
            Channel c = _shown;
            if (c == null) { ShowToast(UiText.T("Channel not known yet")); return; }
            Choreo.Shot from = _banner.Visible ? Choreo.Capture(_banner) : null;   // Banner -> Info: the shared parts fly, the veil grows
            CloseList(); ClosePad(); CloseGuide(); _banner.Hide(); HideToasts();
            long now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            _info = new InfoData { Number = c.Major.ToString(), Name = c.Name, Clock = ProgramClock.Clock(now, _utcOffset), Date = InfoText.Date(now, _utcOffset), Logo = LogoOf(c), LogoRoom = LogosOn };
            ApplyInfoProgram(c, Store.Current(c.Id, now), now, false);   // not read yet is not "none": the title row stays empty until InfoLookup answers
            ApplyInfoNext(Store.Next(c.Id, now));                         // from the schedule already read; otherwise InfoLookup's read brings it
            _infoView.Draw(_info);
            if (from != null) Choreo.Morph(from, _infoView, Choreo.BannerInfo, Motion.FadeSeconds, Motion.In);
            Restart(ref _infoTimer, InfoSeconds, OnInfoTimeout);
            int gen = Interlocked.Increment(ref _infoGen);
            Work.Add(() => InfoLookup(c, gen));
        }

        private static void CloseInfo()
        {
            if (_infoView == null) return;
            if (_infoTimer != IntPtr.Zero) { Efl.ecore_timer_del(_infoTimer); _infoTimer = IntPtr.Zero; }
            Interlocked.Increment(ref _infoGen);
            _infoView.Hide();
        }

        /// <param name="asked">The daemon has answered: without a programme the title row says "No programme information". Before that it stays empty.</param>
        private static void ApplyInfoProgram(Channel c, GuideEvent e, long now, bool asked)
        {
            double? f = e == null ? null : ProgramClock.Fraction(e.Start, e.Duration, now);
            _info.TvPlus = c != null && c.Virtual;
            if (e == null || f == null) { _info.NoProgram = asked; _info.Fraction = null; _info.Title = ""; _info.Start = ""; _info.End = ""; _info.Left = ""; return; }
            _info.NoProgram = false; _info.Title = e.Title; _info.Fraction = f;
            _info.Start = ProgramClock.Clock(e.Start, _utcOffset);
            _info.End = ProgramClock.Clock(e.Start + e.Duration, _utcOffset);
            _info.Left = ProgramClock.Remaining(e.Start, e.Duration, now);
        }

        /// <summary>The Next line: the programme after the one on air (<see cref="GuideStore.Next"/>), or an empty line.</summary>
        private static void ApplyInfoNext(GuideEvent next)
        {
            InfoText.Next(next, _utcOffset, out _info.NextStart, out _info.NextTitle);
        }

        /// <summary>Worker: the programme (when it was not in the store), its text, the audio track and the tuner, each read on its own so one failing leaves the others.</summary>
        private static void InfoLookup(Channel c, int gen)
        {
            long now = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            GuideEvent e = Store.Current(c.Id, now);
            if (e == null && ReadIntoStore(c.Id, now)) e = Store.Current(c.Id, now);
            GuideEvent next = Store.Next(c.Id, now);                    // the same schedule holds it: no other read
            string desc = "", audio = "", source = "";
            if (c.Iptv != null)
            {
                if (e != null) foreach (GuideEvent x in _iptvSource.Schedule(c.Iptv.GuideId, e.Start, 1, true)) if (x.Start == e.Start) { desc = x.Description; break; }
                source = c.Iptv.Group.Length > 0 ? c.Iptv.Group : "IPTV";
            }
            else
            {
                try { desc = GuideText.Description(Tvs.ReadPresentTexts(c.Id)); } catch (Exception ex) { Log("info text: " + ex.Message); }
                try { int idx; string code = Tvs.ReadAudio(out idx); audio = InfoText.Audio(code, idx); } catch (Exception ex) { Log("info audio: " + ex.Message); }
                try { source = Tvs.ReadSource(); } catch (Exception ex) { Log("info source: " + ex.Message); }
            }
            Log("info: " + (e != null ? "\"" + e.Title + "\"" : "no programme") + (next != null ? ", next " + ProgramClock.Clock(next.Start, _utcOffset) + " \"" + next.Title + "\"" : "") + ", text " + desc.Length + " chars, audio " + audio + ", source " + source);
            Ui(() =>
            {
                if (gen != Volatile.Read(ref _infoGen) || !InfoOpen || _shown == null || _shown.Id != c.Id) return;
                ApplyInfoProgram(c, e, now, true);
                ApplyInfoNext(next);
                _info.Description = desc; _info.Audio = audio; _info.Source = source;
                _infoView.Draw(_info);
            });
        }

        // ---- keys ----

        /// <param name="from">Where the key came from (the input node, or the control pipe), for the log: a key that comes on a part of the
        /// remote the remote bridge does not hold (its infrared side) shows up here with that node.</param>
        private static void OnKey(int code, string from = null)
        {
            if (!Perf.On) { HandleKey(code, from); return; }
            long at = Perf.Now();
            int before = PerfScreen();
            string guideFirst = _guideView == null ? " (objects made now)" : !_guideDrawn ? " (first)" : "";
            HandleKey(code, from);
            Perf.Handled("key " + PerfWhat(code, before, PerfScreen(), guideFirst), at);
        }

        /// <summary>--perf: what is on screen, as bits (banner, list, pad, info, guide).</summary>
        private static int PerfScreen() { return (_banner.Visible ? 1 : 0) | (_listView.Visible ? 2 : 0) | (_padView.Visible ? 4 : 0) | (InfoOpen ? 8 : 0) | (GuideOpen ? 16 : 0); }

        /// <summary>--perf: what a key did, for its log line.</summary>
        /// <param name="guideFirst">" (objects made now)" when the guide had not been made yet, " (first)" when made but never drawn, else "".</param>
        private static string PerfWhat(int code, int before, int after, string guideFirst)
        {
            if ((after & 16) != 0) return (before & 16) == 0 ? "guide open" + guideFirst : "guide move";
            if ((before & 16) != 0) return (after & 1) != 0 ? "guide to banner" : "guide close";
            if ((after & 2) != 0) return (before & 2) == 0 ? "list open" : "list move";
            if ((before & 2) != 0) return (after & 1) != 0 ? "list to banner" : "list close";
            if ((after & 8) != 0) return (before & 8) == 0 ? "info open" : "info";
            if ((before & 8) != 0) return "info close";
            if ((after & 4) != 0) return (before & 4) == 0 ? "pad open" : "pad move";
            if ((before & 4) != 0) return "pad close";
            if (IsChannelKey(code)) return "zap";
            if ((before & 1) != 0 && (after & 1) == 0) return "banner hide";
            return "code " + code;
        }

        private static long _perfProcessMs;
        private static string _perfStart;
        private static long _perfLoopMark;
        private static IntPtr _perfLoopTimer;
        private static readonly Efl.TaskCb OnPerfLoop = d =>
        {
            _perfLoopTimer = IntPtr.Zero;
            Perf.Write(string.Format(System.Globalization.CultureInfo.InvariantCulture, _perfStart, _clock.ElapsedMilliseconds - _perfLoopMark));
            return 0;
        };

        private static string _lastKeyFrom;          // where the key being handled came from (OkPress)

        private static void HandleKey(int code, string from)
        {
            _inputAt = Environment.TickCount64;
            _lastKeyFrom = from;
            // Another key after TTX (not TTX itself: a second TTX reaches Samsung's app and the check then finds the page open) is the viewer's
            // own next step: the teletext key is not passed on behind it.
            if (_ttxTimer != IntPtr.Zero && !Teletext.IsKey(code)) { Efl.ecore_timer_del(_ttxTimer); _ttxTimer = IntPtr.Zero; }
            Log("key " + code + (from != null ? " from " + from : ""));
            if (TvPlusAsk.Cancel()) Log("tvplus: key " + code + " came first, nothing tuned");
            if (code == KeyPower && _leftPlus) { _leftPlus = false; Log("live: Power, the TV input is read again"); }   // standby wakes on Samsung's last channel, maybe TV Plus
            Anim.FinishAll();                                           // a transition still running ends now: the key acts on the final screen
            if (!_active)
            {
                if (!WakeOnKey(code)) return;                           // resident and hidden: keys are not ours, unless Samsung's app is up and this is a TV key
                if (IsChannelKey(code)) { _noHold = code; ResyncSoon(); return; }   // Samsung's app has the same key and changes the channel itself: ours would be a second step from a stale channel (and no hold zap on it)
            }
            if (Teletext.IsKey(code) && !IptvScreen())
            {
                // The TV's own teletext opens over live TV: step aside for it and stay away, as the tuner replaces the TV tuner, not its
                // teletext pages. CH+/- then turn the page in Samsung's teletext (see WakeOnKey). While the tuner was on screen it had the keys,
                // so Samsung's app may not have seen this press (Q80A): TeletextResend passes it on once if no page opened.
                if (_active) { Log("teletext: stepping aside for the TV's own teletext"); Deactivate(); Restart(ref _ttxTimer, Teletext.ResendSeconds, OnTtxResend); }
                return;
            }
            if (IsChannelKey(code) && TeletextOn())
            {
                // Teletext is on screen: the key is Samsung's page up/down, not a zap, and this window covers the page.
                Log("teletext: CH left to Samsung (page up/down)");
                return;
            }
            if (SubtitleHandoff.IsKey(code) && !IptvScreen())
            {
                // The TV's own subtitles open over live TV (Samsung's app gets the same press): step aside for them and stay away, as the
                // tuner replaces the TV tuner, not its subtitle renderer. The subtitles own no channel key, so CH+/- still zap and wake, and
                // the takeover poll keeps the screen clear while they are on (see PollTakeover).
                if (_active) { Log("subtitles: stepping aside for the TV's own subtitles"); Deactivate(); _subtitleHandoff = new SubtitleHandoffSession(); }
                return;
            }
            if (SystemKeys.Contains(code)) { Deactivate(code != KeyPower); return; }    // Home, Menu, Power...: step aside, the system does the rest
            if (code == Key123)
            {
                // Samsung's own 123 pad is opening and takes the keys (KeyGate then leaves them to it): nothing of ours stays open under it.
                CloseList(); ClosePad(); CloseGuide(); CloseInfo();
                _banner.Hide(); HideToasts();
                return;
            }
            bool back = code == KeyBack || code == KeyEsc || code == KeyExit;
            _repeats = 0;
            if (_audioToast.Visible)
            {
                if (back) CloseAudioToast();
                else if (code == KeyUp || code == KeyDown)
                {
                    _subtitlesFocused = code == KeyDown;
                    if (!_subtitlesFocused) _subtitleConfirmPending = false;
                    ShowAudioToast();
                }
                else if (code == KeyEnter)
                {
                    if (_subtitlesFocused) CycleSubtitles(); else QueueAudio(true);
                    ShowAudioToast();
                }
                return; // the Audio menu owns tuner input until it closes
            }
            if (InfoOpen)
            {
                CloseInfo();                                            // any key closes the panel; Back and Info are all it does,
                if (back || IsInfoKey(code)) return;                    // the others (CH+/-, arrows...) then do their usual job
            }
            if (GuideOpen) { OnGuideKey(code, back); return; }
            if (_listView.Visible)
            {
                if (back) { CloseList(); return; }
                if (code == KeyUp) { MoveSelection(-1); return; }
                if (code == KeyDown) { MoveSelection(+1); return; }
                if (code == KeyLeft && _favorites != null && _sel < ListView.Rows) { ToggleFavoritesView(); return; }   // no page to the left: the favourites
                if (code == KeyLeft) { MoveSelection(-ListView.Rows); return; }     // a page at a time
                if (code == KeyRight) { MoveSelection(+ListView.Rows); return; }
                if (code == KeyEnter) { OkPress(from, ListOk, FavoriteOfList); return; }
                return;
            }
            if (_padView.Visible)
            {
                if (back) { ClosePad(); return; }
                if (code == KeyUp) { Entry.Move(-1, 0); DrawPad(); ArmDigitCommit(); return; }
                if (code == KeyDown) { Entry.Move(+1, 0); DrawPad(); ArmDigitCommit(); return; }
                if (code == KeyLeft) { Entry.Move(0, -1); DrawPad(); ArmDigitCommit(); return; }
                if (code == KeyRight) { Entry.Move(0, +1); DrawPad(); ArmDigitCommit(); return; }
                if (code == KeyEnter)
                {
                    CancelDigitCommit();
                    if (Entry.Typed) { CommitPad(); return; }   // number typed on real digit keys: OK means go
                    if (Entry.Press() == PadAction.Go) CommitPad(); else { DrawPad(); ArmDigitCommit(); }
                    return;
                }
                int d = Digit(code);
                if (d >= 0) { Entry.TypeDigit(d); DrawPad(); ArmDigitCommit(); }
                return;
            }
            // Back with nothing open: while the banner is up it only clears it; the next Back goes to the channel watched before, as Samsung's tuner does.
            // The tuner stays up and keeps the keyboard focus either way (the window is transparent, so the picture is full screen): hiding it would hand
            // the focus to Samsung's live TV app, which would answer the same Back with its own "previous channel" and banner.
            if (back)
            {
                if (_banner.Visible || ToastVisible)
                {
                    if (_bannerTimer != IntPtr.Zero) { Efl.ecore_timer_del(_bannerTimer); _bannerTimer = IntPtr.Zero; }
                    _banner.Hide(); HideToasts();
                }
                else if (_previous != null) GoTo(_previous);
                return;
            }
            if (IsInfoKey(code)) { OpenInfo(); return; }
            if (code == KeyUp || IsGuideKey(code)) { OpenGuide(); return; }
            if (code == KeyChannelUp || code == KeyChannelUp2) { if (_list != null) GoTo(_list.Step(+1)); return; }
            if (code == KeyChannelDown || code == KeyChannelDown2) { if (_list != null) GoTo(_list.Step(-1)); return; }
            if (code == KeyRight) { OpenPad(-1); return; }   // not "123" (140): Samsung opens its own pad on that key whatever we do
            if (code == KeyLeft) { OpenAudioToast(); return; }
            if (code == KeyEnter) { OpenList(); return; }
            int digit = Digit(code);
            if (digit >= 0) OpenPad(digit);
        }

        /// <summary>
        /// The keys that bring a hidden tuner back: CH+/-, Info and Guide/EPG. Samsung's app answers them with its own banner, list or panel, and
        /// nothing else on the TV uses them. The arrows and OK are NOT here: the launcher (a window, not an app the application manager knows)
        /// and Samsung's own overlays (Source, quick settings) leave the live TV app "in front" while they use those keys, and the tuner would
        /// pop up over them. Digits are left out too (the remotes that have them are rare, and Samsung's number entry would tune as well).
        /// </summary>
        private static bool IsTvKey(int code) { return IsChannelKey(code) || IsGuideKey(code) || code == KeyInfo || code == KeyInfoSamsung; }

        /// <summary>
        /// Enforcement of the takeover. The poll runs twice a second and, after Back, leaves the screen to Samsung's app on purpose; but
        /// the remote's keys reach Samsung's app as well, and it answers CH+, OK or Info with its own banner and lists. So a TV key that
        /// arrives while the tuner is hidden asks the application manager at once: if Samsung's live TV app is up, the tuner comes back
        /// and the key is its own. Only when takeover is on (--takeover) and the application manager can be asked.
        /// </summary>
        private static IntPtr _ttxTimer;
        private static readonly Efl.TaskCb OnTtxResend = d => { _ttxTimer = IntPtr.Zero; TeletextResend(); return 0; };

        /// <summary>
        /// The tuner stepped aside for TTX a moment ago. If no teletext page opened (the press reached only the tuner, which had the keys),
        /// the key goes to Samsung's app now, once, through input_keyevent (the dock passes Vol on the same way).
        /// </summary>
        private static void TeletextResend()
        {
            int? mode = ReadTeletextMode();
            FrontApp.Kind front = CurrentFront();
            if (!Teletext.ShouldResend(mode, _active, front == FrontApp.Kind.Tv))
            {
                Log("teletext: not passed on (mode " + (mode.HasValue ? mode.Value.ToString() : "unknown") + ", front " + front + (_active ? ", tuner shown" : "") + ")");
                return;
            }
            int rc = Libc.system("/usr/bin/input_keyevent " + Teletext.KeyName);
            Log("teletext: no page after the press, " + Teletext.KeyName + " passed on to Samsung's app rc=" + rc);
        }

        private static IntPtr _resyncTimer;
        private static int _resyncLeft;
        private static readonly Efl.TaskCb OnResync = d => { _resyncTimer = IntPtr.Zero; ResyncNow(); return 0; };

        /// <summary>The channel may have changed behind our back (Samsung's app answered a key, or Samsung's own list was used): ask the daemon what is on now, at 0.8 s and again at 2.5 s because a channel change takes a moment to show.</summary>
        private static void ResyncSoon()
        {
            if (IptvScreen()) return;                                   // the daemon's channel is the TV's own, not what the player shows
            _resyncLeft = 2;
            Restart(ref _resyncTimer, 0.8, OnResync);
        }

        private static void ResyncNow()
        {
            if (IptvScreen()) { _resyncLeft = 0; return; }
            if (_resyncLeft-- > 1) Restart(ref _resyncTimer, 1.7, OnResync);
            int goGen = Volatile.Read(ref _goGen);
            Work.Add(() =>
            {
                string status;
                Channel cur = null;
                try { cur = Tvs.ReadCurrent(out status); } catch (Exception ex) { Log("resync: " + ex.Message); }
                if (cur == null)
                {
                    // Nothing on yet (the tuner often comes up before tv-viewer's first tune): while it is on screen without a channel, ask
                    // again every 3 s, or the Banner never shows, Info says "not known" and CH+ starts from the first channel.
                    Ui(() => { if (_shown == null && _active && _resyncTimer == IntPtr.Zero) Restart(ref _resyncTimer, 3.0, OnResync); });
                    return;
                }
                Ui(() =>
                {
                    if (goGen != Volatile.Read(ref _goGen)) return;      // we asked for a channel ourselves since this was read: that decides
                    if (_shown != null && _shown.Id == cur.Id) return;
                    Log("resync: the TV is on " + cur.Major + " " + cur.Name);
                    SetShown(cur);
                    QueueSubtitleRead(cur);                              // another channel: its subtitles and the settings, read again
                    if (_list != null) _list.SetCurrent(cur.Id);
                    if (_active) { if (!QuietStart()) ShowBanner(cur); StartPrefetch(); }
                });
            });
        }

        private static bool WakeOnKey(int code)
        {
            if (!_resident || _takeoverApp == null || _takeoverBroken || !IsTvKey(code)) return false;
            if (TeletextOn())
            {
                // The teletext page on screen owns the keys: Samsung turns the page with CH+/-, and Info or Guide must not bring the tuner
                // back over it either (the next poll would hide it again half a second later). Coming back would cover the page and, for
                // CH, zap. The tuner is still a passive reader, so the press reaches Samsung's app as before.
                Log("takeover: key " + code + " with the TV's teletext on screen: left to Samsung");
                return false;
            }
            int status = ReadTargetStatus();
            FrontApp.Kind front = CurrentFront();
            if (!TakeoverState.KeyWake(status, TvInput(), front)) return false;
            if (!Ready()) return false;                                 // the key stays with Samsung's app until the tuner has channels
            Log("takeover: key " + code + " with " + _takeoverApp + " status " + status + " (front " + front + "), showing the tuner");
            Activate();
            return true;
        }

        /// <summary>
        /// Whether the TV's own teletext is on screen. tv-viewer keeps its state in a vconf key (0 when teletext is closed); a key that
        /// cannot be read keeps the tuner's old key-routing behaviour. The takeover poll also watches for a page closing.
        /// </summary>
        private static bool TeletextOn()
        {
            int? mode = ReadTeletextMode();
            return mode.HasValue && Teletext.IsOn(mode.Value);
        }

        private static int? ReadTeletextMode()
        {
            try
            {
                int mode;
                return Efl.vconf_get_int(Teletext.ModeKey, out mode) == 0 ? (int?)mode : null;
            }
            catch (Exception ex) when (ex is DllNotFoundException || ex is EntryPointNotFoundException) { return null; }
            catch (Exception ex) { Log("teletext: " + ex.Message); return null; }
        }

        /// <summary>
        /// Whether the TV's own subtitles are on screen and the tuner stepped aside for them (the subtitle handoff is running). A setting
        /// that cannot be read answers false: the tuner keeps its old behaviour and may come back, as before this fix.
        /// </summary>
        private static bool SubtitleHandoffOn()
        {
            if (_subtitleHandoff == null) return false;
            int? on = ReadSubtitleOn();
            return on.HasValue && SubtitleHandoff.IsOn(on.Value);
        }

        /// <summary>
        /// The subtitle on/off setting as an integer, or null when it cannot be read (then nothing is inferred). The key is the same one the
        /// Audio toast writes and reads (Tvs.SubtitleSettings.OnKey); whether the remote's subtitle key drives it is to be confirmed on the TV (#369).
        /// </summary>
        private static int? ReadSubtitleOn()
        {
            try
            {
                int on;
                return Efl.vconf_get_int(SubtitleHandoff.OnKey, out on) == 0 ? (int?)on : null;
            }
            catch (Exception ex) when (ex is DllNotFoundException || ex is EntryPointNotFoundException) { return null; }
            catch (Exception ex) { Log("subtitles: " + ex.Message); return null; }
        }

        /// <summary>
        /// The launcher closed without opening anything, or switched to the TV input (it writes "resume" on the control pipe): the tuner that
        /// stepped aside for it comes back when live TV is what is on screen. Without this, Home then Back left Samsung's own app answering
        /// the remote (OK opened Samsung's channel list) until a CH key.
        /// </summary>
        private static void Resume()
        {
            if (_active || !_resident || _takeoverApp == null || _takeoverBroken) return;
            if (TeletextOn()) return; // Closing the launcher's pad must not cover an open teletext page.
            if (SubtitleHandoffOn()) return; // Closing the launcher must not bring the tuner back over the subtitles it stepped aside for.
            if (LauncherOpen()) { Log("resume: a launcher window is still open"); return; }
            int status = ReadTargetStatus();
            FrontApp.Kind front = CurrentFront();
            bool tv = TvInput();
            if (!TakeoverState.Resume(status, tv, front))
            {
                Log(TakeoverState.Held ? "resume: not on live TV (status " + status + ", tv input " + tv + ")"
                                       : "resume: another app has the keys for now (front " + front + "); the tuner comes back with live TV");
                return;
            }
            if (!Ready()) { Log("resume: back on live TV, but no channel list yet"); return; }
            Log("resume: back on live TV, showing the tuner");
            Activate();
        }

        /// <summary>KEY_1..KEY_9 are 2..10, KEY_0 is 11.</summary>
        private static int Digit(int code) { return code >= 2 && code <= 10 ? code - 1 : code == 11 ? 0 : -1; }

        // ---- channel list (OK) ----

        private static void OpenList()
        {
            if (_audioToast.Visible || !_features.On("list")) return;
            if (ListOnScreen == null || ListOnScreen.Count == 0) return;
            _sel = Math.Max(0, ListOnScreen.CurrentIndex);
            if (_padView.Visible) ClosePad();          // a key closes these first; a word from the control pipe (a Remapper shortcut) does not
            if (GuideOpen) CloseGuide();
            if (InfoOpen) CloseInfo();
            _banner.Hide();
            DrawList();
        }

        private static void CloseList()
        {
            if (_listView.Visible) StopHold();
            if (_listTimer != IntPtr.Zero) { Efl.ecore_timer_del(_listTimer); _listTimer = IntPtr.Zero; }
            _listView.Hide();
        }

        private static void MoveSelection(int delta)
        {
            ChannelList shown = ListOnScreen;
            if (shown == null || shown.Count == 0) { CloseList(); return; }
            if (Math.Abs(delta) > 1) _sel = Math.Max(0, Math.Min(shown.Count - 1, _sel + delta));              // a page stops at the ends
            else _sel = ((_sel + delta) % shown.Count + shown.Count) % shown.Count;                            // a single step wraps round
            DrawList();
        }

        /// <summary>
        /// A key held down (the remote's auto-repeat): in the list it runs on, and the longer it is held the more rows each step moves
        /// (1, then 3, then 8), so a long list is crossed in a moment. Nothing else repeats.
        /// </summary>
        private static void OnRepeat(int code, bool fromHold = false)
        {
            // A remote that sends repeat events as well as releases (IR through rc-core): the hold timer already steps this key, and
            // both together moved the list and the guide twice as fast.
            // The hold timer's own step (fromHold) must pass, or a held key moved the list one row only.
            if (!fromHold && code == _holdCode && _holdTimer != IntPtr.Zero) return;
            if (_active && GuideOpen) { _repeatLog++; if (_repeatLog <= 3 || _repeatLog % 10 == 0) Log("repeat " + code + " #" + _repeatLog); }
            if (_active && GuideOpen && (code == KeyUp || code == KeyDown || code == KeyLeft || code == KeyRight)) { GuideMove(code); return; }   // if the remote does send repeat events
            if (!_active || !_listView.Visible || ListOnScreen == null) return;
            if (code != KeyUp && code != KeyDown) return;
            _repeats++;
            if (_repeats == 1) Log("key held " + code);   // tells whether this remote auto-repeats
            int step = _repeats < 8 ? 1 : _repeats < 24 ? 3 : 8;
            int next = _sel + (code == KeyUp ? -step : step);
            _sel = Math.Max(0, Math.Min(ListOnScreen.Count - 1, next));                                        // held down it stops at the ends
            DrawList();
        }

        private static void DrawList()
        {
            _listView.Draw(ListOnScreen, _sel, LogoOfFn, LogosOn);
            QueueIptvLogos(_sel);
            Restart(ref _listTimer, ListSeconds, OnListTimeout);
        }

        // ---- number pad (Right; a real digit key opens it too) ----

        private static void OpenPad(int firstDigit)
        {
            if (_audioToast.Visible || !_features.On("pad")) return;
            if (_list == null) return;
            Entry.Reset();
            if (firstDigit >= 0) { Entry.TypeDigit(firstDigit); ArmDigitCommit(); }
            if (_listView.Visible) CloseList();
            if (GuideOpen) CloseGuide();
            if (InfoOpen) CloseInfo();
            _banner.Hide();
            DrawPad();
        }

        private static void DrawPad()
        {
            Channel c = Entry.Text.Length > 0 && _list != null ? _list.ByNumber(Entry.Value) : null;
            _padView.Draw(Entry, c != null ? c.Name : (Entry.Text.Length > 0 ? UiText.T("No such channel") : ""), c != null ? LogoOf(c) : null);
            Restart(ref _padTimer, PadSeconds, OnPadTimeout);
        }

        private static void ClosePad()
        {
            CancelDigitCommit();
            if (_padTimer != IntPtr.Zero) { Efl.ecore_timer_del(_padTimer); _padTimer = IntPtr.Zero; }
            _padView.Hide();
        }

        /// <summary>
        /// Once a number has been typed, two seconds without a key take it and go to that channel: no need to walk to Go.
        /// Every key press starts the two seconds again; with nothing typed there is nothing to wait for.
        /// </summary>
        private static void ArmDigitCommit()
        {
            if (Entry.Text.Length == 0) { CancelDigitCommit(); return; }
            Restart(ref _digitTimer, DigitSeconds, OnDigitTimeout);
        }

        private static void CancelDigitCommit()
        {
            if (_digitTimer != IntPtr.Zero) { Efl.ecore_timer_del(_digitTimer); _digitTimer = IntPtr.Zero; }
        }

        private static void CommitPad()
        {
            int n = Entry.Value;
            ClosePad();
            Channel c = n > 0 && _list != null ? _list.ByNumber(n) : null;
            if (c != null) GoToOrShow(c);
            else { Log("no channel " + n); ShowToast(n > 0 ? UiText.NoChannel(n) : UiText.T("Type a channel number")); }
        }

        // ---- audio menu (Left) ----

        private static void OpenAudioToast()
        {
            if (_audioToast.Visible || !_features.On("audio")) return;
            if (IptvScreen()) { ShowToast(UiText.T("No audio options on IPTV")); return; }
            CloseList(); ClosePad(); CloseGuide(); CloseInfo();
            StopHold();
            _audioValue = UiText.T("Reading…");
            _subs = null;
            _subtitlesFocused = false;
            _subtitleConfirmPending = false;
            ShowAudioToast();
            MarkShown(true);
            QueueAudio(false);
        }

        /// <summary>Read the current audio when opening; change it only after OK on the Audio row.</summary>
        private static void QueueAudio(bool change)
        {
            Channel channel = _shown;
            int tune = Volatile.Read(ref _goGen);
            Work.Add(() =>
            {
                if (tune != Volatile.Read(ref _goGen) || _shown?.Id != channel?.Id) return;
                int index = -1; string lang = "";
                try { lang = change ? Tvs.NextAudio(out index) : Tvs.ReadAudio(out index); }
                catch (Exception ex) { Log("audio: " + ex.Message); }
                Log("audio " + (change ? "change " : "current ") + lang + " index " + index);
                string value = Subtitles.AudioValue(lang, index);
                Ui(() =>
                {
                    if (!_audioToast.Visible || tune != Volatile.Read(ref _goGen) || _shown?.Id != channel?.Id) return;
                    _audioValue = value;
                    RedrawAudioToast();
                });
                if (!change && channel != null && tune == Volatile.Read(ref _goGen) && _shown?.Id == channel.Id) SubtitleLookup(channel);
            });
        }

        private static void ShowToast(string text)
        {
            CloseAudioToast();
            _toast.Show(text);
            Restart(ref _toastTimer, ToastSeconds, OnToastTimeout);
        }

        private static bool ToastVisible { get { return _toast.Visible || _audioToast.Visible; } }
        private static void HideToasts() { _toast.Hide(); CloseAudioToast(); }

        private static void CloseAudioToast()
        {
            if (_audioToast == null || !_audioToast.Visible) return;
            _audioToast.Hide();
            MarkShown(_active);
        }

        // ---- subtitles (OK on the Subtitles row) ----
        // The list of tracks comes from the TV service (TvsClient.ReadSubtitles, on the worker); on/off and the track are the TV's two settings
        // (SubtitleSettings), read with the list and written on confirmation. Reads and writes run on the worker.

        /// <summary>What is known of the subtitles of the channel on screen. UI thread only; replaced, never changed, by a reading.</summary>
        private sealed class SubtitleInfo
        {
            public ulong Id;
            public List<SubtitleTrack> Tracks;   // empty: the channel has none
            public bool Failed;                  // the list or the settings could not be read: "Not available", nothing is written
            public bool On;
            public int Index;
        }
        private static SubtitleInfo _subs;              // null: not read yet for this channel
        private static int _subsGen;                    // bumped when the channel changes and on every write: a reading from before is dropped
        private static string _audioValue = "";
        private static bool _subtitlesFocused;
        private static bool _subtitleConfirmPending;   // an OK received before the tracks are ready, while the row stays focused
        private static int _subsWriting;                // writes not yet done (UI thread): a reading that arrives meanwhile is dropped
        // Samsung's client waits for the daemon's interface before the first call. Until a reading opened by Left has come back once, nothing reads the
        // subtitles by itself (after a tune, on a resync): if that wait never ended, it would hold up the worker, and tuning with it, on every zap.
        private static volatile bool _subsAnswered;

        /// <summary>UI thread: a reading of the subtitles of the channel on screen, after the jobs already queued (a tune, its programme). Only with the "audio" switch on and once the client has answered.</summary>
        private static void QueueSubtitleRead(Channel c)
        {
            if (c == null || c.Iptv != null || !_features.On("audio")) return;
            Work.Add(() =>
            {
                Channel on = _shown;
                if (!_subsAnswered || on == null || on.Id != c.Id) return;   // not yet safe, or the owner zapped on: the next one reads
                SubtitleLookup(c);
            });
        }

        /// <summary>The channel on screen changes: what was read for the old one is forgotten, and a reading still on its way is dropped.</summary>
        private static void SubtitlesForget()
        {
            Interlocked.Increment(ref _subsGen);
            _subs = null;
            CloseAudioToast();
        }

        /// <summary>Worker: the subtitle tracks of a channel and the two settings, each read on its own; the result goes to the UI only if nothing changed meanwhile. Never throws.</summary>
        private static void SubtitleLookup(Channel c)
        {
            try
            {
                int gen = Volatile.Read(ref _subsGen);
                List<SubtitleTrack> tracks = null;
                bool listOk = false, on, keysOk;
                int index;
                string detail = "", note;
                try { listOk = Tvs.ReadSubtitles(c.Id, out tracks, out detail); }
                catch (Exception ex) { detail = "list failed: " + ex.GetType().Name + ": " + ex.Message; }
                _subsAnswered = true;                                   // the call came back (even with an error): reads after a tune are safe now
                keysOk = SubtitleSettings.Read(out on, out index, out note);
                Log("subtitles " + c.Major + ": " + detail + "; " + note);
                var info = new SubtitleInfo { Id = c.Id, Tracks = listOk && tracks != null ? tracks : new List<SubtitleTrack>(), Failed = !listOk || !keysOk, On = on, Index = index };
                Ui(() =>
                {
                    if (gen != Volatile.Read(ref _subsGen) || _shown == null || _shown.Id != c.Id) return;
                    if (_subsWriting > 0) return;
                    _subs = info;
                    if (!_audioToast.Visible) return;
                    if (_subtitleConfirmPending)
                    {
                        _subtitleConfirmPending = false;
                        CycleSubtitles();
                    }
                    RedrawAudioToast();
                });
            }
            catch (Exception ex) { Log("subtitles: " + ex.Message); }
        }

        /// <summary>OK on Subtitles: Off -> track 1 -> track 2 -> ... -> Off.</summary>
        private static void CycleSubtitles()
        {
            SubtitleInfo s = _subs;
            if (_shown == null) return;
            if (s == null) { _subtitleConfirmPending = true; return; }
            if (s.Id != _shown.Id || s.Failed || s.Tracks.Count == 0) return;
            int count = s.Tracks.Count, sel = Subtitles.Selected(count, s.On, s.Index), next = Subtitles.Next(count, sel);
            int index; bool on;
            Subtitles.Settings(next, sel >= 0 ? sel : s.Index, out index, out on);
            var now = new SubtitleInfo { Id = s.Id, Tracks = s.Tracks, On = on, Index = index };
            _subs = now;
            int gen = Interlocked.Increment(ref _subsGen);                // a reading already on its way has the settings from before this write
            int tune = Volatile.Read(ref _goGen);
            _subsWriting++;
            Work.Add(() =>
            {
                bool ok = false;
                if (tune == Volatile.Read(ref _goGen) && _shown?.Id == s.Id)
                {
                    string note;
                    ok = SubtitleSettings.Write(index, on, out note);
                    Log("subtitles: " + note + (ok ? "" : " FAILED"));
                    if (ok && on)
                    {
                        try { Log("subtitles: " + Tvs.SelectSubtitleTrack(index)); }
                        catch (Exception ex) { Log("subtitles: active selection unavailable (" + ex.GetType().Name + ")"); }
                    }
                }
                Ui(() =>
                {
                    _subsWriting--;                                       // queued after every reading done before the write: those were dropped
                    if (!ok && gen == Volatile.Read(ref _subsGen) && _subs == now) { _subs = new SubtitleInfo { Id = now.Id, Tracks = now.Tracks, Failed = true }; if (_audioToast.Visible) RedrawAudioToast(); }
                });
            });
        }

        private static string SubtitlesValue()
        {
            SubtitleInfo s = _subs;
            if (_shown == null) return Subtitles.UnavailableText;
            if (s == null || s.Id != _shown.Id) return "Reading…";
            return Subtitles.Value(s.Tracks, s.Failed, Subtitles.Selected(s.Tracks.Count, s.On, s.Index));
        }

        /// <summary>Opening, moving focus or confirming starts a fresh timeout.</summary>
        private static void ShowAudioToast()
        {
            _toast.Hide();
            RedrawAudioToast();
            Restart(ref _toastTimer, AudioSeconds, OnToastTimeout);
        }

        /// <summary>A reading arrived while the toast is up: the values change in place, the timer is left alone.</summary>
        private static void RedrawAudioToast() { _audioToast.Show(_audioValue, SubtitlesValue(), _subtitlesFocused); }

        // ---- banner ----

        private static void ShowBanner(Channel c, bool readProgram = true)
        {
            if (c == null || !_features.On("banner") || _listView.Visible || _padView.Visible || GuideOpen || InfoOpen) return;
            _banner.ShowChannel(c.Major.ToString(), c.Name, LogoOf(c), LogosOn);
            if (c.Iptv != null && _list != null) QueueIptvLogos(Math.Max(0, _list.CurrentIndex));
            Restart(ref _bannerTimer, BannerSeconds, OnBannerTimeout);
            if (readProgram) ShowKnown(c);
            if (readProgram) { _programAttempt = 0; RequestProgram(); }   // already on this channel: the programme is there to read
        }

        private static void BuildViews(string assets)
        {
            _assets = assets;
            IntPtr evas = Efl.evas_object_evas_get(_win);
            Surface s1 = new Surface(evas, assets, ScreenW, ScreenH), s2 = new Surface(evas, assets, ScreenW, ScreenH),
                    s3 = new Surface(evas, assets, ScreenW, ScreenH), s4 = new Surface(evas, assets, ScreenW, ScreenH);
            string bad = s1.AssetProblems();
            if (bad.Length > 0) Log("pictures not loaded from " + assets + ":" + bad);
            _veil = new Veil(new Surface(evas, assets, ScreenW, ScreenH));     // first: it sits under the Banner, Info and the guide, its users
            _banner = new BannerView(s1, _veil);
            _listView = new ListView(s2);
            _padView = new PadView(s3);
            _toast = new ToastView(s4);
            _audioToast = new AudioToastView(new Surface(evas, assets, ScreenW, ScreenH));
            _infoView = new InfoView(new Surface(evas, assets, ScreenW, ScreenH), _veil);
        }

        // ---- control pipe (resident mode) ----

        /// <summary>
        /// The pipe is how a launcher (the dock, Vetro) talks to a resident tuner: one command per line.
        /// show | hide | toggle | quit | tune N (channel number) | audio | key CODE (acts as that remote key, for testing).
        /// </summary>
        private static void OpenControl()
        {
            Libc.unlink(_controlPath);
            if (Libc.mkfifo(_controlPath, 438) != 0) { Log("mkfifo failed: " + Marshal.GetLastWin32Error()); return; }
            Libc.chmod(_controlPath, 438);                                   // 0666: the launcher may not be root
            _controlFd = Libc.open(_controlPath, Libc.O_RDWR | Libc.O_NONBLOCK);   // read-write so the pipe never reports end-of-file
            if (_controlFd < 0) { Log("open control failed"); return; }
            _controlHandler = Efl.ecore_main_fd_handler_add(_controlFd, Efl.EcoreFdRead, OnControlFd, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
        }

        private static readonly byte[] ControlRead = new byte[256];   // UI thread only

        private static void OnControl()
        {
            byte[] buf = ControlRead;
            while (true)
            {
                long got = (long)Libc.read(_controlFd, buf, (UIntPtr)buf.Length);
                if (got < 0)
                {
                    if (Marshal.GetLastWin32Error() == Libc.EINTR) continue;
                    break;
                }
                if (got == 0) break;
                ControlBuf.Append(Encoding.ASCII.GetString(buf, 0, (int)got));
                if (ControlBuf.Length > 4096) { ControlBuf.Clear(); break; }
            }
            if (ControlBuf.Length == 0) return;
            string all = ControlBuf.ToString();
            int start = 0, nl;
            while ((nl = all.IndexOf('\n', start)) >= 0)
            {
                string line = all.Substring(start, nl - start).Trim();
                start = nl + 1;
                if (line.Length > 0) Command(line);
            }
            ControlBuf.Clear();
            if (start < all.Length) ControlBuf.Append(all, start, all.Length - start);
        }

        private static void Command(string line)
        {
            if (!Perf.On) { HandleCommand(line); return; }
            long at = Perf.Now();
            HandleCommand(line);
            int sp = line.IndexOf(' ');
            Perf.Handled("cmd " + (sp > 0 ? line.Substring(0, sp) : line), at);
        }

        private static void HandleCommand(string line)
        {
            _inputAt = Environment.TickCount64;
            Log("command " + line);
            Anim.FinishAll();
            string[] p = line.Split(' ');
            switch (p[0])
            {
                case "show": Activate(); break;
                case "hide": CancelTvPlus("hide"); if (_active) Deactivate(); break;
                case "toggle": if (_active) Deactivate(); else Activate(); break;
                case "quit": Efl.elm_exit(); break;
                case "audio": if (_active) OpenAudioToast(); break;
                case "banner": if (!_audioToast.Visible) { Activate(); ShowBanner(_list != null ? _list.Current : null); } break;
                case "list": Activate(); OpenList(); break;
                case "pad": Activate(); OpenPad(-1); break;
                case "info": Activate(); if (InfoOpen) CloseInfo(); else OpenInfo(); break;
                case "guide": Activate(); if (GuideOpen) CloseGuide(); else OpenGuide(); break;
                // As if the remote had sent it: for testing, and for a Remapper shortcut whose key would otherwise be injected into this window and lost.
                case "key": int k; if (p.Length > 1 && int.TryParse(p[1], out k) && k > 0 && k < 768) OnKey(k, "pipe"); break;
                case "resume": CancelTvPlus("resume"); Resume(); break;
                case "live": CancelTvPlus("live"); _liveAskedAt = Efl.ecore_time_get(); Resume(); LiveCheckChannel(); break;   // the launcher switched to the TV input: as resume, and see LeaveTvPlus                // the launcher closed without opening anything (see Resume)
                case "tvplus": AskTvPlus(); break;
                // IPTV favourites without the OK hold (a Remapper shortcut, a test): "favorite" marks or unmarks the channel the guide or the list points at, else the one on screen; "favorites" shows them only, or all.
                case "favorite": if (_active && _favorites != null) ToggleFavorite(GuideOpen ? _grid.FocusChannel : _listView.Visible && ListOnScreen.Count > 0 ? ListOnScreen[Math.Min(_sel, ListOnScreen.Count - 1)] : _shown); break;
                case "favorites": if (_active && _favorites != null) ToggleFavoritesView(); break;
                case "reload": QueueListRead(); break;         // read the channel list again now (a rescan, a channel update), without waiting for the 10 minutes
                case "rescan": WatchNodes(); break;            // the remote bridge has just made a new forwarding node: watch it now, not at the next 3 s scan
                case "tune":
                    int n;
                    Channel c = p.Length > 1 && int.TryParse(p[1], out n) && _list != null ? _list.ByNumber(n) : null;
                    CancelTvPlus("tune");
                    Activate();
                    if (c != null) GoToOrShow(c);
                    break;
            }
        }

        // ---- input devices ----

        private static byte ReadInput(int index)
        {
            if (index < 0 || index >= _fds.Count) return 0;
            int fd = _fds[index];
            if (fd < 0) return 0;
            IntPtr n = Libc.read(fd, _buf, (UIntPtr)_buf.Length);
            long got = (long)n;
            if (got < 0)
            {
                int err = Marshal.GetLastWin32Error();
                if (err != Libc.EAGAIN && err != Libc.EINTR) { DropNode(index); return 1; }
                return 1;
            }
            if (got == 0) { DropNode(index); return 1; }
            _presses.Clear(); _held.Clear(); _released.Clear();
            _readers[index].Feed(_buf, (int)got, _presses, _held, _released);
            if (_presses.Count > 0 || _held.Count > 0)
            {
                string why = LauncherOpen() ? "a launcher window has them" : (_active && !KeysAreOurs()) ? "another window has the focus" : null;
                if (why != null)
                {
                    // The key went to another window, which answers it: the tuner leaves it alone (Home, Power... still make it step aside),
                    // does not wake up on it, and its Banner makes room for that window.
                    foreach (int c in _presses) if (!SystemKeys.Contains(c)) Log("key " + c + " from " + Path.GetFileName(_paths[index]) + " left alone: " + why);
                    _presses.RemoveAll(c => !SystemKeys.Contains(c));
                    _held.Clear();
                    if (_banner.Visible) _banner.Hide();
                }
            }
            foreach (int code in _presses.ToArray()) { OnKey(code, Path.GetFileName(_paths[index])); BeginHold(code); }
            foreach (int code in _held.ToArray()) OnRepeat(code);
            foreach (int code in _released.ToArray()) { EndHold(code); if (code == KeyEnter) OkReleased(); }
            return 1;
        }

        /// <summary>The Dock, its Task manager or the osd 123 is on screen (OverlayFlag): the remote's keys are the launcher's.</summary>
        private static bool LauncherOpen()
        {
            return OverlayFlag.Fresh(OverlayFlag.PadPath, OverlayFlag.PadSeconds) || OverlayFlag.Fresh(OverlayFlag.DockPath, OverlayFlag.DockSeconds);
        }

        /// <summary>With the tuner on screen: whether its window has the keyboard focus now, so that a key read from the remote is its own (KeyGate).</summary>
        private static bool _focusBroken;
        private static bool KeysAreOurs()
        {
            if (_focusBroken || !_features.On("focus")) return true;
            bool focused;
            try { focused = Efl.elm_win_focus_get(_win) != 0; }
            catch (Exception ex) when (ex is DllNotFoundException || ex is EntryPointNotFoundException)
            {
                _focusBroken = true;                                    // this TV has no such call: keys are not gated, as before
                Log("focus: cannot be read (" + ex.GetType().Name + "), keys not gated");
                return true;
            }
            if (Gate.Sample(focused)) Log(focused ? "focus: the tuner has the keys" : "focus: another window has the keys");
            return Gate.Accepts(Efl.ecore_time_get());
        }

        private static readonly NodeScan Scan = new NodeScan();

        /// <summary>Watches every remote's input node not watched yet.</summary>
        /// <param name="always">False for the 3 s timer: the list is read only when /dev/input may have changed (<see cref="NodeScan"/>).</param>
        private static void WatchNodes(bool always = true)
        {
            long? stamp = InputDirStamp();                              // before the list: a node made while it is read changes it for the next tick
            if (!always && !Scan.ShouldRead(stamp)) return;
            Scan.Dirty();                                               // until this scan ends well: one that throws half way is read again next tick
            bool all = true;
            foreach (string node in InputDevices.RemoteNodes(File.ReadAllText("/proc/bus/input/devices")))
            {
                if (_paths.Contains(node)) continue;
                int fd = Libc.open(node, Libc.O_RDONLY | Libc.O_NONBLOCK);
                if (fd < 0) { all = false; continue; }
                int index = _fds.IndexOf(-1);
                bool reuse = index >= 0;
                if (!reuse) index = _fds.Count;
                IntPtr h = Efl.ecore_main_fd_handler_add(fd, Efl.EcoreFdRead, OnInput, (IntPtr)index, IntPtr.Zero, IntPtr.Zero);
                if (h == IntPtr.Zero) { Libc.close(fd); all = false; continue; }
                if (reuse) { _fds[index] = fd; _paths[index] = node; _readers[index] = new EvdevReader(); _handlers[index] = h; }
                else { _fds.Add(fd); _paths.Add(node); _readers.Add(new EvdevReader()); _handlers.Add(h); }
                Log("watching " + node);
            }
            Scan.Scanned(stamp, all);
        }

        /// <summary>The modification time of /dev/input (one stat), or null when there is no such directory (the scan then always reads).</summary>
        private static long? InputDirStamp()
        {
            try
            {
                DateTime t = Directory.GetLastWriteTimeUtc("/dev/input");
                return t.Year <= 1601 ? (long?)null : t.Ticks;      // a path that does not exist reads as 1601-01-01
            }
            catch (Exception) { return null; }
        }

        private static void DropNode(int i)
        {
            if (_fds[i] < 0) return;
            StopHold();
            Scan.Dirty();                                               // the next 3 s tick reads the list again (the node may still be there)
            Log("lost " + _paths[i]);
            if (_handlers[i] != IntPtr.Zero) Efl.ecore_main_fd_handler_del(_handlers[i]);
            Libc.close(_fds[i]);
            _fds[i] = -1; _paths[i] = null; _handlers[i] = IntPtr.Zero;
        }

        // ---- plumbing ----

        /// <summary>(Re)starts a one-shot timer held in <paramref name="timer"/>.</summary>
        private static void Restart(ref IntPtr timer, double seconds, Efl.TaskCb cb)
        {
            if (timer != IntPtr.Zero) Efl.ecore_timer_del(timer);
            timer = Efl.ecore_timer_add(seconds, cb, IntPtr.Zero);
        }

        /// <summary>Same environment as the dock: libc setenv (managed SetEnvironmentVariable never reaches native getenv).</summary>
        private static void SetupEnvironment(bool software)
        {
            bool egl = !software && Directory.Exists("/dev/dri");
            Libc.setenv("ELM_ENGINE", "gl", 1);
            Libc.setenv("ECORE_EVAS_ENGINE", egl ? "wayland_egl" : "wayland_shm", 1);
            string display = Environment.GetEnvironmentVariable("WAYLAND_DISPLAY") ?? "wayland-0";
            string runtime = "/run";
            foreach (string c in new[] { Environment.GetEnvironmentVariable("XDG_RUNTIME_DIR"), "/run/user/" + Libc.getuid(), "/run", "/run/user/5001" })
                if (!string.IsNullOrEmpty(c) && File.Exists(Path.Combine(c, display))) { runtime = c; break; }
            Libc.setenv("XDG_RUNTIME_DIR", runtime, 1);
            Libc.setenv("WAYLAND_DISPLAY", "wayland-0", 0);
            Libc.setenv("ELM_PROFILE", "tv", 0);
            Libc.setenv("ELM_DISPLAY", "wl", 0);
            Libc.setenv("EVAS_FONT_DPI", "72", 0);
            if (egl)
            {
                Libc.setenv("ELM_ACCEL", "gl", 0);
                Libc.setenv("EVAS_GL_NO_BLACKLIST", "1", 0);
                Libc.setenv("ECORE_EVAS_COMP_NOSYNC", "1", 0);
                Libc.setenv("ECORE_VSYNC_DRM_ALL", "1", 0);
                Libc.setenv("ECORE_EVAS_GL_SYNC_DRAW_DONE", "1", 0);
                Libc.setenv("EVAS_GL_PARTIAL_DISABLE", "1", 0);
            }
        }

        private static bool Flag(string[] args, string name) { return Array.IndexOf(args, name) >= 0; }

        private static string StrArg(string[] args, string name, string fallback)
        {
            for (int i = 0; i + 1 < args.Length; i++) if (args[i] == name) return args[i + 1];
            return fallback;
        }

        private static int IntArg(string[] args, string name, int fallback)
        {
            for (int i = 0; i + 1 < args.Length; i++) if (args[i] == name) { int v; if (int.TryParse(args[i + 1], out v)) return v; }
            return fallback;
        }

        // ---- takeover: show over Samsung's live TV app ----

        private static readonly System.Text.RegularExpressions.Regex AppIdPattern = new System.Text.RegularExpressions.Regex("^[A-Za-z0-9_.-]{1,120}$");

        /// <summary>Asks the application manager about the TV app and shows the tuner when <see cref="Takeover"/> says so.</summary>
        private static int _lastStatus = int.MinValue;

        /// <summary>The application manager's status of the TV app; negative when it could not be read. Logs every change, so a TV run shows what the numbers really are (2 or 3 with the tuner in front, what Home and Source do).</summary>
        private static int ReadTargetStatus()
        {
            int status;
            try { status = Efl.aul_app_get_status(_takeoverApp); }
            catch (Exception ex) when (ex is DllNotFoundException || ex is EntryPointNotFoundException)
            {
                _takeoverBroken = true;      // the timer stops itself: this TV has no such call, and Samsung's app then always shows
                Log("takeover: the application manager cannot be asked (" + ex.GetType().Name + "), switched off");
                return -1;
            }
            if (status != _lastStatus) { Log("takeover: " + _takeoverApp + " status " + (_lastStatus == int.MinValue ? "first" : _lastStatus.ToString()) + " -> " + status + (_active ? " (tuner shown)" : " (tuner hidden)")); _lastStatus = status; }
            return status;
        }

        private static readonly TeletextSession TeletextState = new TeletextSession();
        // The subtitle handoff, started when the tuner steps aside for the remote's subtitle key (#369): non-null only while the tuner is
        // away for the TV's own subtitles, so the Audio toast's own writes to the same setting never trigger it (unlike a teletext page,
        // which the tuner never writes). Null again once the subtitles are off, another app takes over, or a key wakes the tuner.
        private static SubtitleHandoffSession _subtitleHandoff;

        private static void PollTakeover()
        {
            int status = ReadTargetStatus();
            if (_takeoverBroken) return;
            FrontApp.Kind front = CurrentFront();
            if (_leftPlus && front == FrontApp.Kind.Other) { _leftPlus = false; Log("live: another app came in front, the TV input is read again"); }
            bool tv = TvInput();
            bool launcher = LauncherOpen();
            int? teletextMode = ReadTeletextMode();
            if (TeletextState.Observe(teletextMode, tv && front != FrontApp.Kind.Other,
                !launcher && Ready() && status >= 0 && Takeover.IsUp(status) && front == FrontApp.Kind.Tv))
            {
                Log("teletext: page closed, resuming live TV");
                Resume();
            }
            if (teletextMode.HasValue && Teletext.IsOn(teletextMode.Value) && tv)
            {
                if (_active) Deactivate();
                // The osd 123 sends its digits by name while this flag is off, so they reach the page (teletext page numbers): with the flag
                // on it would send them to the tuner ("tune N"), which comes back over the page and changes the channel.
                MarkTvUp(false);
                return; // Neither automatic takeover nor focus reclaim may cover the page.
            }
            if (_subtitleHandoff != null)
            {
                // The tuner stepped aside for the remote's subtitle key: keep the screen clear while the TV's own subtitles are on, and come
                // back once they are off again. Unlike the teletext page (#392) this handoff is scoped to the key press, so the Audio toast's
                // own writes to the same setting never step the tuner aside.
                int? subOn = ReadSubtitleOn();
                if (!(tv && front != FrontApp.Kind.Other)) _subtitleHandoff = null;   // another app or input took over: the handoff is over
                else
                {
                    bool canResume = !launcher && Ready() && status >= 0 && Takeover.IsUp(status) && front == FrontApp.Kind.Tv;
                    if (_subtitleHandoff.Observe(subOn, true, canResume))
                    {
                        Log("subtitles: off again, resuming live TV");
                        _subtitleHandoff = null;
                        Resume();
                    }
                    else if (subOn.HasValue && SubtitleHandoff.IsOn(subOn.Value))
                    {
                        if (_active) Deactivate();
                        return;                                                 // neither automatic takeover nor focus reclaim may cover the subtitles
                    }
                }
            }
            if (_liveAskedAt >= 0)
            {
                if (_active || Efl.ecore_time_get() - _liveAskedAt > LiveWindowSeconds) _liveAskedAt = -1;
                else if (!launcher && status >= 0 && Takeover.IsUp(status) && !tv && _lastSource == -1 && front == FrontApp.Kind.Tv && Ready()) { LeaveTvPlus("Samsung resumed a TV Plus channel (source -1)"); return; }
            }
            if (PollTvPlus(status, launcher, front)) return;
            if (launcher) front = FrontApp.Kind.Unknown;                 // the launcher has the keys: who else might is beside the point (Takeover)
            if (_active) KeysAreOurs();                                  // samples the focus, so the log shows when another window takes the keys
            bool up = status >= 0 && Takeover.IsUp(status) && tv;
            // Samsung's live TV is what is on screen: the osd 123 sends its digits to the tuner only then (over another app they are that app's keys).
            // Not touched while a launcher window is open: it has the keys then, and what counts is what was in front when it opened (the osd 123
            // opened over YouTube must not start sending its digits to the tuner).
            if (!launcher) MarkTvUp(Ready() && up && front != FrontApp.Kind.Other);   // no list yet: the osd 123 keeps its digits for Samsung's app
            else if (!up || !Ready()) MarkTvUp(false);
            switch (TakeoverState.Poll(status, _active, tv, front))
            {
                case Takeover.Step.Show:
                    if (launcher) break;                                 // the launcher is open over live TV: the tuner waits for it to close (Resume)
                    if (TvPlusAsk.Pending) break;
                    Log("takeover: " + _takeoverApp + " status " + status + " (front " + front + "), showing the tuner");
                    Activate();
                    break;
                case Takeover.Step.Hide:
                    // Another app came in front (Netflix...) or the input is no longer the TV tuner (HDMI): the tuner reads the remote itself, so it
                    // must go, or OK there opens its channel list (and on HDMI the keys the TV passes to the device through HDMI-CEC would be lost).
                    Log("takeover: " + _takeoverApp + " status " + status + (tv ? "" : ", input is not the TV tuner") + (front == FrontApp.Kind.Other ? ", another app has the keys" : "") + ", hiding the tuner");
                    Deactivate(false);
                    break;
                case Takeover.Step.Reclaim:
                    // On screen, but the window manager gives the keys to Samsung's app (a window that closed handed the focus back to it):
                    // the tuner asks for them again, or Samsung's app would answer the remote under it while the tuner leaves the keys alone.
                    if (launcher) break;
                    Log("takeover: " + _takeoverApp + " has the keys while the tuner is on screen, asking for them back");
                    Efl.elm_win_activate(_win);
                    Efl.elm_win_raise(_win);
                    break;
            }
        }

        // ---- the TV's input: the tuner covers the TV tuner only, never HDMI ----

        private const string SourceKey = "memory/system/source_type";
        private static bool _sourceBroken;
        private static int _lastSource = int.MinValue;

        /// <summary>True when the TV shows its own tuner (source type 0), or when that cannot be read (the tuner then behaves as before).</summary>
        private static bool TvInput()
        {
            if (_sourceBroken) return true;
            int source;
            try
            {
                if (Efl.vconf_get_int(SourceKey, out source) != 0) return true;
            }
            catch (Exception ex) when (ex is DllNotFoundException || ex is EntryPointNotFoundException)
            {
                _sourceBroken = true;
                Log("input: " + SourceKey + " cannot be read (" + ex.GetType().Name + "), every input counts as the TV tuner");
                return true;
            }
            if (source != _lastSource)
            {
                Log("input: source type " + (_lastSource == int.MinValue ? "first" : _lastSource.ToString()) + " -> " + source + (source == 0 ? " (TV)" : " (not the TV tuner)"));
                // Back on the TV tuner with no list yet (the daemon had nothing while another input was on): ask again now, not after the back-off.
                if (source == 0 && !Ready() && _listRetries > 0) { _listRetries = 0; QueueListRead(); }
                _lastSource = source;
            }
            if (source != -1 && _leftPlus) _leftPlus = false;            // a real input again (TV, HDMI): Samsung's own value counts
            return source == 0 || (source == -1 && _leftPlus);
        }

        // ---- leaving Samsung TV Plus for the antenna when the TV input is chosen ----
        // Samsung's live TV app resumes its last channel. When that is a Samsung TV Plus channel, the TV input chosen on the launcher (Live TV
        // tile, Sources) brings TV Plus back, the source type stays -1 (an app's), and the tuner, which covers the antenna only, stays away.
        // Seen on the Q80A (2026-11-21). The launcher then writes "live" instead of "resume": if within a few seconds Samsung's app is in front
        // on such a channel, the tuner tunes the last antenna channel itself (that leaves TV Plus: checked on the Q80A) and shows. Samsung's
        // own source type does not follow a tune made through the daemon (it stayed -1), so until another input or app comes, or Power, the
        // tuner counts -1 with Samsung's app in front as its input.
        private const double LiveWindowSeconds = 8;
        private static double _liveAskedAt = -1;
        private static bool _leftPlus;

        /// <summary>
        /// "live" with the source already 0: Samsung's app may still be on a TV Plus channel that the tuner itself tuned before (its own list
        /// holds them; such a tune leaves the source at 0). The channel the daemon is on decides: a TV Plus one is left for the antenna.
        /// </summary>
        private static void LiveCheckChannel()
        {
            if (Tvs == null || _iptvOnly) return;
            int asked = ++_liveGen;
            Work.Add(() =>
            {
                string status;
                Channel cur = null;
                try { cur = Tvs.ReadCurrent(out status); } catch (Exception) { Log("live: the current channel cannot be read"); }
                if (cur == null) return;
                Ui(() =>
                {
                    if (asked != _liveGen) { Log("live: a later request came first, the channel read is not used"); return; }
                    Log("live: the TV is on " + cur.Major + (cur.Virtual ? " (TV Plus)" : " (antenna)"));
                    if (!cur.Virtual || !Ready()) return;
                    LeaveTvPlus("the TV is on a TV Plus channel");
                });
            });
        }

        private static void LeaveTvPlus(string why)
        {
            _liveAskedAt = -1;
            Channel c = _lastAntenna;
            if (c == null && _list != null) for (int i = 0; i < _list.Count && c == null; i++) { Channel x = _list[i]; if (x != null && !x.Virtual) c = x; }
            if (c == null) { Log("live: " + why + " and no antenna channel is known"); return; }
            _leftPlus = true;
            Log("live: " + why + ", tuning " + c.Major + " and showing the tuner");
            Activate();
            GoTo(c);   // not GoToOrShow: the tuner may think it is on that channel already while TV Plus plays
        }

        /// <summary>
        /// On a TV with TV Plus channels and no standalone TV Plus app, the tile opens Samsung's live TV app, which plays its last channel (an
        /// antenna one on the Q80A), and writes "tvplus". The tuner tunes a TV Plus channel of its own list once that app is in front: a Virtual
        /// service tuned through the daemon plays TV Plus (Q80A, 2026-11-21: "tune 4965" from the antenna and back). While the request waits,
        /// the takeover does not show the tuner on the channel Samsung's app resumed: the request shows it on the TV Plus channel instead.
        /// </summary>
        private static readonly TvPlusRequest TvPlusAsk = new TvPlusRequest();
        /// <summary>Bumped by every "live" and "tvplus": a channel read for an older "live" is not acted on (<see cref="LiveCheckChannel"/>).</summary>
        private static int _liveGen;
        /// <summary>Bumped by every "tvplus": the channel read for an older request is not used.</summary>
        private static int _tvPlusAsks;
        /// <summary>The channel the daemon is on is being read for the pending request: it decides the channel, so the request waits for it.</summary>
        private static bool _tvPlusReading;
        /// <summary>The TV Plus channel the daemon was on when the request came (0 when it was on none): kept, never tuned again.</summary>
        private static ulong _tvPlusOnAir;

        private static void AskTvPlus()
        {
            _liveAskedAt = -1;
            _liveGen++;
            if (_iptvOnly) { TvPlusAsk.Cancel(); Log("tvplus: only IPTV channels here, live TV as before"); Resume(); return; }
            if (!_resident || _takeoverApp == null || _takeoverBroken || _frontBroken) { TvPlusAsk.Cancel(); Log("tvplus: no takeover or no front reading here, live TV as before"); Resume(); return; }
            TvPlusAsk.Ask(Efl.ecore_time_get());
            Log("tvplus: the launcher's TV Plus tile, waiting for Samsung's app in front");
            int asked = ++_tvPlusAsks;
            _tvPlusOnAir = 0;
            _tvPlusReading = true;
            Work.Add(() =>
            {
                string readStatus;
                Channel current = null;
                try { current = Tvs.ReadCurrent(out readStatus); } catch (Exception) { Log("tvplus: the current channel cannot be read"); }
                Ui(() =>
                {
                    if (asked != _tvPlusAsks) return;
                    _tvPlusReading = false;
                    if (current != null) Log("tvplus: the TV is on " + current.Major + (current.Virtual ? " (TV Plus)" : " (antenna)"));
                    if (current != null && current.Virtual) _tvPlusOnAir = current.Id;
                    PollTvPlusNow();
                });
            });
        }

        /// <summary>A look at the pending request outside the poll (the channel read has come), with the same guards as the poll.</summary>
        private static void PollTvPlusNow()
        {
            if (!TvPlusAsk.Pending || TeletextOn() || SubtitleHandoffOn()) return;
            int status = ReadTargetStatus();
            if (_takeoverBroken) return;
            TvInput();
            PollTvPlus(status, LauncherOpen(), CurrentFront());
        }

        private static void CancelTvPlus(string why)
        {
            if (TvPlusAsk.Cancel()) Log("tvplus: " + why + " came first, nothing tuned");
        }

        /// <summary>One look at a pending TV Plus request (the poll, and the command itself); true when it tuned.</summary>
        private static bool PollTvPlus(int status, bool launcher, FrontApp.Kind front)
        {
            if (!TvPlusAsk.Pending) return false;
            int source = _sourceBroken || _lastSource == int.MinValue ? TvPlusRequest.SourceUnknown : _lastSource;
            switch (TvPlusAsk.Poll(Efl.ecore_time_get(), launcher, status >= 0 && Takeover.IsUp(status), source, front, Ready() && !_tvPlusReading))
            {
                case TvPlusRequest.Step.Tune: TuneTvPlus(); return true;
                case TvPlusRequest.Step.Drop: Log("tvplus: " + TvPlusAsk.Dropped + ", nothing tuned"); return false;
                default: return false;
            }
        }

        private static void TuneTvPlus()
        {
            _liveAskedAt = -1;
            ulong onAir = _tvPlusOnAir;
            _tvPlusOnAir = 0;
            Channel channel = _list != null ? _list.TvPlusChoice(onAir, _lastVirtual != null ? _lastVirtual.Id : 0) : null;
            if (channel == null) { Log("tvplus: no TV Plus channel in the list, live TV as before"); Resume(); return; }
            _leftPlus = true;
            if (channel.Id == onAir)
            {
                Log("tvplus: the TV is already on TV Plus " + channel.Major + ", showing the tuner without a tune");
                if (_list != null) _list.Select(channel);
                SetShown(channel);
                if (_active) ShowBanner(channel); else Activate();
                return;
            }
            bool last = _lastVirtual != null && _lastVirtual.Id == channel.Id;
            Log("tvplus: tuning " + channel.Major + (last ? " (the last TV Plus channel on screen)" : " (the first TV Plus channel of the list)") + " and showing the tuner");
            Activate();
            GoTo(channel);
        }

        // ---- who has the keys: read on a thread of its own, the call asks the window manager over D-Bus ----

        private static readonly object FrontLock = new object();
        private static bool _frontOk, _frontBroken;
        private static int _frontPid;
        private static string _frontAppId;
        private static long _frontAt;                   // Environment.TickCount64 of the last reading; 0 = none yet
        private static string _frontLogged;

        private static void FrontMain()
        {
            Libc.NameThread("vetro-front");
            var buf = new byte[256];
            var memo = new FrontApp.AppIdMemo();
            while (true)
            {
                Thread.Sleep(500);
                bool ok = false; int pid = 0; string app = null;
                try
                {
                    ok = Efl.aul_window_get_focused_pid(out pid) == 0 && pid > 0;
                    // The app id of the process in front is asked of the application manager only when it can have changed (FrontApp.AppIdMemo):
                    // not for the tuner's own window (Judge decides "Own" before looking at it), not again for the same process every half second.
                    if (ok && !memo.Known(pid, _ownPid, out app))
                    {
                        Array.Clear(buf, 0, buf.Length);
                        if (Efl.aul_app_get_appid_bypid(pid, buf, buf.Length) == 0)
                        {
                            int n = Array.IndexOf(buf, (byte)0);
                            app = Encoding.ASCII.GetString(buf, 0, n < 0 ? buf.Length : n);
                        }
                        memo.Asked(pid, app);
                    }
                }
                catch (Exception ex) when (ex is DllNotFoundException || ex is EntryPointNotFoundException)
                {
                    _frontBroken = true;
                    Log("front: the window manager cannot be asked (" + ex.GetType().Name + "), the takeover goes by the app status only");
                    return;
                }
                catch (Exception ex) { ok = false; Log("front: " + ex.Message); }
                lock (FrontLock) { _frontOk = ok; _frontPid = pid; _frontAppId = app; _frontAt = Environment.TickCount64; }
            }
        }

        /// <summary>Who has the keys now (FrontApp), from the last reading of the thread above. Logs every change.</summary>
        private static FrontApp.Kind CurrentFront()
        {
            if (_frontBroken) return FrontApp.Kind.Unknown;
            bool ok; int pid; string app; long at;
            lock (FrontLock) { ok = _frontOk; pid = _frontPid; app = _frontAppId; at = _frontAt; }
            if (at == 0) return FrontApp.Kind.Unknown;
            FrontApp.Kind kind = FrontApp.Judge(ok, pid, app, (Environment.TickCount64 - at) / 1000.0, _ownPid, _takeoverApp);
            // The log line is made only when what it says changes (this runs twice a second for weeks): same kind, same app, same pid when there is no app.
            if (kind != _frontLoggedKind || !string.Equals(app, _frontLoggedApp) || (app == null && (ok ? pid : 0) != _frontLoggedPid) || _frontLogged == null)
            {
                string seen = kind + (app != null ? " " + app : ok ? " pid " + pid : "");
                _frontLoggedKind = kind; _frontLoggedApp = app; _frontLoggedPid = ok ? pid : 0;
                if (seen != _frontLogged) { Log("front: " + seen + (_active ? " (tuner shown)" : " (tuner hidden)")); _frontLogged = seen; }
            }
            return kind;
        }
        private static FrontApp.Kind _frontLoggedKind;
        private static string _frontLoggedApp;
        private static int _frontLoggedPid;

        // ---- a flag for the launcher: is Samsung's live TV on screen? ----

        private static bool _tvUpMarked;

        /// <summary>
        /// While Samsung's live TV app is in front the file "&lt;control pipe&gt;.tv" exists (kept by the takeover poll, only touched when it changes).
        /// The launcher's 123 pad sends typed digits to the tuner (`tune N`) only when it exists: over Netflix or any other app the digits go to
        /// that app as keys, and the pad still opens there (for the colour keys).
        /// </summary>
        private static void MarkTvUp(bool on)
        {
            if (!_resident || _controlPath == null || on == _tvUpMarked) return;
            _tvUpMarked = on;
            string flag = _controlPath + ".tv";
            try { if (on) File.WriteAllText(flag, "1"); else File.Delete(flag); }
            catch (Exception ex) { Log("tv flag: " + ex.Message); }
        }

        // ---- a flag for the launcher: is the tuner on screen? ----

        /// <summary>
        /// While the tuner is on screen the file "&lt;control pipe&gt;.shown" exists. The launcher's 123 pad looks for it to decide whether its Info
        /// key goes to the tuner (`echo info > pipe`) or to the app underneath. While Audio is open the flag says so with the live tuner's PID.
        /// </summary>
        private static void MarkShown(bool on)
        {
            if (!_resident || _controlPath == null) return;
            string flag = _controlPath + ".shown";
            try { if (on) File.WriteAllText(flag, _audioToast.Visible ? "audio:" + _ownPid : "1"); else File.Delete(flag); }
            catch (Exception ex) { Log("shown flag: " + ex.Message); }
        }

        // ---- own pid (the service finds a running tuner by it) ----

        private static void WritePid()
        {
            if (_pidFile == null) return;
            try { File.WriteAllText(_pidFile, Libc.getpid().ToString()); }
            catch (Exception ex) { Log("pid file: " + ex.Message); }
        }

        private static void RemovePid()
        {
            ChannelFile.Write(_channelPath, null);
            if (_pidFile == null) return;
            try { File.Delete(_pidFile); } catch (Exception) { }
        }

        private static string _logPath = "/tmp/vetro-tuner.log";

        private const long LogMaxBytes = 256 * 1024;
        private static long _logBytes;

        /// <summary>
        /// A new log; the one before it is kept beside it (".prev"), because the lines that explain why the tuner ended are the last ones
        /// of the run before. A resident tuner writes for weeks, so the log also starts over (keeping one ".prev") when it is full.
        /// </summary>
        private static void OpenLog()
        {
            try { if (File.Exists(_logPath)) { File.Delete(_logPath + ".prev"); File.Move(_logPath, _logPath + ".prev"); } } catch (Exception) { }
            try { _log = new StreamWriter(new FileStream(_logPath, FileMode.Create, FileAccess.Write, FileShare.ReadWrite)) { AutoFlush = true }; }
            catch (Exception) { _log = null; }
            _logBytes = 0;
        }

        private static void Log(string line)
        {
            lock (Work)
            {
                if (_log == null) return;
                if (_logBytes > LogMaxBytes) { try { _log.Dispose(); } catch (Exception) { } OpenLog(); if (_log == null) return; }
                string text = "+" + _clock.ElapsedMilliseconds + "ms " + line;
                _logBytes += text.Length + 1;
                _log.WriteLine(text);
            }
        }
    }
}
