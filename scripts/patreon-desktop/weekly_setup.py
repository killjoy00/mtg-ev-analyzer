"""Current-user Windows setup for the unified Pack One Patreon publisher.

No installer-admin rights, network listener or terminal required. Credentials
are entered once in the local window and encrypted with Windows DPAPI for the
current account. The packaged private runner only receives them in memory.
"""
import base64
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import queue
import re
import webbrowser
import shutil
import subprocess
import sys
import threading
import tkinter as tk
from tkinter import ttk, messagebox
from packone_patreon import lock_instance as lock_legacy_instance, disable_legacy_automatic

APP = Path(os.environ.get('LOCALAPPDATA', str(Path.home()))) / 'PackOneWeekly'
CONFIG = APP / 'settings.dpapi'
KEY = r'Software\Microsoft\Windows\CurrentVersion\Run'
ENTRY = 'PackOneWeekly'
FLAGS = ('PACKONE_WEEKLY_PRIVATE_RUNTIME', 'PACKONE_WEEKLY_NOTICE_VERIFIED', 'PACKONE_WEEKLY_PUBLICATION_ENABLED')
CREATE_NO_WINDOW = getattr(subprocess, 'CREATE_NO_WINDOW', 0)

class Blob(ctypes.Structure):
    _fields_ = [('cbData', wintypes.DWORD), ('pbData', ctypes.POINTER(ctypes.c_ubyte))]

def crypt(data, decrypt=False):
    # DPAPI default is user-scoped, not machine-wide. No plaintext file.
    if os.name != 'nt':
        raise OSError('Windows required')
    source = (ctypes.c_ubyte * len(data)).from_buffer_copy(data)
    inp, out = Blob(len(data), source), Blob()
    dpapi, kernel = ctypes.windll.crypt32, ctypes.windll.kernel32
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    kernel.LocalFree.restype = ctypes.c_void_p
    dpapi.CryptProtectData.argtypes = [ctypes.POINTER(Blob), wintypes.LPCWSTR, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(Blob)]
    dpapi.CryptProtectData.restype = wintypes.BOOL
    dpapi.CryptUnprotectData.argtypes = [ctypes.POINTER(Blob), ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(Blob)]
    dpapi.CryptUnprotectData.restype = wintypes.BOOL
    if decrypt:
        ok = dpapi.CryptUnprotectData(ctypes.byref(inp), None, None, None, None, 1, ctypes.byref(out))
    else:
        ok = dpapi.CryptProtectData(ctypes.byref(inp), 'Pack One Weekly', None, None, None, 1, ctypes.byref(out))
    if not ok:
        raise OSError('Windows credential protection failed')
    try:
        return ctypes.string_at(out.pbData, out.cbData)
    finally:
        kernel.LocalFree(out.pbData)

def load_config():
    blank = {'pairing': '', 'enabled': False}
    try:
        raw = json.loads(crypt(CONFIG.read_bytes(), decrypt=True))
        # Superseded direct-login configuration is deliberately not reused.
        # The new owner pairing code is required before automatic posting.
        if isinstance(raw, dict) and 'database' in raw:
            save_config(blank)
            return blank
        if (set(raw) != {'pairing', 'enabled'} or
            not isinstance(raw['pairing'], str) or
            not isinstance(raw['enabled'], bool)):
            raise ValueError()
        return raw
    except FileNotFoundError:
        return blank

def save_config(data):
    APP.mkdir(parents=True, exist_ok=True)
    encrypted = crypt(json.dumps(data).encode('utf-8'))
    temporary = CONFIG.with_suffix('.tmp')
    with temporary.open('wb') as handle:
        handle.write(encrypted)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, CONFIG)

def runtime_root():
    return Path(sys.executable).resolve().parent if getattr(sys, 'frozen', False) else Path(__file__).resolve().parent

def validate_runtime(root):
    for rel in ('PackOnePatreonPublisher.exe', 'runtime/node.exe', 'runtime/scripts/pack-one-patreon-publisher.mjs',
                'runtime/WeeklyPrivateBridge.exe', 'runtime/node_modules/playwright/package.json', 'runtime/build.json'):
        if not (root / rel).is_file():
            raise ValueError('Package is incomplete')
    release = json.loads((root / 'runtime/build.json').read_text(encoding='utf-8'))
    revision = release.get('revision', '')
    if not isinstance(revision, str) or len(revision) != 40 or any(c not in '0123456789abcdef' for c in revision):
        raise ValueError('Invalid release revision')
    return revision

