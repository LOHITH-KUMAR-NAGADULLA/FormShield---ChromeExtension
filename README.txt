INSTALL
1. Unzip FormShield.zip.
2. Chrome > chrome://extensions > turn on Developer mode > Load unpacked > choose the folder.
3. Reload any tab that was already open. Click the Form Shield icon to open Saved Forms.

MANUAL TEST CHECKLIST (do this in your Chrome)
- Type in a form, refresh: banner appears; Restore fills the fields.
- Close the tab, then quit and reopen Chrome: same result.
- Multi-step and dynamic forms: later-step fields fill in when they appear.
- Go offline, type, refresh when back online: data is still there (saving is local).
- Login/registration: passwords must stay empty.
- Saved Forms: search, filter, sort, Restore, Delete, Clear all, each setting.

LIMITS
- Backups are keyed by origin + path (query string and #hash are ignored).
- A crash can lose roughly the last half second of typing.
- Sensitive-field detection is pattern based; add your own excluded words.
- Encryption does not protect against someone who controls your browser profile.
- Custom non-HTML widgets (contenteditable, div dropdowns), shadow DOM fields and
  chrome:// pages are not covered. Incognito is never saved.
- Backups are kept after submit (a submit can fail) until expiry or deletion.
