using System;
using System.Collections.Generic;
using Tuner.Core;
using Tuner.Native;

namespace Tuner.Ui
{
    /// <summary>
    /// The progress row of the Banner and Info: start time at the left end of the line, end time right-aligned to its right end, the track
    /// (bar.png, white .22), the progress with its head (progress.png) and "N min left" above the head. Where the label goes and which time gives
    /// way to it is <see cref="ProgressRow"/>. Every text has the halo; a time that gives way goes to alpha 0 with its halo.
    /// </summary>
    internal sealed class ProgressView
    {
        public const int TimeSize = 26, ProgressH = 32, HeadAbove = 13;   // the progress picture is 32 px tall, its line 13 px below its top
        private readonly IntPtr _start, _end, _left, _prog;
        private readonly Chip _track;

        public ProgressView(Surface s)
        {
            _track = s.Bar();
            _prog = s.Progress();
            _start = s.HaloText(TimeSize, Theme.VeilMuted, Theme.Font500);
            _end = s.HaloText(TimeSize, Theme.VeilMuted, Theme.Font500);
            _left = s.HaloText(TimeSize, Theme.TextMain, Theme.Font600);
        }

        /// <summary>The row's parts by the mock-up's names: the times, the label, the track and the progress.</summary>
        public void AddParts(IDictionary<string, Part> to)
        {
            to["tstart"] = new Part(_start, TimeSize, true); to["tend"] = new Part(_end, TimeSize, true); to["tleft"] = new Part(_left, TimeSize, true);
            to["track"] = new Part(_track.Obj, 0, false); to["prog"] = new Part(_prog, 0, false);
        }

        /// <param name="timesTop">The line-box top of the times and the label (the mock-up's y).</param>
        /// <param name="lineY">The top of the 6 px line.</param>
        public void Set(int x0, int x1, int timesTop, int lineY, string start, string end, string left, double fraction)
        {
            int y = Theme.TopOf(timesTop, TimeSize, Theme.HaloPad);
            Texts.Set(_start, start);
            Texts.Set(_end, end);
            Texts.Set(_left, left);
            int startW = Texts.Advance(_start), endW = Texts.Advance(_end);
            int leftW = string.IsNullOrEmpty(left) ? 0 : Texts.Advance(_left);
            ProgressRow r = ProgressRow.Of(x0, x1, fraction, startW, endW, leftW);
            Theme.TintHalo(_start, r.HideStart ? 0 : Theme.VeilMuted);
            Theme.TintHalo(_end, r.HideEnd ? 0 : Theme.VeilMuted);
            Theme.TintHalo(_left, Theme.TextMain);
            Theme.MoveHalo(_start, x0, y);
            Theme.MoveHalo(_end, x1 - endW, y);
            Theme.MoveHalo(_left, r.LeftX, y);
            _track.SetRect(x0, lineY, x1 - x0, 6);
            _track.SetWhite(Theme.RimAlpha);
            Efl.evas_object_move(_prog, x0, lineY - HeadAbove);
            Efl.evas_object_resize(_prog, r.ProgressW, ProgressH);
            Efl.evas_object_show(_prog);
        }

        /// <summary>No programme: no times, no line (an empty line would say "0%").</summary>
        public void Clear()
        {
            Texts.Set(_start, "");
            Texts.Set(_end, "");
            Texts.Set(_left, "");
            _track.SetWhite(0);
            Efl.evas_object_hide(_prog);
        }
    }

    /// <summary>
    /// The channel Banner, in the bottom-left corner on the veil (no card): the big number, the name beside it with the logo at the right end
    /// of the block, under the name what is on air, then the progress row across the block (x 96..936). The number always stands on the baseline of the
    /// second line (the programme, or "No programme information"), also while that line is still empty: nothing moves when the programme arrives.
    /// Until then the second line and the progress row are empty; if the daemon has none the second line says so quietly.
    /// </summary>
    internal sealed class BannerView : IStage
    {
        private const int X0 = 96, X1 = 936, LogoSize = 72, LogoGap = 24, LogoTop = 818, NumGap = 30;
        private const int NumSize = 128, NameSize = 56, NameTop = 822, TitleSize = 32, TitleTop = 890, NoneSize = 30;
        private const int TimesTop = 946, LineY = 992;
        private readonly Surface _s;
        private readonly Veil _veil;
        private readonly IntPtr _num, _name, _title, _none;
        private readonly ProgressView _progress;
        private readonly Logo _logo;
        private int _nameX;
        private string _nameText = "";

