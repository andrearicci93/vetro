using Launcher.Core;

namespace Launcher.Tests
{
    internal static class WindowHandoffTests
    {
        public static void Run()
        {
            T.Run("NavigationInput: normalizes KEY_BACK (158) and KEY_SELECT (353) with echo deduplication", () =>
            {
                var nav = new NavigationInput();
                T.Eq(nav.Press(158, true, 1.0), "XF86Back", "158 maps to XF86Back");
                T.True(nav.IsEcho("XF86Back", 1.02), "Evas XF86Back echo is consumed");
                T.True(!nav.IsEcho("XF86Back", 1.03), "second XF86Back is not an echo");

                T.Eq(nav.Press(353, true, 2.0), "Return", "353 maps to Return");
                T.True(nav.IsEcho("Return", 2.02), "Evas Return echo is consumed");
                T.True(!nav.IsEcho("Select", 2.03), "second Select is not an echo");

                T.True(nav.Press(158, false, 3.0) == null, "inactive dock ignores 158");
            });

            T.Run("BackRelease: LeaveTasks target waits for release and resets cleanly", () =>
            {
                var br = new BackRelease();
                T.True(!br.Press("Up", 10.0, BackReleaseTarget.LeaveTasks), "Up does not wait for BackRelease");

                T.True(br.Press("XF86Back", 10.0, BackReleaseTarget.LeaveTasks), "XF86Back arms LeaveTasks target");
                T.Eq(br.Target, BackReleaseTarget.LeaveTasks, "Target is LeaveTasks");
                BackReleaseTarget target;
                T.True(br.WindowRelease("XF86Back", out target), "WindowRelease completes");
                T.Eq(target, BackReleaseTarget.LeaveTasks, "WindowRelease returns LeaveTasks");
                T.Eq(br.Target, BackReleaseTarget.HideDock, "Target resets to HideDock after release");

                T.True(br.Press("XF86Back", 20.0, BackReleaseTarget.LeaveTasks), "Press arms LeaveTasks");
                br.KernelRelease(20.02);
                T.True(!br.TryTakeDue(20.10, out target), "not due inside kernel grace");
                T.True(br.TryTakeDue(20.18, out target), "TryTakeDue fires after kernel grace");
                T.Eq(target, BackReleaseTarget.LeaveTasks, "TryTakeDue returns LeaveTasks");
                T.True(!br.Pending, "TryTakeDue clears Pending");
                T.Eq(br.Target, BackReleaseTarget.HideDock, "TryTakeDue resets Target");

                T.True(br.Press("Escape", 30.0, BackReleaseTarget.LeaveTasks), "Escape arms LeaveTasks");
                br.Cancel();
                T.Eq(br.Target, BackReleaseTarget.HideDock, "Cancel resets Target");
            });

            T.Run("WindowHandoff: overlapping Dock/Tasks swaps, reversals, and close/destroy cleanup", () =>
            {
                var h = new WindowHandoff();
                DockWindowKind reactivate, hide;

                h.BeginSwap(DockWindowKind.Tasks, DockWindowKind.Dock);
                T.True(h.Pending, "pending during OpenTasks handoff");
                h.Complete(out reactivate, out hide);
                T.Eq(reactivate, DockWindowKind.Tasks, "OpenTasks reactivates Tasks");
                T.Eq(hide, DockWindowKind.Dock, "OpenTasks hides Dock after delay");
                T.True(!h.Pending, "Complete clears Pending");

                h.BeginSwap(DockWindowKind.Dock, DockWindowKind.Tasks);
                h.Complete(out reactivate, out hide);
                T.Eq(reactivate, DockWindowKind.Dock, "LeaveTasks reactivates Dock");
                T.Eq(hide, DockWindowKind.Tasks, "LeaveTasks hides Tasks after delay");

                h.BeginSwap(DockWindowKind.Tasks, DockWindowKind.Dock);
                h.BeginSwap(DockWindowKind.Dock, DockWindowKind.Tasks);
                h.Complete(out reactivate, out hide);
                T.Eq(reactivate, DockWindowKind.Dock, "reversal reactivates Dock");
                T.Eq(hide, DockWindowKind.Tasks, "reversal hides Tasks, not Dock");

                h.BeginSwap(DockWindowKind.Dock, DockWindowKind.Tasks);
                h.BeginActivateOnly(DockWindowKind.Dock);
                h.Complete(out reactivate, out hide);
                T.Eq(reactivate, DockWindowKind.Dock, "BeginActivateOnly keeps Dock incoming");
                T.Eq(hide, DockWindowKind.Tasks, "BeginActivateOnly preserves Tasks outgoing hide");

                h.BeginSwap(DockWindowKind.Tasks, DockWindowKind.Dock);
                h.BeginActivateOnly(DockWindowKind.Dock);
                h.Complete(out reactivate, out hide);
                T.Eq(reactivate, DockWindowKind.Dock, "BeginActivateOnly reactivates Dock");
                T.Eq(hide, DockWindowKind.None, "BeginActivateOnly never hides newly shown Dock");

                h.BeginSwap(DockWindowKind.Dock, DockWindowKind.Tasks);
                T.Eq(h.CancelOnClose(DockWindowKind.Dock), DockWindowKind.Tasks, "CancelOnClose hides transparent Tasks while Dock fades");
                T.True(!h.Pending, "CancelOnClose clears Pending");

                h.BeginSwap(DockWindowKind.Dock, DockWindowKind.Tasks);
                h.CancelForDestroyed(DockWindowKind.Tasks);
                T.Eq(h.Incoming, DockWindowKind.Dock, "CancelForDestroyed keeps Dock incoming");
                T.Eq(h.Outgoing, DockWindowKind.None, "CancelForDestroyed clears Tasks outgoing");
            });
        }
    }
}
