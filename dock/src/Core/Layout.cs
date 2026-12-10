using System;

namespace Launcher.Core
{
    internal struct Box
    {
        public int X, Y, W, H;
        public bool Equals(Box o) { return X == o.X && Y == o.Y && W == o.W && H == o.H; }
    }

    /// <summary>
    /// Geometry of the dock. Pure arithmetic, no EFL: the window is only as large as the
    /// glass pill plus a margin, centred at the bottom of the screen, so the
    /// compositor blends a few hundred thousand pixels instead of a full 1080p plane.
    ///
    /// Coordinates are window-relative unless noted. "Content space" is the unscrolled
    /// strip of icons, with item i centred at <c>Icon/2 + i*Pitch</c>.
    /// </summary>
    internal sealed class DockLayout
    {
        public const int Icon = 92;
        public const int FocusIcon = 112;
        public const int Gap = 18;
        public const int PadX = 26;
        public const int PadTop = 16;
        public const int LabelGap = 10;
        public const int LabelH = 34;
        public const int PadBottom = 16;
        /// <summary>
        /// True: the focused tile's name is written under the bar, in its bottom left corner where the first icon starts (the launcher's
        /// "Names under icons" option, <c>--name-labels</c>). The bar keeps its height: the name sits in the band under it, the hints in the
        /// opposite corner. Set once at start, before any layout is built; the design's own default is <see cref="Design.ShowLabels"/>.
        /// </summary>
        public static bool NameLabels = Design.ShowLabels;
        /// <summary>
        /// The launcher's clock (the dashboard's Clock option, <c>--clock 12</c> or <c>--clock 24</c>; 0: none). It sits in the band above the bar, in its
        /// top corner on <see cref="ClockOnRight"/>'s side, so the bar keeps its height. Not the old clock inside the bar (<see cref="Design.ShowClock"/>).
        /// </summary>
        public static int ClockMode;
        /// <summary>Which top corner the clock takes: true (the owner's choice), the right one, above the pinned pills, its right edge on the
        /// hints' under the bar; false, the left one, above the first icon. Apps row only.</summary>
        public static bool ClockOnRight = true;
        /// <summary>Height of the clock row inside the bar; none when the look shows no clock. Names never make the bar taller.</summary>
        public static int LabelRow { get { return Design.ShowClock ? LabelGap + LabelH : 0; } }
        public const int Margin = 40;          // room for the focus glow and the rim on every side (also: pill bottom to screen bottom)
        public const int BottomGap = 0;        // window bottom to screen bottom
        public const int ScreenSideGap = 12;   // pill never closer than this to the screen edge
        public const int MaxPillW = 1808;      // the bar is never wider than this
        public const int HighlightPad = 32;      // reach of the soft glow around the focused icon (spread * 1.95, rounded up)
        public const int SlideDistance = 48;
        /// <summary>
        /// How far each item rises while the dock comes in (the cascade; the bar only fades). At most the room between the focused
        /// icon's ring and the bar's bottom edge (18 px): from 48 px the icons hung below the bar and crossed the line under it,
        /// through "Source" (frame by frame in the preview, 2026-12-10). Show and hide of the whole dock still slide by <see cref="SlideDistance"/>.
        /// </summary>
        public const int ItemRise = 16;
        // The apps clipper is wider than the app viewport by this much on both sides, so the enlarged focused
        // icon and its ring are never cut at the first and last app. (The glow is not clipped: it always fits in the padding.)
        public const int ClipPad = (FocusIcon - Icon) / 2 + Design.RingW;
        /// <summary>Space between the scrolling apps and the pinned system entries; the divider sits in its middle.</summary>
        public const int GroupGap = 56;
        public const int Pitch = Icon + Gap;
        /// <summary>The pinned system entries are oval pills (icon and name drawn into one image) of this fixed size.</summary>
        public const int PillItemW = 232;
        public const int PillItemH = 48;
        public const int PillItemGap = 8;
        /// <summary>Reach of the old capsule glow around a focused pill: only tools/make-glass.cjs still draws dock_glow_pill.png (the dock puts the ice capsule under a pill).</summary>
        public const int PillGlowPad = 32;
        /// <summary>Smallest space kept between the label and the clock; with less, the clock is not drawn.</summary>
        public const int ClockGap = 16;
        // Room for the navigation hint ("Input" above the apps, "Back" below the inputs): HintH is the
        // whole band, the capsule inside it is CapsuleH tall and HintH - CapsuleH away from the pill.
        public const int HintH = 46;
        public const int CapsuleH = 36;
        public const int DividerW = 2;
        public const int DividerH = 72;

