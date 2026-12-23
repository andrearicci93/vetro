namespace Launcher.Core
{
    /// <summary>
    /// Wait for input_keyevent to exit successfully once before starting later calls in the background.
    /// This keeps held keys from blocking the UI. Neither outcome confirms receipt by an external device.
    /// </summary>
    internal sealed class KeyToolRun
    {
        /// <summary>Appended to a call started in the background (the form ListWatch uses): nothing is waited for or written.</summary>
        public const string Detach = " >/dev/null 2>&1 &";

        private bool _works;

        /// <summary>A call has answered 0 while it was waited for: the next ones go to the background.</summary>
        public bool Works { get { return _works; } }

        /// <summary>The shell line for <paramref name="line"/> (the tool and its key): waited for until the tool has worked once.</summary>
        public string Command(string line) { return _works ? line + Detach : line; }

        /// <summary>
        /// The exit code of the line <see cref="Command"/> gave (<paramref name="detached"/>: it was the background form). True for zero.
        /// In the background this only says the shell started.
        /// </summary>
        public bool Passed(int rc, bool detached)
        {
            if (rc == 0 && !detached) _works = true;
            return rc == 0;
        }
    }
}