def install_runtime(root):
    revision = validate_runtime(root)
    destination = APP / ('release-' + revision)
    if root == destination:
        return destination
    APP.mkdir(parents=True, exist_ok=True)
    if not destination.exists():
        temporary = APP / ('installing-' + revision)
        if temporary.exists():
            shutil.rmtree(temporary)
        temporary.mkdir()
        shutil.copy2(root / 'PackOnePatreonPublisher.exe', temporary / 'PackOnePatreonPublisher.exe')
        shutil.copytree(root / 'runtime', temporary / 'runtime')
        validate_runtime(temporary)
        os.replace(temporary, destination)
    validate_runtime(destination)
    return destination

def startup(root, enable):
    import winreg
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, KEY) as key:
        if enable:
            exe = root / 'PackOnePatreonPublisher.exe'
            # Take over the prior helper only after both process locks are held
            # and the unified connection check succeeded. Preserve its journal.
            disable_legacy_automatic()
            try:
                winreg.DeleteValue(key, 'PackOnePatreon')
            except FileNotFoundError:
                pass
            winreg.SetValueEx(key, ENTRY, 0, winreg.REG_SZ, '"' + str(exe) + '" --autorun')
        else:
            try:
                winreg.DeleteValue(key, ENTRY)
            except FileNotFoundError:
                pass

def instance_lock():
    import msvcrt
    APP.mkdir(parents=True, exist_ok=True)
    handle = (APP / 'running.lock').open('a+b')
    handle.seek(0)
    handle.write(b'0')
    handle.flush()
    handle.seek(0)
    try:
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        handle.close()
        raise
    return handle

def run_tick(root, config, check=False, native_connect=False, diagnostic=False):
    runtime = root / 'runtime'
    # Inherited credentials and CI flags are deliberately not passed. Never
    # put secrets into args, persistent environment variables, or a log file.
    allow = ('PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'APPDATA',
             'LOCALAPPDATA', 'USERPROFILE', 'HOME', 'TEMP', 'TMP', 'PATHEXT',
             'ProgramFiles', 'ProgramFiles(x86)', 'COMSPEC', 'ComSpec')
    env = {k: v for k, v in os.environ.items() if k in allow}
    if not check and not native_connect and not diagnostic and not config['enabled']:
        return 'paused'
    env.update({flag: 'true' for flag in FLAGS})
    env.update(PACKONE_WEEKLY_PAIRING_CODE=config['pairing'],
               PACKONE_WEEKLY_BRIDGE_EXE=str(runtime / 'WeeklyPrivateBridge.exe'),
               PLAYWRIGHT_BROWSERS_PATH=str(runtime / 'browsers'))
    try:
        result = subprocess.run([str(runtime / 'node.exe'), str(runtime / 'scripts/pack-one-patreon-publisher.mjs'),
                                 '--test-native-editor' if diagnostic else '--connect-native-editor' if native_connect else '--check-config' if check else '--once'],
                                cwd=runtime, env=env, creationflags=CREATE_NO_WINDOW, timeout=240 if native_connect else 1200,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                text=True, encoding='utf-8', errors='replace')
        lines = result.stdout.strip().splitlines()
        if result.returncode == 0 and len(lines) == 1 and lines[0].startswith('pack-one-publisher:'):
            value = lines[0].split(':', 1)[1]
            if diagnostic and (value in DIAGNOSTIC_MESSAGES or diagnostic_layout_message(value) is not None or value.startswith('review-') and value in LANE_MESSAGES):
                return value
            if native_connect and value in NATIVE_CONNECTION_MESSAGES:
                return value
            if check and value == 'connections-verified':
                return value
            if not check and not native_connect and not diagnostic:
                result = json.loads(value)
                if (isinstance(result, dict) and set(result) == set(LANES)
                        and all(isinstance(v, str) and v in LANE_MESSAGES for v in result.values())):
                    return result
    except (OSError, ValueError, subprocess.TimeoutExpired):
        pass
    return 'failed-closed'