        public readonly int Count, ScreenW, ScreenH;
        /// <summary>Natural width of the whole strip: the apps, then (when grouped) the gap and the pinned entries.</summary>
        public readonly int ContentW;
        /// <summary>Width of the area the apps scroll in; with pinned entries it excludes them and the gap.</summary>
        public readonly int ViewportW;
        public readonly int PillW, PillH, WinW, WinH, WinX, WinY;
        /// <summary>Number of items that scroll (all of them without a group) and of pinned system entries.</summary>
        public readonly int AppCount, PinnedCount;
        /// <summary>Width of the app strip alone, and of the pinned entries alone.</summary>
        public readonly int AppsW, PinnedW;
        /// <summary>Shift of this page's pill inside a window made for a wider page (0 for the widest).</summary>
        public readonly int OffsetX;
        /// <summary>
        /// True for a panel page (Sources, All apps). With the band under the bar (<see cref="BelowBand"/>) it sits on the apps
        /// bar's line and writes its keys in that band, so the three bars never jump and the clock stays above them; without the
        /// band it is <see cref="Lifted"/>.
        /// </summary>
        public readonly bool Raised;
        /// <summary>
        /// True for a panel page in a window without the band under the bar: its pill sits <see cref="HintH"/> higher than the
        /// apps pill and the freed band underneath holds its keys. The window is the same height for every page.
        /// </summary>
        public bool Lifted { get { return Raised && !BelowBand; } }
        /// <summary>
        /// True when the window has a second hint band under the apps pill (for the Control center hint). The pill keeps
        /// its place from the window top; the window is <see cref="HintH"/> taller, so on screen the bar sits higher.
        /// Both pages of the shared window must agree on it, or they would get different window heights.
        /// </summary>
        public readonly bool BelowBand;
        /// <summary>Index of the first pinned system entry when the strip ends with a run of them, else -1.</summary>
        public readonly int GroupStart;

        public DockLayout(int count, int screenW, int screenH) : this(count, screenW, screenH, 0) { }

        /// <summary>
        /// The two pages of the launcher's one window, sized together: the apps (with their pinned system group from
        /// <paramref name="groupStart"/>) and Sources (the inputs, raised). The window is as wide as the wider of the two pages
        /// exactly as they are drawn, group included, and the other page's pill is centred in it, so both bars stand on the
        /// screen's centre line. (Sizing the window from a page without its group made it narrower than the apps page, and
        /// Sources, centred in that narrower width, came out half the difference left of centre.)
        /// </summary>
        public static void Pages(int apps, int groupStart, int inputs, int screenW, int screenH, bool belowBand,
            out DockLayout appsPage, out DockLayout inputsPage)
        {
            int windowW = Math.Max(new DockLayout(apps, screenW, screenH, 0, false, groupStart, belowBand).WinW,
                new DockLayout(inputs, screenW, screenH, 0, true, -1, belowBand).WinW);
            appsPage = new DockLayout(apps, screenW, screenH, windowW, false, groupStart, belowBand);
            inputsPage = new DockLayout(inputs, screenW, screenH, windowW, true, -1, belowBand);
        }

