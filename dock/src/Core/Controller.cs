using System;

namespace Launcher.Core
{
    internal enum Phase { Hidden, Showing, Shown, Hiding }

    internal enum KeyAction { None, Moved, Launch, Hide, OpenPanel, Back, OpenTasks }

    /// <summary>The apps row is the home page; a Panel page (the inputs) sits one step beside it.</summary>
    internal enum PageKind { Apps, Panel }

    /// <summary>
    /// Dock state machine: visibility phases, focus and its smoothing. No EFL types, so the
    /// whole behaviour is unit-testable on a desktop. <see cref="Tick"/> reports whether
    /// another frame is needed; when it returns false the host must stop its animator so the
    /// process sleeps (no 60 Hz wake-ups while idle or hidden).
    /// </summary>
    internal sealed class Controller
    {
        /// <summary>The bar fades in over this long; each item then takes the same time, starting <see cref="StaggerSeconds"/> after the one before (a cascade).</summary>
        public const double ShowSeconds = Design.EnterSeconds;
        public const double StaggerSeconds = Design.StaggerSeconds;
        public const double HideSeconds = 0.16;
        public const double IdleHideSeconds = 20.0;
        // The focus follows its target like a critically damped spring: it starts gently, never overshoots
        // a rest start, and settles without a tail. The solution is exact, so it does not depend on the frame rate.
        private const float Omega = 22f;        // 1/s; about 0.3 s to settle
        private const float Epsilon = 0.002f;   // focus units (a quarter of a pixel at most)
        private const float RestSpeed = 0.05f;  // focus units per second
        private float _vel;
        // Linear motion: like a CSS transition, every new target restarts a fixed-time run from where the focus is.
        private float _from;
        private double _runT;
        // Seconds since the cascade started, and whether the cascade applies (it does not when a page opens inside a visible dock).
        private double _enter;
        private bool _cascade;
        // The scroll the cascade's turns were counted at (the row as it opens; the focus is kept from the last time).
        private float _rankScroll;

        /// <summary>True: the selection moves at constant speed over <see cref="Design.FocusSeconds"/>; false: the damped spring.</summary>
        public bool Linear { get; set; }
        /// <summary>True: all visual transitions are immediate, including show, hide, pages and focus (--no-motion).</summary>
        public static bool Instant;

        private readonly DockLayout _layout;

        public PageKind Kind { get; private set; }
        /// <summary>When true, Up on the apps page asks the host to open the panel page.</summary>
        public bool PanelEnabled { get; set; }
        /// <summary>When true, Down on the apps page (below the last pill, or on any app) asks the host to open the task manager.</summary>
        public bool TasksEnabled { get; set; }
        public Phase Phase { get; private set; }

        /// <summary>
        /// Draws a hidden page at a barely visible opacity (about 1%) so a window that is mapped early still makes
        /// the GPU compile and cache its shaders; <see cref="Reset"/> puts it fully away again.
        /// </summary>
        public void HoldFaint(float presence)
        {
            Presence = presence < 0f ? 0f : (presence > 0.05f ? 0.05f : presence);
            _cascade = false; _enter = CascadeSeconds;   // every item at the bar's own opacity, or the warm-up would draw nothing
        }

        /// <summary>Back to the hidden, focus-on-first state (used after the start-up warm-up pass).</summary>
        public void Reset()
        {
            Phase = Phase.Hidden;
            Presence = 0f;
            FocusTarget = 0;
            FocusPos = 0f;
            _vel = 0f;
            _from = 0f; _runT = 0;
            _cascade = false; _enter = 0;
            Scroll = _layout.ScrollFor(0f);
        }
        public int FocusTarget { get; private set; }
        public float FocusPos { get; private set; }
        public float Scroll { get; private set; }
        /// <summary>0 = fully tucked away, 1 = fully shown.</summary>
        public float Presence { get; private set; }

        // The bar's own opacity carried over from the page the user left (a page switch: Sources, All apps, back from the Control center):
        // the new page still rises and its items still fade in from the pop, but the glass under them does not dip to half and back
        // (it did for two frames on every switch, frame by frame in the preview, 2026-12-17). A hide fades the bar from where it is.
        private float _floor, _hideFrom, _hideChrome;

        /// <summary>The opacity of the bar's glass and rim: <see cref="Presence"/>, held up during a page switch by the page left.</summary>
        public float ChromePresence
        {
            get
            {
                if (Phase == Phase.Hiding) return _hideFrom > 0f ? Math.Min(1f, _hideChrome * Presence / _hideFrom) : Presence;
                if (Phase == Phase.Hidden) return 0f;
                return Math.Max(Presence, _floor);
            }
        }

        public Controller(DockLayout layout) : this(layout, PageKind.Apps) { }

        public Controller(DockLayout layout, PageKind kind)
        {
            _layout = layout;
            Kind = kind;
            Phase = Phase.Hidden;
            Linear = Design.LinearMotion;
            Scroll = layout.ScrollFor(0f);
        }