LANES = {'recap': 'Monday recap', 'pick': 'Pick of the Week', 'season': 'Season posts', 'lab': 'Pack One Lab'}
NATIVE_CONNECTION_MESSAGES = {
    'native-editor-connected': 'Connected to Pack One creator editor. Your login is saved.',
    'native-editor-browser-closed': 'Browser closed before verification. Click Connect Patreon creator editor to retry.',
    'native-editor-browser-unavailable': 'Could not open the private browser. Close any leftover publisher browser and retry.',
    'native-editor-creator-page-unrecognized': 'Signed-in page could not be verified. Open Creator studio > Dashboard > Page details and check the Patreon URL.',
    'native-editor-creator-mismatch': 'The creator URL is not Pack One. Sign in with the Pack One creator account.',
    'native-editor-login-timeout': 'Sign-in check timed out. Click Connect Patreon creator editor to retry.',
    'native-editor-login-required': 'Patreon sign-in is required. Reconnect the creator editor.',
    'native-editor-check-failed': 'Creator editor check failed. Check your Pack One pairing and retry.'
}

def diagnostic_layout_message(value):
    # A fixed shape only. Do not echo arbitrary provider strings or private
    # data from the browser subprocess into the UI.
    if not isinstance(value, str):
        return None
    m = re.fullmatch(r'native-diagnostic-layout-t([01])-b([01])-p([01])-e([0-9])-i([0-9])-s([01])-v([01])(?:-n([01]))?-r(new|edit|post|other)', value)
    if not m:
        return None
    t, b, p, e, i, s, v, n, route = m.groups()
    label = lambda x: 'found' if x == '1' else 'not recognized'
    return (f'Editor inspection: title {label(t)}; rich body {label(b)}; Publish {label(p)}. '
            f'Editable fields: {e}; visible frames: {i}; Settings: {label(s)}; Preview: {label(v)}; Next: {label(n)}; page type: {route}. '
            f'Code: {value}')

DIAGNOSTIC_MESSAGES = {
    'native-diagnostic-verified': 'Editor test passed. A synthetic draft was verified; nothing was published. Delete the diagnostic draft in Patreon Library before resuming.',
    'native-diagnostic-pause-required': 'Pause native recaps in Pack One Patreon admin before testing.',
    'native-diagnostic-navigation-ambiguous': 'More than one editor tab opened. Nothing was published.',
    'native-diagnostic-navigation-closed': 'The editor browser closed during navigation.',
    'native-diagnostic-navigation-login': 'Patreon redirected away from the signed-in editor. Reconnect the creator editor.',
    'native-diagnostic-navigation-menu': 'Create icon was found, but the Post menu or editor did not open. No second creation action was attempted.',
    'native-diagnostic-navigation-route': 'No Create icon was available and the new-post page did not expose a blank editor.',
    'native-diagnostic-navigation-existing-draft': 'A non-empty draft was encountered. Its contents were not changed.',
    'native-diagnostic-navigation-editor': 'Post was selected but a blank title/body and Publish or Next control could not be verified.',
    'native-diagnostic-navigation-preview': 'The saved draft could not advance through Next to a recognized Publish control. Nothing was published.',
    'native-diagnostic-navigation-preview-draft': 'The Preview screen did not identify the same Pack One draft. Nothing was published.',
    'native-diagnostic-navigation-preview-content': 'The Preview screen did not show the verified title and complete article. Nothing was published.',
    'native-diagnostic-audience-free': 'Audience: Free access or its details control was not recognized.',
    'native-diagnostic-audience-more': 'Audience: could not find More options.',
    'native-diagnostic-audience-everyone': 'Audience: Everyone was not recognized in the access options.',
    'native-diagnostic-audience-selection': 'Audience: Everyone was found, but its selected radio state could not be verified.',
    'native-diagnostic-audience-restricted': 'Audience: a restricted or paid access option is selected. Nothing was published.',
    'native-diagnostic-audience-back': 'Audience: Everyone was verified, but the More options screen could not safely return to the editor.',
    'native-diagnostic-inline-marker': "Inline image: the exact image placeholder or empty insertion line could not be verified.",
    'native-diagnostic-inline-plus': "Inline image: the + control next to the insertion line could not be identified.",
    'native-diagnostic-inline-menu': "Inline image: the Image option in the inline Basics menu could not be identified.",
    'native-diagnostic-inline-dialog': "Inline image: the Upload image dialog did not open or was not recognized.",
    'native-diagnostic-inline-file': "Inline image: the Select image file control did not accept the generated PNG.",
    'native-diagnostic-inline-confirm': "Inline image: the Upload image dialog could not be confirmed or did not close.",
    'native-diagnostic-inline-inserted': "Inline image: the upload did not produce exactly one new visible article image.",
    'native-diagnostic-inline-alt': "Inline image: the uploaded image's required alt text could not be saved and verified.",
    'native-diagnostic-navigation-preview-audience': 'Public access could not be carried forward safely to the verified Preview, or a restriction was visible. Nothing was published.'
}