        public BannerView(Surface s, Veil veil)
        {
            _s = s; _veil = veil;
            _logo = s.Logo();
            _num = s.HaloText(NumSize, Theme.TextMain, Theme.Font200);
            _name = s.HaloText(NameSize, Theme.TextMain, Theme.Font600);
            _title = s.HaloText(TitleSize, Theme.VeilTitle, Theme.Font500);
            _none = s.HaloText(NoneSize, Theme.VeilFaint, Theme.Font500);
            Texts.Set(_none, "No programme information");
            _progress = new ProgressView(s);
            _parts["num"] = new Part(_num, NumSize, true); _parts["name"] = new Part(_name, NameSize, true);
            _parts["title"] = new Part(_title, TitleSize, true); _parts["none"] = new Part(_none, NoneSize, true);
            _parts["logo"] = new Part(_logo.Obj, 0, false);
            _progress.AddParts(_parts);
        }

        private readonly Dictionary<string, Part> _parts = new Dictionary<string, Part>();
        public Surface Surface { get { return _s; } }
        public IEnumerable<KeyValuePair<string, Part>> Parts { get { return _parts; } }
        public bool GroupFade { get { return false; } }

        public bool Visible { get { return _s.Visible; } }
        public void Hide() { _s.Hide(); _veil.SetBanner(false); }

        /// <summary>
        /// The channel; the programme rows are emptied until <see cref="SetProgram"/> or <see cref="SetNoProgram"/> fills them.
        /// <paramref name="room"/> keeps the right end of the name's row for the logo (the TV has logos to show): the name gives way to it, whether or not this channel has one.
        /// </summary>
        public void ShowChannel(string number, string name, string logo = null, bool room = false)
        {
            Texts.Set(_num, number);
            _nameX = X0 + Texts.Advance(_num) + NumGap;
            _nameText = name;
            SetLogo(logo, room);
            Texts.Set(_title, "");
            Efl.evas_object_hide(_none);
            _progress.Clear();
            PlaceNumber();
            _veil.SetBanner(true);
            _s.Show();
        }

        /// <summary>Puts the logo (file path, or null for none) at the right end of the name's row and fits the name to what is left.</summary>
        public void SetLogo(string logo, bool room)
        {
            Surface.SetFitted(_name, _nameText, (room ? X1 - LogoSize - LogoGap : X1) - _nameX);
            Theme.MoveHalo(_name, _nameX, Theme.TopOf(NameTop, NameSize, Theme.HaloPad));
            if (logo != null) _logo.Show(logo, X1 - LogoSize, LogoTop, LogoSize); else _logo.Hide();
        }

        /// <summary>The number on the baseline of the second line, whether that line is filled or not: the block does not jump when the programme is read.</summary>
        private void PlaceNumber() { Theme.MoveHalo(_num, X0, Theme.TopFor(Theme.Baseline(TitleTop, TitleSize), NumSize, Theme.HaloPad)); }

        /// <summary>Title (may be empty), start and end time, time left and progress (0..1) of the programme on air on this channel.</summary>
        public void SetProgram(string title, string start, string end, string left, double fraction)
        {
            Efl.evas_object_hide(_none);
            Surface.SetFitted(_title, title ?? "", X1 - _nameX);
            Theme.MoveHalo(_title, _nameX, Theme.TopOf(TitleTop, TitleSize, Theme.HaloPad));
            _progress.Set(X0, X1, TimesTop, LineY, start, end, left, fraction);
            PlaceNumber();
        }