        public int Count { get { return _layout.Count; } }

        public bool IsActive { get { return Phase == Phase.Shown || Phase == Phase.Showing; } }

        /// <summary>Seconds the whole entrance lasts: the bar's fade plus the delay of the last item in view.</summary>
        private double CascadeSeconds { get { return ShowSeconds + (_layout.CascadeLength(_rankScroll) - 1) * StaggerSeconds; } }

        /// <summary>
        /// Vertical offset of the bar, shadow and divider, in pixels (0 when fully shown). While the cascade runs they
        /// only fade, also when a hide cuts the entrance short (it slid 24 px in one frame from there); the items rise one
        /// after the other (<see cref="ItemSlide"/>).
        /// </summary>
        public int Slide { get { return Instant || _cascade ? 0 : (int)Math.Round((1f - Ease(Presence)) * DockLayout.SlideDistance); } }

        /// <summary>0..1: how far item <paramref name="i"/> is through its turn of the cascade (1 when there is none).</summary>
        private float CascadeOf(int i)
        {
            double t = (_enter - _layout.CascadeRank(i, _rankScroll) * StaggerSeconds) / ShowSeconds;
            return t <= 0 ? 0f : (t >= 1 ? 1f : (float)t);
        }

        /// <summary>0..1: how far item <paramref name="i"/> has come in. It follows the bar's own presence once the cascade is over (and when hiding).</summary>
        public float ItemPresence(int i)
        {
            if (Instant) return Presence;
            return Math.Min(Presence, CascadeOf(i));
        }

        /// <summary>The bar's slide, plus what is left of the item's own rise (<see cref="DockLayout.ItemRise"/>, inside the bar) while it cascades in.</summary>
        public int ItemSlide(int i) { return Instant ? 0 : Slide + (int)Math.Round((1f - Ease(CascadeOf(i))) * DockLayout.ItemRise); }

        public static float Ease(float t)
        {
            float u = 1f - (t < 0f ? 0f : (t > 1f ? 1f : t));
            return Design.LinearMotion ? 1f - u : 1f - u * u * u;
        }

        /// <summary>Returns true when the phase changed.</summary>
        public bool Show()
        {
            if (Phase == Phase.Shown || Phase == Phase.Showing) return false;
            if (Instant) { Phase = Phase.Shown; Presence = 1f; _cascade = false; _enter = CascadeSeconds; SetFocus(FocusTarget); return true; }
            // From hidden the items cascade in; turning back from a half-finished hide there is nothing left to stagger, unless that hide
            // cut an entrance short: the cascade then goes on from where it stopped.
            if (Phase == Phase.Hidden) { _cascade = true; _enter = 0; _rankScroll = Scroll; _floor = 0f; }
            else if (!_cascade) _enter = CascadeSeconds;
            if (Phase == Phase.Hiding) _floor = ChromePresence;   // turning back from a hide: the bar holds where it is, the items come back
            Phase = Phase.Showing;
            return true;
        }

        public bool Hide()
        {
            if (Phase == Phase.Hidden || Phase == Phase.Hiding) return false;
            if (Instant) { Phase = Phase.Hidden; Presence = 0f; return true; }
            _hideChrome = ChromePresence; _hideFrom = Presence; _floor = 0f;
            Phase = Phase.Hiding;
            return true;
        }

        /// <summary>
        /// Takes over the visibility of the page the user is leaving, so switching pages inside a
        /// visible dock does not replay a hide and show. The new page starts a little tucked in
        /// (<paramref name="pop"/>, 0..1) and rises, which reads as the panel opening.
        /// </summary>
        public void AdoptVisibility(Controller from, float pop)
        {
            float chrome = from.ChromePresence;
            _floor = 0f; _hideFrom = from._hideFrom; _hideChrome = from._hideChrome;
            Phase = from.Phase;
            Presence = from.Presence;
            _cascade = false; _enter = CascadeSeconds;
            if (Phase == Phase.Shown || Phase == Phase.Showing)
            {
                if (Instant) { Presence = 1f; Phase = Phase.Shown; SetFocus(FocusTarget); from.Phase = Phase.Hidden; from.Presence = 0f; return; }
                if (Presence > pop) Presence = pop;
                _floor = chrome;
                Phase = Phase.Showing;
            }
            from.Phase = Phase.Hidden;
            from.Presence = 0f;
        }

        /// <summary>Gone at once, focus kept: another page (the task manager) has taken the screen.</summary>
        public void Vanish()
        {
            Phase = Phase.Hidden;
            Presence = 0f;
            _floor = 0f;
        }

