
### Interrupted saves and snapshots

If a save loses its response, Daily Check-In checks the server copy of that date before you can try another write. It only confirms an ambiguous save when the entry's revision advanced and its contents match. If a different version was saved, copy your open draft before reopening the newest version. If the server acknowledged the save but couldn't return or reload the entry, another tap checks it without writing.

The private JSON download keeps the same array format. It is a last-synced snapshot, with its UTC timestamp shown next to the button and in the filename. Exporting does not write to your journal.

Run `node tests/daily_checkin_save_recovery.mjs` for the isolated save-recovery checks. The synthetic browser suite also checks draft preservation and snapshot downloads.