        public void SetNoProgram()
        {
            Texts.Set(_title, "");
            Surface.SetFitted(_none, "No programme information", X1 - _nameX);
            Theme.MoveHalo(_none, _nameX, Theme.TopFor(Theme.Baseline(TitleTop, TitleSize), NoneSize, Theme.HaloPad));   // on the programme's baseline
            Efl.evas_object_show(_none);
            _progress.Clear();
            PlaceNumber();
        }
    }

    /// <summary>
    /// The channel list (OK), right side, centred on the screen's height: eleven rows around the selection, on a panel of the osd 123's
    /// material (radius 40, no shadow). The selected row is one ice capsule with its number and name in slate; the numbers are right-aligned.
    /// </summary>
    internal sealed class ListView
    {
        public const int Rows = 11, RowH = 64, X = 1284, W = 540, Pad = 24, LogoSize = 44, H = Rows * RowH + 2 * Pad, Y = 540 - H / 2;
        private const int NumRight = X + 92;
        private readonly Surface _s;
        private readonly Chip _focus;
        private readonly IntPtr[] _num = new IntPtr[Rows], _name = new IntPtr[Rows];
        private readonly Logo[] _logo = new Logo[Rows];
        private readonly IntPtr _title, _sub, _rule;  // the header: source, then its channel count, as on the Control Center cards
        private readonly IntPtr _guideHint;           // the only footer item: hold Guide for sources
        private const int HeaderH = 70, HeaderBase = 35;

        public ListView(Surface s)
        {
            _s = s;
            s.Panel().SetRect(X, Y, W, H, 40);
            _focus = s.Cap();
            for (int i = 0; i < Rows; i++) { _logo[i] = s.Logo(); _num[i] = s.Text(32, Theme.TextMuted); _name[i] = s.Text(32, Theme.TextMain); }
            _title = s.Text(30, Theme.TextMain);
            _sub = s.Text(22, Theme.TextMuted);
            _rule = s.Line(X + Pad, Y + Pad + HeaderH, W - 2 * Pad, 1, 40);
            _guideHint = s.Text(22, Theme.TextMuted);
            Texts.Set(_guideHint, "Hold Guide \u2014 sources");
            Efl.evas_object_move(_guideHint, X + W - Pad - Texts.Advance(_guideHint), Theme.TopFor(Y + H - 38, 22));
            Efl.evas_object_hide(_title); Efl.evas_object_hide(_sub); Efl.evas_object_hide(_rule); Efl.evas_object_hide(_guideHint);
        }

        public bool Visible { get { return _s.Visible; } }
        public void Hide() { _s.Hide(); }

