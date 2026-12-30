"""Verify actual Gradle merged debug/release assistant manifest privacy boundaries."""
import pathlib
import sys
import xml.etree.ElementTree as ET

ANDROID = "{http://schemas.android.com/apk/res/android}"
PREFIX = "com.mahapatraa.buddy.assistant."

def attr(node, name):
    return node.get(ANDROID + name) if node is not None else None

def check(root, variant):
    task = f"process{variant.title()}MainManifest"
    paths = [p for p in root.rglob("AndroidManifest.xml") if task in p.parts and "merged_manifest" in p.parts]
    assert len(paths) == 1, f"Expected one {variant} merged manifest, got {len(paths)}"
    manifest = ET.parse(paths[0]).getroot()
    app = manifest.find("application")
    assert app is not None
    activities = {attr(a, "name"): a for a in app.findall("activity")}
    entry = activities.get(PREFIX + "BuddyAssistActivity")
    private = activities.get(PREFIX + "BuddyTileEntryActivity")
    assert attr(entry, "exported") == "true" and attr(private, "exported") == "false"
    assert any(attr(a, "name") == "android.intent.action.ASSIST" for a in entry.findall("./intent-filter/action"))
    assert attr(entry, "showWhenLocked") != "true" and attr(private, "showWhenLocked") != "true"
    alarm = activities.get(PREFIX + "BuddyBriefingAlarmActivity")
    assert attr(alarm, "exported") == "false", "Alarm UI must not be exported"
    receivers = {attr(r, "name"): r for r in app.findall("receiver")}
    receiver = receivers.get(PREFIX + "BuddyBriefingAlarmReceiver")
    assert attr(receiver, "exported") == "false", "Alarm receiver must not be exported"
    event_alarm = activities.get(PREFIX + "BuddyEventAlarmActivity")
    event_receiver = receivers.get(PREFIX + "BuddyEventAlarmReceiver")
    assert attr(event_alarm, "exported") == "false", "Calendar alarm UI must not be exported"
    assert attr(event_receiver, "exported") == "false", "Calendar alarm receiver must not be exported"
    expected_actions = sorted([
        "android.intent.action.BOOT_COMPLETED",
        "android.intent.action.MY_PACKAGE_REPLACED",
        "android.intent.action.TIME_SET",
        "android.intent.action.TIMEZONE_CHANGED",
        "android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED",
    ])
    for alarm_receiver in (receiver, event_receiver):
        actions = sorted(attr(a, "name") for a in alarm_receiver.findall("./intent-filter/action"))
        assert actions == expected_actions, "Unexpected alarm recovery broadcast actions"
    assert not event_alarm.findall("./intent-filter"), "Calendar alarm activity must be explicit-only"
    services = [s for s in app.findall("service") if (attr(s, "name") or "").startswith(PREFIX)]
    assert len(services) == 5, "Unexpected assistant service"
    watch = next(s for s in services if attr(s, "name") == PREFIX + "BuddyCalendarAlarmWatchJob")
    assert attr(watch, "exported") == "true" and attr(watch, "permission") == "android.permission.BIND_JOB_SERVICE"
    assert not watch.findall("./intent-filter") and not attr(watch, "foregroundServiceType")
    assert attr(watch, "directBootAware") != "true", "Calendar watch must use credential-protected storage"
    voice = next(s for s in services if attr(s, "name") == PREFIX + "BuddyVoiceInteractionService")
    session = next(s for s in services if attr(s, "name") == PREFIX + "BuddyVoiceInteractionSessionService")
    for service in (voice, session):
        assert attr(service, "exported") == "true" and attr(service, "permission") == "android.permission.BIND_VOICE_INTERACTION"
        assert not attr(service, "foregroundServiceType"), "Voice interaction binding is not a microphone grant"
    assert [attr(a, "name") for a in voice.findall("./intent-filter/action")] == ["android.service.voice.VoiceInteractionService"]
    assert any(attr(m, "name") == "android.voice_interaction" and attr(m, "resource") == "@xml/buddy_voice_interaction" for m in voice.findall("meta-data"))
    assert not session.findall("./intent-filter"), "Session service must be explicit-only"
    private_voice = activities.get(PREFIX + "BuddyPrivateVoiceEntryActivity")
    assert attr(private_voice, "exported") == "false" and not private_voice.findall("./intent-filter")
    assert attr(private_voice, "showWhenLocked") != "true"
    tile = next(s for s in services if attr(s, "name") == PREFIX + "BuddyAssistantTile")
    wake = next(s for s in services if attr(s, "name") == PREFIX + "BuddyHandsFreeWakeService")
    wake_entry = activities.get(PREFIX + "BuddyWakeEntryActivity")
    assert attr(wake, "exported") == "false" and attr(wake, "foregroundServiceType") == "microphone"
    assert not wake.findall("./intent-filter"), "Wake service must be explicit-only"
    assert attr(wake_entry, "exported") == "false" and not wake_entry.findall("./intent-filter")
    assert attr(wake_entry, "showWhenLocked") != "true", "Only fresh invitations may display unlock prompt"
    assert attr(tile, "name") == PREFIX + "BuddyAssistantTile"
    assert attr(tile, "exported") == "true" and attr(tile, "permission") == "android.permission.BIND_QUICK_SETTINGS_TILE"
    assert not attr(tile, "foregroundServiceType")
    assert any(attr(a, "name") == "android.service.quicksettings.action.QS_TILE" for a in tile.findall("./intent-filter/action"))
    permissions = {attr(p, "name") for p in manifest.findall("uses-permission")}
    assert {"android.permission.SCHEDULE_EXACT_ALARM", "android.permission.POST_NOTIFICATIONS",
            "android.permission.USE_FULL_SCREEN_INTENT", "android.permission.RECEIVE_BOOT_COMPLETED",
            "android.permission.ACCESS_NETWORK_STATE", "android.permission.INTERNET"} <= permissions
    assert "android.permission.USE_EXACT_ALARM" not in permissions, "Exact alarm must require user permission"
    assert {"android.permission.FOREGROUND_SERVICE_MICROPHONE", "android.permission.FOREGROUND_SERVICE",
            "android.permission.RECORD_AUDIO", "android.permission.WAKE_LOCK"} <= permissions

if __name__ == "__main__":
    root = pathlib.Path(sys.argv[1])
    for variant in ("debug", "release"):
        check(root, variant)
    print("Merged debug and release assistant manifests verified.")