        /// <summary>
        /// The same with a third page, All apps (raised like Sources, with its own pills, Settings and the App store, from
        /// <paramref name="allGroupStart"/>): the window is as wide as the widest of the three.
        /// </summary>
        public static void Pages(int apps, int groupStart, int inputs, int all, int allGroupStart, int screenW, int screenH, bool belowBand,
            out DockLayout appsPage, out DockLayout inputsPage, out DockLayout allPage)
        {
            int windowW = Math.Max(Math.Max(new DockLayout(apps, screenW, screenH, 0, false, groupStart, belowBand).WinW,
                new DockLayout(inputs, screenW, screenH, 0, true, -1, belowBand).WinW), new DockLayout(all, screenW, screenH, 0, true, allGroupStart, belowBand).WinW);
            appsPage = new DockLayout(apps, screenW, screenH, windowW, false, groupStart, belowBand);
            inputsPage = new DockLayout(inputs, screenW, screenH, windowW, true, -1, belowBand);
            allPage = new DockLayout(all, screenW, screenH, windowW, true, allGroupStart, belowBand);
        }

        public DockLayout(int count, int screenW, int screenH, int windowW) : this(count, screenW, screenH, windowW, false, -1) { }

        /// <summary>
        /// <paramref name="windowW"/> is the width of the shared window when it was sized for a
        /// wider page: this page's pill is then centred inside it instead of making its own window.
        /// <paramref name="groupStart"/> marks where the system entries begin (a divider is drawn
        /// before them); anything outside 1..count-1 means no group.
        /// </summary>
        public DockLayout(int count, int screenW, int screenH, int windowW, bool raised, int groupStart)
            : this(count, screenW, screenH, windowW, raised, groupStart, false) { }

        /// <param name="belowBand">Room for a hint under the apps pill as well (see <see cref="BelowBand"/>).</param>
        public DockLayout(int count, int screenW, int screenH, int windowW, bool raised, int groupStart, bool belowBand)
        {
            if (count < 1) throw new ArgumentOutOfRangeException("count");
            if (screenW < 640 || screenH < 360) throw new ArgumentOutOfRangeException("screen");
            Count = count; ScreenW = screenW; ScreenH = screenH;
            GroupStart = groupStart > 0 && groupStart < count ? groupStart : -1;
            AppCount = GroupStart < 0 ? count : GroupStart;
            PinnedCount = count - AppCount;
            AppsW = AppCount * Icon + (AppCount - 1) * Gap;
            PinnedW = PinnedCount == 0 ? 0 : PillItemW;      // the pills are stacked in one column
            int fixedW = PinnedCount == 0 ? 0 : GroupGap + PinnedW;
            ContentW = AppsW + fixedW;
            int maxPill = Math.Min(MaxPillW, screenW - 2 * Margin - 2 * ScreenSideGap);
            PillW = Math.Min(ContentW + 2 * PadX, maxPill);
            ViewportW = PillW - 2 * PadX - fixedW;
            PillH = PadTop + FocusIcon + LabelRow + PadBottom;
            WinW = PillW + 2 * Margin;
            if (windowW > WinW) { OffsetX = (windowW - WinW) / 2; WinW = windowW; }
            BelowBand = belowBand;
            WinH = PillH + 2 * Margin + HintH + (belowBand ? HintH : 0);
            Raised = raised;
            WinX = (screenW - WinW) / 2;
            WinY = screenH - WinH - BottomGap;
        }

        /// <summary>True when the apps do not fit their viewport; the pinned entries never move.</summary>
        public bool Scrolls { get { return AppsW > ViewportW; } }

        /// <summary>Window-relative x of the pill's left edge.</summary>
        public int Left { get { return Margin + OffsetX; } }

        /// <summary>Content-space centre of an app slot at fractional position <paramref name="pos"/> (before scrolling).</summary>
        public float CenterOf(float pos) { return Icon / 2f + pos * Pitch; }

        /// <summary>
        /// X of item <paramref name="i"/>'s centre relative to the start of the icon area: apps move with
        /// <paramref name="scroll"/>, pinned entries stand still after the apps' viewport and the group gap.
        /// </summary>
        public float ItemCenter(int i, float scroll)
        {
            if (GroupStart >= 0 && i >= GroupStart) return ViewportW + GroupGap + PillItemW / 2f;
            return CenterOf(i) - scroll;
        }

