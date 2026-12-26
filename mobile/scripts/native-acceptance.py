"""Capture real native rendering and drive gameplay against isolated preview fixtures.

No credentials, live backend writes, or production package. Evidence describes
the simulator/emulator explicitly; it is not physical-device acceptance.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

PACKAGE = 'pro.packone.preview'
platform, out_arg = sys.argv[1:3]
out = Path(out_arg)
out.mkdir(parents=True, exist_ok=True)
manifest = {'source_sha': os.environ.get('ACCEPTANCE_SOURCE_SHA', os.environ.get('GITHUB_SHA')),
            'tested_checkout_sha': subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip(),
            'platform': platform, 'backend': 'isolated persistent preview fixtures',
    'physical_device': False, 'scenes': [], 'journeys': [], 'failures': []}


# The API/navigation matrix deliberately covers edge-to-edge risk, not every
# unrelated end-to-end journey. Full native acceptance remains the default.
EDGE_ONLY = platform == 'android' and os.environ.get('PACKONE_ANDROID_EDGE_ONLY') == '1'
EDGE_CASES = {
    'member-long-320-1', 'member-long-320-1.5', 'member-match-320-1.5',
    'member-long-600-1.5', 'member-long-840-1.5', 'actual-text-growth',
    'guest-home', 'member-all-home', 'member-home-scores-all-home', 'member-home-scores-narrow', 'guest-large-tabs', 'member-large-tabs',
    'eight-pick-daily-and-final-review',
    'member-tabs-profile-settings-and-hardware-back',
    'insights-sparse-narrow-large-text',
    'native-about-support-privacy-terms-and-font-licenses',
    'practice-complete-review-return',
}
if EDGE_ONLY:
    manifest['scope'] = 'android-edge-to-edge-focused'
    manifest['selected_journeys'] = sorted(EDGE_CASES)


def command(*args, check=True):
    result = subprocess.run(args, capture_output=True, text=True, timeout=90)
    if check and result.returncode:
        raise RuntimeError(f'{args}: {result.stderr or result.stdout}')
    return result.stdout.strip()


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def save_manifest():
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=2))


def attempt(name, callback):
    if EDGE_ONLY and name not in EDGE_CASES:
        return
    try:
        callback()
        manifest['journeys'].append({'name': name, 'result': 'passed'})
    except Exception as error:
        manifest['failures'].append({'name': name, 'error': str(error)})
        if platform == 'android':
            snapshot(f'failure-{name}')
    finally:
        save_manifest()


def adb(*args, **kwargs):
    return command('adb', *args, **kwargs)


def hierarchy():
    for _ in range(3):
        adb('shell', 'uiautomator', 'dump', '/sdcard/packone-evidence.xml', check=False)
        xml = adb('shell', 'cat', '/sdcard/packone-evidence.xml', check=False)
        try:
            return xml, ET.fromstring(xml)
        except ET.ParseError:
            time.sleep(1)
    raise RuntimeError('No Android UI hierarchy was available.')


def snapshot(name):
    (out / f'{name}.png').write_bytes(subprocess.check_output(['adb', 'exec-out', 'screencap', '-p']))
    xml, root = hierarchy()
    (out / f'{name}.xml').write_text(xml)
    logs = adb('logcat', '-d', '-s', 'ReactNativeJS:V')
    (out / f'{name}.log').write_text(logs)
    require(not re.search(r'isn.t responding|Close app', xml), 'System error dialog is visible')
    require(not any(node.get('text') in ['index', '(tabs)'] for node in root.iter()), 'Internal route name is visible')
    return xml, logs


def visible_bounds(root, label, exact=False):
    for node in root.iter():
        values = [node.get('text', ''), node.get('content-desc', '')]
        if any(value == label if exact else label.lower() in value.lower() for value in values):
            bounds = [int(n) for n in re.findall(r'\d+', node.get('bounds', ''))]
            if len(bounds) == 4 and bounds[2] > bounds[0] and bounds[3] > bounds[1]:
                return bounds
    return None


def tap(label, exact=False, scroll=True):
    for step in range(24 if scroll else 1):
        _, root = hierarchy()
        bounds = visible_bounds(root, label, exact)
        if bounds:
            adb('shell', 'input', 'tap', str((bounds[0]+bounds[2])//2), str((bounds[1]+bounds[3])//2))
            time.sleep(2)
            return
        if scroll:
            swipe_page(up=True)
    raise AssertionError(f'No visible actionable {label!r}')


def reveal(label, exact=False):
    # Android's continuous scroll can pass a short heading between hierarchy
    # snapshots. Check both directions before declaring content missing.
    # The reverse pass must still find the actual native accessibility node;
    # it must never treat the mere presence of the text in source as success.
    for up in (True, False):
        for _ in range(24):
            _, root = hierarchy()
            if visible_bounds(root, label, exact):
                return
            swipe_page(up=up)
            time.sleep(0.2)
    raise AssertionError(f'{label!r} never scrolled into view (both directions)')


def reveal_together(*labels, exact=False):
    # A section title can stop on the bottom edge of the screen with its
    # caption just below the fold, so revealing the title alone does not put
    # both on screen. Reveal the first label, then nudge in short, slow steps
    # (no fling) until every label is visible in the same hierarchy.
    reveal(labels[0], exact)
    for up in (True, False):
        for _ in range(4):
            _, root = hierarchy()
            if all(visible_bounds(root, label, exact) for label in labels):
                return
            swipe_page(up=up, span=0.25, duration=600)
            time.sleep(0.2)
    raise AssertionError(f'{labels!r} were never on screen together')


def enter_field(label, value):
    tap(label, exact=True)
    _, root = hierarchy()
    require(any(node.get('class') == 'android.widget.EditText' and node.get('focused') == 'true'
                and node.get('content-desc') == label for node in root.iter()),
            f'{label} field did not receive keyboard focus')
    adb('shell', 'input', 'text', value)
    # The keyboard covers later fields on a phone. Dismiss before locating them.
    adb('shell', 'input', 'keyevent', '4')


def sign_in(email):
    enter_field('Email', email)
    enter_field('Password', 'fixture-password')
    tap('Sign in with email', exact=True)
    _, root = hierarchy()
    require(not any(node.get('content-desc') == 'Password' for node in root.iter()),
            'Email sign-in did not finish; account-switch assertions have not run')


def swipe_page(up, span=0.60, duration=300):
    # Use the actual visible scroll viewport. In a short landscape window the
    # bottom quarter of the display is the fixed Next pick action, so gestures
    # based on display height never reach the ScrollView.
    _, root = hierarchy()
    viewports = []
    for node in root.iter():
        if node.get('scrollable') != 'true' or node.get('class') == 'android.widget.HorizontalScrollView':
            continue
        bounds = [int(n) for n in re.findall(r'-?\d+', node.get('bounds', ''))]
        if len(bounds) == 4 and bounds[2] > bounds[0] and bounds[3] > bounds[1]:
            viewports.append(bounds)
    require(viewports, 'No visible scroll viewport is available for the gesture')
    left, top, right, bottom = max(viewports, key=lambda b: (b[2]-b[0])*(b[3]-b[1]))
    start, end = (0.5+span/2, 0.5-span/2) if up else (0.5-span/2, 0.5+span/2)
    x = str((left+right)//2)
    adb('shell', 'input', 'swipe', x, str(int(top+(bottom-top)*start)),
        x, str(int(top+(bottom-top)*end)), str(duration))


def top():
    for _ in range(5):
        swipe_page(up=False)


def launch(scenario, screen='home', width=390, scale=1, landscape=False):
    adb('shell', 'am', 'force-stop', PACKAGE)
    adb('shell', 'wm', 'size', f'{int(width*3)}x{1200 if landscape else 2400}')
    adb('shell', 'wm', 'density', '480')
    adb('shell', 'settings', 'put', 'system', 'font_scale', str(scale))
    adb('logcat', '-c')
    # Quote the entire URI for Android's remote shell (& separates commands).
    url = f'packone://native-acceptance?scenario={scenario}&destination={screen}'
    adb('shell', f"am start -W -a android.intent.action.VIEW -d '{url}' -p '{PACKAGE}'")
    time.sleep(12)


def measure(logs, match=False):
    layouts, texts = {}, {}
    for line in logs.splitlines():
        for marker, target in [('PACKONE_LAYOUT', layouts), ('PACKONE_TEXT', texts)]:
            if marker not in line:
                continue
            raw = line.split(marker, 1)[1]
            start, end = raw.find('{'), raw.rfind('}')
            if start < 0:
                continue
            record = json.loads(raw[start:end+1])
            target[record['label']] = record
    # The reveal shows the score and one result sentence. "You picked ..." is
    # part of the title's accessibility label, not a separate visible line (#1760).
    labels = ['score', 'title']
    for label in ['feedback', 'summary', 'copy'] + labels:
        require(label in layouts, f'Missing native layout measurement: {label}')
    # The score and the explanatory copy now share a responsive summary wrapper.
    # onLayout coordinates are relative to their immediate parent, not feedback.
    parents = [('summary', 'feedback'), ('score', 'summary'), ('copy', 'summary'),
               ('title', 'copy')]
    for child, parent in parents:
        box, container = layouts[child], layouts[parent]
        require(box['x'] >= -1 and box['x']+box['width'] <= container['width']+1,
                f'{child} overflows {parent} horizontally: {box} / {container}')
        require(box['y'] >= -1 and box['y']+box['height'] <= container['height']+1,
                f'{child} overflows {parent} vertically: {box} / {container}')
    for label in labels:
        require(label in texts and texts[label]['lines'], f'Missing real text metrics: {label}')
        # Measure each line in feedback-panel coordinates. A line's own x/y
        # starts at its Text frame; every nested ancestor contributes an offset.
        # Continue rejecting real glyph overflow at normal and Dynamic Type sizes.
        path = ['summary', 'score'] if label == 'score' else ['summary', 'copy', label]
        offset = sum(layouts[part]['x'] for part in path)
        for line in texts[label]['lines']:
            left = offset + line.get('x', 0)
            require(left >= 1 and left + line['width'] <= layouts['feedback']['width'] - 1,
                    f'{label} native line extends beyond the feedback border: {line}')
    require('PACKONE_FONTS' in logs, 'Bundled fonts did not finish loading')
    return {'layouts': layouts, 'text': texts}


def measure_home_scores(logs):
    records = {}
    for line in logs.splitlines():
        if 'PACKONE_HOME_SCORE' in line:
            raw = line.split('PACKONE_HOME_SCORE', 1)[1]
            record = json.loads(raw[raw.find('{'):raw.rfind('}')+1])
            records[(record['environment'], record['part'], record['kind'])] = record
    result = {}
    for environment, expected in [('mixed', '93'), ('powered-cube', '100'), ('latest', '0')]:
        def layout(part):
            key = (environment, part, 'layout')
            require(key in records, f'Missing home layout: {environment}/{part}')
            return records[key]
        meta, group = layout('meta'), layout('group')
        require(group['x'] >= -1 and group['x']+group['width'] <= meta['width']+1,
                f'{environment} score group overflows completion row')
        require(group['y'] >= -1 and group['y']+group['height'] <= meta['height']+1,
                f'{environment} score group clipped vertically')
        action = layout('action')
        action_lines = records[(environment, 'action', 'text')]['lines']
        require(''.join(''.join(line['text'].split()) for line in action_lines) == 'Viewresult',
                f'{environment} incomplete View result label')
        for line in action_lines:
            require(line['x'] >= -1 and line['x'] + line['width'] <= action['width'] + 1 and
                    line['y'] >= -1 and line['y'] + line['height'] <= action['height'] + 2,
                    f'{environment} View result extends beyond its text frame')
        result[environment] = {'action': {'layout': action, 'lines': action_lines}}
        for part, expected_text in [('number', expected), ('suffix', '/100')]:
            box = layout(part)
            key = (environment, part, 'text')
            require(key in records, f'Missing home text metrics: {environment}/{part}')
            lines = records[key]['lines']
            require(''.join(line['text'].strip() for line in lines) == expected_text,
                    f'{environment} {part} text truncated')
            require(box['x'] >= -1 and box['x']+box['width'] <= group['width']+1,
                    f'{environment} {part} overflows score group')
            require(box['y'] >= -1 and box['y']+box['height'] <= group['height']+1,
                    f'{environment} {part} frame clipped vertically')
            for line in lines:
                require(line['x'] >= -1 and line['x']+line['width'] <= box['width']+1,
                        f'{environment} {part} line overflows text frame')
                require(line['y'] >= -1 and line['y']+line['height'] <= box['height']+2,
                        f'{environment} {part} glyph line clipped vertically')
            result[environment][part] = {'layout': box, 'lines': lines}
    require('PACKONE_FONTS' in logs, 'Bundled fonts did not finish loading')
    return result


def measure_tabs(logs):
    records = {}
    for line in logs.splitlines():
        if 'PACKONE_TAB_LAYOUT' in line:
            raw = line.split('PACKONE_TAB_LAYOUT', 1)[1]
            record = json.loads(raw[raw.find('{'):raw.rfind('}')+1])
            records[(record['kind'], record['label'])] = record
    require(('bar', 'navigation') in records, 'Missing intrinsic tab bar measurement')
    bar = records[('bar', 'navigation')]
    require(bar['height'] > 0 and bar['y']+bar['height'] <= bar['windowHeight']+1, 'Tab bar extends beyond the window')
    if bar.get('layoutMode') == 'horizontal-scroll' and bar['windowHeight'] >= 600:
        require(bar['height'] <= bar['windowHeight'] * 0.32,
                'Large-text bottom navigation hides too much of the content area')
    result = {'bar': bar, 'items': {}}
    for label in bar['labels']:
        for kind in ['item', 'label', 'text']:
            require((kind, label) in records, f'Missing native tab {kind}: {label}')
        item, box, text = [records[(kind, label)] for kind in ['item', 'label', 'text']]
        require(box['x'] >= -1 and box['x']+box['width'] <= item['width']+1, f'{label} tab text frame overflows horizontally')
        require(box['y'] >= -1 and box['y']+box['height'] <= item['height']+1, f'{label} tab text frame is clipped vertically')
        rendered = ''.join(line['text'] for line in text['lines'])
        require(re.sub(r'\s+', '', rendered) == re.sub(r'\s+', '', label), f'{label} tab text was truncated: {rendered}')
        for line in text['lines']:
            require(box['x']+line['x'] >= 0 and box['x']+line['x']+line['width'] <= item['width'], f'{label} tab line overflows its tile')
            require(line['y']+line['height'] <= box['height']+1, f'{label} tab line is clipped')
        result['items'][label] = {'item': item, 'label': box, 'text': text}
    result['rows'] = len({round(record['item']['y']) for record in result['items'].values()})
    require(result['rows'] <= 2, 'Enlarged bottom navigation requires three or more rows')
    return result


def assert_no_duplicate_tab_header(logs):
    # Native tab pages own their headings and ScreenArea owns the safe inset.
    # A second navigator title row would waste the height recovered here.
    require('PACKONE_HEADER' not in logs, 'Redundant native tab header was mounted')


def measure_brand(logs):
    boxes = {}
    for line in logs.splitlines():
        if 'PACKONE_BRAND' in line:
            raw = line.split('PACKONE_BRAND', 1)[1]
            record = json.loads(raw[raw.find('{'):raw.rfind('}')+1])
            boxes[record['label']] = record
    require('help' not in boxes, 'Legacy Help control is still present in the Home brand row')
    for child, parent in [('brand', 'row'), ('mark', 'brand'), ('name', 'brand')]:
        require(child in boxes and parent in boxes, f'Missing native brand layout: {child}/{parent}')
        box, container = boxes[child], boxes[parent]
        require(box['x'] >= -1 and box['x']+box['width'] <= container['width']+1,
                f'{child} overflows {parent} horizontally')
        require(box['y'] >= -1 and box['y']+box['height'] <= container['height']+1,
                f'{child} overflows {parent} vertically')
    return boxes


if platform == 'android':
    # Record the *actual* emulator configuration; a requested mode or API
    # level is not evidence that the emulator applied it.
    actual_api_level = int(adb('shell', 'getprop', 'ro.build.version.sdk'))
    requested_api_level = os.environ.get('PACKONE_ANDROID_EXPECTED_API_LEVEL')
    if requested_api_level:
        require(actual_api_level == int(requested_api_level),
                f'Expected Android API {requested_api_level}, got {actual_api_level}')
    overlays = adb('shell', 'cmd', 'overlay', 'list', 'android', check=False)
    active_navigation = [line.split(']', 1)[1].strip() for line in overlays.splitlines()
                         if line.strip().startswith('[x] com.android.internal.systemui.navbar.')]
    requested_mode = os.environ.get('PACKONE_ANDROID_NAVIGATION_MODE')
    if requested_mode:
        expected_overlay = {
            'gesture': 'com.android.internal.systemui.navbar.gestural',
            'threebutton': 'com.android.internal.systemui.navbar.threebutton',
        }.get(requested_mode)
        require(expected_overlay is not None and active_navigation == [expected_overlay],
                f'Expected {requested_mode} Android system navigation; active overlays: {active_navigation}')
    manifest.update(device=adb('shell', 'getprop', 'ro.product.model'),
                    os=adb('shell', 'getprop', 'ro.build.version.release'),
                    android_api_level=actual_api_level, requested_navigation_mode=requested_mode,
                    active_navigation_overlays=active_navigation,
                    package=adb('shell', 'dumpsys', 'package', PACKAGE))
    adb('shell', 'settings', 'put', 'global', 'hide_error_dialogs', '1')
    metrics = {}

    def feedback(scenario, width, scale, landscape=False):
        name = f'{scenario}-{width}dp-{scale}x' + ('-landscape' if landscape else '')
        launch(scenario, 'feedback', width, scale, landscape)
        if landscape:
            swipe_page(up=True)
        xml, logs = snapshot(name)
        metric = measure(logs, match='match' in scenario)
        metrics[name] = metric
        manifest['scenes'].append({'name': name, 'width_dp': width, 'font_scale': scale, 'metrics': metric,
                                  'observed_font_scale': adb('shell', 'settings', 'get', 'system', 'font_scale')})
        if 'match' in scenario:
            require('You matched the trophy pick' in xml, 'Trophy-match fixture missing')
        else:
            require('You picked' in xml, 'Feedback text was not rendered')
        tap('Compare all')
        swipe_page(up=True)
        snapshot(name+'-analysis')
        tap('Review the pack')
        swipe_page(up=True)
        snapshot(name+'-pack')

    for scenario, width, scale, landscape in [
        ('member-long', 320, 1, False), ('member-long', 320, 1.5, False),
        ('member-match', 320, 1.5, False), ('member-zero', 320, 1.5, False),
        ('member-long', 600, 1.5, False), ('member-long', 840, 1.5, True),
    ]:
        attempt(f'{scenario}-{width}-{scale}', lambda s=scenario,w=width,f=scale,l=landscape: feedback(s,w,f,l))

    def text_growth():
        normal = metrics['member-long-320dp-1x']['text']['title']['lines'][0]['height']
        large = metrics['member-long-320dp-1.5x']['text']['title']['lines'][0]['height']
        require(large > normal * 1.2, f'Actual text did not grow: {normal} -> {large}')
        manifest['actual_text_growth'] = {'normal_line_height': normal, 'large_line_height': large, 'ratio': large/normal}
    attempt('actual-text-growth', text_growth)

    for scenario in ['guest', 'guest-returning', 'member-new', 'member-zero', 'member-partial', 'member-all', 'member-home-scores-all', 'member-checking', 'member-error', 'elite']:
        def home_scene(s=scenario):
            launch(s)
            xml, logs = snapshot(s+'-home')
            for icon in ['daily', 'learn', 'account']:
                require(any('PACKONE_TAB_ICON' in line and f'"name":"{icon}"' in line for line in logs.splitlines()),
                        f'{icon} tab icon did not load natively')
            require('DRAFT DECISION LAB' not in xml and 'Your last shared run' not in xml, 'Old home directory still visible')
            if s == 'member-checking':
                require('0/3 complete' not in xml and '0-day streak' not in xml, 'Unknown progress shown as zero')
            scene = {'name': s+'-home', 'width_dp': 390, 'font_scale': 1, 'brand_metrics': measure_brand(logs)}
            if s == 'member-home-scores-all':
                scene['home_score_metrics'] = measure_home_scores(logs)
            manifest['scenes'].append(scene)
        attempt(scenario+'-home', home_scene)

    def narrow_home_scores():
        launch('member-home-scores-all', width=320, scale=1.5)
        _, logs = snapshot('member-home-scores-narrow')
        manifest['scenes'].append({'name': 'member-home-scores-narrow', 'width_dp': 320, 'font_scale': 1.5,
                                  'home_score_metrics': measure_home_scores(logs)})
        # At enlarged text only the first completed row fits on screen.
        # Capture each remaining real score after scrolling, in addition to
        # requiring all three native text/frame measurements above.
        for value in ['0', '100']:
            reveal(value, exact=True)
            xml, _ = snapshot('member-home-scores-narrow-' + value)
            require(visible_bounds(ET.fromstring(xml), value, exact=True),
                    f'Completed home score {value} was not visible in the capture')
    attempt('member-home-scores-narrow', narrow_home_scores)

    for scenario in ['guest', 'member']:
        def enlarged_navigation(s=scenario):
            launch(s, scale=2.0)
            _, logs = snapshot(s+'-large-tabs')
            tab_metrics = measure_tabs(logs)
            require(tab_metrics['rows'] <= 2,
                    'Enlarged Android navigation must not use three rows')
            manifest['scenes'].append({'name': s+'-large-tabs', 'width_dp': 390, 'font_scale': 2.0,
                                      'tab_metrics': tab_metrics, 'brand_metrics': measure_brand(logs)})
        attempt(scenario+'-large-tabs', enlarged_navigation)

    def daily_journey():
        launch('guest')
        tap('How to Play', exact=True, scroll=False)
        snapshot('guest-how-to')
        tap('Play Daily Draft Run', exact=True)
        for pick in range(8):
            top()
            tap('Pick Hero in Training')
            tap('Confirm pick', exact=True)
            xml, _ = snapshot(f'journey-pick-{pick+1}')
            require('You picked' in xml, f'No feedback after pick {pick+1}')
            tap('See result' if pick == 7 else 'Next pick', exact=True)
            if pick == 0:
                adb('shell', 'input', 'keyevent', '4')
                tap('Daily', exact=True, scroll=False)
                tap('Play Daily Draft Run', exact=True)
                _, logs = snapshot('daily-leave-and-resume')
                require('"method":"POST","id":"33333333-3333-4333-8333-333333333333","round":1' in logs,
                        'Returning to the Daily did not preserve the existing attempt and first pick')
        snapshot('journey-result')
        tap('Review pick 1,')
        snapshot('journey-final-review')
        tap('See result', exact=True)
        # Today's status shows only the Draft Run done, so the result offers
        # the next unfinished Daily first and All Dailies as the way home.
        # All Dailies sits below Leaderboard and View your stats, as on the
        # website, so scroll until both controls are on screen.
        reveal_together('Play Daily Latest Set', 'All Dailies', exact=True)
        result_xml, _ = snapshot('journey-result-next-daily')
        # The accessibility label stays intact even if the last word is clipped.
        # Compare native frames with the adjacent full-width primary action.
        root = ET.fromstring(result_xml)
        link = visible_bounds(root, 'All Dailies', exact=True)
        primary = visible_bounds(root, 'Play Daily Latest Set', exact=True)
        require(link and primary and link[2]-link[0] >= primary[2]-primary[0]-2,
                'All Dailies must use the available result width')
        tap('All Dailies', exact=True)
        xml, _ = snapshot('journey-home')
        require('View result' in xml, 'Completed Daily action missing')
        require('Navigate up' not in xml, 'Root tab has a Back button')
    attempt('eight-pick-daily-and-final-review', daily_journey)

    def member_navigation():
        launch('member')
        for tab in ['Practice', 'Learn', 'My Pack One', 'Leaders']:
            tap(tab, exact=True, scroll=False)
            snapshot('member-tab-'+tab.replace(' ', '-'))
        tap('A Very Long Pack One Player Name')
        snapshot('leader-profile')
        adb('shell', 'input', 'keyevent', '4')
        snapshot('leader-back')
        tap('My Pack One', exact=True, scroll=False)
        tap('Settings', exact=True)
        snapshot('account-settings')
        adb('shell', 'input', 'keyevent', '4')
        xml, _ = snapshot('settings-back')
        require('My Pack One' in xml, 'Settings Back did not restore member dashboard')
        tap('Settings', exact=True)
        tap('Profile', exact=True)
        adb('shell', 'input', 'keyevent', '4')
        xml, _ = snapshot('profile-editor-return-to-settings')
        require('Email &amp; privacy preferences' in xml or 'Email & privacy preferences' in xml, 'Profile Back did not restore Settings')
        adb('shell', 'input', 'keyevent', '4')
        xml, _ = snapshot('profile-editor-return-to-career')
        require('My Pack One' in xml and 'Navigate up' not in xml, 'Profile return did not restore the root tabs')
        adb('shell', 'input', 'keyevent', '4')
        xml, _ = snapshot('profile-editor-return-hardware-back')
        require('A Very Long Pack One Player Name' in xml and 'Display name' not in xml, 'Profile return left the editor under a duplicate tab stack')

    attempt('member-tabs-profile-settings-and-hardware-back', member_navigation)

    def require_review_tab(xml, selected):
        root = ET.fromstring(xml)
        for label in ('Picks to revisit', 'High-scoring picks'):
            nodes = [node for node in root.iter() if node.get('content-desc') == label]
            require(len(nodes) == 1, f'Missing or ambiguous review tab: {label}')
            require(nodes[0].get('selected') == str(label == selected).lower(),
                    f'Wrong selected state for review tab: {label}')

    def require_highlight(xml, puzzle, name, score):
        root = ET.fromstring(xml)
        cards = [node for node in root.iter()
                 if node.get('resource-id', '').split('/')[-1] == 'insights-pick-' + puzzle]
        require(len(cards) == 1, f'Missing saved pick card: {puzzle}')
        texts = [node.get('text', '') for node in cards[0].iter()]
        require('Your pick: ' + name in texts, f'Wrong selected card for {puzzle}')
        require(any(f'Score {score}/100' in text for text in texts),
                f'Wrong original score for {puzzle}')

    def reveal_pick_card(name):
        # A full-page swipe can stop with only the bottom of a tall pick card on
        # screen. Nudge slowly until its pick line and Review button both show.
        reveal('Review pick: ' + name, exact=True)
        for _ in range(6):
            _, root = hierarchy()
            if visible_bounds(root, 'Your pick: ' + name, exact=True) and \
                    visible_bounds(root, 'Review pick: ' + name, exact=True):
                return
            swipe_page(up=not visible_bounds(root, 'Review pick: ' + name, exact=True), span=0.25, duration=900)
            time.sleep(0.4)
        raise AssertionError(f'Pick card for {name!r} never fit on screen')

    def has_review_modal(xml):
        return any(node.get('resource-id', '').split('/')[-1] == 'insights-review-modal'
                   for node in ET.fromstring(xml).iter())

    def native_insights():
        # Synthetic signed-in preview; never a physical device or real owner.
        launch('member-insights', 'insights', 390)
        xml, logs = snapshot('insights-default-revisit')
        require('PACKONE_INSIGHTS_READY' in logs, 'Native pick review did not render')
        require('Your picks' in xml and 'Picks to review' in xml,
                'Picks are no longer the first Insights feature')
        # The phone's initial viewport ends at the review heading. Scroll to
        # the actual tab controls before asserting their accessibility labels.
        reveal('Picks to revisit')
        xml, _ = snapshot('insights-review-tabs')
        require_review_tab(xml, 'Picks to revisit')
        tap('High-scoring picks', exact=True)
        xml, _ = snapshot('insights-high-scoring-tab')
        require_review_tab(xml, 'High-scoring picks')
        # A trophy card elsewhere must not satisfy the selected-card assertion.
        reveal_pick_card('Hero in Training')
        xml, _ = snapshot('insights-high-scoring')
        require_highlight(xml, 'screenshot-insight-1', 'Hero in Training', 92)
        tap('Review pick: Hero in Training', exact=True, scroll=False)
        xml, _ = snapshot('insights-review-open')
        require(has_review_modal(xml), 'Read-only review modal did not open')
        reveal('Trophy drafter')
        xml, _ = snapshot('insights-readonly-trophy-pool')
        require('Trophy drafter' in xml and 'earlier picks' in xml,
                'Read-only review does not identify the source drafter pool')
        reveal('Hero in Training')
        xml, _ = snapshot('insights-readonly-selected-card')
        require('Hero in Training' in xml, 'Review did not load the chosen card')
        adb('shell', 'input', 'keyevent', '4')
        time.sleep(2)
        xml, _ = snapshot('insights-modal-back-dismissed')
        require(not has_review_modal(xml), 'Native hardware back did not dismiss review')
        reveal('High-scoring picks', exact=True)
        xml, _ = snapshot('insights-modal-back-restores-report')
        require_review_tab(xml, 'High-scoring picks')
        require(not has_review_modal(xml), 'Review modal remains over the report')
        reveal_pick_card('Hero in Training')
        xml, _ = snapshot('insights-modal-back-restores-pick')
        require_highlight(xml, 'screenshot-insight-1', 'Hero in Training', 92)
        # Pick patterns come before score history.
        reveal_together('Your pick patterns', 'Recent picks across all formats')
        xml, _ = snapshot('insights-patterns-heading')
        require('Your pick patterns' in xml and 'Recent picks across all formats' in xml,
                'Pick patterns heading or recent cross-format scope is missing')
        reveal('The Independent Thinker')
        xml, _ = snapshot('insights-qualified-patterns')
        require('The Independent Thinker' in xml,
                'Qualified traits are missing below the pick reviews')
        reveal('Your scores over time')
        xml, _ = snapshot('insights-scores-over-time')
        require('Your scores over time' in xml, 'Score history is missing')

    attempt('insights-default-revisit-high-scores-pool-and-history', native_insights)

    def native_insights_versions():
        launch('member-insights-versions', 'insights', 390)
        reveal('Scoring or the card pool changed')
        xml, logs = snapshot('insights-noncomparable-scores')
        require('PACKONE_INSIGHTS_READY' in logs, 'Version-boundary review never rendered')
        require('earlier and later scores aren’t directly comparable.' in xml,
                'Incompatible score history is not marked')

    attempt('insights-visible-historical-version-limitation', native_insights_versions)

    def native_insights_sparse():
        launch('member-insights-sparse', 'insights', 320, 1.5)
        reveal_together('Your pick patterns', 'Recent picks across all formats')
        xml, logs = snapshot('insights-sparse-320dp-large-text')
        require('PACKONE_INSIGHTS_READY' in logs, 'Sparse pick-review fixture did not render')
        require('Recent picks across all formats' in xml, 'Sparse recent cross-format scope is missing')
        reveal('No clear pick pattern to show yet.')
        xml, _ = snapshot('insights-sparse-empty-pattern')
        require('No clear pick pattern to show yet.' in xml,
                'Sparse history invented a qualified identity')

    attempt('insights-sparse-narrow-large-text', native_insights_sparse)

    def editorial_navigation():
        launch('guest', 'about')
        xml, _ = snapshot('about')
        require('About Pack One' in xml, 'Native About page did not render')
        tap('Support & contact', exact=True)
        xml, _ = snapshot('support')
        require('Contact Pack One' in xml and 'Email product support' in xml, 'Native Support page did not render')
        adb('shell', 'input', 'keyevent', '4')
        tap('Privacy', exact=True)
        xml, _ = snapshot('privacy')
        require('What Pack One stores' in xml, 'Native Privacy page did not render')
        adb('shell', 'input', 'keyevent', '4')
        tap('Terms', exact=True)
        xml, _ = snapshot('terms')
        require('Use of the site' in xml, 'Native Terms page did not render')
        tap('Show font licenses', exact=True)
        reveal('Barlow Condensed', exact=True)
        xml, _ = snapshot('terms-font-licenses-barlow')
        require('Barlow Condensed' in xml, 'Barlow Condensed license is not visible in native Terms')
        tap('Source Sans 3', exact=True)
        xml, _ = snapshot('terms-font-licenses-source-sans')
        require('Source Sans 3' in xml, 'Source Sans 3 license is not visible in native Terms')

    attempt('native-about-support-privacy-terms-and-font-licenses', editorial_navigation)

    def archive_return():
        launch('member')
        adb('shell', f"am start -W -a android.intent.action.VIEW -d 'packone://set-archive?setId=msh' -p '{PACKAGE}'")
        time.sleep(4)
        tap('Open Practice', exact=True)
        xml, _ = snapshot('archive-return-to-practice')
        require('Regular Draft Run' in xml and 'Navigate up' not in xml, 'Archive return did not restore the Practice tab')
        adb('shell', 'input', 'keyevent', '4')
        xml, _ = snapshot('archive-return-hardware-back')
        require('Eight picks. What would you take?' in xml, 'Archive return did not preserve Daily tab history')
    attempt('archive-deep-link-return-without-duplicate-tabs', archive_return)


    def practice_journey():
        launch('member', 'practice')
        tap('Start regular Draft Run practice')
        for pick in range(8):
            top()
            tap('Pick Hero in Training')
            tap('Confirm pick', exact=True)
            tap('See result' if pick == 7 else 'Next pick', exact=True)
        snapshot('practice-result')
        tap('Review pick 1,')
        snapshot('practice-final-review')
        tap('See result', exact=True)
        # The result matches the website, so Back is the way out to Practice.
        adb('shell', 'input', 'keyevent', '4')
        xml, _ = snapshot('practice-return')
        require('Regular Draft Run' in xml, 'Practice tab was not restored')
        require('Navigate up' not in xml, 'Practice root has a Back button')
    attempt('practice-complete-review-return', practice_journey)

    def shared_journey():
        launch('guest-shared', 'shared')
        # Shared runs are free to play: a guest starts one without signing in.
        xml, _ = hierarchy()
        require('No account or Elite membership required.' in xml, 'Shared invitation copy missing')
        require('Sign in' not in xml, 'Shared invitation asked a guest to sign in')
        tap('Play this run', exact=True)
        top()
        tap('Pick Hero in Training')
        tap('Confirm pick', exact=True)
        _, before = snapshot('shared-before-relaunch')
        require('"method":"POST"' in before, 'Invitation was not accepted')
        adb('shell', 'am', 'force-stop', PACKAGE)
        adb('logcat', '-c')
        # Launch the normal public recovery route, not the reset-fixture entry.
        adb('shell', f"am start -W -a android.intent.action.VIEW -d 'packone://resume-shared-run' -p '{PACKAGE}'")
        time.sleep(12)
        xml, after = snapshot('shared-after-relaunch')
        require('You picked' in xml, 'Shared feedback was not restored')
        require('"method":"GET","id":"33333333-3333-4333-8333-333333333333","round":1' in after, 'Exact attempt and progress were not loaded')
        require('"method":"POST"' not in after, 'Relaunch created another shared attempt')
    attempt('shared-invitation-guest-accept-kill-relaunch', shared_journey)

    def image_failure():
        def wait_for_image_failure():
            # A real HTTP image failure is asynchronous; wait for the actual
            # native error/retry controls instead of assuming a data-URI failure.
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline:
                xml, _ = hierarchy()
                if 'Image unavailable' in xml and 'Retry image' in xml:
                    return
                time.sleep(1)
            raise AssertionError('Missing image failure and retry state')

        launch('member-image-error', 'feedback')
        tap('Your pick: Hero in Training. Open enlarged card.', exact=True)
        wait_for_image_failure()
        xml, _ = snapshot('card-image-unavailable')
        require('Image unavailable' in xml and 'Retry image' in xml, 'Missing image failure and retry state')
        tap('Retry image for Hero in Training', exact=True, scroll=False)
        wait_for_image_failure()
        xml, _ = snapshot('card-image-retry')
        require('Image unavailable' in xml, 'Deterministic broken image should remain retryable')
        tap('Close card viewer', exact=True, scroll=False)
        xml, _ = snapshot('card-image-close')
        require('You picked' in xml, 'Closing card zoom lost the run')
    attempt('image-failure-retry-keeps-run', image_failure)

    def trophy_decklist():
        launch('member', 'feedback')
        tap('See the trophy drafter’s deck', exact=True)
        xml, _ = snapshot('trophy-decklist')
        require('Trophy Drafter’s Decklist' in xml and 'Premier Draft · 40 cards' in xml, 'Decklist sheet did not load')
        tap('Close decklist', exact=True, scroll=False)
        xml, _ = snapshot('trophy-decklist-closed')
        require('Trophy Drafter’s Decklist' not in xml, 'Decklist sheet did not close')
        # Reaching the deck link scrolled the reveal, so its header may be
        # off screen; scroll to it rather than assume it is still visible.
        reveal('You picked')
    attempt('trophy-decklist-opens-and-returns-to-reveal', trophy_decklist)

    def account_switch():
        launch('member', 'career')
        xml, _ = snapshot('account-a-career')
        require('PackOneReviewer' in xml, 'Account A fixture was not loaded')
        tap('Settings', exact=True)
        tap('Sign out', exact=True)
        xml, _ = snapshot('signed-out-settings')
        # Verify the actual signed-out form and confirmation, rather than an
        # obsolete page heading. Keep the privacy assertion independent so a
        # visible sign-in form cannot mask retained account A details.
        root = ET.fromstring(xml)
        require(
            all(any(node.get('class') == 'android.widget.EditText'
                        and node.get('content-desc') == label for node in root.iter())
                for label in ('Email', 'Password'))
            and any(node.get('content-desc') == 'Sign in with email' for node in root.iter())
            and any(node.get('text') == 'Signed out.' for node in root.iter()),
            'Sign-out did not show a completed signed-out email sign-in form')
        require('PackOneReviewer' not in xml and 'reviewer@packone.example' not in xml,
                'Sign-out retained account A identity')
        sign_in('second@packone.example')
        xml, _ = snapshot('account-b-career')
        require('SecondReviewer' in xml, 'Account B profile did not load')
        require('PackOneReviewer' not in xml and 'reviewer@packone.example' not in xml,
                'Account B retained account A identity')
    attempt('sign-out-and-account-switch', account_switch)

elif platform == 'ios':
    udid, label = sys.argv[3:5]
    import plistlib
    app = command('xcrun', 'simctl', 'get_app_container', udid, PACKAGE, 'app')
    with (Path(app) / 'Info.plist').open('rb') as info:
        version = plistlib.load(info)
    manifest.update(device=label, simulator_udid=udid, build_number=version['CFBundleVersion'], version=version['CFBundleShortVersionString'],
                    runtime=json.loads(command('xcrun', 'simctl', 'list', 'devices', '-j')))
    app_log = out / 'runtime.log'
    # Unified logging includes native JS console messages in release preview builds.
    logger = subprocess.Popen(['xcrun', 'simctl', 'spawn', udid, 'log', 'stream', '--level', 'info', '--style', 'compact',
                               '--predicate', 'process CONTAINS "PackOne" OR eventMessage CONTAINS "PACKONE_"'],
                              stdout=app_log.open('w'), stderr=subprocess.STDOUT)
    try:
        ios_metrics = {}
        for setting in ['large', 'accessibility-extra-extra-extra-large']:
            command('xcrun', 'simctl', 'ui', udid, 'content_size', setting)
            scenes = [('guest','home'), ('member-home-scores-all','home'), ('guest','learn'), ('member','learn'), ('member-new','career'),
                      ('member-long','feedback'), ('member-match','feedback'), ('member-zero','feedback')]
            if setting == 'large':
                scenes += [('member-insights-sparse','insights'),
                           ('member-insights-versions','insights')]
            scenes += [('member-insights','insights')]
            if setting == 'large':
                scenes += [
                    ('member','home'), ('guest','how-to'), ('member','leaders'), ('member','account'),
                    ('guest','about'), ('guest','support'), ('guest','privacy'), ('guest','terms'),
                    ('guest','terms-licenses'),
                ]
            for scenario, screen in scenes:
                name = f'{label}-{scenario}-{screen}-{setting}'
                def ios_scene():
                    command('xcrun', 'simctl', 'terminate', udid, PACKAGE, check=False)
                    offset = app_log.stat().st_size
                    command('xcrun', 'simctl', 'launch', udid, PACKAGE, '-packoneScreenshotScene', f'acceptance:{scenario}:{screen}')
                    # Cold Simulator launches can exceed 15 seconds under CI
                    # load. Wait for this scene and native fonts/layout, keeping
                    # a bounded timeout and capturing failures for diagnosis.
                    deadline = time.monotonic() + 60
                    ready = False
                    while time.monotonic() < deadline:
                        logs = app_log.read_bytes()[offset:].decode(errors='replace')
                        scene_ready = any('PACKONE_SCENE' in line and f'"scenario":"{scenario}"' in line
                                          and f'"destination":"{screen}"' in line for line in logs.splitlines())
                        # The title is the last reveal line for every result (#1760).
                        feedback_label = '"label":"title"'
                        layout_ready = (feedback_label in logs if screen == 'feedback' else
                                        'PACKONE_BRAND' in logs if screen == 'home' else
                                        'PACKONE_CAREER_READY' in logs if screen == 'career' else
                                        'PACKONE_INSIGHTS_READY' in logs if screen == 'insights' else
                                        'PACKONE_ACCOUNT_READY' in logs if screen == 'account' else
                                        'PACKONE_LEADERS_READY' in logs if screen == 'leaders' else
                                        'PACKONE_LEARN_READY' in logs if screen == 'learn' and scenario != 'guest' else
                                        'PACKONE_ARTICLE_READY' in logs if screen in ['learn','how-to','about','support','privacy','terms','terms-licenses']
                                        else False)
                        if scenario == 'member-home-scores-all' and screen == 'home':
                            layout_ready = layout_ready and all(any('PACKONE_HOME_SCORE' in line and f'"environment":"{env}"' in line
                                and f'"part":"{part}"' in line and '"kind":"text"' in line for line in logs.splitlines())
                                for env in ['mixed', 'powered-cube', 'latest'] for part in ['number', 'suffix', 'action'])
                        if screen not in ['feedback','insights'] and setting != 'large':
                            layout_ready = layout_ready and '"kind":"bar"' in logs
                        ready = scene_ready and 'PACKONE_FONTS' in logs and layout_ready
                        if ready:
                            time.sleep(2)
                            break
                        time.sleep(1)
                    command('xcrun', 'simctl', 'io', udid, 'screenshot', str(out / f'{name}.png'))
                    logs = app_log.read_bytes()[offset:].decode(errors='replace')
                    (out / f'{name}.log').write_text(logs)
                    require(ready, 'Requested native scene/fonts/layout did not become ready within 60 seconds')
                    require((out / f'{name}.png').stat().st_size > 120000, 'Native capture is blank or incomplete')
                    scene = {'name': name, 'text_setting': setting,
                             'observed_text_setting': command('xcrun', 'simctl', 'ui', udid, 'content_size')}
                    if screen in ['learn', 'career', 'leaders']:
                        assert_no_duplicate_tab_header(logs)
                        scene['headerless_tab'] = True
                    if screen == 'home':
                        scene['brand_metrics'] = measure_brand(logs)
                        if scenario == 'member-home-scores-all':
                            scene['home_score_metrics'] = measure_home_scores(logs)
                    if screen not in ['feedback','insights'] and setting != 'large':
                        scene['tab_metrics'] = measure_tabs(logs)
                        if label == 'iphone':
                            require(scene['tab_metrics']['bar']['layoutMode'] == 'horizontal-scroll',
                                    'iPhone AX-XXXL must keep bottom tabs to one scrollable row')
                        else:
                            require(scene['tab_metrics']['bar']['layoutMode'] == 'grid' and
                                    scene['tab_metrics']['rows'] == 1,
                                    'Roomy iPad should retain one-row navigation at large text')
                    if screen == 'feedback':
                        scene['metrics'] = measure(logs, match='match' in scenario)
                        ios_metrics[(scenario, setting)] = scene['metrics']
                    manifest['scenes'].append(scene)
                attempt(name, ios_scene)
        def ios_text_growth():
            normal = ios_metrics[('member-long', 'large')]['text']['title']['lines'][0]['height']
            large = ios_metrics[('member-long', 'accessibility-extra-extra-extra-large')]['text']['title']['lines'][0]['height']
            require(large > normal * 1.2, f'Actual iOS text did not grow: {normal} -> {large}')
            manifest['actual_text_growth'] = {'normal_line_height': normal, 'large_line_height': large, 'ratio': large/normal}
        attempt('ios-actual-text-growth', ios_text_growth)

        # System dark appearance: the pick grid, score strip, reveal roles,
        # card-size settings and Insights must stay readable without an app
        # theme override. Light captures above remain the baseline.
        def ios_dark_scenes():
            command('xcrun', 'simctl', 'ui', udid, 'content_size', 'large')
            command('xcrun', 'simctl', 'ui', udid, 'appearance', 'dark')
            try:
                for name, scene in [('daily-decision', 'daily-decision'), ('reveal-comparison', 'reveal-comparison'),
                                    ('member-account', 'acceptance:member:account'),
                                    ('member-insights', 'acceptance:member-insights:insights'),
                                    ('member-home', 'acceptance:member:home')]:
                    command('xcrun', 'simctl', 'terminate', udid, PACKAGE, check=False)
                    command('xcrun', 'simctl', 'launch', udid, PACKAGE, '-packoneScreenshotScene', scene)
                    time.sleep(16)
                    path = out / f'{label}-dark-{name}.png'
                    command('xcrun', 'simctl', 'io', udid, 'screenshot', str(path))
                    require(path.stat().st_size > 120000, f'Dark capture {name} is blank or incomplete')
                    manifest['scenes'].append({'name': f'{label}-dark-{name}', 'appearance': 'dark'})
            finally:
                command('xcrun', 'simctl', 'ui', udid, 'appearance', 'light', check=False)
        attempt('ios-dark-appearance', ios_dark_scenes)
    finally:
        logger.terminate()
        logger.wait(timeout=10)
        command('xcrun', 'simctl', 'ui', udid, 'content_size', 'large')
else:
    raise SystemExit(f'Unknown platform {platform}')
if EDGE_ONLY:
    executed = {entry['name'] for entry in manifest['journeys']}
    failed = {entry['name'] for entry in manifest['failures']}
    missing = EDGE_CASES - (executed | failed)
    if missing:
        manifest['failures'].append({
            'name': 'focused-scope-completeness',
            'error': 'Missing expected edge-to-edge checks: ' + ', '.join(sorted(missing)),
        })
    manifest['executed_journeys'] = sorted(executed)
save_manifest()
if manifest['failures']:
    raise SystemExit(json.dumps(manifest['failures'], indent=2))
