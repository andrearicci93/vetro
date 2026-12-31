# Double-press Home

In **Vetro UI → Launcher → Home and sources**, enable **Double-press Home** and save the action.
Double press is off by default and works while the Vetro overlay is enabled.
The first press shows or hides the overlay immediately. A second press within
350 ms opens the selected destination after the overlay closes.

Choose **Use Home shortcut** to open the Home tile's destination, which is
Samsung Home by default. Choose **Choose a different app** to select an installed,
enabled app independently of that tile. The tile itself is configured separately
where Home shortcut customization is available.

Two physical presses must come from the same input device, with a release
between them. Holding Home, repeated events and window echoes do not complete a
double press. Other keys, input reconnection, catalog reloads and settings changes
reset an unfinished pair. Home commands sent by name act as single presses.

Settings apply to the running launcher without restarting it. Save waits for the
launcher to confirm the new setting before storing it. A failed change attempts
to restore the previous setting and reports any recovery failure. With the
overlay off, settings are saved for its next start. Double press is inactive in
Custom launcher mode.