        /// <summary>
        /// Scroll offset that keeps <paramref name="focusPos"/> centred in the apps' viewport, clamped to the
        /// strip. Once the focus is on the pinned entries the apps rest where the last app left them.
        /// </summary>
        public float ScrollFor(float focusPos)
        {
            if (!Scrolls) return 0f;
            float f = focusPos > AppCount - 1 ? AppCount - 1 : focusPos;
            float s = CenterOf(f) - ViewportW / 2f;
            float max = AppsW - ViewportW;
            return s < 0f ? 0f : (s > max ? max : s);
        }

        /// <summary>The apps at least partly in view at <paramref name="scroll"/>: <paramref name="first"/>..<paramref name="last"/>.</summary>
        public void AppsInView(float scroll, out int first, out int last)
        {
            if (!Scrolls) { first = 0; last = AppCount - 1; return; }
            first = (int)Math.Floor(scroll / Pitch);
            if (scroll - first * Pitch >= Icon) first++;                       // only the gap after it shows
            last = (int)Math.Ceiling((scroll + ViewportW) / Pitch) - 1;
            if (first < 0) first = 0;
            if (last > AppCount - 1) last = AppCount - 1;
            if (last < first) last = first;
        }

        /// <summary>
        /// Item <paramref name="i"/>'s turn in the entrance cascade at <paramref name="scroll"/>: the apps in view from the left, then the
        /// pinned pills. Apps out of view take the turn of the nearest one in view, so a long row (or one opened scrolled to the
        /// focus) neither waits for the hidden icons nor brings the pills in after a pause.
        /// </summary>
        public int CascadeRank(int i, float scroll)
        {
            int first, last;
            AppsInView(scroll, out first, out last);
            if (i >= AppCount) return last - first + 1 + (i - AppCount);
            return i < first ? 0 : (i > last ? last - first : i - first);
        }

        /// <summary>The number of turns in the cascade at <paramref name="scroll"/> (the last item's rank plus one).</summary>
        public int CascadeLength(float scroll)
        {
            int first, last;
            AppsInView(scroll, out first, out last);
            return last - first + 1 + PinnedCount;
        }

        /// <summary>0..1: how strongly item <paramref name="i"/> is focused while the focus is at <paramref name="focusPos"/>.</summary>
        public static float Amount(float focusPos, int i)
        {
            float a = 1f - Math.Abs(focusPos - i);
            return a < 0f ? 0f : (a > 1f ? 1f : a);
        }

        /// <summary>Window-relative y of the pill's top edge (without the slide).</summary>
        public int Top { get { return Margin + (Lifted ? 0 : HintH); } }

        public int RowCenterY { get { return Top + PadTop + FocusIcon / 2; } }
        /// <summary>Middle of the sheet: the icon row without a name row, lower with one (the pinned pills and the divider sit here).</summary>
        public int SheetCenterY { get { return Top + PillH / 2; } }

        /// <summary>False (--no-motion): the selected icon neither grows nor rises; the glow and the ring alone mark it.</summary>
        public static bool Grow = true;
        /// <summary>False (--no-motion): the glow keeps <see cref="Design.GlowColor"/> for every icon instead of the icon's own colour.</summary>
        public static bool GlowFromIcon = Design.GlowFromIcon;

        public Box IconBox(int i, float focusPos, float scroll, int slide)
        {
            if (IsPinned(i))
            {
                // A pill does not grow; the glow behind it says it is focused.
                Box p;
                p.W = PillItemW; p.H = PillItemH;
                p.X = (int)Math.Round(Left + PadX + ItemCenter(i, scroll)) - PillItemW / 2;
                p.Y = PillTop(i) + slide;
                return p;
            }
            float amount = Grow ? Amount(focusPos, i) : 0f;
            // Even sizes only: an odd size would put the centre half a pixel off and the icon would wobble
            // sideways while it grows. FocusIcon - Icon is even (checked by the tests).
            int size = Icon + 2 * (int)Math.Round((FocusIcon - Icon) / 2f * amount);
            int cx = (int)Math.Round(Left + PadX + ItemCenter(i, scroll));
            Box b;
            b.W = size; b.H = size;
            b.X = cx - size / 2;
            b.Y = RowCenterY - size / 2 - (int)Math.Round(Design.Lift * amount) + slide;   // the selected icon rises
            return b;
        }