        /// <param name="logo">The logo file of a channel (null for none); <paramref name="room"/> keeps a column for it in every row.</param>
        public void Draw(ChannelList list, int selected, Func<Channel, string> logo = null, bool room = false, string source = null, bool holdHint = true)
        {
            bool header = !string.IsNullOrEmpty(source);
            if (header)
            {
                Texts.Set(_title, source);
                Texts.Set(_sub, list.Count + (list.Count == 1 ? " Channel" : " Channels"));
                int baseline = Y + Pad + HeaderBase;
                Efl.evas_object_move(_title, X + Pad, Theme.TopFor(baseline, 30));
                Efl.evas_object_move(_sub, X + Pad + Texts.Advance(_title) + 18, Theme.TopFor(baseline, 22));
                Efl.evas_object_show(_title); Efl.evas_object_show(_sub); Efl.evas_object_show(_rule);
                if (holdHint) Efl.evas_object_show(_guideHint); else Efl.evas_object_hide(_guideHint);
            }
            else
            {
                Efl.evas_object_hide(_title); Efl.evas_object_hide(_sub); Efl.evas_object_hide(_rule); Efl.evas_object_hide(_guideHint);
            }
            int rows = header ? (holdHint ? Rows - 2 : Rows - 1) : Rows;   // no hold hint: use its row for a channel instead of leaving a gap
            int firstY = Y + Pad + (header ? HeaderH + 8 : 0);
            int top = Math.Max(0, Math.Min(selected - rows / 2, list.Count - rows));
            for (int r = 0; r < Rows; r++)
            {
                int idx = top + r;
                if (r >= rows || idx >= list.Count) { Efl.evas_object_hide(_num[r]); Efl.evas_object_hide(_name[r]); _logo[r].Hide(); continue; }
                Efl.evas_object_show(_num[r]); Efl.evas_object_show(_name[r]);
                Channel c = list[idx];
                int y = firstY + r * RowH;
                bool sel = idx == selected;
                if (sel) { _focus.SetRect(X + 16, y + 2, W - 32, RowH - 4); _focus.SetRadius((RowH - 4) / 2); _focus.SetTint(Theme.Ice, Theme.FocusAlpha); }
                Texts.Set(_num[r], c.Major.ToString());
                if (sel) Theme.TintText(_num[r], Theme.Slate, 255); else Theme.TintText(_num[r], 0xFFFFFF, Theme.TextMuted);
                if (sel) Theme.TintText(_name[r], Theme.Slate, 255); else Theme.TintText(_name[r], 0xFFFFFF, Theme.TextMain);
                int nameX = room ? X + 172 : X + 150;
                Surface.SetFitted(_name[r], c.Name, X + W - 40 - nameX);
                int ty = Theme.TopForCentre(y, RowH, 32);                         // capitals centred in the row (Evas metrics, not a measured offset)
                Efl.evas_object_move(_num[r], NumRight - Texts.Advance(_num[r]), ty);
                Efl.evas_object_move(_name[r], nameX, ty);
                string file = logo == null ? null : logo(c);
                if (file != null) _logo[r].Show(file, X + 114, y + (RowH - LogoSize) / 2, LogoSize); else _logo[r].Hide();
            }
            _s.Show();
        }
    }

    /// <summary>
    /// The source / channel-filter panel opened by holding Guide: the TV's sources, then Samsung's channel-list filters three to a
    /// line, then an Edit Channels button, on the same material as the channel list. The focused capsule is ice with slate text;
    /// the whole focus is one index into the grid that SourcePicker navigates. The panel grows with the number of filter lines.
    /// </summary>
    internal sealed class SourcePanelView
    {
        private const int X = 1284, W = 540, Pad = 24, Gap = 10, ChipH = 52;
        private const int TextPad = 16, ChipText = 20, Check = 24, SectionTitle = 24;   // pill text padding, tick, section headings
        private const int SectionGap = 50, TitleStep = 30, ButtonGap = 34;   // space above each section title, and above the button
        private const int HeaderH = 70, HeaderBase = 35, ScreenH = 1080;
        private const int MaxSources = 6, MaxFilters = 12;                   // at most four lines of three filters
        private readonly Surface _s;
        private readonly Panel _panel;
        private readonly Chip[] _sourceChip = new Chip[MaxSources], _filterChip = new Chip[MaxFilters];
        private readonly IntPtr[] _sourceLabel = new IntPtr[MaxSources], _filterLabel = new IntPtr[MaxFilters];
        private readonly IntPtr _title, _sub, _rule, _sourceTitle, _filterTitle;
        private readonly Chip _edit;
        private readonly IntPtr _editLabel, _checkSource, _checkFilter;
        private int _y, _h;

