"""Current-user Windows setup for the unified Pack One Patreon publisher.

No installer-admin rights, network listener or terminal required. Credentials
are entered once in the local window and encrypted with Windows DPAPI for the
current account. The packaged private runner only receives them in memory.
"""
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
LOCAL = Path(os.environ.get('LOCALAPPDATA', str(Path.home())))
# Fresh generation: no import of old DPAPI pairing or creator cookies.
# Old lock paths and journals remain evidence against duplicate editions.
APP = LOCAL / 'PackOnePublisher'
LEGACY_WEEKLY_APP = LOCAL / 'PackOneWeekly'
LEGACY_PICK_APP = LOCAL / 'PackOnePatreon'
CONFIG = APP / 'settings.dpapi'
KEY = r'Software\Microsoft\Windows\CurrentVersion\Run'
ENTRY = 'PackOnePublisher'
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
        ok = dpapi.CryptProtectData(ctypes.byref(inp), 'Pack One Publisher', None, None, None, 1, ctypes.byref(out))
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
                'runtime/node_modules/playwright/package.json', 'runtime/build.json'):
        if not (root / rel).is_file():
            raise ValueError('Package is incomplete')
    release = json.loads((root / 'runtime/build.json').read_text(encoding='utf-8'))
    if release.get('generation') != 'draft-review-v1' or release.get('presentationVersion') != 1 or (root / 'runtime/WeeklyPrivateBridge.exe').exists():
        raise ValueError('Fresh draft-review package required')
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

def disable_legacy_automatic():
    """Retire old startup without clearing its Wednesday journal or login."""
    if not LEGACY_PICK_APP.exists():
        return
    path = LEGACY_PICK_APP / 'automatic.json'
    try:
        old = json.loads(path.read_text(encoding='utf-8'))
        verified = isinstance(old, dict) and old.get('verified_once') is True
    except (OSError, ValueError):
        verified = False
    temporary = path.with_suffix('.tmp')
    with temporary.open('w', encoding='utf-8') as handle:
        json.dump({'enabled': False, 'verified_once': verified}, handle)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, path)

def retire_legacy_startup():
    # Caller owns both shared locks. The old app must not restart on sign-in.
    import winreg
    disable_legacy_automatic()
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, KEY) as key:
        try:
            winreg.DeleteValue(key, 'PackOnePatreon')
        except FileNotFoundError:
            pass
        try:
            winreg.DeleteValue(key, 'PackOneWeekly')
        except FileNotFoundError:
            pass

def startup(root, enable):
    import winreg
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, KEY) as key:
        if enable:
            exe = root / 'PackOnePatreonPublisher.exe'
            winreg.SetValueEx(key, ENTRY, 0, winreg.REG_SZ, '"' + str(exe) + '" --autorun')
        else:
            try:
                winreg.DeleteValue(key, ENTRY)
            except FileNotFoundError:
                pass

def acquire_lock(directory):
    import msvcrt
    directory.mkdir(parents=True, exist_ok=True)
    handle = (directory / 'running.lock').open('a+b')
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

def instance_lock():
    return acquire_lock(LEGACY_WEEKLY_APP)

def lock_legacy_instance():
    return acquire_lock(LEGACY_PICK_APP)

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
            if check and value in CONNECTION_MESSAGES:
                return value
            if not check and not native_connect and not diagnostic:
                result = json.loads(value)
                if (isinstance(result, dict) and set(result) == set(LANES)
                        and all(isinstance(result[key], str) and result[key] in (EMAIL_MESSAGES if key == 'email' else LANE_MESSAGES) for key in LANES)):
                    return result
    except (OSError, ValueError, subprocess.TimeoutExpired):
        pass
    return 'failed-closed'