LANE_MESSAGES = {
    'outside-window': 'Not due', 'waiting-feed': 'Waiting for weekly feed',
    'public-confirmed': 'Public post confirmed by Patreon', 'already-verified': 'Verified', 'verified': 'Verified',
    'receipt-exists': 'Receipt exists; no duplicate', 'queued-awaiting-verification': 'Waiting for public verification',
    'review-required': 'Review required; no duplicate', 'unexpected-public-post': 'Matching public post exists',
    'failed-closed': 'Check failed; no retry of uncertain submission', 'not-connected': 'Not connected yet',
    'schema-unavailable': 'Backend release pending', 'guide-draft-awaiting-approval': 'Guide awaiting approval',
    'guide-evidence-unavailable': 'Guide evidence unavailable', 'lab-awaiting-approval': 'Article awaiting approval', 'lab-disabled': 'Lab publishing disabled',
    'season-check-failed': 'Season check failed', 'lab-check-failed': 'Lab check failed',
    'native-disabled': 'Native recap disabled in Patreon admin',
    'editor-login-required': 'Connect the Patreon creator editor',
    'review-unknown': 'Review required: exact failure unavailable; no duplicate',
    'review-admission': 'Review required: consent or admission check',
    'review-creator': 'Review required: creator verification',
    'review-create': 'Review required: Create / Post navigation',
    'review-editor': 'Review required: text editor controls',
    'review-audience': 'Review required: public audience could not be verified',
    'review-text': 'Review required: text insertion',
    'review-inline-upload': 'Review required: inline image upload',
    'review-alt-text': 'Review required: inline image alt text',
    'review-draft-validation': 'Review required: article content or layout verification',
    'review-confirmation': 'Review required: final consent confirmation',
    'review-publish': 'Review required: uncertain Publish response; do not retry',
    'review-receipt': 'Review required: publication receipt; do not retry'
}

MESSAGES = {
    'connections-verified': 'Connected to Pack One and Patreon. No post was created.',
    'native-editor-connected': 'Creator editor connected. No post was created. Enable native recaps in Pack One Patreon admin.',
    'outside-window': 'Automatic mode is on. No connected article is due.',
    'already-verified': 'This week’s recap is verified.',
    'receipt-exists': 'This week already has a receipt. No duplicate will be sent.',
    'queued-awaiting-verification': 'Submitted. Waiting for public verification.',
    'review-required': 'Review required. No duplicate will be sent.',
    'unexpected-public-post': 'A matching post already exists. No duplicate will be sent.',
    'paused': 'Automatic posting is paused.',
    'failed-closed': 'Connection or publication check failed. No automatic retry of an uncertain submission.'
}