        public SourcePanelView(Surface s)
        {
            _s = s;
            _panel = s.Panel();
            _title = s.Text(30, Theme.TextMain);
            _sub = s.Text(22, Theme.TextMuted);
            _rule = s.Line(X + Pad, 0, W - 2 * Pad, 1, 40);
            Texts.Set(_title, "Source & channels");
            Texts.Set(_sub, "OK to apply");
            _sourceTitle = s.Text(SectionTitle, Theme.TextMuted);
            _filterTitle = s.Text(SectionTitle, Theme.TextMuted);
            Texts.Set(_sourceTitle, "Tuner source");
            Texts.Set(_filterTitle, "Channel filter");
            for (int i = 0; i < MaxSources; i++)
            {
                _sourceChip[i] = s.Cap(); _sourceChip[i].SetRadius(ChipH / 2);
                _sourceLabel[i] = s.Text(ChipText, Theme.TextMain);
            }
            for (int i = 0; i < MaxFilters; i++)
            {
                _filterChip[i] = s.Cap(); _filterChip[i].SetRadius(ChipH / 2);
                _filterLabel[i] = s.Text(ChipText, Theme.TextMain);
            }
            _edit = s.Cap(); _edit.SetRadius(28);
            _editLabel = s.Text(24, Theme.TextMain);
            Texts.Set(_editLabel, "Edit Channels");
            _checkSource = s.Picture("out_check");                    // the ticks of the Control Center's Picture-mode card
            _checkFilter = s.Picture("out_check");
            Efl.evas_object_hide(_checkSource); Efl.evas_object_hide(_checkFilter);
            Efl.evas_object_show(_title); Efl.evas_object_show(_sub); Efl.evas_object_show(_rule);
            Efl.evas_object_show(_sourceTitle); Efl.evas_object_show(_filterTitle);
        }

        public bool Visible { get { return _s.Visible; } }
        public void Hide() { _s.Hide(); }

        /// <summary>Draws what the TV reported, with each row fitted into lines of three; the tick marks the applied choice, the ice capsule the focus.</summary>
        public void Draw(int selected, int activeSource, int activeFilter, string[] sourceNames, string[] typeNames)
        {
            int perLine = SourcePicker.PerLine;
            int sourceLines = Math.Max(1, (sourceNames.Length + perLine - 1) / perLine);
            int filterLines = Math.Max(1, (typeNames.Length + perLine - 1) / perLine);
            int sourceTitleY = Pad + HeaderH + SectionGap, sourceChipY = sourceTitleY + TitleStep;
            int filterTitleY = sourceChipY + sourceLines * ChipH + (sourceLines - 1) * Gap + SectionGap;
            int filterChipY = filterTitleY + TitleStep;
            int editY = filterChipY + filterLines * ChipH + (filterLines - 1) * Gap + ButtonGap;
            _h = editY + 56 + Pad;
            _y = (ScreenH - _h) / 2;
            _panel.SetRect(X, _y, W, _h, 40);

            int baseline = _y + Pad + HeaderBase;
            Efl.evas_object_move(_title, X + Pad, Theme.TopFor(baseline, 30));
            Efl.evas_object_move(_sub, X + Pad + Texts.Advance(_title) + 18, Theme.TopFor(baseline, 22));
            Efl.evas_object_move(_rule, X + Pad, _y + Pad + HeaderH);
            Efl.evas_object_move(_sourceTitle, X + Pad, Theme.TopFor(_y + sourceTitleY, SectionTitle));
            Efl.evas_object_move(_filterTitle, X + Pad, Theme.TopFor(_y + filterTitleY, SectionTitle));

            int cw = (W - 2 * Pad - (perLine - 1) * Gap) / perLine;
            int wantSource = SourcePicker.WantSource(selected, sourceNames.Length);
            int wantFilter = SourcePicker.TypeFilter(selected, sourceNames.Length, typeNames.Length);
            Tick(_checkSource, activeSource >= 0 && activeSource < sourceNames.Length, activeSource == wantSource,
                X + Pad + (activeSource % perLine) * (cw + Gap) + cw - Check - 10,
                _y + sourceChipY + (activeSource / perLine) * (ChipH + Gap) + (ChipH - Check) / 2);
            Tick(_checkFilter, activeFilter >= 0 && activeFilter < typeNames.Length, activeFilter == wantFilter,
                X + Pad + (activeFilter % perLine) * (cw + Gap) + cw - Check - 10,
                _y + filterChipY + (activeFilter / perLine) * (ChipH + Gap) + (ChipH - Check) / 2);
            for (int i = 0; i < MaxSources; i++)
                Place(_sourceChip[i], _sourceLabel[i], i < sourceNames.Length ? sourceNames[i] : null,
                    i, cw, _y + sourceChipY, ChipText, wantSource == i);
            for (int i = 0; i < MaxFilters; i++)
                Place(_filterChip[i], _filterLabel[i], i < typeNames.Length ? typeNames[i] : null,
                    i, cw, _y + filterChipY, ChipText, wantFilter == i);
            bool onButton = SourcePicker.IsEdit(selected, sourceNames.Length, typeNames.Length);
            if (onButton) { _edit.SetTint(Theme.Ice, Theme.FocusAlpha); Theme.TintText(_editLabel, Theme.Slate, 255); }
            else { _edit.SetWhite(Theme.KeyAlpha); Theme.TintText(_editLabel, 0xFFFFFF, Theme.TextMain); }
            _edit.SetRect(X + Pad + 4, _y + editY, W - 2 * Pad - 8, 56);
            Efl.evas_object_move(_editLabel, X + Pad + 24, Theme.TopForCentre(_y + editY, 56, 24));
            Efl.evas_object_show(_edit.Obj); Efl.evas_object_show(_editLabel);
            _s.Show();
        }