        /// <summary>
        /// The focus ring: the icon's box grown by the ring width on every side. The ring image is scaled with the
        /// box, so its corner radius stays the same percentage of the icon as the icon's own.
        /// </summary>
        public Box RingBox(int i, float focusPos, float scroll, int slide)
        {
            Box b = IconBox(i, focusPos, scroll, slide);
            b.X -= Design.RingW; b.Y -= Design.RingW; b.W += 2 * Design.RingW; b.H += 2 * Design.RingW;
            return b;
        }

        /// <summary>
        /// The glow does not travel: it is lit on the icon being left and on the icon being reached, and
        /// cross-fades between them. Returns the two items and the weight (0..1) of the second; the first
        /// has 1 minus that. At rest, or at either end of the strip, the second weight is 0.
        /// </summary>
        public void GlowAt(float focusPos, out int first, out int second, out float weightSecond)
        {
            float p = focusPos < 0f ? 0f : (focusPos > Count - 1 ? Count - 1 : focusPos);
            first = (int)p;
            second = first < Count - 1 ? first + 1 : first;
            weightSecond = second == first ? 0f : p - first;
        }

        /// <summary>Window-relative y of the top of pinned item <paramref name="i"/>: the pills are stacked and the stack is centred on the sheet.</summary>
        public int PillTop(int i)
        {
            int stackH = PinnedCount * PillItemH + (PinnedCount - 1) * PillItemGap;
            return SheetCenterY - stackH / 2 + (i - GroupStart) * (PillItemH + PillItemGap);
        }

        /// <summary>True for the pinned system entries after the divider (the oval pills).</summary>
        public bool IsPinned(int i) { return GroupStart >= 0 && i >= GroupStart; }

        /// <summary>Box of the glow around item <paramref name="i"/> (its final size; only its opacity changes); for a pinned pill, the pill's own box (the ice capsule).</summary>
        public Box GlowBox(int i, float scroll, int slide)
        {
            bool pill = IsPinned(i);
            int pad = pill ? 0 : HighlightPad;   // a pill's light is the ice capsule, exactly under it
            int iconSide = Grow ? FocusIcon : Icon;   // without growth the glow hugs the icon as it is
            int w = (pill ? PillItemW : iconSide) + 2 * pad;
            int h = (pill ? PillItemH : iconSide) + 2 * pad;
            int cx = (int)Math.Round(Left + PadX + ItemCenter(i, scroll));
            Box b;
            b.W = w; b.H = h;
            b.X = cx - w / 2;
            b.Y = (pill ? PillTop(i) - pad : RowCenterY - h / 2 - (Grow ? Design.Lift : 0)) + slide;   // the glow rises with the selected icon
            return b;
        }

        public Box PillBox(int slide)
        {
            Box b; b.X = Left; b.Y = Top + slide; b.W = PillW; b.H = PillH; return b;
        }

        /// <summary>The light rim: the pill grown by <see cref="Design.ShellBorderW"/> on every side, drawn under it (as in the 123 pad).</summary>
        public Box RimBox(int slide)
        {
            const int w = Design.ShellBorderW;
            Box b; b.X = Left - w; b.Y = Top - w + slide; b.W = PillW + 2 * w; b.H = PillH + 2 * w; return b;
        }

        /// <summary>Window-relative x of the centre of item <paramref name="item"/>'s label (under its icon).</summary>
        public int LabelCenterX(int item, float scroll)
        {
            return (int)Math.Round(Left + PadX + ItemCenter(item, scroll));
        }