LANES = {'recap': 'Pack One Weekly', 'pick': 'Pick of the Week', 'season': 'Season Results & Awards', 'guide': 'Midseason Set Guide', 'email': 'Review email'}
SCHEDULES = {'recap': 'Monday · noon CT', 'pick': 'Wednesday · 9 AM CT', 'season': 'Next season begins · noon CT', 'guide': '25 days into season · noon CT', 'email': 'After a draft is saved'}
EMAIL_MESSAGES = {
    'email-none': 'No drafts awaiting email',
    'email-sent': 'Review email accepted',
    'email-pending': 'Review email pending',
    'email-attention': 'Email needs attention — open review dashboard',
    'email-unavailable': 'Email status unavailable'
}
CONNECTION_MESSAGES = {
    'connections-verified': 'Pack One and Patreon connected. Ready to enable scheduled drafts.',
    'draft-policy-pending': 'Connected. Enable draft review in Pack One admin, then check again.',
    'draft-schema-unavailable': 'The matching Pack One backend update is not available yet.',
    'native-editor-login-required': 'Sign in with Connect Patreon.',
    'native-editor-check-failed': 'Could not verify the Pack One creator login. Reconnect Patreon.',
    'publisher-connection-unavailable': 'Pack One connection failed. Check your current pairing code.'
}
NATIVE_CONNECTION_MESSAGES = {
    'native-editor-connected': 'Connected to Pack One creator editor. Your login is saved.',
    'native-editor-browser-closed': 'Browser closed before verification. Click Connect Patreon to retry.',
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
    'native-diagnostic-pause-required': 'Enable draft review in Pack One admin and pause scheduled drafts before testing.',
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
    'draft-ready': 'Draft saved — ready for review', 'draft-incomplete': 'Incomplete draft — review in Patreon',
    'owner-published': 'Published by you — article edits not checked',
    'draft-reserved': 'Existing attempt — check review dashboard',
    'public-confirmed': 'Public post confirmed by Patreon', 'already-verified': 'Verified', 'verified': 'Verified',
    'receipt-exists': 'Receipt exists; no duplicate', 'queued-awaiting-verification': 'Waiting for public verification',
    'review-required': 'Review required; no duplicate', 'unexpected-public-post': 'Matching public post exists',
    'failed-closed': 'Check failed; no retry of uncertain submission', 'not-connected': 'Not connected yet',
    'presentation-unavailable': 'Article format unavailable — check Pack One admin',
    'schema-unavailable': 'Backend release pending', 'guide-draft-awaiting-approval': 'Guide awaiting approval',
    'guide-evidence-unavailable': 'Guide evidence unavailable', 'lab-awaiting-approval': 'Article awaiting approval', 'lab-disabled': 'Lab publishing disabled',
    'season-check-failed': 'Season check failed', 'lab-check-failed': 'Lab check failed',
    'native-disabled': 'Draft review is not enabled',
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
    'review-receipt': 'Review required: saved draft verification; do not retry'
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
    'paused': 'Scheduled drafts are paused.',
    'failed-closed': 'Check failed. Open the review dashboard before retrying an incomplete draft.'
}