        /// <summary>The tick of the active choice: it stays on that pill while the ice focus moves with the arrows.</summary>
        private static void Tick(IntPtr image, bool show, bool onFocus, int x, int y)
        {
            if (!show) { Efl.evas_object_hide(image); return; }
            Theme.TintText(image, onFocus ? Theme.Slate : 0xFFFFFF, 255);   // slate on the ice capsule, white on a plain one
            Efl.evas_object_move(image, x, y);
            Efl.evas_object_resize(image, Check, Check);
            Efl.evas_object_show(image);
        }

        /// <summary>One capsule at its place in the three-wide grid, or hidden when the TV has no option for it.</summary>
        private static void Place(Chip chip, IntPtr label, string name, int index, int cw, int top, int size, bool focused)
        {
            if (name == null) { Efl.evas_object_hide(chip.Obj); Efl.evas_object_hide(label); return; }
            int x = X + Pad + (index % SourcePicker.PerLine) * (cw + Gap);
            int y = top + (index / SourcePicker.PerLine) * (ChipH + Gap);
            if (focused) { chip.SetTint(Theme.Ice, Theme.FocusAlpha); Theme.TintText(label, Theme.Slate, 255); }
            else { chip.SetWhite(Theme.KeyAlpha); Theme.TintText(label, 0xFFFFFF, Theme.TextMain); }
            chip.SetRect(x, y, cw, ChipH);
            Surface.SetFitted(label, name, cw - 2 * TextPad - Check - 6);  // text padding on both sides, plus room for the tick
            Efl.evas_object_move(label, x + TextPad, Theme.TopForCentre(y, ChipH, size));
            Efl.evas_object_show(chip.Obj); Efl.evas_object_show(label);
        }
    }

    /// <summary>
    /// The Channel pad (the remote has no digit keys): what is typed, the name of that channel, and a 4x3 grid, on the right, centred on the
    /// screen's height, on a panel of the osd 123's material (radius 40, no shadow). The keys are capsules (white .14); the selected one is the
    /// ice capsule with its label in slate.
    /// </summary>
    internal sealed class PadView
    {
        private const int X = 1284, W = 540, Pad = 34, KeyW = 148, KeyH = 76, Gap = 14, GridY = 232, H = 232 + 4 * 76 + 3 * 14 + 38, Y = 540 - H / 2;
        // Baselines of the three lines above the keys, from the panel's top (the mock-up's). Placed by baseline: Evas's ascent is taller than the
        // font's own (see TextMetrics), so a plain y left the heading 3 px and the typed number 7 px lower than drawn.
        private const int TitleBase = 54, TypedBase = 133, PreviewBase = 192;
        private readonly Surface _s;
        private readonly IntPtr _title, _typed, _preview;
        private readonly Logo _logo;
        private readonly Chip[] _key = new Chip[NumberEntry.Rows * NumberEntry.Cols];
        private readonly IntPtr[] _label = new IntPtr[NumberEntry.Rows * NumberEntry.Cols];
        private readonly Chip _focus;