        /// <summary>Comes back from another page without the cascade, starting a little tucked in (<paramref name="pop"/>, 0..1).</summary>
        /// <param name="chrome">The bar's opacity to start from (the opacity of what it replaces on screen, see <see cref="ChromePresence"/>).</param>
        public void Rise(float pop, float chrome = 0f)
        {
            _cascade = false; _enter = CascadeSeconds;
            if (Instant) { Phase = Phase.Shown; Presence = 1f; return; }
            Phase = Phase.Showing;
            Presence = pop < 0f ? 0f : (pop > 1f ? 1f : pop);
            _floor = chrome > 1f ? 1f : chrome;
        }

        /// <summary>Moves the focus without animating (used when a page opens on a known item).</summary>
        public void SetFocus(int index)
        {
            if (index < 0) index = 0;
            if (index >= _layout.Count) index = _layout.Count - 1;
            FocusTarget = index;
            FocusPos = index;
            _vel = 0f;
            _from = index; _runT = 0;
            Scroll = _layout.ScrollFor(FocusPos);
        }

        public KeyAction Key(string key, out int launchIndex)
        {
            launchIndex = -1;
            if (key == null || !IsActive) return KeyAction.None;
            switch (key)
            {
                case "Left":
                    // The pills are one column: Left leaves it for the last app.
                    return MoveTo(_layout.IsPinned(FocusTarget) ? _layout.GroupStart - 1 : FocusTarget - 1);
                case "Right":
                    return _layout.IsPinned(FocusTarget) ? KeyAction.None : MoveTo(FocusTarget + 1);
                case "Home":
                    return MoveTo(0);
                case "End":
                    return MoveTo(_layout.Count - 1);
                case "Return":
                case "KP_Enter":
                case "Select":
                    launchIndex = FocusTarget;
                    return KeyAction.Launch;
                case "Up":
                    // Inside the column of pills Up climbs it; from the top one (or an app) it opens the inputs page.
                    if (_layout.IsPinned(FocusTarget) && FocusTarget > _layout.GroupStart) return MoveTo(FocusTarget - 1);
                    return Kind == PageKind.Apps && PanelEnabled ? KeyAction.OpenPanel : KeyAction.None;
                case "Down":
                    if (_layout.IsPinned(FocusTarget) && FocusTarget < _layout.Count - 1) return MoveTo(FocusTarget + 1);
                    if (Kind == PageKind.Panel) return KeyAction.Back;
                    return TasksEnabled ? KeyAction.OpenTasks : KeyAction.None;
                case "Escape":
                case "XF86Back":
                    return Kind == PageKind.Panel ? KeyAction.Back : KeyAction.Hide;
                case "XF86Home":
                case "XF86Exit":
                    return KeyAction.Hide;
                default:
                    return KeyAction.None;
            }
        }

        private KeyAction MoveTo(int index)
        {
            if (index < 0) index = 0;
            if (index >= _layout.Count) index = _layout.Count - 1;
            if (index == FocusTarget) return KeyAction.None;
            FocusTarget = index;
            if (Instant) { FocusPos = index; _vel = 0f; _from = index; _runT = 0; Scroll = _layout.ScrollFor(FocusPos); return KeyAction.Moved; }
            _from = FocusPos; _runT = 0;   // a new run for the linear motion, starting wherever the focus is now
            return KeyAction.Moved;
        }

        /// <summary>Advance animations by <paramref name="dt"/> seconds. True while another frame is needed.</summary>
        public bool Tick(double dt)
        {
            if (dt < 0) dt = 0;
            if (dt > 0.1) dt = 0.1;   // a stalled frame must not teleport the animation

            switch (Phase)
            {
                case Phase.Showing:
                    Presence += (float)(dt / ShowSeconds);
                    if (Presence > 1f) Presence = 1f;
                    if (_enter < CascadeSeconds) { _enter += dt; if (_enter > CascadeSeconds) _enter = CascadeSeconds; }
                    if (Presence >= 1f && _enter >= CascadeSeconds) { Phase = Phase.Shown; _cascade = false; }
                    break;
                case Phase.Hiding:
                    Presence -= (float)(dt / HideSeconds);
                    if (Presence <= 0f) { Presence = 0f; Phase = Phase.Hidden; }
                    break;
            }

            float x = FocusPos - FocusTarget;
            if (Linear)
            {
                if (x != 0f)
                {
                    _runT += dt;
                    float u = (float)(_runT / Design.FocusSeconds);
                    FocusPos = u >= 1f ? FocusTarget : _from + (FocusTarget - _from) * u;
                }
            }
            else if (x != 0f || _vel != 0f)
            {
                float e = (float)Math.Exp(-Omega * dt);
                float t = _vel + Omega * x;
                x = (x + t * (float)dt) * e;
                _vel = (_vel - Omega * t * (float)dt) * e;
                if (Math.Abs(x) < Epsilon && Math.Abs(_vel) < RestSpeed) { x = 0f; _vel = 0f; }
                FocusPos = FocusTarget + x;
            }

            Scroll = _layout.ScrollFor(FocusPos);

            return Phase == Phase.Showing || Phase == Phase.Hiding || FocusPos != FocusTarget;
        }
    }
}