def gui(layout_test=False):
    root = tk.Tk()
    root.title('Pack One · Patreon Publisher')
    root.geometry('820x670')
    root.minsize(750, 620)
    root.configure(background='#f7f8fa')
    lock = legacy_lock = None
    if layout_test:
        current = {'pairing': '', 'enabled': False}
        location = runtime_root()
    else:
        try:
            lock = instance_lock()
            legacy_lock = lock_legacy_instance()
        except OSError:
            if lock is not None:
                lock.close()
            messagebox.showinfo('Pack One Patreon', 'Close the previous Pack One publisher, then open this one.')
            root.destroy()
            return
        try:
            current = load_config()
            location = runtime_root()
            validate_runtime(location)
            retire_legacy_startup()
        except Exception:
            messagebox.showerror('Pack One Patreon', 'Could not open the reviewed package or complete local setup. Close old publishers and reopen the new download.')
            legacy_lock.close()
            lock.close()
            root.destroy()
            return
    installed = location
    if current['enabled']:
        try:
            installed = install_runtime(location)
            startup(installed, True)
        except Exception:
            current = {**current, 'enabled': False}
            try:
                save_config(current)
                startup(installed, False)
            except Exception:
                pass

    style = ttk.Style(root)
    style.theme_use('clam')
    style.configure('TFrame', background='#f7f8fa')
    style.configure('Card.TFrame', background='white')
    style.configure('TLabel', background='#f7f8fa', foreground='#101820', font=('Segoe UI', 10))
    style.configure('Card.TLabel', background='white', foreground='#101820')
    style.configure('Muted.TLabel', background='white', foreground='#5f6770', font=('Segoe UI', 9))
    style.configure('Title.TLabel', background='#f7f8fa', foreground='#1e4d7a', font=('Segoe UI Semibold', 23))
    style.configure('Section.TLabel', background='white', foreground='#101820', font=('Segoe UI Semibold', 12))
    style.configure('Primary.TButton', foreground='white', background='#1e4d7a', borderwidth=0, padding=(12, 8), font=('Segoe UI Semibold', 10))
    style.map('Primary.TButton', background=[('disabled', '#8e9da9'), ('active', '#285d91')])
    style.configure('TButton', padding=(9, 6), font=('Segoe UI', 10))
    frame = ttk.Frame(root, padding=(22, 16))
    frame.pack(fill='both', expand=True)
    ttk.Label(frame, text='Pack One Publisher', style='Title.TLabel').pack(anchor='w')
    ttk.Label(frame, text='Patreon · Drafts for review · You publish when ready').pack(anchor='w', pady=(0, 10))

    connection = ttk.Frame(frame, style='Card.TFrame', padding=12)
    connection.pack(fill='x', pady=(0, 10))
    ttk.Label(connection, text='Connect your accounts', style='Section.TLabel').grid(row=0, column=0, columnspan=3, sticky='w', pady=(0, 5))
    ttk.Label(connection, text='Pairing code', style='Card.TLabel').grid(row=1, column=0, sticky='w', padx=(0, 10))
    pairing = tk.StringVar(value=current['pairing'])
    entry = ttk.Entry(connection, textvariable=pairing, show='*')
    entry.grid(row=1, column=1, sticky='ew', padx=(0, 8))
    connection.columnconfigure(1, weight=1)
    admin_url = 'https://packone.pro/admin/?area=patreon'
    ttk.Button(connection, text='Open Patreon admin', command=lambda: webbrowser.open(admin_url)).grid(row=1, column=2, sticky='e')
    editor_status = tk.StringVar(value='Start with a new pairing code and Connect Patreon.' if not current['pairing'] else 'Check the saved connection when needed.')
    ttk.Label(connection, textvariable=editor_status, style='Muted.TLabel', wraplength=650).grid(row=2, column=0, columnspan=3, sticky='w', pady=(5, 2))
    controls = ttk.Frame(connection, style='Card.TFrame')
    controls.grid(row=3, column=0, columnspan=3, sticky='w', pady=(5, 0))

    board = ttk.Frame(frame, style='Card.TFrame', padding=12)
    board.pack(fill='both', expand=True, pady=(0, 10))
    ttk.Label(board, text='Scheduled drafts', style='Section.TLabel').grid(row=0, column=0, columnspan=2, sticky='w')
    mode_text = tk.StringVar(value='Enabled' if current['enabled'] else 'Paused')
    ttk.Label(board, textvariable=mode_text, style='Muted.TLabel').grid(row=0, column=2, sticky='e')
    values = {key: tk.StringVar(value='Not checked') for key in LANES}
    for row, (key, label) in enumerate(LANES.items(), 1):
        ttk.Separator(board).grid(row=2*row-1, column=0, columnspan=3, sticky='ew', pady=(5, 3))
        ttk.Label(board, text=label, style='Card.TLabel').grid(row=2*row, column=0, sticky='w', padx=(0, 12))
        ttk.Label(board, text=SCHEDULES[key], style='Muted.TLabel').grid(row=2*row, column=1, sticky='w', padx=(0, 10))
        ttk.Label(board, textvariable=values[key], style='Card.TLabel', wraplength=260, justify='right').grid(row=2*row, column=2, sticky='e')
    board.columnconfigure(2, weight=1)
    status = tk.StringVar(value='Scheduled drafts are enabled.' if current['enabled'] else 'Connect Patreon, enable draft review in admin, then enable scheduled drafts.')
    status_label = ttk.Label(frame, textvariable=status, wraplength=720)
    status_label.pack(fill='x', pady=(0, 4))
    progress = ttk.Progressbar(frame, mode='indeterminate')
    progress.pack(fill='x', pady=(0, 7))
    buttons = ttk.Frame(frame)
    buttons.pack(fill='x')
    results = queue.Queue()
    busy = False
    actions = []
    enable_button = pause_button = now_button = diagnostic_button = None

    def refresh_buttons():
        if busy:
            return
        entry.configure(state='disabled' if current['enabled'] else 'normal')
        if enable_button is not None:
            enable_button.configure(state='disabled' if current['enabled'] else 'normal')
            pause_button.configure(state='normal' if current['enabled'] else 'disabled')
            now_button.configure(state='normal' if current['enabled'] else 'disabled')
            diagnostic_button.configure(state='disabled' if current['enabled'] else 'normal')
        mode_text.set('Enabled' if current['enabled'] else 'Paused')

    def set_busy(value):
        nonlocal busy
        busy = value
        for button in actions:
            button.configure(state='disabled' if value else 'normal')
        entry.configure(state='disabled' if value else 'normal')
        if value:
            progress.start(12)
        else:
            progress.stop()
            progress.configure(value=0)
            refresh_buttons()

    def read_entries():
        return {'pairing': pairing.get().strip(), 'enabled': False}

    def work(mode):
        nonlocal busy, current, installed
        if busy:
            return
        if mode == 'pause':
            try:
                current = {**current, 'enabled': False}
                save_config(current)
                startup(installed, False)
                status.set('Scheduled drafts paused.')
                refresh_buttons()
            except Exception:
                status.set('Could not save pause. Close this window to stop the publisher.')
            return
        snapshot = current.copy() if mode == 'tick' or current['enabled'] else read_entries()
        if not re.fullmatch(r'p1w_[A-Za-z0-9_-]{43}', snapshot['pairing']):
            status.set('Generate a new pairing code in Patreon admin and paste it here.')
            return
        if mode == 'diagnostic':
            if current['enabled'] or not messagebox.askyesno('Test Patreon editor', 'Create a synthetic draft without publishing? Enable draft review in admin first.'):
                return
        set_busy(True)
        if mode == 'diagnostic':
            editor_status.set('Testing the editor with synthetic content only.')
            status.set('Do not interact with the browser during the test.')
        elif mode == 'native':
            editor_status.set('Opening the Pack One creator sign-in…')
            status.set('Sign in to Patreon in the opened browser. It closes after verification.')
        elif mode == 'tick':
            status.set('Checking the four scheduled article types…')
        else:
            status.set('Checking Pack One, Patreon and draft review…')
        def worker():
            try:
                result = run_tick(installed, snapshot, check=mode not in ('tick', 'native', 'diagnostic'), native_connect=mode == 'native', diagnostic=mode == 'diagnostic')
            except Exception:
                result = 'failed-closed'
            results.put((mode, result, snapshot))
        threading.Thread(target=worker, daemon=True).start()

    for label, mode in [('Connect Patreon', 'native'), ('Check connection', 'check')]:
        button = ttk.Button(controls, text=label, command=lambda mode=mode: work(mode))
        button.pack(side='left', padx=(0, 8))
        actions.append(button)
    enable_button = ttk.Button(buttons, text='Enable scheduled drafts', style='Primary.TButton', command=lambda: work('enable'))
    pause_button = ttk.Button(buttons, text='Pause', command=lambda: work('pause'))
    now_button = ttk.Button(buttons, text='Check now', command=lambda: work('tick'))
    for button in (enable_button, pause_button, now_button):
        button.pack(side='left', padx=(0, 8))
        actions.append(button)
    ttk.Button(buttons, text='Review drafts', command=lambda: webbrowser.open(admin_url)).pack(side='right')
    tools = ttk.Frame(frame)
    tools.pack(fill='x', pady=(5, 0))
    diagnostic_button = ttk.Button(tools, text='Test editor (draft only)', command=lambda: work('diagnostic'))
    diagnostic_button.pack(side='left')
    actions.append(diagnostic_button)

    def copy_editor_status():
        root.clipboard_clear()
        root.clipboard_append(editor_status.get() + '\n' + '\n'.join(label + ': ' + values[key].get() for key, label in LANES.items()))
        status.set('Copied safe status text only.')
    copy_button = ttk.Button(tools, text='Copy status', command=copy_editor_status)
    copy_button.pack(side='left', padx=8)
    actions.append(copy_button)
    ttk.Label(tools, text='Runs at Windows sign-in when enabled.').pack(side='right')
    refresh_buttons()

    if layout_test:
        # Real packaged Tk window with synthetic status, no connection,
        # scheduler, startup modification, old profile or credential access.
        for key in LANES:
            values[key].set(EMAIL_MESSAGES['email-attention'] if key == 'email' else LANE_MESSAGES['draft-ready'])
        root.update_idletasks()
        root.update()
        bounds = (root.winfo_rootx(), root.winfo_rooty(), root.winfo_width(), root.winfo_height())
        x, y, w, h = bounds
        required = [entry, controls, board, enable_button, pause_button, now_button, diagnostic_button, copy_button, status_label, tools]
        good = all(widget.winfo_ismapped() and widget.winfo_rootx() >= x and widget.winfo_rooty() >= y
                   and widget.winfo_rootx() + widget.winfo_width() <= x + w
                   and widget.winfo_rooty() + widget.winfo_height() <= y + h for widget in required)
        root.destroy()
        if not good:
            raise ValueError('Publisher UI clipped')
        return

    def poll():
        nonlocal busy, installed, current
        try:
            mode, result, snapshot = results.get_nowait()
            set_busy(False)
            if mode == 'diagnostic':
                editor_status.set(diagnostic_layout_message(result) or DIAGNOSTIC_MESSAGES.get(result, LANE_MESSAGES.get(result, MESSAGES['failed-closed'])))
                status.set('Nothing was published. Delete the synthetic test draft after checking it.')
            elif mode == 'native':
                editor_status.set(NATIVE_CONNECTION_MESSAGES.get(result, NATIVE_CONNECTION_MESSAGES['native-editor-check-failed']))
                if result == 'native-editor-connected' and not current['enabled']:
                    try:
                        save_config(snapshot)
                        current = snapshot
                        status.set('Connection saved. Enable draft review in admin, then enable scheduled drafts.')
                    except Exception:
                        status.set('Could not save the pairing locally. Keep the current code and retry.')
                else:
                    status.set('No draft was created by this connection check.')
            elif mode == 'enable' and result == 'connections-verified':
                try:
                    installed = install_runtime(location)
                    candidate = {**snapshot, 'enabled': True}
                    save_config(candidate)
                    startup(installed, True)
                    current = candidate
                    status.set('Scheduled drafts enabled. You publish each article yourself.')
                    root.after(500, lambda: work('tick'))
                except Exception:
                    current = {**snapshot, 'enabled': False}
                    try:
                        save_config(current)
                        startup(installed, False)
                    except Exception:
                        pass
                    status.set('Setup could not be installed. Scheduled drafts are off.')
            elif isinstance(result, dict):
                for key in LANES:
                    values[key].set((EMAIL_MESSAGES if key == 'email' else LANE_MESSAGES)[result[key]])
                status.set('Last checked just now. Open the review dashboard for saved drafts.')
                if any(result[key] == 'editor-login-required' for key in LANES if key != 'email'):
                    editor_status.set('Patreon sign-in needed. Click Connect Patreon.')
            else:
                status.set(CONNECTION_MESSAGES.get(result, MESSAGES.get(result, MESSAGES['failed-closed'])))
            refresh_buttons()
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
        if busy:
            status.set('A check is running. Close the window after it finishes.')
            return
        root.destroy()
    root.protocol('WM_DELETE_WINDOW', close)
    root.mainloop()
    legacy_lock.close()
    lock.close()

if __name__ == '__main__':
    if '--layout-self-test' in sys.argv:
        try:
            gui(layout_test=True)
        except Exception:
            sys.exit(14)
        sys.exit(0)
    elif '--self-test' in sys.argv:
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