        public PadView(Surface s)
        {
            _s = s;
            s.Panel().SetRect(X, Y, W, H, 40);
            _title = s.Text(26, Theme.TextMuted);
            Texts.Set(_title, "Channel number");
            Efl.evas_object_move(_title, X + Pad, Theme.TopFor(Y + TitleBase, 26));
            _typed = s.Text(76, Theme.TextMain);
            Efl.evas_object_move(_typed, X + Pad, Theme.TopFor(Y + TypedBase, 76));
            _preview = s.Text(28, Theme.TextMuted);
            _logo = s.Logo();
            Efl.evas_object_move(_preview, X + Pad, Theme.TopFor(Y + PreviewBase, 28));
            for (int i = 0; i < _key.Length; i++)
            {
                int r = i / NumberEntry.Cols, c = i % NumberEntry.Cols;
                _key[i] = s.Cap();
                _key[i].SetRect(Left(c), Top(r), KeyW, KeyH);
                _key[i].SetRadius(KeyH / 2);
            }
            _focus = s.Cap();
            _focus.SetRadius(KeyH / 2);
            for (int i = 0; i < _label.Length; i++)
            {
                string t = NumberEntry.Label(i / NumberEntry.Cols, i % NumberEntry.Cols);
                _label[i] = s.Text(t.Length > 1 ? 28 : 40, Theme.TextMain);
                Texts.Set(_label[i], t);
                int r = i / NumberEntry.Cols, c = i % NumberEntry.Cols;
                Efl.evas_object_move(_label[i], Left(c) + (KeyW - Texts.Advance(_label[i])) / 2, Theme.TopForCentre(Top(r), KeyH, t.Length > 1 ? 28 : 40));   // capitals and digits centred on the key
            }
        }

        private static int Left(int col) { return X + Pad + col * (KeyW + Gap); }
        private static int Top(int row) { return Y + GridY + row * (KeyH + Gap); }

        public bool Visible { get { return _s.Visible; } }
        public void Hide() { _s.Hide(); }

        /// <summary>Redraws the pad. <paramref name="preview"/> is the name of the channel the typed number would go to ("" for none).</summary>
        public void Draw(NumberEntry e, string preview, string logo = null)
        {
            Texts.Set(_typed, e.Text.Length > 0 ? e.Text : "–");
            Surface.SetFitted(_preview, preview, W - 2 * Pad - (logo != null ? 52 : 0));
            Efl.evas_object_move(_preview, X + Pad + (logo != null ? 52 : 0), Theme.TopFor(Y + PreviewBase, 28));
            if (logo != null) _logo.Show(logo, X + Pad, Y + 158, 44); else _logo.Hide();
            int focus = e.Row * NumberEntry.Cols + e.Col;
            for (int i = 0; i < _key.Length; i++)
            {
                _key[i].SetWhite(i == focus ? 0 : Theme.KeyAlpha);              // the focus capsule takes the key's place
                if (i == focus) Theme.TintText(_label[i], Theme.Slate, 255); else Theme.TintText(_label[i], 0xFFFFFF, Theme.TextMain);
            }
            _focus.SetRect(Left(e.Col), Top(e.Row), KeyW, KeyH);
            _focus.SetTint(Theme.Ice, Theme.FocusAlpha);
            _s.Show();
        }
    }

