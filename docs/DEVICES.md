# Devices

Results of `test/devices/app.mote` (PLAN.md §18, phase 1 step 5). Each row is one device and
browser, with a YubiKey, the device's own passkey, or a synced passkey.

**How to run it.** `mote build test/devices/app.mote`, put `test/devices/dist/` on any HTTPS
host, open it on the device, press the buttons in order, and paste the report below. On iOS and
Android, also add it to the Home Screen and run it again from there.

**What must pass before the account system is built on it:** every line, and in particular
"both salts answered true" and "first salt same true, second salt same true" for each passkey.
If an iPhone, as an installed app, cannot return both PRF salts from one touch, stop: §4.3 of the
plan depends on it.

| Device | Browser | As an installed app | Authenticator | Crypto | PRF, both salts | Same each time | Notes |
|---|---|---|---|---|---|---|---|
| Mac (headless, CI) | Chrome | no | Chrome's virtual platform and USB authenticators, with PRF | pass | pass | pass | 2026-12-01. A simulation, not a real device. |
| A real phone (the owner's) | | | | pass | pass | pass | 2026-12-01, reported by the owner as working; which phone, browser and authenticator, and whether as an installed app, not yet recorded. Paste its report below to fill in its row. |
| iPhone | Safari | no | Face ID | | | | |
| iPhone | Safari | yes | Face ID | | | | |
| iPhone | Safari | yes | YubiKey (NFC or USB-C) | | | | |
| iPhone | Safari | yes | iCloud Keychain passkey from another device | | | | |
| Mac | Safari | no | Touch ID | | | | |
| Mac | Safari | no | YubiKey | | | | |
| Mac | Firefox | no | YubiKey | | | | |
| Mac | Chrome | no | Touch ID | | | | |
| Android | Chrome | no | Screen lock | | | | |
| Android | Chrome | yes | YubiKey | | | | |
| Windows | Edge or Chrome | no | Windows Hello | | | | |

## Mail push (phase 3 step 9)

Not testable in headless Chrome or under `mote dev` (no service worker, no push service). On a phone with the built app installed: open mail, press "Tell me about new mail", allow, lock the phone, have someone send outside mail to the account. The notification should show the sender and subject (opened on the phone from a preview sealed to it); mail from another OS user should say only "New mail".

| Device | Browser | Installed | Preview shown | OS mail says only "New mail" | Notes |
|---|---|---|---|---|---|
| iPhone | Safari | yes | | | |
| Android | Chrome | yes | | | |
| Mac | Chrome | no | | | |

## Reports

(Paste each device's report here, under its row's name.)

### Mac (headless, CI), Chrome, virtual authenticators

```
OS device check · 900 wide · installed false
PRF reported supported: true
pass  X25519
pass  Ed25519
pass  AES-GCM
pass  Argon2id
pass  SHA-3
pass  ML-KEM
pass  RSPM vectors
pass  RSPM blocks and shares
pass  Encodings
pass  passkey 1 made: prf enabled true; both salts answered true; needed a second touch false; attachment platform
pass  passkey 2 made: prf enabled true; both salts answered true; needed a second touch false; attachment cross-platform
pass  unlocked with passkey 1: first salt same true, second salt same true
pass  unlocked with passkey 2: first salt same true, second salt same true
pass  unlocked with salts named per passkey (evalByCredential), passkey 1
```

## After the OSID revision (2 December 2026)

To be done again on a real phone and a real security key (headless Chrome's virtual
authenticators cannot do the last two):

| Check | Phone | Desktop + YubiKey |
|---|---|---|
| Sign up: the twelve words shown, the kit saved and printed | | |
| Reload the account page, mail and the vault: each stays open | | |
| Lock, then one touch (each app's own record) | | |
| Five passkeys: add a phone, a laptop and two security keys; rename one | | |
| Change the password touching one passkey; then sign in with each of the others | | |
| The vault: open through the account, an item with a two-factor code, a link share opened elsewhere | | |