def gui():
    root = tk.Tk()
    root.title('Pack One Patreon Publisher')
    root.geometry('690x720')
    root.resizable(False, False)
    lock = legacy_lock = None
    try:
        lock = instance_lock()
        legacy_lock = lock_legacy_instance()
    except OSError:
        if lock is not None:
            lock.close()
        messagebox.showinfo('Pack One Patreon', 'Close the previous Pack One publisher or helper, then reopen this one.')
        root.destroy()
        return
    try:
        current = load_config()
        location = runtime_root()
        validate_runtime(location)
    except Exception:
        messagebox.showerror('Pack One Patreon', 'The package or saved local setup could not be read. Reopen the reviewed download.')
        legacy_lock.close()
        lock.close()
        root.destroy()
        return
    # If this is a reviewed update, preserve an enabled configuration and the
    # existing private receipt ledger. No credentials are copied into the app.
    installed = location
    if current['enabled']:
        try:
            installed = install_runtime(location)
            startup(installed, True)
        except Exception:
            current['enabled'] = False
            try:
                save_config(current)
                startup(installed, False)
            except Exception:
                pass
    frame = ttk.Frame(root, padding=20)
    frame.pack(fill='both', expand=True)
    ttk.Label(frame, text='Pack One Patreon Publisher', font=('Segoe UI', 22, 'bold')).pack(anchor='w')
    ttk.Label(frame, text='One publisher · Native creator editor for recaps; PostyBirb+ for other posts.').pack(anchor='w', pady=(0, 14))
    ttk.Label(frame, text='Pack One publisher pairing code').pack(anchor='w')
    pairing = tk.StringVar(value=current['pairing'])
    ttk.Entry(frame, textvariable=pairing, show='*', width=75).pack(fill='x', pady=(2, 10))
    ttk.Button(frame, text='Open Pack One Patreon admin', command=lambda: webbrowser.open('https://packone.pro/admin/?area=patreon')).pack(anchor='w', pady=(0, 10))
    ttk.Label(frame, text='Generate a pairing code in the owner-only Patreon admin, then paste it here once. No database login or Patreon API token is needed.', wraplength=590).pack(anchor='w', pady=4)
    status = tk.StringVar(value='Automatic mode is on.' if current['enabled'] else 'Keep PostyBirb open. Check the connection first.')
    ttk.Label(frame, textvariable=status, wraplength=590).pack(anchor='w', pady=10)
    editor_status = tk.StringVar(value='Creator editor: not verified in this session.')
    ttk.Label(frame, textvariable=editor_status, wraplength=590).pack(anchor='w', pady=(0, 8))
    progress = ttk.Progressbar(frame, mode='indeterminate', length=590)
    progress.pack(fill='x', pady=(0, 6))
    results = queue.Queue()
    busy = False
    active_mode = None
    actions = []

    def set_busy(value, mode=None):
        nonlocal busy, active_mode
        busy, active_mode = value, mode
        for button in actions:
            button.configure(state='disabled' if value else 'normal')
        if value:
            progress.start(12)
        else:
            progress.stop()
            progress.configure(value=0)
    buttons = ttk.Frame(frame)
    buttons.pack(anchor='w', pady=(3, 10))

    def read_entries():
        return {'pairing': pairing.get().strip(), 'enabled': False}

    def work(mode):
        nonlocal busy, current, installed
        if busy:
            if mode != 'tick':
                status.set('A '+('creator-editor connection' if active_mode == 'native' else 'publisher')+' check is running. Finish it before starting another action.')
            return
        if mode == 'pause':
            try:
                current = {**current, 'enabled': False}
                save_config(current)
                startup(installed, False)
                status.set(MESSAGES['paused'])
            except Exception:
                status.set('Could not save pause. Close this window to stop the local publisher.')
            return
        snapshot = current.copy() if mode == 'tick' else read_entries()
        if mode != 'tick' and not re.fullmatch(r'p1w_[A-Za-z0-9_-]{43}', snapshot['pairing']):
            status.set('Enter the pairing code from Pack One’s Patreon admin.')
            return
        if mode == 'diagnostic' and not messagebox.askyesno('Test Patreon editor', 'This creates a clearly labelled synthetic draft on Patreon, but never publishes it. Pause native recaps first. Continue?'):
            return
        set_busy(True, mode)
        if mode == 'diagnostic':
            editor_status.set('Testing the native editor with synthetic content only…')
            status.set('Do not interact with the browser during the test. Nothing will be published.')
        elif mode == 'native':
            editor_status.set('Creator editor: verifying sign-in and Pack One creator URL…')
            status.set('In the opened browser, sign in if requested. It will close automatically once the creator URL is verified. Closing it cancels this check.')
        elif mode != 'tick':
            status.set('Checking the private connection…')
        else:
            status.set('Automatic posting enabled. Checking scheduled articles…')
        def worker():
            try:
                result = run_tick(installed, snapshot, check=mode not in ('tick', 'native', 'diagnostic'), native_connect=mode == 'native', diagnostic=mode == 'diagnostic')
            except Exception:
                # Always release the GUI busy state; no exception text or private data.
                result = 'failed-closed'
            results.put((mode, result, snapshot))
        threading.Thread(target=worker, daemon=True).start()

    for label, mode in [('Check connection', 'check'), ('Enable automatic posts', 'enable'), ('Pause', 'pause')]:
        button = ttk.Button(buttons, text=label, command=lambda mode=mode: work(mode))
        button.pack(side='left', padx=(0, 8))
        actions.append(button)
    native_button = ttk.Button(frame, text='Connect Patreon creator editor', command=lambda: work('native'))
    native_button.pack(anchor='w', pady=(0, 6))
    actions.append(native_button)
    diagnostic_button = ttk.Button(frame, text='Test Patreon editor (draft only)', command=lambda: work('diagnostic'))
    diagnostic_button.pack(anchor='w', pady=(0, 6))
    actions.append(diagnostic_button)
    def copy_editor_status():
        root.clipboard_clear()
        root.clipboard_append(editor_status.get())
        status.set('Copied the safe editor status. No pairing code, draft content or account information was copied.')
    copy_button = ttk.Button(frame, text='Copy editor status', command=copy_editor_status)
    copy_button.pack(anchor='w', pady=(0, 6))
    actions.append(copy_button)
    ttk.Label(frame, text='The pairing code is encrypted for this Windows account. Keep the PC, this window and PostyBirb running. '
              'Automatic mode starts at Windows sign-in.', wraplength=590).pack(anchor='w', pady=5)

    def poll():
        nonlocal busy, installed, current
        try:
            mode, result, snapshot = results.get_nowait()
            set_busy(False)
            if mode == 'diagnostic':
                editor_status.set(diagnostic_layout_message(result) or DIAGNOSTIC_MESSAGES.get(result, LANE_MESSAGES.get(result, MESSAGES['failed-closed'])))
                status.set('No Publish action was performed. If the test failed, copy the diagnostic status; check Patreon Library for any abandoned draft.')
            elif mode == 'native':
                editor_status.set('Creator editor: '+NATIVE_CONNECTION_MESSAGES.get(result, NATIVE_CONNECTION_MESSAGES['native-editor-check-failed']))
                status.set('No post was created by this connection check.')
            elif mode == 'enable' and result == 'connections-verified':
                try:
                    installed = install_runtime(location)
                    candidate = {**snapshot, 'enabled': True}
                    save_config(candidate)
                    startup(installed, True)
                    current = candidate
                    status.set('Automatic posting enabled for all connected article types.')
                    root.after(500, lambda: work('tick'))
                except Exception:
                    current = {**snapshot, 'enabled': False}
                    try:
                        save_config(current)
                        startup(installed, False)
                    except Exception:
                        pass
                    status.set('Setup could not be installed. Automatic mode is off.')
            else:
                if isinstance(result, dict):
                    status.set('Automatic posting enabled.\n'+'\n'.join(label + ': ' + LANE_MESSAGES[result[key]] for key, label in LANES.items()))
                    if result['recap'] == 'editor-login-required':
                        editor_status.set('Creator editor: connection needs verification. Click Connect Patreon creator editor.')
                else:
                    status.set(MESSAGES.get(result, MESSAGES['failed-closed']))
        except queue.Empty:
            pass
        root.after(200, poll)

    def scheduled():
        if current['enabled']:
            work('tick')
        root.after(60000, scheduled)

    root.after(200, poll)
    root.after(800, scheduled)
    def close():
        # Do not terminate a running draft/queue subprocess. The database
        # receipt protects a crash, but normal close waits for its status.
        if busy:
            status.set('A check is running. Close the window after it finishes.')
            return
        root.destroy()
    root.protocol('WM_DELETE_WINDOW', close)
    root.mainloop()
    legacy_lock.close()
    lock.close()

if __name__ == '__main__':
    if '--self-test' in sys.argv:
        # A windowed PyInstaller executable can display a modal error dialog
        # on an unhandled exception, hanging an unattended build. Return fixed
        # diagnostic exit codes without ever opening a window in self-test.
        try:
            value = b'fixture-only'
            if crypt(crypt(value), decrypt=True) != value:
                raise ValueError('DPAPI round trip')
        except Exception:
            sys.exit(11)
        try:
            validate_runtime(runtime_root())
        except Exception:
            sys.exit(12)
        try:
            (runtime_root() / 'setup-self-test.ok').write_text('passed', encoding='ascii')
        except Exception:
            sys.exit(13)
        sys.exit(0)
    else:
        gui()