    /// <summary>
    /// The Audio toast (Left), top right: two lines, Audio and Subtitles, on a panel of the osd 123's material (radius 40, no shadow). Each line is
    /// the remote key that changes it (Left, Down), its label (white .76) and its value (600, white). The line just changed is at full strength;
    /// the other is quieter (key .40, label .55, value .70). The panel's size and every column are fixed, so nothing moves whatever the values
    /// are or when they arrive: a value too long for its column is cut with an ellipsis.
    /// </summary>
    internal sealed class AudioToastView
    {
        public const int Right = 1920 - 96, Y = 96, PadX = 40, PadY = 20, RowH = 56, H = 2 * PadY + 2 * RowH, Radius = 40;
        // The value column fits "Italian (hard of hearing)" (335 px in SamsungOneUI 600 at 32) with a little to spare.
        public const int KeySize = 40, KeyGap = 16, LabelCol = 160, ValueW = 352, Size = 32;
        public const int W = PadX + KeySize + KeyGap + LabelCol + ValueW + PadX, X = Right - W;
        public const int KeyX = X + PadX, LabelX = KeyX + KeySize + KeyGap, ValueX = LabelX + LabelCol;
        /// <summary>Alphas of the line just changed and of the other one: key, label, value.</summary>
        public const int KeyOn = 217, LabelOn = 194, ValueOn = 255, KeyOff = 102, LabelOff = 140, ValueOff = 178;
        private readonly Surface _s;
        private readonly IntPtr[] _key = new IntPtr[2], _label = new IntPtr[2], _value = new IntPtr[2];

        public AudioToastView(Surface s)
        {
            _s = s;
            s.Panel().SetRect(X, Y, W, H, Radius);
            string[] keys = { "key_left", "key_down" }, labels = { "Audio", "Subtitles" };
            for (int i = 0; i < 2; i++)
            {
                int top = Y + PadY + i * RowH;
                _key[i] = s.Picture(keys[i]);
                Efl.evas_object_move(_key[i], KeyX, top + (RowH - KeySize) / 2);
                Efl.evas_object_resize(_key[i], KeySize, KeySize);
                Efl.evas_object_show(_key[i]);
                _label[i] = s.Text(Size, LabelOn, Theme.Font500);
                Texts.Set(_label[i], labels[i]);
                Efl.evas_object_move(_label[i], LabelX, Theme.TopForCentre(top, RowH, Size));   // capitals centred in the row; the value shares the baseline
                _value[i] = s.Text(Size, ValueOn, Theme.Font600);
                Efl.evas_object_move(_value[i], ValueX, Theme.TopForCentre(top, RowH, Size));
            }
        }

        public bool Visible { get { return _s.Visible; } }
        public void Hide() { _s.Hide(); }

        /// <param name="audio">The Audio line's value ("Italian", "English (2)", "Not available").</param>
        /// <param name="subtitles">The Subtitles line's value ("Off", "English", "None on this channel"...; "" while it is being read).</param>
        /// <param name="subtitlesChanged">Down changed the subtitles: their line is the full-strength one (otherwise the Audio line is).</param>
        public void Show(string audio, string subtitles, bool subtitlesChanged)
        {
            Surface.SetFitted(_value[0], audio ?? "", ValueW);
            Surface.SetFitted(_value[1], subtitles ?? "", ValueW);
            for (int i = 0; i < 2; i++)
            {
                bool on = (i == 1) == subtitlesChanged;
                int k = on ? KeyOn : KeyOff;
                Efl.evas_object_color_set(_key[i], k, k, k, k);
                Theme.TintText(_label[i], 0xFFFFFF, on ? LabelOn : LabelOff);
                Theme.TintText(_value[i], 0xFFFFFF, on ? ValueOn : ValueOff);
            }
            _s.Show();
        }
    }

    /// <summary>A one-line message, top right ("No channel 12"): the osd 123's capsule (rim and slate body, radius half the height), no shadow.</summary>
    internal sealed class ToastView
    {
        private const int Pad = 40, H = 72, Right = 1920 - 96, Y = 96, Size = 32;
        private readonly Surface _s;
        private readonly Panel _card;
        private readonly IntPtr _text;

        public ToastView(Surface s) { _s = s; _card = s.Panel(); _text = s.Text(Size, Theme.TextMain); }

        public bool Visible { get { return _s.Visible; } }
        public void Hide() { _s.Hide(); }

        public void Show(string text)
        {
            Texts.Set(_text, text);
            int w = Texts.Advance(_text) + 2 * Pad;
            _card.SetRect(Right - w, Y, w, H, H / 2);
            Efl.evas_object_move(_text, Right - w + Pad, Theme.TopForCentre(Y, H, Size));   // capitals centred in the capsule
            _s.Show();
        }
    }
}