        /// <summary>Window-relative left edge of an item's label: centred under its icon, kept inside the icon area of the pill.</summary>
        public int LabelLeft(int item, float scroll, int labelW)
        {
            int x = LabelCenterX(item, scroll) - labelW / 2;
            int min = Left + PadX, max = Left + PadX + LabelAreaW - labelW;
            if (max < min) return min + (LabelAreaW - labelW) / 2;   // label wider than its area: centre it
            return x < min ? min : (x > max ? max : x);
        }

        public int LabelTop(int slide) { return Top + PadTop + FocusIcon + LabelGap + slide; }

        /// <summary>The widest a name may be: the icon area of the pill. A longer one ends in an ellipsis instead of leaving the bar.</summary>
        public int LabelMaxW { get { return Math.Max(1, LabelAreaW); } }
        /// <summary>Where names may go: the apps only when there are pinned pills, which reach down into the name row.</summary>
        private int LabelAreaW { get { return PinnedCount > 0 ? ViewportW : PillW - 2 * PadX; } }

        /// <summary>
        /// Window-relative y of the hint capsule: above the pill on the apps page (which points up to the
        /// inputs), below it on the panel page (which points back down).
        /// </summary>
        public int HintTop(int slide)
        {
            int gap = HintH - CapsuleH;
            return (Lifted ? Top + PillH + gap : Top - gap - CapsuleH) + slide;
        }

        /// <summary>
        /// Window-relative y of a hint capsule under the pill, as far below it as <see cref="HintTop"/> keeps the
        /// up hint above it. On the apps page this needs <see cref="BelowBand"/>, or it falls outside the window.
        /// </summary>
        public int HintBelowTop(int slide) { return Top + PillH + (HintH - CapsuleH) + slide; }

        /// <summary>Window-relative x of a hint capsule of the given width: centred on the pill.</summary>
        public int HintLeft(int capsuleW) { return Left + (PillW - capsuleW) / 2; }

        /// <summary>The band under the bar: the focused tile's name starts at its left, where the first icon starts...</summary>
        public int NameLeft { get { return Left + PadX; } }
        /// <summary>Window-relative x of the clock of width <paramref name="w"/>: above the pinned pills, ending where the hints under the bar end
        /// (<see cref="ClockOnRight"/>), or above the first icon.</summary>
        public int ClockX(int w) { return ClockOnRight ? HintRight - w : NameLeft; }
        /// <summary>Window-relative y of the clock: in the band above the bar, centred like a hint capsule there. Only for a page that is not <see cref="Lifted"/>.</summary>
        public int ClockTop(int slide) { return HintTop(slide) + (CapsuleH - LabelH) / 2; }
        /// <summary>...and the hints (Source, Control center, the keys of Sources and All apps) end at its right, where the last entry ends.</summary>
        public int HintRight { get { return Left + PillW - PadX; } }
        /// <summary>Window-relative y of the name in the band under the bar, on the hints' line.</summary>
        public int NameTop(int slide) { return HintBelowTop(slide) + (CapsuleH - LabelH) / 2; }

        /// <summary>The hairline between the apps and the pinned system entries, centred in the group gap. It never scrolls.</summary>
        public Box DividerBox(float scroll, int slide)
        {
            Box b;
            b.W = DividerW; b.H = DividerH;
            b.X = Left + PadX + ViewportW + (GroupGap - DividerW) / 2;
            b.Y = SheetCenterY - DividerH / 2 + slide;
            return b;
        }

        /// <summary>Window-relative right edge of the clock, on the label row.</summary>
        public int ClockRight { get { return Left + PillW - PadX; } }

        /// <summary>
        /// The label always belongs under its icon, so the clock is the one that gives way: it is drawn
        /// only while it keeps <see cref="ClockGap"/> pixels away from the label box.
        /// </summary>
        public bool ClockClear(int labelX, int labelW, int clockW)
        {
            return labelX + labelW + ClockGap <= ClockRight - clockW;
        }

        /// <summary>Window-relative x range in which scrolled items are visible.</summary>
        public int ViewLeft { get { return Left + PadX; } }
        public int ViewRight { get { return Left + PadX + ViewportW; } }
    }
}
